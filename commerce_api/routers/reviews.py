from collections import Counter
from datetime import datetime, timezone
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from auth import get_current_vendor
from database import get_db
from models import Product, ProductReview, Vendor
from schemas import (
    ProductRatingBreakdown,
    ReviewDeleteResponse,
    ReviewReplyRequest,
    ReviewSentimentSummaryResponse,
    ReviewVisibilityRequest,
    VendorReviewResponse,
)
from ws_notifications import create_and_push_notification

router = APIRouter(tags=["Reviews & Sentiment"])


def _serialize_vendor_review(r: ProductReview) -> VendorReviewResponse:
    tags = [t.strip() for t in (r.sentiment_tags or "").split(",") if t.strip()]
    return VendorReviewResponse(
        id=r.id,
        vendor_id=r.vendor_id,
        product_id=r.product_id,
        product_name=r.product.name if r.product else "Product",
        product_sku=r.product.sku if r.product else "",
        product_image_url=r.product.image_url if r.product else None,
        customer_name=r.customer_name,
        customer_email=r.customer_email,
        rating=r.rating,
        title=r.title,
        comment=r.comment,
        sentiment=r.sentiment,
        sentiment_score=r.sentiment_score,
        sentiment_tags=tags,
        verified_purchase=r.verified_purchase,
        is_visible=r.is_visible,
        vendor_reply=r.vendor_reply,
        vendor_replied_at=r.vendor_replied_at,
        created_at=r.created_at,
    )


@router.get(
    "/api/reviews",
    response_model=List[VendorReviewResponse],
    operation_id="list_reviews",
    summary="List customer product reviews and sentiment for the authenticated vendor",
    description=(
        "Returns customer reviews scoped strictly to the authenticated vendor. "
        "Supports filtering by product_id, sentiment ('positive', 'neutral', 'negative'), "
        "max_rating (e.g. 2 for low ratings), unanswered_only, and pagination (limit/offset)."
    ),
)
async def list_vendor_reviews(
    product_id: Optional[int] = Query(default=None, description="Optional product ID filter."),
    sentiment: Optional[str] = Query(default=None, description="Filter by sentiment: positive, neutral, or negative."),
    max_rating: Optional[int] = Query(default=None, ge=1, le=5, description="Return reviews with rating <= max_rating."),
    unanswered_only: bool = Query(default=False, description="If true, return only reviews without a seller reply."),
    limit: int = Query(default=25, ge=1, le=100, description="Maximum reviews to return (default 25, max 100)."),
    offset: int = Query(default=0, ge=0, description="Pagination offset."),
    vendor: Vendor = Depends(get_current_vendor),
    db: AsyncSession = Depends(get_db),
):
    stmt = (
        select(ProductReview)
        .options(selectinload(ProductReview.product))
        .where(ProductReview.vendor_id == vendor.id)
        .order_by(desc(ProductReview.created_at), desc(ProductReview.id))
    )
    if product_id is not None:
        stmt = stmt.where(ProductReview.product_id == product_id)
    if sentiment:
        stmt = stmt.where(ProductReview.sentiment == sentiment.lower().strip())
    if max_rating is not None:
        stmt = stmt.where(ProductReview.rating <= max_rating)
    if unanswered_only:
        stmt = stmt.where(ProductReview.vendor_reply.is_(None))

    stmt = stmt.offset(offset).limit(limit)
    res = await db.execute(stmt)
    return [_serialize_vendor_review(r) for r in res.scalars().all()]


@router.get(
    "/api/reviews/summary",
    response_model=ReviewSentimentSummaryResponse,
    operation_id="get_reviews_sentiment_summary",
    summary="Get store-wide customer review ratings, sentiment breakdown, and top/lowest rated products",
    description=(
        "Aggregates all customer reviews for the authenticated vendor: average star rating, "
        "5-to-1 star distribution, positive/neutral/negative sentiment counts, unanswered review count, "
        "top aspect tags, and top-rated vs lowest-rated products."
    ),
)
async def get_reviews_sentiment_summary(
    vendor: Vendor = Depends(get_current_vendor),
    db: AsyncSession = Depends(get_db),
):
    res = await db.execute(
        select(ProductReview)
        .options(selectinload(ProductReview.product))
        .where(ProductReview.vendor_id == vendor.id)
    )
    rows = list(res.scalars().all())
    total = len(rows)

    star_dist = {str(s): 0 for s in range(5, 0, -1)}
    pos = neu = neg = unanswered = unanswered_neg = 0
    tag_counter: Counter[str] = Counter()
    by_product: dict[int, dict] = {}

    for r in rows:
        star_dist[str(max(1, min(5, r.rating)))] += 1
        if r.sentiment == "positive":
            pos += 1
        elif r.sentiment == "negative":
            neg += 1
        else:
            neu += 1

        if not r.vendor_reply:
            unanswered += 1
            if r.sentiment == "negative":
                unanswered_neg += 1

        for t in (r.sentiment_tags or "").split(","):
            clean = t.strip()
            if clean:
                tag_counter[clean] += 1

        bucket = by_product.setdefault(
            r.product_id,
            {
                "product_id": r.product_id,
                "product_name": r.product.name if r.product else "Product",
                "product_sku": r.product.sku if r.product else "",
                "sum_rating": 0,
                "count": 0,
                "neg": 0,
            },
        )
        bucket["sum_rating"] += r.rating
        bucket["count"] += 1
        if r.sentiment == "negative":
            bucket["neg"] += 1

    avg_rating = round(sum(r.rating for r in rows) / total, 2) if total > 0 else 0.0
    pos_pct = round((pos / total) * 100, 1) if total > 0 else 0.0
    neg_pct = round((neg / total) * 100, 1) if total > 0 else 0.0

    product_breakdowns = [
        ProductRatingBreakdown(
            product_id=b["product_id"],
            product_name=b["product_name"],
            product_sku=b["product_sku"],
            avg_rating=round(b["sum_rating"] / b["count"], 2),
            review_count=b["count"],
            negative_count=b["neg"],
        )
        for b in by_product.values()
    ]
    lowest = sorted(product_breakdowns, key=lambda x: (x.avg_rating, -x.negative_count))[:5]
    top = sorted(product_breakdowns, key=lambda x: (-x.avg_rating, -x.review_count))[:5]

    return ReviewSentimentSummaryResponse(
        vendor_id=vendor.id,
        total_reviews=total,
        avg_rating=avg_rating,
        positive_count=pos,
        neutral_count=neu,
        negative_count=neg,
        positive_percent=pos_pct,
        negative_percent=neg_pct,
        unanswered_count=unanswered,
        unanswered_negative_count=unanswered_neg,
        star_distribution=star_dist,
        top_aspect_tags=[{"tag": tag, "count": cnt} for tag, cnt in tag_counter.most_common(6)],
        lowest_rated_products=lowest,
        top_rated_products=top,
    )


@router.post(
    "/api/reviews/{id}/reply",
    response_model=VendorReviewResponse,
    operation_id="reply_to_review",
    summary="Publish an official seller reply to a customer product review",
    description=(
        "Posts or updates an official public seller response beneath a customer review owned by "
        "the authenticated vendor, and notifies the shopper in real time. High-impact write action."
    ),
)
async def reply_to_review(
    id: int,
    payload: ReviewReplyRequest,
    vendor: Vendor = Depends(get_current_vendor),
    db: AsyncSession = Depends(get_db),
):
    res = await db.execute(
        select(ProductReview)
        .options(selectinload(ProductReview.product))
        .where(ProductReview.id == id, ProductReview.vendor_id == vendor.id)
    )
    review = res.scalar_one_or_none()
    if review is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Review {id} not found for this vendor.",
        )

    review.vendor_reply = payload.reply.strip()
    review.vendor_replied_at = datetime.now(timezone.utc)
    await db.commit()
    await db.refresh(review)

    prod_name = review.product.name if review.product else "your reviewed product"
    await create_and_push_notification(
        db,
        customer_email=review.customer_email,
        order_id=None,
        title=f"Seller Replied • {prod_name}",
        message=f"{vendor.name} responded to your review: \"{review.vendor_reply[:110]}\"",
        event_type="review_reply",
    )
    return _serialize_vendor_review(review)


@router.patch(
    "/api/reviews/{id}/visibility",
    response_model=VendorReviewResponse,
    operation_id="moderate_review",
    summary="Hide or restore a customer review on the public storefront",
    description=(
        "Moderates a vendor-owned product review by setting is_visible to false (hide spam/abusive content) "
        "or true (restore public visibility). Write action."
    ),
)
async def moderate_review(
    id: int,
    payload: ReviewVisibilityRequest,
    vendor: Vendor = Depends(get_current_vendor),
    db: AsyncSession = Depends(get_db),
):
    res = await db.execute(
        select(ProductReview)
        .options(selectinload(ProductReview.product))
        .where(ProductReview.id == id, ProductReview.vendor_id == vendor.id)
    )
    review = res.scalar_one_or_none()
    if review is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Review {id} not found for this vendor.",
        )

    review.is_visible = payload.is_visible
    await db.commit()
    await db.refresh(review)
    return _serialize_vendor_review(review)


@router.delete(
    "/api/reviews/{id}",
    response_model=ReviewDeleteResponse,
    operation_id="delete_review",
    summary="Permanently delete a customer review from the vendor's store",
    description=(
        "Deletes a customer review belonging to the authenticated vendor's catalog. Write action."
    ),
)
async def delete_review(
    id: int,
    vendor: Vendor = Depends(get_current_vendor),
    db: AsyncSession = Depends(get_db),
):
    res = await db.execute(
        select(ProductReview).where(ProductReview.id == id, ProductReview.vendor_id == vendor.id)
    )
    review = res.scalar_one_or_none()
    if review is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Review {id} not found for this vendor.",
        )

    await db.delete(review)
    await db.commit()
    return ReviewDeleteResponse(
        deleted=True,
        review_id=id,
        message=f"Review {id} has been permanently deleted.",
    )
