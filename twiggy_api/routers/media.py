"""Immutable, ETag-cached media endpoint serving compressed WebP images stored in PostgreSQL."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from database import get_db
from models import TwiggyMedia

router = APIRouter(prefix="/api/media", tags=["Media"])


@router.get("/stats")
async def media_stats(db: AsyncSession = Depends(get_db)) -> dict:
    """Return aggregate counts and byte sizes of DB-stored compressed WebP assets."""
    rows = (
        await db.execute(
            select(
                TwiggyMedia.kind,
                func.count(TwiggyMedia.id),
                func.coalesce(func.sum(TwiggyMedia.size_bytes), 0),
            ).group_by(TwiggyMedia.kind)
        )
    ).all()
    by_kind = {str(k): {"count": int(c), "total_bytes": int(b)} for k, c, b in rows}
    total_bytes = sum(v["total_bytes"] for v in by_kind.values())
    return {
        "by_kind": by_kind,
        "total_assets": sum(v["count"] for v in by_kind.values()),
        "total_mb": round(total_bytes / (1024 * 1024), 2),
    }


@router.get("/{media_id}")
async def get_media_asset(
    media_id: str,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> Response:
    """Serve compressed WebP bytes directly from PostgreSQL with 1-year immutable caching & ETag."""
    mid = media_id.strip()
    media = (await db.execute(select(TwiggyMedia).where(TwiggyMedia.id == mid))).scalar_one_or_none()
    if media is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Media asset '{mid}' not found.",
        )

    etag = f'"{media.sha256[:24]}"'
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=status.HTTP_304_NOT_MODIFIED, headers={"ETag": etag})

    return Response(
        content=media.data,
        media_type=media.content_type or "image/webp",
        headers={
            "ETag": etag,
            "Cache-Control": "public, max-age=31536000, immutable",
            "X-Content-Type-Options": "nosniff",
        },
    )
