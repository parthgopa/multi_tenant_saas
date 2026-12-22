"""G1 SSE streaming chat, JSON chat, and per-user session history endpoints for Twiggy Genie."""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import uuid
from datetime import datetime
from typing import Any, AsyncGenerator, Literal, Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from auth import AuthUser, get_current_user
from database import (
    AsyncSessionLocal,
    GenieChatMessage,
    GenieChatSession,
    get_genie_db,
    utcnow,
)
from genie_graph import GenieTurnResult, run_genie_turn
from memory import compact_chat_history

logger = logging.getLogger("twiggy.genie.chat")

router = APIRouter(prefix="/api/genie", tags=["Genie Chat"])


MAX_VOICE_AUDIO_BYTES = 5 * 1024 * 1024  # 5 MB
_SUPPORTED_AUDIO_MIMES: frozenset[str] = frozenset(
    {
        "audio/webm",
        "audio/wav",
        "audio/x-wav",
        "audio/mpeg",
        "audio/mp3",
        "audio/ogg",
        "audio/mp4",
        "audio/m4a",
        "audio/aac",
    }
)
_MD_LINK_RE = re.compile(r"\[([^\]]+)\]\([^)]+\)")
_MD_CODE_BLOCK_RE = re.compile(r"```.*?```", re.DOTALL)
_MD_INLINE_RE = re.compile(r"[`*_~]+")
_MD_HEADING_BULLET_RE = re.compile(r"(?m)^\s*(?:#{1,6}\s+|[-*•+]\s+|\d+\.\s+)")
_RUPEE_AMOUNT_RE = re.compile(r"₹\s*([0-9][0-9,]*(?:\.[0-9]+)?)")
_WHITESPACE_COLLAPSE_RE = re.compile(r"\s+")


def format_spoken_reply(markdown: str) -> str:
    """Strip markdown syntax and convert INR amounts into natural TTS-friendly speech."""
    if not markdown:
        return ""
    text = _MD_CODE_BLOCK_RE.sub(" ", markdown)
    text = _MD_LINK_RE.sub(r"\1", text)
    text = _MD_HEADING_BULLET_RE.sub("", text)
    text = _MD_INLINE_RE.sub("", text)
    text = _RUPEE_AMOUNT_RE.sub(lambda m: f"{m.group(1).replace(',', '')} rupees", text)
    text = text.replace("|", ", ")
    text = _WHITESPACE_COLLAPSE_RE.sub(" ", text).strip()
    return text


class GenieChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=2000)
    session_id: Optional[str] = None
    input_mode: Literal["text", "voice"] = "text"
    locale: Literal["en-IN", "hi-IN"] = "en-IN"

    @field_validator("message")
    @classmethod
    def _validate_message_not_blank(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Message cannot be empty or whitespace only.")
        return cleaned


class GenieChatResponse(BaseModel):
    session_id: str
    reply: str
    spoken_reply: Optional[str] = None
    tool_calls: list[dict[str, Any]] = Field(default_factory=list)
    cart: Optional[dict[str, Any]] = None
    preview: Optional[dict[str, Any]] = None
    order: Optional[dict[str, Any]] = None
    history_cards: list[dict[str, Any]] = Field(default_factory=list)
    pending_confirmation_id: Optional[str] = None
    pending_high_value: bool = False
    high_value_prompted: bool = False
    token_usage: dict[str, int] = Field(default_factory=dict)
    latency_ms: float = 0.0


class VoiceTranscribeResponse(BaseModel):
    transcript: str
    locale: Literal["en-IN", "hi-IN"]
    provider: str


class GenieSessionSummary(BaseModel):
    id: str
    title: str
    pending_confirmation_id: Optional[str] = None
    pending_high_value: bool = False
    created_at: datetime
    updated_at: datetime


class GenieMessageItem(BaseModel):
    id: int
    role: str
    content: str
    tool_calls: list[dict[str, Any]] = Field(default_factory=list)
    meta: dict[str, Any] = Field(default_factory=dict)
    created_at: datetime


def _build_session_title(initial_message: str) -> str:
    collapsed = " ".join(initial_message.split())
    return collapsed[:80] if collapsed else "New Order Chat"


def _build_assistant_meta(result: GenieTurnResult) -> dict[str, Any]:
    meta: dict[str, Any] = {
        "token_usage": result.token_usage,
        "latency_ms": result.latency_ms,
        "pending_confirmation_id": result.pending_confirmation_id,
        "pending_high_value": bool(result.pending_high_value),
        "high_value_prompted": bool(result.high_value_prompted),
    }
    if result.cart is not None:
        meta["cart"] = result.cart
    if result.preview is not None:
        meta["preview"] = result.preview
    if result.order is not None:
        meta["order"] = result.order
    if result.history_cards:
        meta["history_cards"] = result.history_cards
    return meta


def _format_sse(event: str, data: dict[str, Any]) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False, default=str)}\n\n"


async def _get_or_create_session(
    db: AsyncSession,
    user: AuthUser,
    session_id: Optional[str],
    initial_message: str,
) -> GenieChatSession:
    """Load an existing session strictly owned by `user`, or create a fresh UUID session."""
    cleaned_sid = session_id.strip() if isinstance(session_id, str) else ""
    if cleaned_sid:
        session = (
            await db.execute(
                select(GenieChatSession).where(
                    GenieChatSession.id == cleaned_sid,
                    GenieChatSession.user_id == user.user_id,
                )
            )
        ).scalar_one_or_none()
        if session is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Session '{cleaned_sid}' not found.",
            )
        return session

    now = utcnow()
    session = GenieChatSession(
        id=str(uuid.uuid4()),
        user_id=user.user_id,
        title=_build_session_title(initial_message),
        created_at=now,
        updated_at=now,
    )
    db.add(session)
    await db.flush()
    return session


async def _load_recent_history(
    db: AsyncSession,
    session_or_id: Any,
    limit: int = 40,
) -> list[dict[str, str]]:
    """Load and deterministically compact user/assistant history for bounded token usage."""
    session_id = session_or_id.id if hasattr(session_or_id, "id") else str(session_or_id)
    rows = list(
        (
            await db.execute(
                select(GenieChatMessage)
                .where(
                    GenieChatMessage.session_id == session_id,
                    GenieChatMessage.role.in_(("user", "assistant")),
                )
                .order_by(GenieChatMessage.id.asc())
            )
        )
        .scalars()
        .all()
    )
    if len(rows) > limit:
        rows = rows[-limit:]

    existing_summary = getattr(session_or_id, "context_summary", "") or ""
    upto_id = int(getattr(session_or_id, "summary_upto_message_id", 0) or 0)
    recent_history, updated_summary, new_upto = compact_chat_history(
        rows,
        existing_summary=existing_summary,
        summary_upto_id=upto_id,
        keep_recent=8,
    )
    if hasattr(session_or_id, "context_summary") and (
        updated_summary != existing_summary or new_upto != upto_id
    ):
        session_or_id.context_summary = updated_summary
        session_or_id.summary_upto_message_id = new_upto

    if updated_summary:
        return [
            {"role": "assistant", "content": f"[Earlier summary] {updated_summary}"},
            *recent_history,
        ]
    return recent_history


async def _persist_turn_outcome(
    db: AsyncSession,
    session_id: str,
    user_id: str,
    result: GenieTurnResult,
) -> None:
    """Update confirmation-gate state on the session and persist the assistant message."""
    session = (
        await db.execute(
            select(GenieChatSession).where(
                GenieChatSession.id == session_id,
                GenieChatSession.user_id == user_id,
            )
        )
    ).scalar_one_or_none()
    if session is None:
        return

    now = utcnow()
    session.pending_confirmation_id = result.pending_confirmation_id
    session.pending_total_amount = result.pending_total_amount
    session.pending_high_value = bool(result.pending_high_value)
    session.high_value_prompted = bool(result.high_value_prompted)
    session.updated_at = now

    assistant_msg = GenieChatMessage(
        session_id=session_id,
        role="assistant",
        content=result.reply,
        tool_calls=list(result.tool_calls or []),
        meta=_build_assistant_meta(result),
        created_at=now,
    )
    db.add(assistant_msg)
    await db.commit()


@router.post("/chat", response_model=GenieChatResponse)
async def genie_chat(
    req: GenieChatRequest,
    user: AuthUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_genie_db),
) -> GenieChatResponse:
    """Run a single conversational Genie turn and return the complete structured JSON response."""
    session = await _get_or_create_session(db, user, req.session_id, req.message)
    history = await _load_recent_history(db, session)

    now = utcnow()
    session.updated_at = now
    db.add(
        GenieChatMessage(
            session_id=session.id,
            role="user",
            content=req.message,
            tool_calls=[],
            meta={},
            created_at=now,
        )
    )
    await db.commit()

    session_id = session.id
    pending_confirmation_id = session.pending_confirmation_id
    pending_total_amount = session.pending_total_amount
    pending_high_value = bool(session.pending_high_value)
    high_value_prompted = bool(session.high_value_prompted)

    result = await run_genie_turn(
        user=user,
        session_id=session_id,
        message=req.message,
        history=history,
        pending_confirmation_id=pending_confirmation_id,
        pending_total_amount=pending_total_amount,
        pending_high_value=pending_high_value,
        high_value_prompted=high_value_prompted,
    )

    await _persist_turn_outcome(db, session_id, user.user_id, result)

    return GenieChatResponse(
        session_id=session_id,
        reply=result.reply,
        spoken_reply=format_spoken_reply(result.reply),
        tool_calls=result.tool_calls,
        cart=result.cart,
        preview=result.preview,
        order=result.order,
        history_cards=result.history_cards,
        pending_confirmation_id=result.pending_confirmation_id,
        pending_high_value=bool(result.pending_high_value),
        high_value_prompted=bool(result.high_value_prompted),
        token_usage=result.token_usage,
        latency_ms=result.latency_ms,
    )


@router.post("/stream")
async def genie_stream(
    req: GenieChatRequest,
    user: AuthUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_genie_db),
) -> StreamingResponse:
    """Stream live Genie tool calls, cart/order updates, and tokens over SSE."""
    session = await _get_or_create_session(db, user, req.session_id, req.message)
    history = await _load_recent_history(db, session)

    now = utcnow()
    session.updated_at = now
    db.add(
        GenieChatMessage(
            session_id=session.id,
            role="user",
            content=req.message,
            tool_calls=[],
            meta={},
            created_at=now,
        )
    )
    await db.commit()

    session_id = session.id
    session_title = session.title
    pending_confirmation_id = session.pending_confirmation_id
    pending_total_amount = session.pending_total_amount
    pending_high_value = bool(session.pending_high_value)
    high_value_prompted = bool(session.high_value_prompted)

    async def event_stream() -> AsyncGenerator[str, None]:
        queue: asyncio.Queue[Optional[tuple[str, dict[str, Any]]]] = asyncio.Queue()
        emitted_token = False

        async def on_event(event_name: str, payload: dict[str, Any]) -> None:
            nonlocal emitted_token
            if event_name == "token":
                emitted_token = True
            await queue.put((event_name, payload))

        yield _format_sse(
            "session",
            {
                "session_id": session_id,
                "title": session_title,
            },
        )

        async def _execute_turn() -> None:
            try:
                result = await run_genie_turn(
                    user=user,
                    session_id=session_id,
                    message=req.message,
                    history=history,
                    pending_confirmation_id=pending_confirmation_id,
                    pending_total_amount=pending_total_amount,
                    pending_high_value=pending_high_value,
                    high_value_prompted=high_value_prompted,
                    on_event=on_event,
                )

                if not emitted_token and result.reply:
                    await queue.put(("token", {"delta": result.reply}))

                async with AsyncSessionLocal() as stream_db:
                    await _persist_turn_outcome(stream_db, session_id, user.user_id, result)

                await queue.put(
                    (
                        "done",
                        {
                            "session_id": session_id,
                            "reply": result.reply,
                            "spoken_reply": format_spoken_reply(result.reply),
                            "tool_calls": result.tool_calls,
                            "cart": result.cart,
                            "preview": result.preview,
                            "order": result.order,
                            "history_cards": result.history_cards,
                            "pending_confirmation_id": result.pending_confirmation_id,
                            "pending_high_value": bool(result.pending_high_value),
                            "high_value_prompted": bool(result.high_value_prompted),
                            "token_usage": result.token_usage,
                            "latency_ms": result.latency_ms,
                        },
                    )
                )
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.exception("Genie SSE turn failed for session %s", session_id)
                await queue.put(("error", {"message": str(exc) or "Genie turn failed."}))
            finally:
                await queue.put(None)

        worker = asyncio.create_task(_execute_turn(), name=f"genie-sse-{session_id}")
        try:
            while True:
                item = await queue.get()
                if item is None:
                    break
                event_name, payload = item
                yield _format_sse(event_name, payload)
        finally:
            if not worker.done():
                worker.cancel()
            await asyncio.gather(worker, return_exceptions=True)

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.get("/sessions", response_model=list[GenieSessionSummary])
async def list_sessions(
    user: AuthUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_genie_db),
) -> list[GenieSessionSummary]:
    """List the authenticated user's Genie chat sessions sorted newest first."""
    sessions = list(
        (
            await db.execute(
                select(GenieChatSession)
                .where(GenieChatSession.user_id == user.user_id)
                .order_by(GenieChatSession.updated_at.desc(), GenieChatSession.created_at.desc())
            )
        )
        .scalars()
        .all()
    )
    return [
        GenieSessionSummary(
            id=s.id,
            title=s.title,
            pending_confirmation_id=s.pending_confirmation_id,
            pending_high_value=bool(s.pending_high_value),
            created_at=s.created_at,
            updated_at=s.updated_at,
        )
        for s in sessions
    ]


@router.get("/sessions/{session_id}/messages", response_model=list[GenieMessageItem])
async def get_session_messages(
    session_id: str,
    user: AuthUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_genie_db),
) -> list[GenieMessageItem]:
    """Return all messages (including persisted order_event cards) for an owned session."""
    session = (
        await db.execute(
            select(GenieChatSession).where(
                GenieChatSession.id == session_id,
                GenieChatSession.user_id == user.user_id,
            )
        )
    ).scalar_one_or_none()
    if session is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Session '{session_id}' not found.",
        )

    messages = list(
        (
            await db.execute(
                select(GenieChatMessage)
                .where(GenieChatMessage.session_id == session.id)
                .order_by(GenieChatMessage.id.asc())
            )
        )
        .scalars()
        .all()
    )
    return [
        GenieMessageItem(
            id=m.id,
            role=m.role,
            content=m.content,
            tool_calls=list(m.tool_calls or []),
            meta=dict(m.meta or {}),
            created_at=m.created_at,
        )
        for m in messages
    ]


@router.delete("/sessions/{session_id}")
async def delete_session(
    session_id: str,
    user: AuthUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_genie_db),
) -> dict[str, Any]:
    """Delete a persisted Genie chat session strictly owned by the authenticated user."""
    session = (
        await db.execute(
            select(GenieChatSession).where(
                GenieChatSession.id == session_id,
                GenieChatSession.user_id == user.user_id,
            )
        )
    ).scalar_one_or_none()
    if session is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Session '{session_id}' not found.",
        )
    await db.delete(session)
    await db.commit()
    return {"ok": True, "deleted_session_id": session_id}


@router.post("/voice-transcribe", response_model=VoiceTranscribeResponse)
async def voice_transcribe(
    audio: UploadFile = File(...),
    locale: str = Form(default="en-IN"),
    _user: AuthUser = Depends(get_current_user),
) -> VoiceTranscribeResponse:
    """Transcribe short voice audio (<=5 MB) via Gemini 2.5 Flash native audio multimodal."""
    norm_locale: Literal["en-IN", "hi-IN"] = "hi-IN" if locale.strip() == "hi-IN" else "en-IN"
    raw_content_type = (audio.content_type or "audio/webm").split(";", 1)[0].strip().lower()
    mime_type = raw_content_type if raw_content_type in _SUPPORTED_AUDIO_MIMES else "audio/webm"

    audio_bytes = await audio.read(MAX_VOICE_AUDIO_BYTES + 1)
    if not audio_bytes:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Uploaded audio file is empty.",
        )
    if len(audio_bytes) > MAX_VOICE_AUDIO_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail="Audio file exceeds the 5 MB limit.",
        )

    api_key = (os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY") or "").strip()
    if not api_key:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Voice transcription service is not configured (missing Gemini API key).",
        )

    lang_hint = (
        "Hindi or Hinglish (written in natural Roman or Devanagari script)"
        if norm_locale == "hi-IN"
        else "Indian English or Hinglish"
    )
    prompt = (
        f"Transcribe this food-ordering voice command spoken in {lang_hint}. "
        "Return ONLY the clean verbatim transcript with no extra commentary or quotes."
    )

    try:
        from google import genai
        from google.genai import types

        client = genai.Client(api_key=api_key)
        response = await asyncio.to_thread(
            client.models.generate_content,
            model="gemini-2.5-flash",
            contents=[
                types.Part.from_bytes(data=audio_bytes, mime_type=mime_type),
                prompt,
            ],
        )
        transcript = (getattr(response, "text", None) or "").strip()
    except Exception as exc:
        logger.exception("Gemini voice transcription failed")
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Voice transcription failed.",
        ) from exc

    return VoiceTranscribeResponse(
        transcript=transcript,
        locale=norm_locale,
        provider="gemini-2.5-flash",
    )
