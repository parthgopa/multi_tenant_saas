"""Dish reviews and deterministic sentiment analytics for customers & restaurant partners (v2.4)."""

from __future__ import annotations

from collections import Counter, defaultdict
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from database import get_db
from models import Dish, DishReview, FoodOrder, Restaurant, TwiggyUser
from security import get_current_partner, get_current_user
from sentiment import analyze_dish_review
from ws_manager import persist_and_broadcast

router = APIRouter(prefix="/api", tags=["Reviews & Sentiment"])


class CreateDishReviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    rating: int = Field(ge=1, le=5)
    comment: str = Field(default="", max_length=2000)
    order_id: Optional[str] = Field(default=None, max_length=24)


def _serialize_review(review: DishReview, dish_name: str, dish_image_url: str | None = None) -> dict[str, Any]:
    return {
        "id": review.id,
        "restaurant_id": review.restaurant_id,
        "dish_id": review.dish_id,
        "dish_name": dish_name,
        "dish_image_url": dish_image_url,
        "user_id": review.user_id,
        "author_name": review.author_name,
        "rating": review.rating,
        "comment": review.comment,
        "sentiment": review.sentiment,
        "sentiment_score": review.sentiment_score,
        "topics": list(review.topics or []),
        "created_at": review.created_at.isoformat(),
    }


async def _load_dish_meta(db: AsyncSession, dish_ids: set[str]) -> tuple[dict[str, str], dict[str, str | None]]:
    if not dish_ids:
        return {}, {}
    rows = (
        await db.execute(select(Dish.id, Dish.name, Dish.image_url).where(Dish.id.in_(dish_ids)))
    ).all()
    return {row[0]: row[1] for row in rows}, {row[0]: row[2] for row in rows}


def _build_sentiment_breakdown(reviews: list[DishReview]) -> dict[str, int]:
    counts = {"positive": 0, "neutral": 0, "negative": 0}
    for review in reviews:
        if review.sentiment in counts:
            counts[review.sentiment] += 1
        else:
            counts["neutral"] += 1
    return counts


@router.post("/dishes/{dish_id}/reviews", status_code=status.HTTP_201_CREATED)
async def create_dish_review(
    dish_id: str,
    req: CreateDishReviewRequest,
    user: TwiggyUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Submit a customer dish review with deterministic sentiment & topic extraction."""
    did = dish_id.strip().upper()
    dish = (await db.execute(select(Dish).where(Dish.id == did))).scalar_one_or_none()
    if dish is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Dish '{did}' not found.",
        )

    cleaned_order_id = req.order_id.strip().upper() if req.order_id and req.order_id.strip() else None
    if cleaned_order_id:
        order = (
            await db.execute(select(FoodOrder).where(FoodOrder.id == cleaned_order_id))
        ).scalar_one_or_none()
        if order is None or order.user_id != user.id:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Order '{cleaned_order_id}' not found for your account.",
            )
        existing = (
            await db.execute(
                select(DishReview.id).where(
                    DishReview.user_id == user.id,
                    DishReview.order_id == cleaned_order_id,
                )
            )
        ).scalar_one_or_none()
        if existing is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="You have already rated this order. Only one rating per order is allowed.",
            )

    cleaned_comment = req.comment.strip()
    analysis = analyze_dish_review(rating=req.rating, comment=cleaned_comment)

    review = DishReview(
        restaurant_id=dish.restaurant_id,
        dish_id=dish.id,
        user_id=user.id,
        order_id=cleaned_order_id,
        author_name=(user.full_name or user.email or "Verified Diner").strip(),
        rating=req.rating,
        comment=cleaned_comment,
        sentiment=analysis.sentiment,
        sentiment_score=analysis.score,
        topics=list(analysis.topics),
    )
    db.add(review)
    await db.commit()
    await db.refresh(review)

    is_neg = analysis.sentiment == "negative"
    await persist_and_broadcast(
        db,
        channel=f"partner:{dish.restaurant_id}",
        order_id=cleaned_order_id,
        title=(
            f"Attention: Negative Review Received ({req.rating}★)"
            if is_neg
            else f"New Customer Review Received ({req.rating}★)"
        ),
        message=(
            f'{review.author_name} reviewed {dish.name}: "{cleaned_comment[:90]}"'
            if cleaned_comment
            else f"{review.author_name} rated {dish.name} {req.rating} out of 5 stars."
        ),
        event_type="partner_new_review",
        payload={"dish_id": dish.id, "sentiment": analysis.sentiment, "tab": "reviews"},
    )

    return _serialize_review(review, dish.name, dish.image_url)


@router.get("/restaurants/{restaurant_id}/reviews")
async def get_restaurant_reviews(
    restaurant_id: str,
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Return reviews, average rating, sentiment breakdown, and top topics for a restaurant."""
    raw = restaurant_id.strip()
    rest = (await db.execute(select(Restaurant).where(Restaurant.slug == raw.lower()))).scalar_one_or_none()
    if rest is None:
        rest = (await db.execute(select(Restaurant).where(Restaurant.id == raw.upper()))).scalar_one_or_none()
    if rest is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Restaurant '{raw}' not found.",
        )
    rid = rest.id

    reviews = list(
        (
            await db.execute(
                select(DishReview)
                .where(DishReview.restaurant_id == rid)
                .order_by(DishReview.created_at.desc(), DishReview.id.desc())
            )
        )
        .scalars()
        .all()
    )

    dish_names, dish_images = await _load_dish_meta(db, {r.dish_id for r in reviews})
    total_reviews = len(reviews)
    avg_rating = round(sum(r.rating for r in reviews) / total_reviews, 2) if total_reviews else 0.0
    sentiment_breakdown = _build_sentiment_breakdown(reviews)

    topic_counter: Counter[str] = Counter()
    for review in reviews:
        for topic in review.topics or []:
            topic_counter[topic] += 1

    top_topics = [
        {"topic": topic, "count": count}
        for topic, count in sorted(topic_counter.items(), key=lambda kv: (-kv[1], kv[0]))[:6]
    ]

    return {
        "restaurant_id": rest.id,
        "restaurant_name": rest.name,
        "total_reviews": total_reviews,
        "avg_rating": avg_rating,
        "sentiment_breakdown": sentiment_breakdown,
        "top_topics": top_topics,
        "reviews": [
            _serialize_review(r, dish_names.get(r.dish_id, r.dish_id), dish_images.get(r.dish_id))
            for r in reviews
        ],
    }


@router.get("/partner/reviews/summary")
async def get_partner_reviews_summary(
    partner: TwiggyUser = Depends(get_current_partner),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Return partner-scoped sentiment summary, praised dishes, complained topics, and recent negatives."""
    rid = str(partner.partner_restaurant_id)
    rest = (await db.execute(select(Restaurant).where(Restaurant.id == rid))).scalar_one_or_none()
    if rest is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Partner restaurant not found.",
        )

    reviews = list(
        (
            await db.execute(
                select(DishReview)
                .where(DishReview.restaurant_id == rid)
                .order_by(DishReview.created_at.desc(), DishReview.id.desc())
            )
        )
        .scalars()
        .all()
    )

    dish_names, dish_images = await _load_dish_meta(db, {r.dish_id for r in reviews})
    total_reviews = len(reviews)
    avg_rating = round(sum(r.rating for r in reviews) / total_reviews, 2) if total_reviews else 0.0
    avg_sentiment_score = (
        round(sum(r.sentiment_score for r in reviews) / total_reviews, 3) if total_reviews else 0.0
    )
    sentiment_breakdown = _build_sentiment_breakdown(reviews)

    dish_ratings: dict[str, list[int]] = defaultdict(list)
    dish_positive_counts: Counter[str] = Counter()
    complained_topics: Counter[str] = Counter()
    recent_negative: list[dict[str, Any]] = []

    for review in reviews:
        dish_ratings[review.dish_id].append(review.rating)
        if review.sentiment == "positive":
            dish_positive_counts[review.dish_id] += 1
        if review.sentiment == "negative":
            for topic in review.topics or []:
                complained_topics[topic] += 1
            if len(recent_negative) < 10:
                recent_negative.append(
                    _serialize_review(
                        review,
                        dish_names.get(review.dish_id, review.dish_id),
                        dish_images.get(review.dish_id),
                    )
                )

    top_praised_dishes = [
        {
            "dish_id": did,
            "dish_name": dish_names.get(did, did),
            "image_url": dish_images.get(did),
            "positive_reviews": pos_count,
            "total_reviews": len(dish_ratings[did]),
            "avg_rating": round(sum(dish_ratings[did]) / len(dish_ratings[did]), 2),
        }
        for did, pos_count in sorted(
            dish_positive_counts.items(),
            key=lambda kv: (-kv[1], -(sum(dish_ratings[kv[0]]) / len(dish_ratings[kv[0]])), kv[0]),
        )[:5]
    ]

    top_complained_topics = [
        {"topic": topic, "count": count}
        for topic, count in sorted(complained_topics.items(), key=lambda kv: (-kv[1], kv[0]))[:6]
    ]

    return {
        "restaurant_id": rest.id,
        "restaurant_name": rest.name,
        "total_reviews": total_reviews,
        "avg_rating": avg_rating,
        "avg_sentiment_score": avg_sentiment_score,
        "sentiment_breakdown": sentiment_breakdown,
        "top_praised_dishes": top_praised_dishes,
        "top_complained_topics": top_complained_topics,
        "recent_negative_reviews": recent_negative,
    }
