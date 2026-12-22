"""Restaurant search, menu browsing, and dish lookup with Haversine ETA & profile safety filtering."""

from __future__ import annotations

import re
from collections import defaultdict
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from database import get_db
from geo import calculate_order_totals, default_coords_for_city, estimate_eta, normalize_city
from guardrails import (
    check_allergen_conflicts,
    check_diet_compatibility,
    evaluate_dish_safety,
    normalize_allergens,
    normalize_diet,
)
from models import Dish, Restaurant, TwiggyUser
from schemas import (
    DishResponse,
    RestaurantMenuResponse,
    RestaurantSearchResponse,
    RestaurantSummaryResponse,
)
from security import get_optional_user

router = APIRouter(prefix="/api", tags=["Restaurants & Menus"])

_NUMBER_RE = re.compile(r"\b(\d{1,3})\b")


async def _resolve_restaurant(db: AsyncSession, identifier: str) -> Optional[Restaurant]:
    """Resolve a restaurant cleanly by either SEO slug (e.g. 'dosa-point-38-mumbai') or exact ID ('R038')."""
    raw = identifier.strip()
    if not raw:
        return None
    low = raw.lower()
    rest = (await db.execute(select(Restaurant).where(Restaurant.slug == low))).scalar_one_or_none()
    if rest is not None:
        return rest
    return (await db.execute(select(Restaurant).where(Restaurant.id == raw.upper()))).scalar_one_or_none()


def _resolve_user_coords(user: Optional[TwiggyUser], city: Optional[str]) -> tuple[float, float]:
    if user is not None:
        if city and normalize_city(city) != user.city:
            return default_coords_for_city(city)
        return user.lat, user.lng
    return default_coords_for_city(city or "Bengaluru")


def _to_dish_response(
    dish: Dish,
    restaurant: Restaurant,
    *,
    travel_minutes: int,
    user: Optional[TwiggyUser],
) -> DishResponse:
    if user is not None:
        safety = evaluate_dish_safety(
            user_diet=user.diet,
            user_allergens=user.allergens or [],
            dish=dish,
            restaurant=restaurant,
        )
        is_safe = safety.is_safe
        blocked_reasons = safety.blocked_reasons
    else:
        is_safe = restaurant.is_open and dish.is_available
        blocked_reasons = [] if is_safe else (
            [f"Restaurant '{restaurant.name}' ({restaurant.id}) is currently closed."]
            if not restaurant.is_open
            else [f"Dish '{dish.name}' ({dish.id}) is currently unavailable."]
        )

    return DishResponse(
        id=dish.id,
        restaurant_id=dish.restaurant_id,
        name=dish.name,
        veg_type=dish.veg_type,
        jain_friendly=dish.jain_friendly,
        spice_level=dish.spice_level,
        allergens=list(dish.allergens or []),
        price=dish.price,
        prep_minutes=dish.prep_minutes,
        rating=dish.rating,
        is_available=dish.is_available,
        image_url=dish.image_url,
        estimated_eta_minutes=dish.prep_minutes + travel_minutes,
        estimated_total_amount=calculate_order_totals(dish.price)[2],
        is_safe_for_user=is_safe,
        blocked_reasons=blocked_reasons,
    )


def _fuzzy_score(query_lower: str, restaurant: Restaurant, matching_dishes: list[Dish]) -> int:
    """Deterministic lexical + numeric-suffix relevance scorer (handles fuzzy names like 'Spice House 7')."""
    score = 0
    rname = restaurant.name.lower()
    rcuisine = restaurant.cuisine.lower()
    rid = restaurant.id.lower()

    if query_lower == rid or query_lower == rname:
        score += 100
    elif query_lower in rname:
        score += 60
    elif query_lower in rcuisine:
        score += 40

    tokens = [t for t in re.split(r"\W+", query_lower) if len(t) >= 2]
    for tok in tokens:
        if tok in rname:
            score += 20
        if tok in rcuisine:
            score += 12

    # Dish name match
    for d in matching_dishes:
        dname = d.name.lower()
        if query_lower in dname:
            score += 35
            break
        if tokens and all(tok in dname for tok in tokens):
            score += 25
            break
        if any(tok in dname for tok in tokens):
            score += 10
            break

    # Trailing restaurant number match (e.g., "Spice House 7" -> restaurant ending with " 7" / R007)
    q_nums = _NUMBER_RE.findall(query_lower)
    if q_nums:
        r_nums = _NUMBER_RE.findall(rname)
        if any(n in r_nums for n in q_nums):
            score += 30

    return score


@router.get("/restaurants", response_model=RestaurantSearchResponse)
async def search_restaurants(
    city: Optional[str] = Query(default=None),
    cuisine: Optional[str] = Query(default=None),
    query: Optional[str] = Query(default=None, description="Keyword search across restaurant/cuisine/dish name"),
    diet: Optional[str] = Query(default=None, description="veg | jain | eggetarian | nonveg"),
    max_price: Optional[int] = Query(default=None, gt=0),
    max_total: Optional[int] = Query(default=None, gt=0, description="Max all-in order total (dish + delivery + 5% tax) in INR"),
    min_rating: Optional[float] = Query(default=None, ge=0.0, le=5.0),
    max_eta_minutes: Optional[int] = Query(default=None, gt=0),
    spice_level: Optional[int] = Query(default=None, ge=0, le=5),
    min_spice: Optional[int] = Query(default=None, ge=0, le=5),
    max_spice: Optional[int] = Query(default=None, ge=0, le=5),
    exclude_allergens: Optional[list[str]] = Query(default=None),
    open_only: bool = Query(default=True),
    respect_profile: bool = Query(default=True),
    sort_by: str = Query(default="rating", pattern="^(rating|eta|price|relevance)$"),
    limit: int = Query(default=20, ge=1, le=120),
    offset: int = Query(default=0, ge=0),
    user: Optional[TwiggyUser] = Depends(get_optional_user),
    db: AsyncSession = Depends(get_db),
) -> RestaurantSearchResponse:
    # Resolve effective city, diet, and allergens
    effective_city: Optional[str] = None
    if city:
        effective_city = normalize_city(city)
    elif user is not None and respect_profile:
        effective_city = user.city

    effective_diet: Optional[str] = None
    if diet:
        effective_diet = normalize_diet(diet)
    elif user is not None and respect_profile:
        effective_diet = user.diet

    merged_allergens: list[str] = []
    if exclude_allergens:
        for item in exclude_allergens:
            merged_allergens.extend(item.split(","))
    if user is not None and respect_profile and user.allergens:
        merged_allergens.extend(user.allergens)
    effective_allergens = normalize_allergens(merged_allergens)

    # Query 1: Indexed restaurant fetch
    r_stmt = select(Restaurant)
    if effective_city:
        r_stmt = r_stmt.where(Restaurant.city == effective_city)
    if open_only:
        r_stmt = r_stmt.where(Restaurant.is_open.is_(True))
    if cuisine:
        r_stmt = r_stmt.where(Restaurant.cuisine.ilike(f"%{cuisine.strip()}%"))
    if min_rating is not None:
        r_stmt = r_stmt.where(Restaurant.rating >= min_rating)

    restaurants = list((await db.execute(r_stmt)).scalars().all())
    if not restaurants:
        avail_cuisines: list[str] = []
        min_safe_price: Optional[int] = None
        min_safe_total: Optional[int] = None
        if effective_city:
            city_rests = list(
                (
                    await db.execute(
                        select(Restaurant).where(
                            Restaurant.city == effective_city,
                            Restaurant.is_open.is_(True),
                        )
                    )
                ).scalars().all()
            )
            avail_cuisines = sorted({r.cuisine for r in city_rests})
            if city_rests:
                city_dishes = list(
                    (
                        await db.execute(
                            select(Dish).where(
                                Dish.restaurant_id.in_([r.id for r in city_rests]),
                                Dish.is_available.is_(True),
                            )
                        )
                    ).scalars().all()
                )
                safe_prices = [
                    d.price
                    for d in city_dishes
                    if (not effective_diet or not check_diet_compatibility(effective_diet, d.veg_type, d.jain_friendly))
                    and (not effective_allergens or not check_allergen_conflicts(effective_allergens, d.allergens or [], d.veg_type))
                ]
                if safe_prices:
                    min_safe_price = min(safe_prices)
                    min_safe_total = calculate_order_totals(min_safe_price)[2]
        return RestaurantSearchResponse(
            total=0,
            city=effective_city,
            restaurants=[],
            available_cuisines_in_city=avail_cuisines,
            min_safe_dish_price_in_city=min_safe_price,
            min_safe_order_total_in_city=min_safe_total,
        )

    # Query 2: Single batch fetch of all dishes for candidate restaurants (O(1) queries, zero N+1)
    rest_ids = [r.id for r in restaurants]
    d_stmt = select(Dish).where(Dish.restaurant_id.in_(rest_ids), Dish.is_available.is_(True))
    all_dishes = list((await db.execute(d_stmt)).scalars().all())
    dishes_by_rest: dict[str, list[Dish]] = defaultdict(list)
    for d in all_dishes:
        dishes_by_rest[d.restaurant_id].append(d)

    user_lat, user_lng = _resolve_user_coords(user, effective_city)
    q_lower = query.strip().lower() if query and query.strip() else None

    dish_constraints_active = any(
        [
            effective_diet in ("veg", "jain", "eggetarian"),
            bool(effective_allergens),
            max_price is not None,
            max_total is not None,
            spice_level is not None,
            min_spice is not None,
            max_spice is not None,
        ]
    )

    scored_results: list[tuple[int, RestaurantSummaryResponse]] = []

    for rest in restaurants:
        rest_dishes = dishes_by_rest.get(rest.id, [])
        dist_km, travel_min, _ = estimate_eta(
            prep_minutes=0,
            rest_lat=rest.lat,
            rest_lng=rest.lng,
            user_lat=user_lat,
            user_lng=user_lng,
        )

        # Filter dishes in one linear O(D) pass
        matching_dishes: list[Dish] = []
        for dish in rest_dishes:
            if effective_diet and check_diet_compatibility(effective_diet, dish.veg_type, dish.jain_friendly):
                continue
            if effective_allergens and check_allergen_conflicts(effective_allergens, dish.allergens or [], dish.veg_type):
                continue
            if max_price is not None and dish.price > max_price:
                continue
            if max_total is not None and calculate_order_totals(dish.price)[2] > max_total:
                continue
            if spice_level is not None and dish.spice_level != spice_level:
                continue
            if min_spice is not None and dish.spice_level < min_spice:
                continue
            if max_spice is not None and dish.spice_level > max_spice:
                continue
            if max_eta_minutes is not None and (dish.prep_minutes + travel_min) > max_eta_minutes:
                continue
            matching_dishes.append(dish)

        if (dish_constraints_active or max_eta_minutes is not None) and not matching_dishes:
            continue

        # Compute restaurant ETA from fastest matching dish (or fastest menu dish)
        eta_pool = matching_dishes if matching_dishes else rest_dishes
        min_prep = min((d.prep_minutes for d in eta_pool), default=15)
        est_eta = min_prep + travel_min
        if max_eta_minutes is not None and est_eta > max_eta_minutes:
            continue

        rel_score = 0
        if q_lower:
            rel_score = _fuzzy_score(q_lower, rest, matching_dishes)
            if rel_score <= 0:
                continue

        # Sort sample dishes by relevance/rating/price
        if q_lower:
            matching_dishes.sort(
                key=lambda d: (
                    0 if q_lower in d.name.lower() else 1,
                    -d.rating,
                    d.price,
                )
            )
        else:
            matching_dishes.sort(key=lambda d: (-d.rating, d.price))

        min_dish_price = min((d.price for d in matching_dishes), default=None)
        sample_dishes = [
            _to_dish_response(d, rest, travel_minutes=travel_min, user=user)
            for d in matching_dishes[:3]
        ]

        summary = RestaurantSummaryResponse(
            id=rest.id,
            slug=rest.slug,
            name=rest.name,
            city=rest.city,
            cuisine=rest.cuisine,
            description=rest.description,
            lat=rest.lat,
            lng=rest.lng,
            rating=rest.rating,
            open_hours=rest.open_hours,
            is_open=rest.is_open,
            price_band=rest.price_band,
            image_url=rest.image_url,
            distance_km=dist_km,
            travel_minutes=travel_min,
            estimated_eta_minutes=est_eta,
            min_dish_price=min_dish_price,
            matching_dish_count=len(matching_dishes),
            sample_dishes=sample_dishes,
        )
        scored_results.append((rel_score, summary))

    if sort_by == "eta":
        scored_results.sort(key=lambda pair: (pair[1].estimated_eta_minutes, -pair[1].rating, pair[1].id))
    elif sort_by == "price":
        scored_results.sort(
            key=lambda pair: (
                pair[1].min_dish_price if pair[1].min_dish_price is not None else 10**9,
                -pair[1].rating,
                pair[1].id,
            )
        )
    elif sort_by == "relevance" or q_lower:
        scored_results.sort(key=lambda pair: (-pair[0], -pair[1].rating, pair[1].estimated_eta_minutes))
    else:
        scored_results.sort(key=lambda pair: (-pair[1].rating, pair[1].estimated_eta_minutes, pair[1].id))

    total = len(scored_results)
    page = [item for _, item in scored_results[offset : offset + limit]]
    avail_cuisines_out: list[str] = []
    min_safe_price_out: Optional[int] = None
    min_safe_total_out: Optional[int] = None
    if total == 0 and effective_city:
        city_rests = list(
            (
                await db.execute(
                    select(Restaurant).where(
                        Restaurant.city == effective_city,
                        Restaurant.is_open.is_(True),
                    )
                )
            ).scalars().all()
        )
        avail_cuisines_out = sorted({r.cuisine for r in city_rests})
        if city_rests:
            city_dishes = list(
                (
                    await db.execute(
                        select(Dish).where(
                            Dish.restaurant_id.in_([r.id for r in city_rests]),
                            Dish.is_available.is_(True),
                        )
                    )
                ).scalars().all()
            )
            safe_prices = [
                d.price
                for d in city_dishes
                if (not effective_diet or not check_diet_compatibility(effective_diet, d.veg_type, d.jain_friendly))
                and (not effective_allergens or not check_allergen_conflicts(effective_allergens, d.allergens or [], d.veg_type))
            ]
            if safe_prices:
                min_safe_price_out = min(safe_prices)
                min_safe_total_out = calculate_order_totals(min_safe_price_out)[2]
    return RestaurantSearchResponse(
        total=total,
        city=effective_city,
        restaurants=page,
        available_cuisines_in_city=avail_cuisines_out,
        min_safe_dish_price_in_city=min_safe_price_out,
        min_safe_order_total_in_city=min_safe_total_out,
    )


@router.get("/restaurants/{restaurant_id}", response_model=RestaurantSummaryResponse)
async def get_restaurant(
    restaurant_id: str,
    user: Optional[TwiggyUser] = Depends(get_optional_user),
    db: AsyncSession = Depends(get_db),
) -> RestaurantSummaryResponse:
    rest = await _resolve_restaurant(db, restaurant_id)
    if rest is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Restaurant '{restaurant_id}' not found.")

    dishes = list((await db.execute(select(Dish).where(Dish.restaurant_id == rest.id))).scalars().all())
    user_lat, user_lng = _resolve_user_coords(user, rest.city)
    min_prep = min((d.prep_minutes for d in dishes), default=15)
    dist_km, travel_min, est_eta = estimate_eta(
        prep_minutes=min_prep,
        rest_lat=rest.lat,
        rest_lng=rest.lng,
        user_lat=user_lat,
        user_lng=user_lng,
    )
    return RestaurantSummaryResponse(
        id=rest.id,
        slug=rest.slug,
        name=rest.name,
        city=rest.city,
        cuisine=rest.cuisine,
        description=rest.description,
        lat=rest.lat,
        lng=rest.lng,
        rating=rest.rating,
        open_hours=rest.open_hours,
        is_open=rest.is_open,
        price_band=rest.price_band,
        image_url=rest.image_url,
        distance_km=dist_km,
        travel_minutes=travel_min,
        estimated_eta_minutes=est_eta,
        min_dish_price=min((d.price for d in dishes), default=None),
        matching_dish_count=len(dishes),
        sample_dishes=[],
    )


@router.get("/restaurants/{restaurant_id}/menu", response_model=RestaurantMenuResponse)
async def get_restaurant_menu(
    restaurant_id: str,
    veg_type: Optional[str] = Query(default=None, pattern="^(veg|egg|nonveg)$"),
    jain_only: bool = Query(default=False),
    max_price: Optional[int] = Query(default=None, gt=0),
    spice_level: Optional[int] = Query(default=None, ge=0, le=5),
    min_spice: Optional[int] = Query(default=None, ge=0, le=5),
    max_spice: Optional[int] = Query(default=None, ge=0, le=5),
    query: Optional[str] = Query(default=None),
    safe_only: bool = Query(default=False),
    user: Optional[TwiggyUser] = Depends(get_optional_user),
    db: AsyncSession = Depends(get_db),
) -> RestaurantMenuResponse:
    rest = await _resolve_restaurant(db, restaurant_id)
    if rest is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Restaurant '{restaurant_id}' not found.")

    stmt = select(Dish).where(Dish.restaurant_id == rest.id).order_by(Dish.id.asc())
    if veg_type:
        stmt = stmt.where(Dish.veg_type == veg_type)
    if jain_only:
        stmt = stmt.where(Dish.jain_friendly.is_(True), Dish.veg_type == "veg")
    if max_price is not None:
        stmt = stmt.where(Dish.price <= max_price)
    if spice_level is not None:
        stmt = stmt.where(Dish.spice_level == spice_level)
    if min_spice is not None:
        stmt = stmt.where(Dish.spice_level >= min_spice)
    if max_spice is not None:
        stmt = stmt.where(Dish.spice_level <= max_spice)
    if query and query.strip():
        stmt = stmt.where(Dish.name.ilike(f"%{query.strip()}%"))

    dishes = list((await db.execute(stmt)).scalars().all())
    user_lat, user_lng = _resolve_user_coords(user, rest.city)
    min_prep = min((d.prep_minutes for d in dishes), default=15)
    dist_km, travel_min, est_eta = estimate_eta(
        prep_minutes=min_prep,
        rest_lat=rest.lat,
        rest_lng=rest.lng,
        user_lat=user_lat,
        user_lng=user_lng,
    )

    dish_responses = [
        _to_dish_response(d, rest, travel_minutes=travel_min, user=user) for d in dishes
    ]
    safe_count = sum(1 for d in dish_responses if d.is_safe_for_user)
    if safe_only:
        dish_responses = [d for d in dish_responses if d.is_safe_for_user]

    summary = RestaurantSummaryResponse(
        id=rest.id,
        slug=rest.slug,
        name=rest.name,
        city=rest.city,
        cuisine=rest.cuisine,
        description=rest.description,
        lat=rest.lat,
        lng=rest.lng,
        rating=rest.rating,
        open_hours=rest.open_hours,
        is_open=rest.is_open,
        price_band=rest.price_band,
        image_url=rest.image_url,
        distance_km=dist_km,
        travel_minutes=travel_min,
        estimated_eta_minutes=est_eta,
        min_dish_price=min((d.price for d in dish_responses), default=None),
        matching_dish_count=len(dish_responses),
        sample_dishes=[],
    )
    return RestaurantMenuResponse(
        restaurant=summary,
        total_dishes=len(dish_responses),
        safe_dish_count=safe_count,
        dishes=dish_responses,
    )


@router.get("/dishes/{dish_id}", response_model=DishResponse)
async def get_dish(
    dish_id: str,
    user: Optional[TwiggyUser] = Depends(get_optional_user),
    db: AsyncSession = Depends(get_db),
) -> DishResponse:
    did = dish_id.strip().upper()
    row = (
        await db.execute(
            select(Dish, Restaurant)
            .join(Restaurant, Dish.restaurant_id == Restaurant.id)
            .where(Dish.id == did)
        )
    ).first()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Dish '{did}' not found.")
    dish, rest = row
    user_lat, user_lng = _resolve_user_coords(user, rest.city)
    _, travel_min, _ = estimate_eta(
        prep_minutes=dish.prep_minutes,
        rest_lat=rest.lat,
        rest_lng=rest.lng,
        user_lat=user_lat,
        user_lng=user_lng,
    )
    return _to_dish_response(dish, rest, travel_minutes=travel_min, user=user)
