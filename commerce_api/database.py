import os
from pathlib import Path
from typing import AsyncGenerator

from dotenv import load_dotenv
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase

# Load .env from project root
load_dotenv(Path(__file__).resolve().parent.parent / ".env")

DATABASE_URL = (os.getenv("DATABASE_URL") or "").strip()
if not DATABASE_URL:
    raise RuntimeError("DATABASE_URL is not set in .env")

# SQLAlchemy's async engine requires the postgresql+asyncpg:// driver prefix
if DATABASE_URL.startswith("postgres://"):
    DATABASE_URL = DATABASE_URL.replace("postgres://", "postgresql+asyncpg://", 1)
elif DATABASE_URL.startswith("postgresql://"):
    DATABASE_URL = DATABASE_URL.replace("postgresql://", "postgresql+asyncpg://", 1)

engine = create_async_engine(DATABASE_URL, echo=False, pool_pre_ping=True)

AsyncSessionLocal = async_sessionmaker(
    bind=engine,
    class_=AsyncSession,
    expire_on_commit=False,
)


class Base(DeclarativeBase):
    pass


async def init_db() -> None:
    """Ensure pgvector extension is enabled, create tables, and apply idempotent column migrations."""
    import models  # noqa: F401

    async with engine.begin() as conn:
        await conn.execute(text("CREATE EXTENSION IF NOT EXISTS vector;"))
        await conn.run_sync(Base.metadata.create_all)
        # Idempotent schema migrations for e-commerce product fields
        await conn.execute(
            text("ALTER TABLE products ADD COLUMN IF NOT EXISTS image_url VARCHAR(500);")
        )
        await conn.execute(
            text("ALTER TABLE products ADD COLUMN IF NOT EXISTS mrp NUMERIC(10, 2);")
        )
        await conn.execute(
            text(
                "ALTER TABLE products ADD COLUMN IF NOT EXISTS discount_percent INTEGER NOT NULL DEFAULT 0;"
            )
        )
        await conn.execute(
            text("UPDATE products SET mrp = price WHERE mrp IS NULL;")
        )
        await conn.execute(
            text("ALTER TABLE products ADD COLUMN IF NOT EXISTS public_id VARCHAR(32);")
        )
        await conn.execute(
            text(
                "UPDATE products SET public_id = 'prd_' || substr(md5(random()::text || id::text || clock_timestamp()::text), 1, 10) "
                "WHERE public_id IS NULL OR public_id = '';"
            )
        )
        await conn.execute(
            text(
                "CREATE UNIQUE INDEX IF NOT EXISTS ix_products_public_id ON products (public_id);"
            )
        )
        # Idempotent schema migrations for Smart Inventory & Suppliers
        await conn.execute(
            text(
                "ALTER TABLE products ADD COLUMN IF NOT EXISTS reorder_point INTEGER NOT NULL DEFAULT 10;"
            )
        )
        await conn.execute(
            text("ALTER TABLE products ADD COLUMN IF NOT EXISTS cost_price NUMERIC(10, 2);")
        )
        await conn.execute(
            text(
                "UPDATE products SET cost_price = ROUND(price * 0.60, 2) WHERE cost_price IS NULL;"
            )
        )
        await conn.execute(
            text(
                "ALTER TABLE products ADD COLUMN IF NOT EXISTS preferred_supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL;"
            )
        )


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    async with AsyncSessionLocal() as session:
        yield session
