"""Async SQLAlchemy 2.0 PostgreSQL engine & session management for Twiggy API."""

from __future__ import annotations

import os
from pathlib import Path
from typing import AsyncGenerator

from dotenv import load_dotenv
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase
from sqlalchemy.pool import NullPool

# Load project root .env without overwriting explicitly provided environment variables
load_dotenv(Path(__file__).resolve().parent.parent / ".env", override=False)

DATABASE_URL = (os.getenv("DATABASE_URL") or "").strip()
if not DATABASE_URL:
    raise RuntimeError("DATABASE_URL is not set in .env")

if DATABASE_URL.startswith("postgres://"):
    DATABASE_URL = DATABASE_URL.replace("postgres://", "postgresql+asyncpg://", 1)
elif DATABASE_URL.startswith("postgresql://"):
    DATABASE_URL = DATABASE_URL.replace("postgresql://", "postgresql+asyncpg://", 1)

# Use NullPool under pytest so asyncpg connections never bleed across per-test event loops
_is_test = bool(os.getenv("PYTEST_CURRENT_TEST") or os.getenv("TWIGGY_TEST_MODE") == "1")
_engine_kwargs: dict = {"echo": False}
if _is_test:
    _engine_kwargs["poolclass"] = NullPool
else:
    _engine_kwargs["pool_pre_ping"] = True
    _engine_kwargs["pool_size"] = 10
    _engine_kwargs["max_overflow"] = 20

engine = create_async_engine(DATABASE_URL, **_engine_kwargs)

AsyncSessionLocal = async_sessionmaker(
    bind=engine,
    class_=AsyncSession,
    expire_on_commit=False,
)


class Base(DeclarativeBase):
    pass


async def init_db() -> None:
    """Ensure pgvector extension is enabled and all Twiggy tables/indexes exist."""
    import models  # noqa: F401

    async with engine.begin() as conn:
        await conn.execute(text("CREATE EXTENSION IF NOT EXISTS vector;"))
        await conn.run_sync(Base.metadata.create_all)
        # Non-destructive additive column migrations for DB-stored WebP media URLs
        await conn.execute(text("ALTER TABLE restaurants ADD COLUMN IF NOT EXISTS image_url VARCHAR(255);"))
        await conn.execute(text("ALTER TABLE restaurants ADD COLUMN IF NOT EXISTS slug VARCHAR(180);"))
        await conn.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS ix_restaurants_slug ON restaurants (slug);"))
        await conn.execute(text("ALTER TABLE dishes ADD COLUMN IF NOT EXISTS image_url VARCHAR(255);"))
        # Non-destructive additive columns for Group Order member checkout permission & request-to-order
        await conn.execute(text("ALTER TABLE group_orders ADD COLUMN IF NOT EXISTS allow_member_checkout BOOLEAN NOT NULL DEFAULT TRUE;"))
        await conn.execute(text("ALTER TABLE group_orders ADD COLUMN IF NOT EXISTS order_request_by_user_id VARCHAR(36);"))
        await conn.execute(text("ALTER TABLE group_orders ADD COLUMN IF NOT EXISTS order_request_by_name VARCHAR(160);"))
        await conn.execute(text("ALTER TABLE group_orders ADD COLUMN IF NOT EXISTS order_request_at TIMESTAMPTZ;"))
        # Non-destructive one-review-per-order enforcement on dish_reviews
        await conn.execute(text("ALTER TABLE dish_reviews ADD COLUMN IF NOT EXISTS order_id VARCHAR(24);"))
        await conn.execute(
            text(
                "CREATE UNIQUE INDEX IF NOT EXISTS uq_dish_reviews_user_order "
                "ON dish_reviews (user_id, order_id) WHERE user_id IS NOT NULL AND order_id IS NOT NULL;"
            )
        )
        # Non-destructive Auto vs Manual order status mode on restaurants
        await conn.execute(
            text("ALTER TABLE restaurants ADD COLUMN IF NOT EXISTS auto_order_status BOOLEAN NOT NULL DEFAULT TRUE;")
        )
        # Non-destructive PostgreSQL NOTIFY trigger on notifications for cross-process WebSocket fan-out
        await conn.execute(
            text(
                """
                CREATE OR REPLACE FUNCTION notify_twiggy_ws_event() RETURNS trigger AS $$
                DECLARE
                    payload_json TEXT;
                BEGIN
                    payload_json := json_build_object(
                        'id', NEW.id,
                        'channel', NEW.channel,
                        'order_id', NEW.order_id,
                        'title', NEW.title,
                        'message', NEW.message,
                        'event_type', NEW.event_type,
                        'payload', NEW.payload,
                        'created_at', to_char(NEW.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
                    )::text;
                    IF octet_length(payload_json) <= 7500 THEN
                        PERFORM pg_notify('twiggy_ws_events', payload_json);
                    ELSE
                        PERFORM pg_notify(
                            'twiggy_ws_events',
                            json_build_object(
                                'id', NEW.id,
                                'channel', NEW.channel,
                                'order_id', NEW.order_id,
                                'event_type', NEW.event_type
                            )::text
                        );
                    END IF;
                    RETURN NEW;
                END;
                $$ LANGUAGE plpgsql;
                """
            )
        )
        await conn.execute(text("DROP TRIGGER IF EXISTS trg_notifications_ws_notify ON notifications;"))
        await conn.execute(
            text(
                "CREATE TRIGGER trg_notifications_ws_notify "
                "AFTER INSERT ON notifications "
                "FOR EACH ROW EXECUTE FUNCTION notify_twiggy_ws_event();"
            )
        )


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    async with AsyncSessionLocal() as session:
        yield session
