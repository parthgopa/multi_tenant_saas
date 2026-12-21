"""Restaurant Partner AI Operations Co-Pilot chat, persistent DB sessions & HITL proxies."""

from __future__ import annotations

import logging
import uuid
from datetime import datetime
from typing import Any, Literal, Optional

import httpx
from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from auth import AuthUser, get_current_user, get_twiggy_api_url
from database import PartnerChatMessage, PartnerChatSession, get_genie_db, utcnow
from memory import compact_chat_history
from partner_graph import run_partner_turn

logger = logging.getLogger("twiggy.genie.partner_copilot")

router = APIRouter(prefix="/api/partner/copilot", tags=["Partner AI Co-Pilot"])


async def require_partner_user(user: AuthUser = Depends(get_current_user)) -> AuthUser:
    """Enforce restaurant partner role + bound partner_restaurant_id (403 for customers/eval)."""
    if user.role != "partner" or not user.partner_restaurant_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Restaurant partner account required to access Partner AI Co-Pilot.",
        )
    return user


class PartnerChatRequest(BaseModel):
    model_config = ConfigDict(extra="ignore")

    message: str = Field(min_length=1, max_length=2000)
    session_id: Optional[str] = None
    history: list[dict[str, str]] = Field(default_factory=list)

    @field_validator("message")
    @classmethod
    def _validate_non_blank(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Message cannot be empty or whitespace only.")
        return cleaned


class PartnerChatResponse(BaseModel):
    session_id: str
    title: str
    reply: str
    tool_calls: list[dict[str, Any]] = Field(default_factory=list)
    drafted_pos: list[dict[str, Any]] = Field(default_factory=list)
    pending_actions: list[dict[str, Any]] = Field(default_factory=list)
    state_changed: list[str] = Field(default_factory=list)
    token_usage: dict[str, int] = Field(default_factory=dict)
    latency_ms: float = 0.0


class PartnerSessionSummary(BaseModel):
    id: str
    title: str
    created_at: datetime
    updated_at: datetime


class PartnerMessageItem(BaseModel):
    id: int
    role: str
    content: str
    tool_calls: list[dict[str, Any]] = Field(default_factory=list)
    meta: dict[str, Any] = Field(default_factory=dict)
    created_at: datetime


def _build_title(initial_message: str) -> str:
    collapsed = " ".join(initial_message.split())
    return collapsed[:80] if collapsed else "New Ops Chat"


async def _get_or_create_partner_session(
    db: AsyncSession,
    partner: AuthUser,
    session_id: Optional[str],
    initial_message: str,
) -> PartnerChatSession:
    cleaned_sid = session_id.strip() if isinstance(session_id, str) else ""
    rid = str(partner.partner_restaurant_id)
    if cleaned_sid:
        sess = (
            await db.execute(
                select(PartnerChatSession).where(
                    PartnerChatSession.id == cleaned_sid,
                    PartnerChatSession.restaurant_id == rid,
                )
            )
        ).scalar_one_or_none()
        if sess is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Partner chat session '{cleaned_sid}' not found.",
            )
        return sess

    now = utcnow()
    sess = PartnerChatSession(
        id=str(uuid.uuid4()),
        user_id=partner.user_id,
        restaurant_id=rid,
        title=_build_title(initial_message),
        created_at=now,
        updated_at=now,
    )
    db.add(sess)
    await db.flush()
    return sess


async def _proxy_partner_post(
    *,
    partner: AuthUser,
    path: str,
    label: str,
) -> dict[str, Any]:
    url = f"{get_twiggy_api_url()}{path}"
    headers = {"Authorization": f"Bearer {partner.token}"}

    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            resp = await client.post(url, headers=headers)
    except httpx.TimeoutException as exc:
        raise HTTPException(
            status_code=status.HTTP_504_GATEWAY_TIMEOUT,
            detail=f"Twiggy Commerce API timed out while processing {label}.",
        ) from exc
    except httpx.HTTPError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Unable to reach Twiggy Commerce API.",
        ) from exc

    if resp.status_code >= 400:
        detail: Any = f"{label} failed with HTTP {resp.status_code}."
        try:
            body = resp.json()
            if isinstance(body, dict) and "detail" in body:
                detail = body["detail"]
        except ValueError:
            pass
        raise HTTPException(status_code=resp.status_code, detail=detail)

    try:
        data = resp.json()
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Received non-JSON response from Twiggy Commerce API.",
        ) from exc

    return data if isinstance(data, dict) else {"result": data}


@router.get("/sessions", response_model=list[PartnerSessionSummary])
async def list_partner_sessions(
    partner: AuthUser = Depends(require_partner_user),
    db: AsyncSession = Depends(get_genie_db),
) -> list[PartnerSessionSummary]:
    """List persistent Partner AI Ops Co-Pilot chat sessions strictly scoped to this restaurant."""
    rid = str(partner.partner_restaurant_id)
    sessions = list(
        (
            await db.execute(
                select(PartnerChatSession)
                .where(PartnerChatSession.restaurant_id == rid)
                .order_by(PartnerChatSession.updated_at.desc(), PartnerChatSession.created_at.desc())
            )
        )
        .scalars()
        .all()
    )
    return [
        PartnerSessionSummary(
            id=s.id,
            title=s.title,
            created_at=s.created_at,
            updated_at=s.updated_at,
        )
        for s in sessions
    ]


@router.get("/sessions/{session_id}/messages", response_model=list[PartnerMessageItem])
async def get_partner_session_messages(
    session_id: str,
    partner: AuthUser = Depends(require_partner_user),
    db: AsyncSession = Depends(get_genie_db),
) -> list[PartnerMessageItem]:
    """Return full message history (with drafted POs & pending delete cards) for an owned session."""
    rid = str(partner.partner_restaurant_id)
    sess = (
        await db.execute(
            select(PartnerChatSession).where(
                PartnerChatSession.id == session_id,
                PartnerChatSession.restaurant_id == rid,
            )
        )
    ).scalar_one_or_none()
    if sess is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Partner chat session '{session_id}' not found.",
        )

    msgs = list(
        (
            await db.execute(
                select(PartnerChatMessage)
                .where(PartnerChatMessage.session_id == sess.id)
                .order_by(PartnerChatMessage.id.asc())
            )
        )
        .scalars()
        .all()
    )
    return [
        PartnerMessageItem(
            id=m.id,
            role=m.role,
            content=m.content,
            tool_calls=list(m.tool_calls or []),
            meta=dict(m.meta or {}),
            created_at=m.created_at,
        )
        for m in msgs
    ]


@router.delete("/sessions/{session_id}")
async def delete_partner_session(
    session_id: str,
    partner: AuthUser = Depends(require_partner_user),
    db: AsyncSession = Depends(get_genie_db),
) -> dict[str, Any]:
    rid = str(partner.partner_restaurant_id)
    sess = (
        await db.execute(
            select(PartnerChatSession).where(
                PartnerChatSession.id == session_id,
                PartnerChatSession.restaurant_id == rid,
            )
        )
    ).scalar_one_or_none()
    if sess is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found.")
    await db.delete(sess)
    await db.commit()
    return {"ok": True, "deleted_session_id": session_id}


@router.post("/chat", response_model=PartnerChatResponse)
async def partner_copilot_chat(
    req: PartnerChatRequest,
    partner: AuthUser = Depends(require_partner_user),
    db: AsyncSession = Depends(get_genie_db),
) -> PartnerChatResponse:
    """Run one persistent Partner AI Co-Pilot turn with rolling token-optimized memory."""
    sess = await _get_or_create_partner_session(db, partner, req.session_id, req.message)

    all_rows = list(
        (
            await db.execute(
                select(PartnerChatMessage)
                .where(PartnerChatMessage.session_id == sess.id)
                .order_by(PartnerChatMessage.id.asc())
            )
        )
        .scalars()
        .all()
    )
    recent_history, updated_summary, new_upto_id = compact_chat_history(
        all_rows,
        existing_summary=sess.context_summary or "",
        summary_upto_id=int(sess.summary_upto_message_id or 0),
        keep_recent=8,
    )
    if not recent_history and req.history:
        recent_history = req.history[-8:]

    now = utcnow()
    sess.context_summary = updated_summary
    sess.summary_upto_message_id = new_upto_id
    sess.updated_at = now
    db.add(
        PartnerChatMessage(
            session_id=sess.id,
            role="user",
            content=req.message,
            tool_calls=[],
            meta={},
            created_at=now,
        )
    )
    await db.commit()

    session_id = sess.id
    session_title = sess.title

    result = await run_partner_turn(
        user=partner,
        message=req.message,
        history=recent_history,
        context_summary=updated_summary,
        session_id=session_id,
    )

    done_now = utcnow()
    sess_refresh = (
        await db.execute(select(PartnerChatSession).where(PartnerChatSession.id == session_id))
    ).scalar_one_or_none()
    if sess_refresh is not None:
        sess_refresh.updated_at = done_now
    db.add(
        PartnerChatMessage(
            session_id=session_id,
            role="assistant",
            content=result.reply,
            tool_calls=list(result.tool_calls or []),
            meta={
                "drafted_pos": list(result.drafted_pos or []),
                "pending_actions": list(result.pending_actions or []),
                "state_changed": list(result.state_changed or []),
                "token_usage": dict(result.token_usage or {}),
                "latency_ms": result.latency_ms,
            },
            created_at=done_now,
        )
    )
    await db.commit()

    return PartnerChatResponse(
        session_id=session_id,
        title=session_title,
        reply=result.reply,
        tool_calls=result.tool_calls,
        drafted_pos=result.drafted_pos,
        pending_actions=result.pending_actions,
        state_changed=result.state_changed,
        token_usage=result.token_usage,
        latency_ms=result.latency_ms,
    )


@router.post("/po/{po_id}/approve")
async def partner_copilot_approve_po(
    po_id: str,
    partner: AuthUser = Depends(require_partner_user),
) -> dict[str, Any]:
    return await _proxy_partner_post(
        partner=partner,
        path=f"/api/partner/purchase-orders/{po_id.strip()}/approve",
        label="purchase order approval",
    )


@router.post("/po/{po_id}/reject")
async def partner_copilot_reject_po(
    po_id: str,
    partner: AuthUser = Depends(require_partner_user),
) -> dict[str, Any]:
    return await _proxy_partner_post(
        partner=partner,
        path=f"/api/partner/purchase-orders/{po_id.strip()}/reject",
        label="purchase order rejection",
    )


@router.post("/actions/{action_id}/confirm")
async def partner_copilot_confirm_action(
    action_id: str,
    partner: AuthUser = Depends(require_partner_user),
) -> dict[str, Any]:
    """Partner HITL confirmation proxy (executes staged DELETE_DISH)."""
    return await _proxy_partner_post(
        partner=partner,
        path=f"/api/partner/actions/{action_id.strip()}/confirm",
        label="pending action confirmation",
    )


@router.post("/actions/{action_id}/cancel")
async def partner_copilot_cancel_action(
    action_id: str,
    partner: AuthUser = Depends(require_partner_user),
) -> dict[str, Any]:
    """Partner HITL cancel proxy (discards staged DELETE_DISH)."""
    return await _proxy_partner_post(
        partner=partner,
        path=f"/api/partner/actions/{action_id.strip()}/cancel",
        label="pending action cancellation",
    )
