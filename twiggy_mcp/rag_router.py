"""Hybrid pgvector + Lexical RRF Search Engine & Catalog Indexer for Twiggy MCP (v2.2)."""

from __future__ import annotations

import asyncio
import hashlib
import logging
import math
import os
import re
from collections import defaultdict
from typing import Any, Optional

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import case, func, or_, select, text as sql_text
from sqlalchemy.dialects.postgresql import insert as pg_insert

from database import AsyncSessionLocal, EMBEDDING_DIM, TwiggyEmbedding, utcnow
from security import sanitize_untrusted_text

logger = logging.getLogger(__name__)

GEMINI_EMBEDDING_MODEL = "gemini-embedding-001"
LOCAL_EMBEDDING_PROVIDER = "local-hash-768"
GEMINI_BATCH_SIZE = 50
UPSERT_BATCH_SIZE = 100

_TOKEN_RE = re.compile(r"[a-z0-9]+")
_LEXICAL_STOPWORDS = frozenset(
    {
        "a",
        "an",
        "and",
        "are",
        "at",
        "by",
        "for",
        "from",
        "in",
        "is",
        "me",
        "near",
        "of",
        "on",
        "or",
        "please",
        "restaurant",
        "restaurants",
        "show",
        "some",
        "the",
        "to",
        "want",
        "with",
    }
)
_PRICE_BAND_LABELS: dict[int, str] = {
    1: "budget affordable pocket-friendly",
    2: "moderate mid-range casual",
    3: "upscale premium",
    4: "fine-dining luxury",
}

router = APIRouter(prefix="/api/rag", tags=["Hybrid RAG"])


class RagReindexRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    force: bool = False


class RagSearchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    query: str = Field(..., min_length=1, max_length=500)
    city: Optional[str] = Field(default=None, max_length=64)
    limit: int = Field(default=10, ge=1, le=50)


def _l2_normalize(vec: list[float]) -> list[float]:
    """L2-normalize a vector to unit length; returns a safe unit fallback if norm is zero."""
    norm_sq = sum(v * v for v in vec)
    if norm_sq <= 0.0:
        out = [0.0] * len(vec)
        if out:
            out[0] = 1.0
        return out
    inv_norm = 1.0 / math.sqrt(norm_sq)
    return [v * inv_norm for v in vec]


def _should_use_gemini() -> tuple[bool, str]:
    api_key = (os.getenv("GEMINI_API_KEY") or "").strip()
    force_local = os.getenv("TWIGGY_FORCE_LOCAL_EMBEDDINGS", "").strip() == "1"
    return bool(api_key and not force_local), api_key


def _configured_provider_name() -> str:
    use_gemini, _ = _should_use_gemini()
    return GEMINI_EMBEDDING_MODEL if use_gemini else LOCAL_EMBEDDING_PROVIDER


def _hash_feature(vec: list[float], feature: str, weight: float, dim: int) -> None:
    """Deterministic blake2b signed feature hashing into `vec` (stable across processes)."""
    digest = hashlib.blake2b(feature.encode("utf-8"), digest_size=8).digest()
    val = int.from_bytes(digest, "little")
    bucket = (val >> 1) % dim
    sign = 1.0 if (val & 1) == 0 else -1.0
    vec[bucket] += sign * weight


def compute_local_embedding(text: str, dim: int = EMBEDDING_DIM) -> list[float]:
    """Deterministic, zero-dependency, O(|text|) signed feature hashing embedding.

    Hashes normalized unigrams, bigrams, and 3-char subword grams using blake2b
    and L2-normalizes to unit length so pgvector cosine distance equals 1 - dot(a, b).
    """
    if dim <= 0:
        raise ValueError("Embedding dimension must be positive.")

    vec = [0.0] * dim
    tokens = _TOKEN_RE.findall((text or "").lower())

    for idx, token in enumerate(tokens):
        _hash_feature(vec, f"u:{token}", 2.0, dim)
        if idx + 1 < len(tokens):
            _hash_feature(vec, f"b:{token}_{tokens[idx + 1]}", 1.5, dim)
        if len(token) >= 3:
            for pos in range(len(token) - 2):
                _hash_feature(vec, f"c:{token[pos : pos + 3]}", 0.5, dim)

    return _l2_normalize(vec)


def _embed_batch_gemini_sync(api_key: str, texts: list[str]) -> list[list[float]]:
    """Synchronous Gemini embedding call executed via asyncio.to_thread in batches of 50."""
    from google import genai
    from google.genai import types

    client = genai.Client(api_key=api_key)
    all_vectors: list[list[float]] = []

    for start in range(0, len(texts), GEMINI_BATCH_SIZE):
        batch = texts[start : start + GEMINI_BATCH_SIZE]
        response = client.models.embed_content(
            model=GEMINI_EMBEDDING_MODEL,
            contents=batch,
            config=types.EmbedContentConfig(output_dimensionality=EMBEDDING_DIM),
        )
        embeddings = response.embeddings or []
        if len(embeddings) != len(batch):
            raise RuntimeError(
                f"Gemini returned {len(embeddings)} embeddings for batch size {len(batch)}."
            )
        for item in embeddings:
            values = [float(v) for v in (item.values or [])]
            if len(values) != EMBEDDING_DIM:
                raise RuntimeError(
                    f"Gemini embedding dimension mismatch: got {len(values)}, expected {EMBEDDING_DIM}."
                )
            all_vectors.append(_l2_normalize(values))

    return all_vectors


async def generate_embeddings(texts: list[str]) -> tuple[list[list[float]], str]:
    """Generate unit-normalized 768-dim embeddings via Gemini or deterministic local fallback."""
    if not texts:
        return [], _configured_provider_name()

    use_gemini, api_key = _should_use_gemini()
    if use_gemini:
        try:
            vectors = await asyncio.to_thread(_embed_batch_gemini_sync, api_key, texts)
            return vectors, GEMINI_EMBEDDING_MODEL
        except Exception as exc:
            logger.warning(
                "Gemini embeddings failed (%s); falling back to %s.",
                type(exc).__name__,
                LOCAL_EMBEDDING_PROVIDER,
            )

    return [compute_local_embedding(t) for t in texts], LOCAL_EMBEDDING_PROVIDER


def rrf_fuse(
    vector_ids: list[str],
    lexical_ids: list[str],
    k: int = 60,
) -> list[tuple[str, float]]:
    """Reciprocal Rank Fusion (1-indexed ranks), sorted by (-score, id) for determinism."""
    scores: dict[str, float] = {}
    for ranked_ids in (vector_ids, lexical_ids):
        seen: set[str] = set()
        rank = 0
        for item_id in ranked_ids:
            if item_id in seen:
                continue
            seen.add(item_id)
            rank += 1
            scores[item_id] = scores.get(item_id, 0.0) + 1.0 / (k + rank)

    return sorted(scores.items(), key=lambda pair: (-pair[1], pair[0]))


def _build_restaurant_content_text(
    rest: dict[str, Any],
    dishes: list[dict[str, Any]],
) -> str:
    """Build sanitized, search-rich text representation of a restaurant and its dishes."""
    sanitized_name = sanitize_untrusted_text(str(rest.get("name") or "")).clean_text
    sanitized_desc = sanitize_untrusted_text(str(rest.get("description") or "")).clean_text

    # Prefer available dishes first, then highest rated.
    sorted_dishes = sorted(
        dishes,
        key=lambda d: (not bool(d.get("is_available", True)), -float(d.get("rating") or 0.0), str(d.get("name") or "")),
    )
    top_dish_names: list[str] = []
    seen_dish_names: set[str] = set()
    for dish in sorted_dishes:
        dname = sanitize_untrusted_text(str(dish.get("name") or "")).clean_text.strip()
        key = dname.lower()
        if dname and key not in seen_dish_names:
            seen_dish_names.add(key)
            top_dish_names.append(dname)
        if len(top_dish_names) >= 15:
            break

    veg_types = {str(d.get("veg_type") or "").lower() for d in dishes}
    dietary_tags: list[str] = []
    if dishes and veg_types == {"veg"}:
        dietary_tags.append("pure veg vegetarian")
    else:
        if "veg" in veg_types:
            dietary_tags.append("veg vegetarian")
        if "egg" in veg_types:
            dietary_tags.append("eggetarian egg")
        if "nonveg" in veg_types:
            dietary_tags.append("nonveg non-vegetarian")
    if any(bool(d.get("jain_friendly")) for d in dishes):
        dietary_tags.append("jain jain-friendly no onion no garlic")

    spice_levels = [int(d.get("spice_level") or 0) for d in dishes]
    spice_tags: list[str] = []
    if any(level <= 1 for level in spice_levels):
        spice_tags.append("mild light-spice")
    if any(level == 2 for level in spice_levels):
        spice_tags.append("medium-spice")
    if any(level >= 3 for level in spice_levels):
        spice_tags.append("spicy hot fiery")

    price_band = int(rest.get("price_band") or 2)
    price_label = _PRICE_BAND_LABELS.get(price_band, "mid-range")
    status_label = "open now" if bool(rest.get("is_open", True)) else "currently closed"

    parts = [
        f"Restaurant: {sanitized_name} ({rest['id']})",
        f"City: {rest['city']}",
        f"Cuisine: {rest['cuisine']}",
        f"Rating: {float(rest.get('rating') or 0.0):.1f} | Price band: {price_band} ({price_label}) | Status: {status_label}",
    ]
    if sanitized_desc:
        parts.append(f"Description: {sanitized_desc}")
    if top_dish_names:
        parts.append(f"Popular dishes: {', '.join(top_dish_names)}")
    if dietary_tags:
        parts.append(f"Dietary options: {', '.join(dietary_tags)}")
    if spice_tags:
        parts.append(f"Spice profiles: {', '.join(spice_tags)}")

    return "\n".join(parts)


async def reindex_twiggy_catalog(force: bool = False) -> dict[str, Any]:
    """Re-embed changed (or all, if force=True) Twiggy restaurants into pgvector."""
    async with AsyncSessionLocal() as db:
        rest_rows = (
            await db.execute(
                sql_text(
                    "SELECT id, name, city, cuisine, description, rating, price_band, is_open "
                    "FROM restaurants ORDER BY id ASC"
                )
            )
        ).mappings().all()

        dish_rows = (
            await db.execute(
                sql_text(
                    "SELECT restaurant_id, name, veg_type, jain_friendly, spice_level, "
                    "price, rating, is_available "
                    "FROM dishes ORDER BY restaurant_id ASC, rating DESC, id ASC"
                )
            )
        ).mappings().all()

        existing_rows = (
            await db.execute(
                select(TwiggyEmbedding.entity_id, TwiggyEmbedding.content_hash).where(
                    TwiggyEmbedding.entity_type == "restaurant"
                )
            )
        ).all()

    existing_hashes: dict[str, str] = {str(entity_id): str(c_hash) for entity_id, c_hash in existing_rows}

    dishes_by_rest: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for row in dish_rows:
        dishes_by_rest[str(row["restaurant_id"])].append(dict(row))

    pending: list[dict[str, Any]] = []
    skipped = 0

    for rest_mapping in rest_rows:
        rest = dict(rest_mapping)
        rest_id = str(rest["id"])
        content_text = _build_restaurant_content_text(rest, dishes_by_rest.get(rest_id, []))
        content_hash = hashlib.sha256(content_text.encode("utf-8")).hexdigest()

        if not force and existing_hashes.get(rest_id) == content_hash:
            skipped += 1
            continue

        pending.append(
            {
                "entity_type": "restaurant",
                "entity_id": rest_id,
                "city": str(rest["city"]),
                "cuisine": str(rest["cuisine"]),
                "content_text": content_text,
                "content_hash": content_hash,
            }
        )

    total = len(rest_rows)
    if not pending:
        return {
            "indexed": 0,
            "skipped": skipped,
            "total": total,
            "provider": _configured_provider_name(),
        }

    vectors, provider = await generate_embeddings([item["content_text"] for item in pending])
    now = utcnow()
    for item, vector in zip(pending, vectors):
        item["embedding"] = vector
        item["updated_at"] = now

    async with AsyncSessionLocal() as db:
        for start in range(0, len(pending), UPSERT_BATCH_SIZE):
            batch = pending[start : start + UPSERT_BATCH_SIZE]
            stmt = pg_insert(TwiggyEmbedding).values(batch)
            stmt = stmt.on_conflict_do_update(
                index_elements=["entity_type", "entity_id"],
                set_={
                    "city": stmt.excluded.city,
                    "cuisine": stmt.excluded.cuisine,
                    "content_text": stmt.excluded.content_text,
                    "content_hash": stmt.excluded.content_hash,
                    "embedding": stmt.excluded.embedding,
                    "updated_at": stmt.excluded.updated_at,
                },
            )
            await db.execute(stmt)
        await db.commit()

    return {
        "indexed": len(pending),
        "skipped": skipped,
        "total": total,
        "provider": provider,
    }


def _extract_lexical_tokens(query: str) -> list[str]:
    raw_tokens = _TOKEN_RE.findall(query.lower())
    filtered = [tok for tok in raw_tokens if len(tok) >= 2 and tok not in _LEXICAL_STOPWORDS]
    chosen = filtered if filtered else [tok for tok in raw_tokens if len(tok) >= 2]
    if not chosen and raw_tokens:
        chosen = raw_tokens

    # Deduplicate preserving order, cap to keep SQL compact.
    unique: list[str] = []
    seen: set[str] = set()
    for tok in chosen:
        if tok not in seen:
            seen.add(tok)
            unique.append(tok)
        if len(unique) >= 12:
            break
    return unique


async def hybrid_search_restaurants(
    query: str,
    *,
    city: Optional[str] = None,
    limit: int = 10,
) -> list[dict[str, Any]]:
    """Hybrid pgvector HNSW cosine search + lexical token overlap fused via RRF."""
    query_str = (query or "").strip()
    if not query_str:
        return []

    safe_limit = max(1, min(int(limit), 50))
    candidate_limit = safe_limit * 3

    vectors, _provider = await generate_embeddings([query_str])
    q_vec = vectors[0]

    base_filters: list[Any] = [TwiggyEmbedding.entity_type == "restaurant"]
    city_clean = (city or "").strip()
    if city_clean:
        base_filters.append(func.lower(TwiggyEmbedding.city) == city_clean.lower())

    tokens = _extract_lexical_tokens(query_str)

    async with AsyncSessionLocal() as db:
        # 1. Semantic vector search via pgvector cosine distance (uses HNSW index).
        distance_expr = TwiggyEmbedding.embedding.cosine_distance(q_vec)
        vec_stmt = (
            select(
                TwiggyEmbedding.entity_id,
                TwiggyEmbedding.city,
                TwiggyEmbedding.cuisine,
            )
            .where(*base_filters)
            .order_by(distance_expr.asc(), TwiggyEmbedding.entity_id.asc())
            .limit(candidate_limit)
        )
        vec_rows = (await db.execute(vec_stmt)).all()

        # 2. Lexical keyword/token overlap search over sanitized content_text.
        lex_rows: list[Any] = []
        if tokens:
            token_predicates = [TwiggyEmbedding.content_text.ilike(f"%{tok}%") for tok in tokens]
            score_terms = [
                case((TwiggyEmbedding.content_text.ilike(f"%{tok}%"), 1), else_=0)
                for tok in tokens
            ]
            if len(tokens) >= 2:
                phrase = " ".join(tokens)
                score_terms.append(
                    case((TwiggyEmbedding.content_text.ilike(f"%{phrase}%"), 2), else_=0)
                )
            lexical_score = sum(score_terms[1:], score_terms[0])
            lex_stmt = (
                select(
                    TwiggyEmbedding.entity_id,
                    TwiggyEmbedding.city,
                    TwiggyEmbedding.cuisine,
                )
                .where(*base_filters, or_(*token_predicates))
                .order_by(lexical_score.desc(), TwiggyEmbedding.entity_id.asc())
                .limit(candidate_limit)
            )
            lex_rows = (await db.execute(lex_stmt)).all()

    vector_ids = [str(row[0]) for row in vec_rows]
    lexical_ids = [str(row[0]) for row in lex_rows]
    vector_ranks = {rid: rank for rank, rid in enumerate(vector_ids, start=1)}
    lexical_ranks = {rid: rank for rank, rid in enumerate(lexical_ids, start=1)}

    metadata: dict[str, tuple[str, str]] = {}
    for row in (*vec_rows, *lex_rows):
        rid = str(row[0])
        if rid not in metadata:
            metadata[rid] = (str(row[1]), str(row[2]))

    fused = rrf_fuse(vector_ids, lexical_ids)[:safe_limit]
    return [
        {
            "restaurant_id": rid,
            "city": metadata[rid][0],
            "cuisine": metadata[rid][1],
            "rrf_score": round(score, 6),
            "vector_rank": vector_ranks.get(rid),
            "lexical_rank": lexical_ranks.get(rid),
        }
        for rid, score in fused
    ]


@router.get("/status")
async def rag_status() -> dict[str, Any]:
    """Return indexed embedding counts grouped by entity_type."""
    async with AsyncSessionLocal() as db:
        rows = (
            await db.execute(
                select(TwiggyEmbedding.entity_type, func.count(TwiggyEmbedding.id)).group_by(
                    TwiggyEmbedding.entity_type
                )
            )
        ).all()

    counts = {str(entity_type): int(count) for entity_type, count in rows}
    return {
        "status": "ok",
        "total_embeddings": sum(counts.values()),
        "counts_by_entity_type": counts,
        "embedding_dim": EMBEDDING_DIM,
        "provider": _configured_provider_name(),
    }


@router.post("/reindex")
async def rag_reindex(
    force: bool = False,
    body: Optional[RagReindexRequest] = None,
) -> dict[str, Any]:
    """Reindex Twiggy restaurants into pgvector (supports query param or JSON body)."""
    effective_force = force or (body.force if body is not None else False)
    return await reindex_twiggy_catalog(force=effective_force)


@router.post("/search")
async def rag_search(
    body: Optional[RagSearchRequest] = None,
    query: Optional[str] = None,
    city: Optional[str] = None,
    limit: int = 10,
) -> dict[str, Any]:
    """Run hybrid pgvector + lexical RRF search over indexed Twiggy restaurants."""
    if body is not None:
        effective_query = body.query
        effective_city = body.city
        effective_limit = body.limit
    else:
        effective_query = (query or "").strip()
        effective_city = city
        effective_limit = limit

    if not effective_query:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Field 'query' is required.",
        )

    results = await hybrid_search_restaurants(
        effective_query,
        city=effective_city,
        limit=effective_limit,
    )
    return {
        "query": effective_query,
        "city": effective_city,
        "count": len(results),
        "results": results,
    }
