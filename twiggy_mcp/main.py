"""Twiggy Dual-Track Remote Streamable HTTP MCP Server (Port 8011).

Mounts two strictly isolated MCP tracks:
  - /mcp          : Customer Food Ordering MCP (strictly the 8 mandatory typed tools, per-user Bearer JWT)
  - /partner/mcp  : Restaurant Partner Ops MCP (partner-role JWT scoped to partner_restaurant_id)
"""

from __future__ import annotations

import logging
import os
from contextlib import AsyncExitStack, asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import func, select
from starlette.types import ASGIApp, Receive, Scope, Send

from customer_mcp import customer_mcp
from database import AsyncSessionLocal, TwiggyEmbedding, init_mcp_db
from partner_mcp import partner_mcp
from rag_router import reindex_twiggy_catalog, router as rag_router

logger = logging.getLogger("twiggy.mcp")

# Stateless Streamable HTTP sub-apps so external MCP clients (Claude Desktop, Cursor,
# MCP Inspector, Judge Harness, Genie) work cleanly behind Nginx/Coolify without sticky sessions.
customer_mcp_app = customer_mcp.http_app(
    path="/",
    transport="streamable-http",
    stateless_http=True,
)
partner_mcp_app = partner_mcp.http_app(
    path="/",
    transport="streamable-http",
    stateless_http=True,
)


class _ExactMountPathMiddleware:
    """Rewrite exact `/mcp` -> `/mcp/` and `/partner/mcp` -> `/partner/mcp/` internally.

    Prevents Starlette's 307 trailing-slash redirect on POST /mcp so all MCP clients
    (including strict Streamable HTTP clients that do not follow 307 on POST) succeed directly.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http":
            path = scope.get("path", "")
            if path in ("/mcp", "/partner/mcp"):
                scope = dict(scope)
                scope["path"] = path + "/"
                if "raw_path" in scope and isinstance(scope["raw_path"], (bytes, bytearray)):
                    scope["raw_path"] = bytes(scope["raw_path"]) + b"/"
        await self.app(scope, receive, send)


@asynccontextmanager
async def lifespan(app_instance: FastAPI):
    await init_mcp_db()
    if os.getenv("TWIGGY_SKIP_STARTUP_RAG_INDEX") != "1":
        try:
            async with AsyncSessionLocal() as db:
                existing = int(
                    (await db.execute(select(func.count()).select_from(TwiggyEmbedding))).scalar_one()
                )
            if existing == 0:
                summary = await reindex_twiggy_catalog(force=False)
                logger.info("Initial RAG catalog index complete: %s", summary)
        except Exception as exc:
            logger.warning("Startup RAG indexing skipped due to error: %s", exc)

    async with AsyncExitStack() as stack:
        await stack.enter_async_context(customer_mcp_app.lifespan(app_instance))
        await stack.enter_async_context(partner_mcp_app.lifespan(app_instance))
        yield


app = FastAPI(
    title="Twiggy Dual-Track MCP Server",
    version="2.2.0",
    description=(
        "Remote Streamable HTTP MCP Server exposing Customer Ordering (/mcp, 8 typed tools) "
        "and isolated Restaurant Partner Ops (/partner/mcp) with M5 prompt-injection sanitization "
        "and pgvector Hybrid RAG."
    ),
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.add_middleware(_ExactMountPathMiddleware)

app.include_router(rag_router)
app.mount("/mcp", customer_mcp_app)
app.mount("/partner/mcp", partner_mcp_app)


@app.get("/health")
async def health() -> dict:
    async with AsyncSessionLocal() as db:
        emb_count = int(
            (await db.execute(select(func.count()).select_from(TwiggyEmbedding))).scalar_one()
        )
    return {
        "status": "ok",
        "service": "twiggy_mcp",
        "version": "2.2.0",
        "tracks": {
            "customer_mcp": "/mcp",
            "partner_mcp": "/partner/mcp",
        },
        "embeddings_indexed": emb_count,
    }
