from contextlib import asynccontextmanager

import uvicorn
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastmcp import FastMCP

from database import init_gateway_db
from openapi_loader import load_openapi_tools
from rag_router import index_all_knowledge, register_rag_tools
from routers import admin

# 1. Create the FastMCP server & its Streamable HTTP ASGI sub-app
mcp = FastMCP(
    name="Multi-Tenant Commerce MCP Gateway",
    instructions=(
        "Dynamically exposes tenant-isolated Commerce API tools and Hybrid RAG tools over Streamable HTTP. "
        "All tool calls are authenticated by Vendor MCP API key and strictly scoped to that vendor."
    ),
)
mcp_http_app = mcp.http_app(path="/mcp", transport="http", stateless_http=True)


@asynccontextmanager
async def lifespan(app: FastAPI):
    await init_gateway_db()
    await load_openapi_tools(mcp)
    register_rag_tools(mcp)
    await index_all_knowledge()
    async with mcp_http_app.lifespan(app):
        yield


# 2. Main FastAPI app combining Admin REST routes + Streamable HTTP /mcp
app = FastAPI(
    title="Multi-Tenant MCP Gateway",
    description="Dynamic OpenAPI-to-MCP Gateway with Streamable HTTP, Tenant RBAC, and Audit Logging.",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(admin.router)


@app.get("/health", include_in_schema=False)
async def health_check():
    return {"status": "ok", "service": "mcp_gateway"}


# Mount Streamable HTTP MCP endpoint at /mcp
app.mount("/", mcp_http_app)


if __name__ == "__main__":
    uvicorn.run("main:app", host="0.0.0.0", port=8011, reload=True)
