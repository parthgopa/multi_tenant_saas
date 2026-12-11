import secrets
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import desc, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from database import McpApiKey, McpAuditLog, get_db
from openapi_loader import REGISTERED_TOOLS
from rag_router import index_all_knowledge, run_hybrid_search_preview

router = APIRouter(prefix="/admin", tags=["Gateway Admin"])


class PermissionUpdateRequest(BaseModel):
    permission: Literal["read_only", "read_write"]


class EnsureKeyRequest(BaseModel):
    vendor_id: int = Field(..., ge=1)
    vendor_name: str = Field(..., min_length=1, max_length=120)


@router.get("/tools", summary="List all dynamically discovered OpenAPI MCP tools")
async def list_registered_tools():
    return {
        "count": len(REGISTERED_TOOLS),
        "tools": REGISTERED_TOOLS,
    }


@router.get("/keys", summary="List vendor MCP API keys and RBAC permissions")
async def list_vendor_keys(db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(McpApiKey).order_by(McpApiKey.vendor_id.asc()))
    keys = result.scalars().all()
    return [
        {
            "vendor_id": k.vendor_id,
            "vendor_name": k.vendor_name,
            "api_key": k.api_key,
            "permission": k.permission,
            "is_active": k.is_active,
        }
        for k in keys
    ]


@router.post("/keys/ensure", summary="Get or auto-provision an MCP API key for a vendor tenant")
async def ensure_vendor_key(
    payload: EnsureKeyRequest,
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(select(McpApiKey).where(McpApiKey.vendor_id == payload.vendor_id))
    key_record = result.scalar_one_or_none()
    if key_record is None:
        key_record = McpApiKey(
            vendor_id=payload.vendor_id,
            vendor_name=payload.vendor_name,
            api_key=f"mcp_live_v{payload.vendor_id}_{secrets.token_hex(8)}",
            permission="read_write",
            is_active=True,
        )
        db.add(key_record)
        await db.commit()
        await db.refresh(key_record)

    return {
        "vendor_id": key_record.vendor_id,
        "vendor_name": key_record.vendor_name,
        "api_key": key_record.api_key,
        "permission": key_record.permission,
        "is_active": key_record.is_active,
    }


@router.patch(
    "/keys/{vendor_id}/permission",
    summary="Update a vendor's MCP permission (read_only vs read_write)",
)
async def update_vendor_permission(
    vendor_id: int,
    payload: PermissionUpdateRequest,
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(select(McpApiKey).where(McpApiKey.vendor_id == vendor_id))
    key_record = result.scalar_one_or_none()
    if key_record is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"No MCP API key found for vendor_id={vendor_id}.",
        )

    key_record.permission = payload.permission
    await db.commit()
    await db.refresh(key_record)
    return {
        "vendor_id": key_record.vendor_id,
        "vendor_name": key_record.vendor_name,
        "permission": key_record.permission,
    }


@router.get("/audit-logs", summary="View persisted MCP tool audit logs")
async def list_audit_logs(
    vendor_id: Optional[int] = Query(default=None),
    limit: int = Query(default=50, ge=1, le=200),
    db: AsyncSession = Depends(get_db),
):
    stmt = select(McpAuditLog).order_by(desc(McpAuditLog.id)).limit(limit)
    if vendor_id is not None:
        stmt = stmt.where(McpAuditLog.vendor_id == vendor_id)
    result = await db.execute(stmt)
    logs = result.scalars().all()
    return [
        {
            "id": log.id,
            "vendor_id": log.vendor_id,
            "tool_name": log.tool_name,
            "access_level": log.access_level,
            "arguments": log.arguments,
            "status": log.status,
            "latency_ms": log.latency_ms,
            "error_message": log.error_message,
            "created_at": log.created_at.isoformat() if log.created_at else None,
        }
        for log in logs
    ]


@router.get("/rag/stats", summary="Inspect pgvector indexed document counts by type and vendor")
async def rag_index_stats(db: AsyncSession = Depends(get_db)):
    rows = (
        await db.execute(
            text(
                "SELECT vendor_id, doc_type, COUNT(*) AS doc_count "
                "FROM embeddings GROUP BY vendor_id, doc_type ORDER BY doc_type, vendor_id"
            )
        )
    ).mappings().all()
    return [dict(r) for r in rows]


class RagTestRequest(BaseModel):
    query: str = Field(..., min_length=1)
    vendor_id: Optional[int] = Field(default=4)
    mode: Literal["knowledge", "tools"] = Field(default="knowledge")
    top_k: int = Field(default=4, ge=1, le=10)


@router.post("/rag/reindex", summary="Re-index vendor policies, products, and OpenAPI schemas into pgvector")
async def trigger_rag_reindex():
    return await index_all_knowledge()


@router.post("/rag/test", summary="Run live Hybrid Search (pgvector + tsvector RRF) preview for AI showcase")
async def test_hybrid_rag(payload: RagTestRequest):
    results = await run_hybrid_search_preview(
        query=payload.query,
        vendor_id=payload.vendor_id,
        mode=payload.mode,
        top_k=payload.top_k,
    )
    return {
        "query": payload.query,
        "vendor_id": payload.vendor_id if payload.mode == "knowledge" else None,
        "mode": payload.mode,
        "embedding_model": "gemini-embedding-001 (768 dims)",
        "fusion": "Reciprocal Rank Fusion (pgvector HNSW cosine + PostgreSQL tsvector GIN)",
        "results": results,
    }
