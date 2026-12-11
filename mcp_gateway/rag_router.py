import json
import os
import time
from typing import Any, Optional

from fastmcp import FastMCP
from fastmcp.exceptions import ToolError
from google import genai
from google.genai import types
from sqlalchemy import text

from auth_rbac import McpAuthError, authorize_tool_call, log_audit_event
from database import AsyncSessionLocal, engine
from openapi_loader import REGISTERED_TOOLS

EMBEDDING_MODEL = "gemini-embedding-001"
EMBEDDING_DIMS = 768

_genai_client: Optional[genai.Client] = None


def _get_genai_client() -> genai.Client:
    global _genai_client
    if _genai_client is None:
        api_key = os.getenv("GEMINI_API_KEY")
        if not api_key:
            raise RuntimeError("GEMINI_API_KEY is not set in .env")
        _genai_client = genai.Client(api_key=api_key)
    return _genai_client


def _embed_texts(texts: list[str]) -> list[list[float]]:
    """Generate 768-dim Gemini embeddings using gemini-embedding-001."""
    if not texts:
        return []
    client = _get_genai_client()
    response = client.models.embed_content(
        model=EMBEDDING_MODEL,
        contents=texts,
        config=types.EmbedContentConfig(output_dimensionality=EMBEDDING_DIMS),
    )
    return [list(emb.values) for emb in response.embeddings]


def _vector_literal(vec: list[float]) -> str:
    return "[" + ",".join(f"{x:.8f}" for x in vec) + "]"


async def init_rag_schema() -> None:
    """Create the pgvector embeddings table + tsvector GIN index + HNSW cosine index."""
    async with engine.begin() as conn:
        await conn.execute(text("CREATE EXTENSION IF NOT EXISTS vector;"))
        await conn.execute(
            text(
                f"""
                CREATE TABLE IF NOT EXISTS embeddings (
                    id SERIAL PRIMARY KEY,
                    vendor_id INTEGER NULL,
                    doc_type VARCHAR(32) NOT NULL,
                    source_key VARCHAR(160) NOT NULL UNIQUE,
                    title VARCHAR(255) NOT NULL,
                    content TEXT NOT NULL,
                    metadata_json JSONB NULL,
                    embedding vector({EMBEDDING_DIMS}) NOT NULL,
                    tsv tsvector GENERATED ALWAYS AS (
                        to_tsvector('english', coalesce(title, '') || ' ' || coalesce(content, ''))
                    ) STORED,
                    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                );
                """
            )
        )
        await conn.execute(
            text("CREATE INDEX IF NOT EXISTS idx_embeddings_tsv ON embeddings USING GIN (tsv);")
        )
        await conn.execute(
            text(
                "CREATE INDEX IF NOT EXISTS idx_embeddings_vendor_type "
                "ON embeddings (vendor_id, doc_type);"
            )
        )
        await conn.execute(
            text(
                "CREATE INDEX IF NOT EXISTS idx_embeddings_hnsw "
                "ON embeddings USING hnsw (embedding vector_cosine_ops);"
            )
        )


async def index_all_knowledge() -> dict[str, int]:
    """Index vendor policies, product descriptions, and OpenAPI tool schemas into pgvector.

    Idempotent: skips documents whose content has not changed since the last index run.
    """
    await init_rag_schema()
    docs: list[dict[str, Any]] = []

    async with AsyncSessionLocal() as db:
        # 1. Load vendor policies
        pol_rows = (
            await db.execute(
                text("SELECT id, vendor_id, policy_type, title, content FROM policies ORDER BY id")
            )
        ).mappings().all()
        for row in pol_rows:
            docs.append(
                {
                    "vendor_id": row["vendor_id"],
                    "doc_type": "policy",
                    "source_key": f"policy:{row['vendor_id']}:{row['id']}",
                    "title": row["title"],
                    "content": f"Policy Type: {row['policy_type']}. {row['content']}",
                    "metadata": {
                        "policy_id": row["id"],
                        "policy_type": row["policy_type"],
                    },
                }
            )

        # 2. Load vendor products (including exact SKU, MRP, discount, and INR display price)
        prod_rows = (
            await db.execute(
                text(
                    "SELECT id, vendor_id, sku, name, description, category, mrp, discount_percent, price, stock_quantity "
                    "FROM products ORDER BY id"
                )
            )
        ).mappings().all()
        for row in prod_rows:
            mrp_val = row["mrp"] if row["mrp"] is not None else row["price"]
            disc_val = row["discount_percent"] or 0
            docs.append(
                {
                    "vendor_id": row["vendor_id"],
                    "doc_type": "product",
                    "source_key": f"product:{row['vendor_id']}:{row['sku']}",
                    "title": f"{row['name']} (SKU: {row['sku']})",
                    "content": (
                        f"SKU: {row['sku']}. Product: {row['name']}. Category: {row['category']}. "
                        f"Display Price: ₹{row['price']}. MRP: ₹{mrp_val} ({disc_val}% off). "
                        f"Stock: {row['stock_quantity']}. Specs: {row['description']}"
                    ),
                    "metadata": {
                        "product_id": row["id"],
                        "sku": row["sku"],
                        "category": row["category"],
                        "mrp": str(mrp_val),
                        "discount_percent": disc_val,
                        "price": str(row["price"]),
                        "stock_quantity": row["stock_quantity"],
                    },
                }
            )

        # 2b. Load per-product review & sentiment digests (1 high-signal vector per product)
        try:
            rev_rows = (
                await db.execute(
                    text(
                        """
                        SELECT
                            r.vendor_id,
                            r.product_id,
                            p.sku,
                            p.name AS product_name,
                            r.rating,
                            r.sentiment,
                            r.sentiment_tags,
                            r.title,
                            r.comment
                        FROM product_reviews r
                        JOIN products p ON p.id = r.product_id
                        WHERE r.is_visible = TRUE
                        ORDER BY r.product_id, r.created_at DESC
                        """
                    )
                )
            ).mappings().all()
        except Exception:
            rev_rows = []

        by_prod_rev: dict[tuple[int, int], dict[str, Any]] = {}
        for row in rev_rows:
            key = (row["vendor_id"], row["product_id"])
            bucket = by_prod_rev.setdefault(
                key,
                {
                    "vendor_id": row["vendor_id"],
                    "product_id": row["product_id"],
                    "sku": row["sku"],
                    "product_name": row["product_name"],
                    "ratings": [],
                    "pos": 0,
                    "neu": 0,
                    "neg": 0,
                    "pos_snippets": [],
                    "neg_snippets": [],
                },
            )
            bucket["ratings"].append(row["rating"])
            if row["sentiment"] == "positive":
                bucket["pos"] += 1
                if len(bucket["pos_snippets"]) < 2:
                    bucket["pos_snippets"].append(f"{row['title']}: {row['comment'][:140]}")
            elif row["sentiment"] == "negative":
                bucket["neg"] += 1
                if len(bucket["neg_snippets"]) < 3:
                    bucket["neg_snippets"].append(f"{row['title']}: {row['comment'][:160]}")
            else:
                bucket["neu"] += 1

        for bucket in by_prod_rev.values():
            total_r = len(bucket["ratings"])
            avg_r = round(sum(bucket["ratings"]) / total_r, 2) if total_r else 0.0
            pos_ex = " | ".join(bucket["pos_snippets"]) or "No positive excerpts yet."
            neg_ex = " | ".join(bucket["neg_snippets"]) or "No major complaints."
            docs.append(
                {
                    "vendor_id": bucket["vendor_id"],
                    "doc_type": "review",
                    "source_key": f"review_digest:{bucket['vendor_id']}:{bucket['product_id']}",
                    "title": f"Customer Reviews & Sentiment: {bucket['product_name']} (SKU: {bucket['sku']})",
                    "content": (
                        f"SKU: {bucket['sku']}. Product: {bucket['product_name']}. "
                        f"Average Rating: {avg_r}/5 across {total_r} reviews "
                        f"({bucket['pos']} positive, {bucket['neu']} neutral, {bucket['neg']} negative). "
                        f"Top Praise: {pos_ex} "
                        f"Top Complaints / Issues: {neg_ex}"
                    ),
                    "metadata": {
                        "product_id": bucket["product_id"],
                        "sku": bucket["sku"],
                        "avg_rating": avg_r,
                        "review_count": total_r,
                        "negative_count": bucket["neg"],
                    },
                }
            )

        # 2c. Load wholesale suppliers strictly scoped per vendor
        supplier_rows = []
        try:
            supplier_rows = (
                await db.execute(
                    text(
                        """
                        SELECT id, vendor_id, name, contact_name, email, phone, city,
                               lead_time_days, min_order_qty, payment_terms, notes
                        FROM suppliers
                        WHERE is_active = TRUE
                        ORDER BY vendor_id, id
                        """
                    )
                )
            ).mappings().all()
        except Exception:
            supplier_rows = []

        for sup in supplier_rows:
            docs.append(
                {
                    "vendor_id": sup["vendor_id"],
                    "doc_type": "supplier",
                    "source_key": f"supplier:{sup['vendor_id']}:{sup['id']}",
                    "title": f"Wholesale Supplier: {sup['name']} ({sup['city']})",
                    "content": (
                        f"Supplier: {sup['name']} (City: {sup['city']}). "
                        f"Account Manager: {sup['contact_name']} ({sup['email']}, {sup['phone']}). "
                        f"Delivery Lead Time: {sup['lead_time_days']} days. "
                        f"Minimum Order Qty (MOQ): {sup['min_order_qty']} units. "
                        f"Payment Terms: {sup['payment_terms']}. "
                        f"Specialties & Notes: {sup['notes'] or 'General wholesale supply'}."
                    ),
                    "metadata": {
                        "supplier_id": sup["id"],
                        "city": sup["city"],
                        "lead_time_days": sup["lead_time_days"],
                        "min_order_qty": sup["min_order_qty"],
                        "payment_terms": sup["payment_terms"],
                    },
                }
            )

        # 3. Load dynamically discovered OpenAPI tool schemas (shared across vendors)
        for tool in REGISTERED_TOOLS:
            params_str = ", ".join(tool["parameters"]) if tool["parameters"] else "none"
            docs.append(
                {
                    "vendor_id": None,
                    "doc_type": "tool",
                    "source_key": f"tool:{tool['name']}",
                    "title": f"{tool['name']} ({tool['http_method']} {tool['http_path']})",
                    "content": (
                        f"MCP Tool: {tool['name']}. Access Level: {tool['access_level']}. "
                        f"Endpoint: {tool['http_method']} {tool['http_path']}. "
                        f"Summary: {tool['summary']}. Parameters: {params_str}."
                    ),
                    "metadata": tool,
                }
            )

        # Prune stale policy/product embeddings whose source_keys no longer exist
        valid_keys = {d["source_key"] for d in docs}
        existing_rows = (
            await db.execute(text("SELECT source_key, content FROM embeddings"))
        ).mappings().all()
        stale_keys = [r["source_key"] for r in existing_rows if r["source_key"] not in valid_keys]
        if stale_keys:
            await db.execute(
                text("DELETE FROM embeddings WHERE source_key = ANY(:stale_keys)"),
                {"stale_keys": stale_keys},
            )
            await db.commit()
        existing_map = {
            r["source_key"]: r["content"]
            for r in existing_rows
            if r["source_key"] in valid_keys
        }

        to_embed = [d for d in docs if existing_map.get(d["source_key"]) != d["content"]]

        if to_embed:
            texts = [f"{d['title']}\n{d['content']}" for d in to_embed]
            vectors = _embed_texts(texts)

            for doc, vec in zip(to_embed, vectors):
                await db.execute(
                    text(
                        """
                        INSERT INTO embeddings (
                            vendor_id, doc_type, source_key, title, content, metadata_json, embedding, updated_at
                        )
                        VALUES (
                            :vendor_id, :doc_type, :source_key, :title, :content,
                            CAST(:metadata_json AS jsonb), CAST(:embedding AS vector), NOW()
                        )
                        ON CONFLICT (source_key) DO UPDATE SET
                            vendor_id = EXCLUDED.vendor_id,
                            doc_type = EXCLUDED.doc_type,
                            title = EXCLUDED.title,
                            content = EXCLUDED.content,
                            metadata_json = EXCLUDED.metadata_json,
                            embedding = EXCLUDED.embedding,
                            updated_at = NOW();
                        """
                    ),
                    {
                        "vendor_id": doc["vendor_id"],
                        "doc_type": doc["doc_type"],
                        "source_key": doc["source_key"],
                        "title": doc["title"],
                        "content": doc["content"],
                        "metadata_json": json.dumps(doc["metadata"]),
                        "embedding": _vector_literal(vec),
                    },
                )
            await db.commit()

    stats = {
        "total_documents": len(docs),
        "newly_embedded": len(to_embed),
        "skipped_unchanged": len(docs) - len(to_embed),
    }
    print(
        f"[RAG Router] Indexed {stats['total_documents']} docs "
        f"({stats['newly_embedded']} embedded, {stats['skipped_unchanged']} cached)."
    )
    return stats


async def _hybrid_search(
    *,
    query: str,
    doc_types: list[str],
    vendor_id: Optional[int],
    top_k: int,
) -> list[dict[str, Any]]:
    """Run Hybrid Search combining pgvector cosine similarity + PostgreSQL tsvector full-text search
    using Reciprocal Rank Fusion (RRF) with exact SKU/phrase match boost.
    """
    q_vec = _vector_literal(_embed_texts([query])[0])
    like_pattern = f"%{query.strip()}%"

    vendor_filter = "vendor_id = :vendor_id" if vendor_id is not None else "vendor_id IS NULL"

    sql = text(
        f"""
        WITH scoped AS (
            SELECT
                id,
                vendor_id,
                doc_type,
                source_key,
                title,
                content,
                metadata_json,
                (1 - (embedding <=> CAST(:qvec AS vector))) AS semantic_score,
                (
                    ts_rank_cd(tsv, websearch_to_tsquery('english', :query))
                    + CASE
                        WHEN title ILIKE :like_q OR content ILIKE :like_q THEN 1.0
                        ELSE 0.0
                      END
                ) AS keyword_score
            FROM embeddings
            WHERE {vendor_filter}
              AND doc_type = ANY(:doc_types)
        ),
        ranked AS (
            SELECT
                *,
                ROW_NUMBER() OVER (ORDER BY semantic_score DESC) AS sem_rank,
                ROW_NUMBER() OVER (ORDER BY keyword_score DESC, semantic_score DESC) AS kw_rank
            FROM scoped
        )
        SELECT
            doc_type,
            source_key,
            title,
            content,
            metadata_json,
            ROUND(semantic_score::numeric, 4) AS semantic_score,
            ROUND(keyword_score::numeric, 4) AS keyword_score,
            ROUND(
                ((1.0 / (60 + sem_rank)) + (1.0 / (60 + kw_rank)))::numeric,
                6
            ) AS hybrid_rrf_score
        FROM ranked
        ORDER BY
            CASE WHEN keyword_score >= 1.0 THEN 0 ELSE 1 END,
            hybrid_rrf_score DESC
        LIMIT :top_k;
        """
    )

    params: dict[str, Any] = {
        "qvec": q_vec,
        "query": query,
        "like_q": like_pattern,
        "doc_types": doc_types,
        "top_k": top_k,
    }
    if vendor_id is not None:
        params["vendor_id"] = vendor_id

    async with AsyncSessionLocal() as db:
        rows = (await db.execute(sql, params)).mappings().all()

    return [
        {
            "doc_type": r["doc_type"],
            "source_key": r["source_key"],
            "title": r["title"],
            "content": r["content"],
            "metadata": r["metadata_json"],
            "semantic_score": float(r["semantic_score"]),
            "keyword_score": float(r["keyword_score"]),
            "hybrid_rrf_score": float(r["hybrid_rrf_score"]),
        }
        for r in rows
    ]


async def run_hybrid_search_preview(
    *,
    query: str,
    vendor_id: Optional[int],
    mode: str = "knowledge",
    top_k: int = 5,
) -> list[dict[str, Any]]:
    """Public helper for /admin/rag/test interactive Hybrid RAG showcase."""
    if mode == "tools":
        return await _hybrid_search(
            query=query,
            doc_types=["tool"],
            vendor_id=None,
            top_k=max(1, min(top_k, 10)),
        )
    return await _hybrid_search(
        query=query,
        doc_types=["policy", "product", "review", "supplier"],
        vendor_id=vendor_id,
        top_k=max(1, min(top_k, 10)),
    )


def register_rag_tools(mcp: FastMCP) -> None:
    """Register the two Hybrid RAG MCP tools onto the FastMCP server."""

    @mcp.tool(
        name="search_vendor_knowledge",
        description=(
            "[READ] Runs Hybrid Search (pgvector semantic similarity + PostgreSQL tsvector keyword search) "
            "strictly scoped to the authenticated vendor. Use this to look up exact return/shipping/warranty "
            "policies, specific product SKUs/specifications, aggregated customer review sentiment digests, "
            "or wholesale supplier capabilities, lead times, and payment terms."
        ),
        tags={"read", "rag"},
        meta={"access_level": "read", "http_method": "MCP", "http_path": "pgvector:hybrid_rag"},
    )
    async def search_vendor_knowledge(query: str, top_k: int = 5) -> dict[str, Any]:
        start = time.perf_counter()
        vendor_id: Optional[int] = None
        try:
            key_record = await authorize_tool_call("read")
            vendor_id = key_record.vendor_id
        except McpAuthError as exc:
            await log_audit_event(
                vendor_id=exc.vendor_id,
                tool_name="search_vendor_knowledge",
                access_level="read",
                arguments={"query": query, "top_k": top_k},
                status="denied",
                latency_ms=int((time.perf_counter() - start) * 1000),
                error_message=str(exc),
            )
            raise ToolError(str(exc)) from exc

        results = await _hybrid_search(
            query=query,
            doc_types=["policy", "product", "review", "supplier"],
            vendor_id=vendor_id,
            top_k=max(1, min(top_k, 10)),
        )
        await log_audit_event(
            vendor_id=vendor_id,
            tool_name="search_vendor_knowledge",
            access_level="read",
            arguments={"query": query, "top_k": top_k},
            status="success",
            latency_ms=int((time.perf_counter() - start) * 1000),
        )
        return {
            "vendor_id": vendor_id,
            "query": query,
            "match_count": len(results),
            "results": results,
        }

    @mcp.tool(
        name="discover_relevant_tools",
        description=(
            "[READ] Dynamic Tool Router using Hybrid Search (pgvector + tsvector) over indexed OpenAPI "
            "endpoint schemas. Returns the top-K most relevant MCP tools for a given user intent."
        ),
        tags={"read", "rag", "router"},
        meta={"access_level": "read", "http_method": "MCP", "http_path": "pgvector:tool_router"},
    )
    async def discover_relevant_tools(intent: str, top_k: int = 5) -> dict[str, Any]:
        start = time.perf_counter()
        vendor_id: Optional[int] = None
        try:
            key_record = await authorize_tool_call("read")
            vendor_id = key_record.vendor_id
        except McpAuthError as exc:
            await log_audit_event(
                vendor_id=exc.vendor_id,
                tool_name="discover_relevant_tools",
                access_level="read",
                arguments={"intent": intent, "top_k": top_k},
                status="denied",
                latency_ms=int((time.perf_counter() - start) * 1000),
                error_message=str(exc),
            )
            raise ToolError(str(exc)) from exc

        results = await _hybrid_search(
            query=intent,
            doc_types=["tool"],
            vendor_id=None,
            top_k=max(1, min(top_k, 12)),
        )
        await log_audit_event(
            vendor_id=vendor_id,
            tool_name="discover_relevant_tools",
            access_level="read",
            arguments={"intent": intent, "top_k": top_k},
            status="success",
            latency_ms=int((time.perf_counter() - start) * 1000),
        )
        return {
            "intent": intent,
            "recommended_tools": [
                {
                    "tool_name": r["metadata"]["name"],
                    "access_level": r["metadata"]["access_level"],
                    "http_method": r["metadata"]["http_method"],
                    "http_path": r["metadata"]["http_path"],
                    "summary": r["metadata"]["summary"],
                    "parameters": r["metadata"]["parameters"],
                    "semantic_score": r["semantic_score"],
                    "keyword_score": r["keyword_score"],
                    "hybrid_rrf_score": r["hybrid_rrf_score"],
                }
                for r in results
            ],
        }

    # Include the 2 RAG tools in REGISTERED_TOOLS for /admin/tools visibility
    rag_meta = [
        {
            "name": "search_vendor_knowledge",
            "access_level": "read",
            "http_method": "MCP",
            "http_path": "pgvector:hybrid_rag",
            "summary": "Hybrid Search (pgvector + tsvector) over vendor policies, product SKUs, review digests, and suppliers",
            "parameters": ["query", "top_k"],
        },
        {
            "name": "discover_relevant_tools",
            "access_level": "read",
            "http_method": "MCP",
            "http_path": "pgvector:tool_router",
            "summary": "Dynamic top-K MCP tool router using Hybrid Search over OpenAPI schemas",
            "parameters": ["intent", "top_k"],
        },
    ]
    existing_names = {t["name"] for t in REGISTERED_TOOLS}
    for item in rag_meta:
        if item["name"] not in existing_names:
            REGISTERED_TOOLS.append(item)
