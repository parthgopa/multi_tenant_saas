"""Shared pytest fixtures for Twiggy Genie v2.1 tests."""

from __future__ import annotations

import os
import sys
from pathlib import Path
from typing import AsyncGenerator

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

# Ensure test mode & twiggy_api import path BEFORE importing app/database
os.environ["TWIGGY_TEST_MODE"] = "1"
os.environ["TWIGGY_DISABLE_BG_SIMULATOR"] = "1"

ROOT = Path(__file__).resolve().parent.parent
TWIGGY_API_DIR = ROOT / "twiggy_api"
if str(TWIGGY_API_DIR) not in sys.path:
    sys.path.insert(0, str(TWIGGY_API_DIR))

from database import AsyncSessionLocal, init_db  # noqa: E402
from main import app  # noqa: E402
from seed_twiggy import ensure_dataset_seeded  # noqa: E402


@pytest_asyncio.fixture(scope="session", autouse=True)
async def bootstrap_database() -> None:
    """Create schema and verify 120 restaurants + 3,000 dishes are seeded once per session."""
    await init_db()
    counts = await ensure_dataset_seeded()
    assert counts["restaurants"] == 120
    assert counts["dishes"] == 3000


@pytest_asyncio.fixture
async def client() -> AsyncGenerator[AsyncClient, None]:
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://testserver") as ac:
        yield ac


@pytest_asyncio.fixture
async def db_session():
    async with AsyncSessionLocal() as session:
        yield session
