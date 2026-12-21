"""Async PostgreSQL persistence for Genie chat sessions, confirmation state, and messages."""

from __future__ import annotations

import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, AsyncGenerator, Optional

from dotenv import load_dotenv
from sqlalchemy import (
    Boolean,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship
from sqlalchemy.pool import NullPool

load_dotenv(Path(__file__).resolve().parent.parent / ".env", override=False)

DATABASE_URL = (os.getenv("DATABASE_URL") or "").strip()
if not DATABASE_URL:
    raise RuntimeError("DATABASE_URL is not set in .env")

if DATABASE_URL.startswith("postgres://"):
    DATABASE_URL = DATABASE_URL.replace("postgres://", "postgresql+asyncpg://", 1)
elif DATABASE_URL.startswith("postgresql://"):
    DATABASE_URL = DATABASE_URL.replace("postgresql://", "postgresql+asyncpg://", 1)

_is_test = bool(os.getenv("PYTEST_CURRENT_TEST") or os.getenv("TWIGGY_TEST_MODE") == "1")
_engine_kwargs: dict[str, Any] = {"echo": False}
if _is_test:
    _engine_kwargs["poolclass"] = NullPool
else:
    _engine_kwargs["pool_pre_ping"] = True
    _engine_kwargs["pool_size"] = 8
    _engine_kwargs["max_overflow"] = 12

engine = create_async_engine(DATABASE_URL, **_engine_kwargs)

AsyncSessionLocal = async_sessionmaker(
    bind=engine,
    class_=AsyncSession,
    expire_on_commit=False,
)


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class GenieBase(DeclarativeBase):
    pass


class GenieChatSession(GenieBase):
    """Per-user Genie conversation thread + code-enforced confirmation gate state."""

    __tablename__ = "genie_chat_sessions"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    title: Mapped[str] = mapped_column(String(200), nullable=False, default="New Order Chat")

    # Authoritative confirmation-gate state persisted in PostgreSQL across turns
    pending_confirmation_id: Mapped[Optional[str]] = mapped_column(String(40), nullable=True)
    pending_total_amount: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    pending_high_value: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    high_value_prompted: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # Token-optimized rolling context summary for long conversations
    context_summary: Mapped[str] = mapped_column(Text, nullable=False, default="")
    summary_upto_message_id: Mapped[int] = mapped_column(Integer, nullable=False, default=0)

    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utcnow,
        onupdate=utcnow,
    )

    messages: Mapped[list["GenieChatMessage"]] = relationship(
        back_populates="session",
        cascade="all, delete-orphan",
        order_by="GenieChatMessage.id.asc()",
    )

    __table_args__ = (
        Index("ix_genie_sessions_user_updated", "user_id", "updated_at"),
    )


class GenieChatMessage(GenieBase):
    """Persisted turn message or injected live WebSocket order-tracking card."""

    __tablename__ = "genie_chat_messages"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    session_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("genie_chat_sessions.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    role: Mapped[str] = mapped_column(String(24), nullable=False)  # user | assistant | order_event
    content: Mapped[str] = mapped_column(Text, nullable=False)
    tool_calls: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, nullable=False, default=list)
    meta: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)

    session: Mapped["GenieChatSession"] = relationship(back_populates="messages")


class PartnerChatSession(GenieBase):
    """Per-partner persistent AI Ops Co-Pilot conversation thread (strictly restaurant-scoped)."""

    __tablename__ = "partner_chat_sessions"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    restaurant_id: Mapped[str] = mapped_column(String(16), nullable=False, index=True)
    title: Mapped[str] = mapped_column(String(200), nullable=False, default="New Ops Chat")
    context_summary: Mapped[str] = mapped_column(Text, nullable=False, default="")
    summary_upto_message_id: Mapped[int] = mapped_column(Integer, nullable=False, default=0)

    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utcnow,
        onupdate=utcnow,
    )

    messages: Mapped[list["PartnerChatMessage"]] = relationship(
        back_populates="session",
        cascade="all, delete-orphan",
        order_by="PartnerChatMessage.id.asc()",
    )

    __table_args__ = (
        Index("ix_partner_sessions_rest_updated", "restaurant_id", "updated_at"),
    )


class PartnerChatMessage(GenieBase):
    """Persisted turn message for Partner AI Ops Co-Pilot (with tool traces, POs & pending deletes)."""

    __tablename__ = "partner_chat_messages"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    session_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("partner_chat_sessions.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    role: Mapped[str] = mapped_column(String(24), nullable=False)  # user | assistant
    content: Mapped[str] = mapped_column(Text, nullable=False)
    tool_calls: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, nullable=False, default=list)
    meta: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)

    session: Mapped["PartnerChatSession"] = relationship(back_populates="messages")


async def init_genie_db() -> None:
    """Create additive Genie & Partner session/message tables non-destructively."""
    async with engine.begin() as conn:
        await conn.run_sync(GenieBase.metadata.create_all)
        await conn.execute(text("ALTER TABLE genie_chat_sessions ADD COLUMN IF NOT EXISTS context_summary TEXT NOT NULL DEFAULT '';"))
        await conn.execute(text("ALTER TABLE genie_chat_sessions ADD COLUMN IF NOT EXISTS summary_upto_message_id INTEGER NOT NULL DEFAULT 0;"))


async def get_genie_db() -> AsyncGenerator[AsyncSession, None]:
    async with AsyncSessionLocal() as session:
        yield session
