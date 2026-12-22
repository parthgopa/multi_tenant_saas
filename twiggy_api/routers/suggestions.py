"""Bonus Feature 4: Time-of-day IST, live weather & traffic ETA contextual suggestions."""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import APIRouter, Depends, Query
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from context_suggestions import (
    build_context_headline,
    classify_meal_slot,
    fetch_city_weather,
)
from database import get_db
from geo import (
    calculate_order_totals,
    default_coords_for_city,
    estimate_eta,
    estimate_road_eta,
    normalize_city,
)
from guardrails import evaluate_dish_safety
from models import Dish, Restaurant, TwiggyUser
from schemas import ContextSuggestedDish, ContextSuggestionResponse
from security import get_optional_user

router = APIRouter(prefix="/api/suggestions", tags=["Suggestions"])

_IST_TZ = timezone(timedelta(hours=5, minutes=30))
_MAX_LIVE_ETA_RESTAURANTS = 5


def _score_candidate(
    *,
    dish: Dish,
    rest: Restaurant,
    meal_slot: str,
    preferred_cuisines: set[str],
    is_rainy: bool,
    is_hot: bool,
) -> float:
    """Deterministic contextual ranking score for a verified-safe dish."""
    score = float(dish.rating) * 2.0 + float(rest.rating)
    if rest.cuisine in preferred_cuisines:
        score += 4.0

    # Late-night boost for restaurants actually open until 2 AM
    if meal_slot == "late_night":
        if rest.open_hours == "18:00-02:00":
            score += 6.0
        elif "02:00" in rest.open_hours or "01:00" in rest.open_hours:
            score += 4.0

    # Weather-aware boosts
    if is_rainy:
        if rest.cuisine in {"Street Food", "Biryani", "North Indian", "Chinese"}:
            score += 2.5
        if dish.spice_level >= 3:
            score += 2.0
    elif is_hot:
        if rest.cuisine in {"Healthy", "South Indian", "Desserts"}:
            score += 2.5
        if dish.spice_level <= 2:
            score += 1.5

    # Slight breakfast/lunch light bias
    if meal_slot == "breakfast" and dish.spice_level <= 3:
        score += 0.5
    if meal_slot == "snacks" and rest.cuisine in {"Street Food", "Desserts"}:
        score += 1.5

    return score


@router.get("/context", response_model=ContextSuggestionResponse)
async def get_context_suggestions(
    city: Optional[str] = Query(default=None, max_length=64),
    hour_override: Optional[int] = Query(default=None, ge=0, le=23),
    limit: int = Query(default=6, ge=1, le=20),
    user: Optional[TwiggyUser] = Depends(get_optional_user),
    db: AsyncSession = Depends(get_db),
) -> ContextSuggestionResponse:
    """Return diet/allergen-safe contextual dish suggestions driven by IST time, weather & traffic ETA."""
    if city and city.strip():
        resolved_city = normalize_city(city)
        if user is not None and normalize_city(user.city) == resolved_city:
            user_lat, user_lng = user.lat, user.lng
        else:
            user_lat, user_lng = default_coords_for_city(resolved_city)
    elif user is not None:
        resolved_city = normalize_city(user.city)
        user_lat, user_lng = user.lat, user.lng
    else:
        resolved_city = "Bengaluru"
        user_lat, user_lng = default_coords_for_city(resolved_city)

    user_diet = user.diet if user is not None else "nonveg"
    user_allergens = list(user.allergens or []) if user is not None else []

    now_ist = datetime.now(_IST_TZ)
    effective_hour = hour_override if hour_override is not None else now_ist.hour
    effective_minute = 0 if hour_override is not None else now_ist.minute
    local_time_str = f"{effective_hour:02d}:{effective_minute:02d}"

    meal_slot, suggested_cuisines = classify_meal_slot(effective_hour, effective_minute)
    weather = await fetch_city_weather(resolved_city, user_lat, user_lng)
    is_hot = weather.condition == "hot" or weather.temperature_c >= 33.0
    preferred_cuisines = set(suggested_cuisines)

    rows = list(
        (
            await db.execute(
                select(Dish, Restaurant)
                .join(Restaurant, Dish.restaurant_id == Restaurant.id)
                .where(
                    Restaurant.city == resolved_city,
                    Restaurant.is_open.is_(True),
                    Dish.is_available.is_(True),
                )
            )
        ).all()
    )

    scored: list[tuple[float, Dish, Restaurant]] = []
    for dish, rest in rows:
        safety = evaluate_dish_safety(
            user_diet=user_diet,
            user_allergens=user_allergens,
            dish=dish,
            restaurant=rest,
        )
        if not safety.is_safe:
            continue
        score = _score_candidate(
            dish=dish,
            rest=rest,
            meal_slot=meal_slot,
            preferred_cuisines=preferred_cuisines,
            is_rainy=weather.is_rainy,
            is_hot=is_hot,
        )
        scored.append((score, dish, rest))

    scored.sort(key=lambda item: (-item[0], -item[1].rating, item[1].price, item[1].id))

    # Promote restaurant diversity first (one top pick per restaurant), then fill remaining slots.
    selected: list[tuple[Dish, Restaurant]] = []
    seen_restaurants: set[str] = set()
    overflow: list[tuple[Dish, Restaurant]] = []
    for _score, dish, rest in scored:
        if rest.id not in seen_restaurants:
            selected.append((dish, rest))
            seen_restaurants.add(rest.id)
            if len(selected) >= limit:
                break
        else:
            overflow.append((dish, rest))

    if len(selected) < limit:
        for pair in overflow:
            selected.append(pair)
            if len(selected) >= limit:
                break

    # Compute live road ETA ONLY for at most min(limit, 5) unique restaurants.
    eta_cap = min(limit, _MAX_LIVE_ETA_RESTAURANTS)
    live_rests: list[Restaurant] = []
    live_rest_ids: set[str] = set()
    for _dish, rest in selected:
        if rest.id not in live_rest_ids:
            live_rests.append(rest)
            live_rest_ids.add(rest.id)
            if len(live_rests) >= eta_cap:
                break

    eta_results: dict[str, tuple[float, int, str]] = {}
    if live_rests:
        tasks = [
            estimate_road_eta(
                prep_minutes=0,
                rest_lat=rest.lat,
                rest_lng=rest.lng,
                user_lat=user_lat,
                user_lng=user_lng,
            )
            for rest in live_rests
        ]
        resolved_etas = await asyncio.gather(*tasks, return_exceptions=True)
        for rest, res in zip(live_rests, resolved_etas):
            if isinstance(res, tuple):
                dist_km, travel_min, _total, source = res
                eta_results[rest.id] = (dist_km, travel_min, source)
            else:
                dist_km, travel_min, _total = estimate_eta(
                    prep_minutes=0,
                    rest_lat=rest.lat,
                    rest_lng=rest.lng,
                    user_lat=user_lat,
                    user_lng=user_lng,
                )
                eta_results[rest.id] = (dist_km, travel_min, "haversine")

    recommendations: list[ContextSuggestedDish] = []
    for dish, rest in selected:
        if rest.id in eta_results:
            dist_km, travel_min, eta_source = eta_results[rest.id]
        else:
            dist_km, travel_min, _ = estimate_eta(
                prep_minutes=0,
                rest_lat=rest.lat,
                rest_lng=rest.lng,
                user_lat=user_lat,
                user_lng=user_lng,
            )
            eta_source = "haversine"

        delivery_fee, taxes, est_total = calculate_order_totals(dish.price)
        _ = (delivery_fee, taxes)
        recommendations.append(
            ContextSuggestedDish(
                dish_id=dish.id,
                dish_name=dish.name,
                image_url=dish.image_url,
                restaurant_id=rest.id,
                restaurant_slug=rest.slug,
                restaurant_name=rest.name,
                restaurant_image_url=rest.image_url,
                cuisine=rest.cuisine,
                open_hours=rest.open_hours,
                veg_type=dish.veg_type,
                jain_friendly=dish.jain_friendly,
                spice_level=dish.spice_level,
                price=dish.price,
                estimated_total_amount=est_total,
                rating=dish.rating,
                estimated_eta_minutes=int(dish.prep_minutes) + int(travel_min),
                eta_source=eta_source,
                distance_km=dist_km,
            )
        )

    return ContextSuggestionResponse(
        city=resolved_city,
        local_time_ist=local_time_str,
        meal_slot=meal_slot,
        weather=weather,
        headline=build_context_headline(resolved_city, meal_slot, weather),
        suggested_cuisines=suggested_cuisines,
        recommendations=recommendations,
    )
