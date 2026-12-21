"""Genie Agent API (Port 8012) — Phase v2.3 LangGraph Agent, SSE Stream & Live WS Bridge."""

from __future__ import annotations

from contextlib import asynccontextmanager
from typing import Any, Optional

from fastapi import FastAPI, HTTPException, Query, WebSocket
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import select

from auth import decode_bearer_token
from database import AsyncSessionLocal, GenieChatSession, init_genie_db
from observability import flush_langfuse, is_langfuse_enabled
from routers import genie_chat, partner_chat
from ws_bridge import bridge_order_updates_to_chat


@asynccontextmanager
async def lifespan(_app: FastAPI):
    await init_genie_db()
    try:
        yield
    finally:
        flush_langfuse()


app = FastAPI(
    title="Twiggy Genie Agent API",
    version="2.3.0",
    description="LangGraph food-ordering agent with SSE streaming, confirmation gates, and live WS order tracking.",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(genie_chat.router)
app.include_router(partner_chat.router)


@app.get("/health")
async def health() -> dict[str, Any]:
    return {
        "status": "ok",
        "service": "genie_agent",
        "version": "2.3.0",
        "langfuse_enabled": is_langfuse_enabled(),
    }


@app.websocket("/ws/genie/chat/{session_id}")
async def ws_genie_chat(
    ws: WebSocket,
    session_id: str,
    token: Optional[str] = Query(default=None),
) -> None:
    """JWT-authenticated, session-owner-verified live order tracking WebSocket for Genie chat."""
    if not token:
        await ws.close(code=4401)
        return

    try:
        user = decode_bearer_token(token)
    except HTTPException:
        await ws.close(code=4401)
        return

    async with AsyncSessionLocal() as db:
        session = (
            await db.execute(
                select(GenieChatSession).where(
                    GenieChatSession.id == session_id,
                    GenieChatSession.user_id == user.user_id,
                )
            )
        ).scalar_one_or_none()

    if session is None:
        await ws.close(code=4404)
        return

    await ws.accept()
    await bridge_order_updates_to_chat(ws, user=user, session_id=session_id)
