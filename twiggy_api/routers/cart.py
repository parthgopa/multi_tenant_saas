"""Server-side per-user Cart API with row-level locking and code-enforced M5 safety guardrails."""

from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from database import get_db
from geo import calculate_order_totals, estimate_eta
from guardrails import (
    HIGH_VALUE_THRESHOLD_INR,
    MAX_ITEM_QUANTITY,
    GuardrailError,
    evaluate_dish_safety,
    find_safe_alternatives,
)
from models import Cart, CartItem, Dish, Restaurant, TwiggyUser
from schemas import AddToCartRequest, CartItemResponse, CartResponse, UpdateCartItemRequest
from security import get_current_user

router = APIRouter(prefix="/api/cart", tags=["Cart"])


async def _get_or_create_locked_cart(db: AsyncSession, user_id: str) -> Cart:
    """Acquire an exclusive row lock on the user's Cart (creating it if absent)."""
    cart = (
        await db.execute(select(Cart).where(Cart.user_id == user_id).with_for_update())
    ).scalar_one_or_none()
    if cart is None:
        cart = Cart(user_id=user_id, restaurant_id=None)
        db.add(cart)
        await db.flush()
        # Re-lock newly flushed row inside transaction
        cart = (
            await db.execute(select(Cart).where(Cart.user_id == user_id).with_for_update())
        ).scalar_one()
    return cart


async def build_cart_response(db: AsyncSession, user: TwiggyUser) -> CartResponse:
    """Build a complete, authoritative CartResponse from PostgreSQL."""
    cart = (await db.execute(select(Cart).where(Cart.user_id == user.id))).scalar_one_or_none()
    if cart is None:
        return CartResponse(
            user_id=user.id,
            item_count=0,
            items=[],
            subtotal=0,
            delivery_fee=0,
            taxes=0,
            total_amount=0,
        )

    rows = (
        await db.execute(
            select(CartItem, Dish)
            .join(Dish, CartItem.dish_id == Dish.id)
            .where(CartItem.user_id == user.id)
            .order_by(CartItem.id.asc())
        )
    ).all()

    if not rows:
        return CartResponse(
            user_id=user.id,
            item_count=0,
            items=[],
            subtotal=0,
            delivery_fee=0,
            taxes=0,
            total_amount=0,
        )

    rest: Optional[Restaurant] = None
    if cart.restaurant_id:
        rest = (
            await db.execute(select(Restaurant).where(Restaurant.id == cart.restaurant_id))
        ).scalar_one_or_none()

    items: list[CartItemResponse] = []
    subtotal = 0
    max_prep = 0
    warnings: list[str] = []

    for ci, dish in rows:
        line_total = dish.price * ci.quantity
        subtotal += line_total
        max_prep = max(max_prep, dish.prep_minutes)
        items.append(
            CartItemResponse(
                dish_id=dish.id,
                dish_name=dish.name,
                veg_type=dish.veg_type,
                jain_friendly=dish.jain_friendly,
                spice_level=dish.spice_level,
                allergens=list(dish.allergens or []),
                unit_price=dish.price,
                quantity=ci.quantity,
                line_total=line_total,
                prep_minutes=dish.prep_minutes,
                image_url=dish.image_url,
            )
        )
        if rest is not None:
            safety = evaluate_dish_safety(
                user_diet=user.diet,
                user_allergens=user.allergens or [],
                dish=dish,
                restaurant=rest,
            )
            if not safety.is_safe:
                warnings.extend(safety.blocked_reasons)

    delivery_fee, taxes, total_amount = calculate_order_totals(subtotal)
    eta_minutes: Optional[int] = None
    if rest is not None:
        _, _, eta_minutes = estimate_eta(
            prep_minutes=max_prep,
            rest_lat=rest.lat,
            rest_lng=rest.lng,
            user_lat=user.lat,
            user_lng=user.lng,
        )

    requires_high_value = total_amount > HIGH_VALUE_THRESHOLD_INR
    if requires_high_value:
        warnings.append(
            f"Order total ₹{total_amount} exceeds ₹{HIGH_VALUE_THRESHOLD_INR}. "
            "Explicit double-confirmation is required before placing the order."
        )
    if user.budget is not None and total_amount > user.budget:
        warnings.append(f"Cart total ₹{total_amount} exceeds your saved profile budget of ₹{user.budget}.")

    return CartResponse(
        user_id=user.id,
        restaurant_id=rest.id if rest else cart.restaurant_id,
        restaurant_name=rest.name if rest else None,
        restaurant_image_url=rest.image_url if rest else None,
        restaurant_is_open=rest.is_open if rest else None,
        item_count=sum(i.quantity for i in items),
        items=items,
        subtotal=subtotal,
        delivery_fee=delivery_fee,
        taxes=taxes,
        total_amount=total_amount,
        estimated_eta_minutes=eta_minutes,
        requires_high_value_confirm=requires_high_value,
        warnings=list(dict.fromkeys(warnings)),
    )


@router.get("", response_model=CartResponse)
async def view_cart(
    user: TwiggyUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> CartResponse:
    return await build_cart_response(db, user)


@router.post("/items", response_model=CartResponse)
async def add_to_cart(
    req: AddToCartRequest,
    user: TwiggyUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> CartResponse:
    did = req.dish_id.strip().upper()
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

    # CODE-ENFORCED M5 GUARDRAILS (closed restaurant, allergen, diet, availability)
    safety = evaluate_dish_safety(
        user_diet=user.diet,
        user_allergens=user.allergens or [],
        dish=dish,
        restaurant=rest,
    )
    if not safety.is_safe:
        alternatives = await find_safe_alternatives(
            db,
            user=user,
            restaurant_id=rest.id,
            exclude_dish_id=dish.id,
            limit=3,
        )
        raise GuardrailError(
            error_code=safety.error_code or "SAFETY_VIOLATION",
            message=" ".join(safety.blocked_reasons),
            status_code=status.HTTP_400_BAD_REQUEST,
            details={
                "dish_id": dish.id,
                "dish_name": dish.name,
                "restaurant_id": rest.id,
                "restaurant_name": rest.name,
                "blocked_reasons": safety.blocked_reasons,
                "matched_allergens": safety.matched_allergens,
                "safe_alternatives": alternatives,
            },
        )

    cart = await _get_or_create_locked_cart(db, user.id)
    existing_items = list(
        (await db.execute(select(CartItem).where(CartItem.user_id == user.id))).scalars().all()
    )

    if existing_items and cart.restaurant_id and cart.restaurant_id != rest.id:
        if not req.replace_cart:
            curr_rest = (
                await db.execute(select(Restaurant.name).where(Restaurant.id == cart.restaurant_id))
            ).scalar_one_or_none()
            curr_name = curr_rest or "another restaurant"
            raise GuardrailError(
                error_code="DIFFERENT_RESTAURANT_IN_CART",
                message=(
                    f"Your cart already has items from {curr_name}. "
                    f"Replace your cart with dishes from {rest.name}?"
                ),
                status_code=status.HTTP_409_CONFLICT,
                details={
                    "current_restaurant_id": cart.restaurant_id,
                    "current_restaurant_name": curr_name,
                    "requested_restaurant_id": rest.id,
                    "requested_restaurant_name": rest.name,
                },
            )
        await db.execute(delete(CartItem).where(CartItem.user_id == user.id))
        cart.restaurant_id = rest.id
        existing_items = []

    if not existing_items:
        cart.restaurant_id = rest.id

    existing_item = next((i for i in existing_items if i.dish_id == dish.id), None)
    if existing_item is not None:
        new_qty = existing_item.quantity + req.quantity
        if new_qty > MAX_ITEM_QUANTITY:
            raise GuardrailError(
                error_code="QUANTITY_LIMIT_EXCEEDED",
                message=f"Maximum quantity per dish is {MAX_ITEM_QUANTITY} (requested total: {new_qty}).",
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        existing_item.quantity = new_qty
    else:
        db.add(CartItem(user_id=user.id, dish_id=dish.id, quantity=req.quantity))

    await db.commit()
    return await build_cart_response(db, user)


@router.patch("/items/{dish_id}", response_model=CartResponse)
async def update_cart_item(
    dish_id: str,
    req: UpdateCartItemRequest,
    user: TwiggyUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> CartResponse:
    did = dish_id.strip().upper()
    cart = await _get_or_create_locked_cart(db, user.id)
    item = (
        await db.execute(
            select(CartItem).where(CartItem.user_id == user.id, CartItem.dish_id == did)
        )
    ).scalar_one_or_none()
    if item is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Dish '{did}' is not in your cart.",
        )

    if req.quantity == 0:
        await db.delete(item)
        await db.flush()
        remaining = (
            await db.execute(select(CartItem).where(CartItem.user_id == user.id))
        ).scalars().first()
        if remaining is None:
            cart.restaurant_id = None
    else:
        # Re-verify safety when modifying quantity
        row = (
            await db.execute(
                select(Dish, Restaurant)
                .join(Restaurant, Dish.restaurant_id == Restaurant.id)
                .where(Dish.id == did)
            )
        ).first()
        if row is not None:
            dish, rest = row
            safety = evaluate_dish_safety(
                user_diet=user.diet,
                user_allergens=user.allergens or [],
                dish=dish,
                restaurant=rest,
            )
            if not safety.is_safe:
                raise GuardrailError(
                    error_code=safety.error_code or "SAFETY_VIOLATION",
                    message=" ".join(safety.blocked_reasons),
                    status_code=status.HTTP_400_BAD_REQUEST,
                    details={"dish_id": did, "blocked_reasons": safety.blocked_reasons},
                )
        item.quantity = req.quantity

    await db.commit()
    return await build_cart_response(db, user)


@router.delete("/items/{dish_id}", response_model=CartResponse)
async def remove_cart_item(
    dish_id: str,
    user: TwiggyUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> CartResponse:
    did = dish_id.strip().upper()
    cart = await _get_or_create_locked_cart(db, user.id)
    item = (
        await db.execute(
            select(CartItem).where(CartItem.user_id == user.id, CartItem.dish_id == did)
        )
    ).scalar_one_or_none()
    if item is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Dish '{did}' is not in your cart.",
        )
    await db.delete(item)
    await db.flush()
    remaining = (
        await db.execute(select(CartItem).where(CartItem.user_id == user.id))
    ).scalars().first()
    if remaining is None:
        cart.restaurant_id = None
    await db.commit()
    return await build_cart_response(db, user)


@router.delete("", response_model=CartResponse)
async def clear_cart(
    user: TwiggyUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> CartResponse:
    cart = await _get_or_create_locked_cart(db, user.id)
    await db.execute(delete(CartItem).where(CartItem.user_id == user.id))
    cart.restaurant_id = None
    await db.commit()
    return await build_cart_response(db, user)
