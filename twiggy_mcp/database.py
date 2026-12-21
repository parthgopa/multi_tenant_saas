"""Async PostgreSQL + pgvector database & MCP tool audit logging for Twiggy MCP Server."""

from __future__ import annotations

import os
from datetime import datetime, timezone
from pathlib import Path
from typing import AsyncGenerator, Optional

from dotenv import load_dotenv
from pgvector.sqlalchemy import Vector
from sqlalchemy import (
    Boolean,
    DateTime,
    Float,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column
from sqlalchemy.pool import NullPool

load_dotenv(Path(__file__).resolve().parent.parent / ".env", override=False)

DATABASE_URL = (os.getenv("DATABASE_URL") or "").strip()
if not DATABASE_URL:
    raise RuntimeError("DATABASE_URL is not set in .env")

if DATABASE_URL.startswith("postgres://"):
    DATABASE_URL = DATABASE_URL.replace("postgres://", "postgresql+asyncpg://", 1)
elif DATABASE_URL.startswith("postgresql://"):
    DATABASE_URL = DATABASE_URL.replace("postgresql://", "postgresql+asyncpg://", 1)

EMBEDDING_DIM = 768

_is_test = bool(os.getenv("PYTEST_CURRENT_TEST") or os.getenv("TWIGGY_TEST_MODE") == "1")
_engine_kwargs: dict = {"echo": False}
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


class McpBase(DeclarativeBase):
    pass


class TwiggyEmbedding(McpBase):
    """pgvector semantic index over sanitized Twiggy restaurants and dishes."""

    __tablename__ = "twiggy_embeddings"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    entity_type: Mapped[str] = mapped_column(String(24), nullable=False, index=True)
    entity_id: Mapped[str] = mapped_column(String(16), nullable=False, index=True)
    city: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    cuisine: Mapped[str] = mapped_column(String(64), nullable=False, default="")
    content_text: Mapped[str] = mapped_column(Text, nullable=False)
    content_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    embedding: Mapped[list[float]] = mapped_column(Vector(EMBEDDING_DIM), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utcnow,
        onupdate=utcnow,
    )

    __table_args__ = (
        UniqueConstraint("entity_type", "entity_id", name="uq_twiggy_embeddings_entity"),
        Index("ix_twiggy_embeddings_type_city", "entity_type", "city"),
    )


class McpToolAuditLog(McpBase):
    """Audit & security telemetry for every MCP tool invocation (tracks prompt injections)."""

    __tablename__ = "mcp_tool_audit_logs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[Optional[str]] = mapped_column(String(36), nullable=True, index=True)
    track: Mapped[str] = mapped_column(String(24), nullable=False, default="customer", index=True)
    tool_name: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="ok", index=True)
    error_code: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    injection_detected: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, index=True)
    injection_flags: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    latency_ms: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


async def init_mcp_db() -> None:
    """Ensure pgvector extension, additive MCP tables, and HNSW vector index exist."""
    async with engine.begin() as conn:
        await conn.execute(text("CREATE EXTENSION IF NOT EXISTS vector;"))
        await conn.run_sync(McpBase.metadata.create_all)
        await conn.execute(
            text(
                "CREATE INDEX IF NOT EXISTS ix_twiggy_embeddings_hnsw "
                "ON twiggy_embeddings USING hnsw (embedding vector_cosine_ops);"
            )
        )


async def log_mcp_tool_call(
    *,
    user_id: Optional[str],
    track: str,
    tool_name: str,
    status: str,
    latency_ms: float,
    error_code: Optional[str] = None,
    injection_detected: bool = False,
    injection_flags: Optional[list[str]] = None,
) -> None:
    """Persist an MCP tool audit entry (non-fatal if DB hiccups)."""
    try:
        async with AsyncSessionLocal() as db:
            db.add(
                McpToolAuditLog(
                    user_id=user_id,
                    track=track,
                    tool_name=tool_name,
                    status=status,
                    error_code=error_code,
                    injection_detected=injection_detected,
                    injection_flags=",".join(injection_flags) if injection_flags else None,
                    latency_ms=round(latency_ms, 2),
                )
            )
            await db.commit()
    except Exception:
        pass


async def get_mcp_db() -> AsyncGenerator[AsyncSession, None]:
    async with AsyncSessionLocal() as session:
        yield session
