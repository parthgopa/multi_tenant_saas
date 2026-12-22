"""Order Preview (confirmation_id), atomic Place Order, Live Track, and Cancel endpoints."""

from __future__ import annotations

import hmac
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from database import get_db
from geo import calculate_order_totals, default_address_for_city, estimate_eta
from guardrails import (
    CONFIRMATION_TTL_MINUTES,
    HIGH_VALUE_THRESHOLD_INR,
    GuardrailError,
    compute_cart_hash,
    evaluate_dish_safety,
    generate_confirmation_id,
    generate_order_id,
    is_cancellable_status,
)
from models import (
    Cart,
    CartItem,
    Dish,
    DishReview,
    FoodOrder,
    FoodOrderItem,
    OrderConfirmation,
    Restaurant,
    TwiggyUser,
)
from schemas import (
    CartItemResponse,
    OrderItemResponse,
    OrderPreviewResponse,
    OrderResponse,
    PlaceOrderRequest,
)
from security import get_current_user
from ws_manager import persist_and_broadcast

router = APIRouter(prefix="/api/orders", tags=["Orders"])

_REMAINING_ETA_FRACTION: dict[str, float] = {
    "PLACED": 1.0,
    "ACCEPTED": 0.85,
    "PREPARING": 0.60,
    "OUT_FOR_DELIVERY": 0.25,
    "DELIVERED": 0.0,
    "CANCELLED": 0.0,
}


def _to_order_response(
    order: FoodOrder,
    restaurant_name: str,
    restaurant_image_url: str | None = None,
    dish_images: dict[str, str | None] | None = None,
    is_reviewed: bool = False,
) -> OrderResponse:
    frac = _REMAINING_ETA_FRACTION.get(order.status, 0.0)
    remaining_eta = 0 if frac == 0.0 else max(1, int(round(order.eta_minutes * frac)))
    img_map = dish_images or {}
    return OrderResponse(
        order_id=order.id,
        user_id=order.user_id,
        restaurant_id=order.restaurant_id,
        restaurant_name=restaurant_name,
        restaurant_image_url=restaurant_image_url,
        confirmation_id=order.confirmation_id,
        status=order.status,
        status_history=list(order.status_history or []),
        items=[
            OrderItemResponse(
                dish_id=it.dish_id,
                dish_name=it.dish_name,
                unit_price=it.unit_price,
                quantity=it.quantity,
                line_total=it.line_total,
                image_url=img_map.get(it.dish_id),
            )
            for it in order.items
        ],
        subtotal=order.subtotal,
        delivery_fee=order.delivery_fee,
        taxes=order.taxes,
        total_amount=order.total_amount,
        eta_minutes=order.eta_minutes,
        remaining_eta_minutes=remaining_eta,
        delivery_address=order.delivery_address,
        cancellable=is_cancellable_status(order.status),
        is_reviewed=bool(is_reviewed),
        created_at=order.created_at,
        updated_at=order.updated_at,
        cancelled_at=order.cancelled_at,
    )


async def _load_dish_images(db: AsyncSession, dish_ids: set[str]) -> dict[str, str | None]:
    if not dish_ids:
        return {}
    rows = (await db.execute(select(Dish.id, Dish.image_url).where(Dish.id.in_(dish_ids)))).all()
    return {row[0]: row[1] for row in rows}


async def _load_and_validate_cart_snapshot(
    db: AsyncSession,
    user: TwiggyUser,
) -> tuple[Cart, Restaurant, list[tuple[CartItem, Dish]], int, int, int, int, int, str]:
    """Row-lock user's cart and validate all M5 guardrails (open restaurant, diet, allergens)."""
    cart = (
        await db.execute(select(Cart).where(Cart.user_id == user.id).with_for_update())
    ).scalar_one_or_none()
    if cart is None or not cart.restaurant_id:
        raise GuardrailError(
            error_code="EMPTY_CART",
            message="Your cart is empty. Add at least one dish before previewing or placing an order.",
            status_code=status.HTTP_400_BAD_REQUEST,
        )

    rows = list(
        (
            await db.execute(
                select(CartItem, Dish)
                .join(Dish, CartItem.dish_id == Dish.id)
                .where(CartItem.user_id == user.id)
                .order_by(CartItem.id.asc())
            )
        ).all()
    )
    if not rows:
        raise GuardrailError(
            error_code="EMPTY_CART",
            message="Your cart is empty. Add at least one dish before previewing or placing an order.",
            status_code=status.HTTP_400_BAD_REQUEST,
        )

    rest = (
        await db.execute(select(Restaurant).where(Restaurant.id == cart.restaurant_id))
    ).scalar_one_or_none()
    if rest is None:
        raise GuardrailError(
            error_code="RESTAURANT_NOT_FOUND",
            message=f"Restaurant '{cart.restaurant_id}' no longer exists.",
            status_code=status.HTTP_404_NOT_FOUND,
        )

    if not rest.is_open:
        raise GuardrailError(
            error_code="RESTAURANT_CLOSED",
            message=f"Restaurant '{rest.name}' ({rest.id}) is currently closed and cannot accept orders.",
            status_code=status.HTTP_400_BAD_REQUEST,
            details={"restaurant_id": rest.id, "restaurant_name": rest.name},
        )

    # Re-verify every single item against user's current diet & allergen profile (defense-in-depth)
    for _ci, dish in rows:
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
                details={
                    "dish_id": dish.id,
                    "dish_name": dish.name,
                    "blocked_reasons": safety.blocked_reasons,
                    "matched_allergens": safety.matched_allergens,
                },
            )

    subtotal = sum(dish.price * ci.quantity for ci, dish in rows)
    max_prep = max(dish.prep_minutes for _ci, dish in rows)
    delivery_fee, taxes, total_amount = calculate_order_totals(subtotal)
    _, _, eta_minutes = estimate_eta(
        prep_minutes=max_prep,
        rest_lat=rest.lat,
        rest_lng=rest.lng,
        user_lat=user.lat,
        user_lng=user.lng,
    )
    cart_hash = compute_cart_hash(
        rest.id,
        [(dish.id, ci.quantity, dish.price) for ci, dish in rows],
    )
    return cart, rest, rows, subtotal, delivery_fee, taxes, total_amount, eta_minutes, cart_hash


@router.post("/preview", response_model=OrderPreviewResponse)
async def preview_order(
    user: TwiggyUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> OrderPreviewResponse:
    """Create a single-use, 5-minute TTL, cart-hash-bound confirmation_id for the current cart."""
    (
        _cart,
        rest,
        rows,
        subtotal,
        delivery_fee,
        taxes,
        total_amount,
        eta_minutes,
        cart_hash,
    ) = await _load_and_validate_cart_snapshot(db, user)

    now = datetime.now(timezone.utc)
    expires_at = now + timedelta(minutes=CONFIRMATION_TTL_MINUTES)
    # Delivery address is ALWAYS locked to authenticated user's verified profile
    delivery_address = user.address.strip() if user.address and user.address.strip() else default_address_for_city(user.city)
    requires_high_value = total_amount > HIGH_VALUE_THRESHOLD_INR

    conf = OrderConfirmation(
        id=generate_confirmation_id(),
        user_id=user.id,
        restaurant_id=rest.id,
        cart_hash=cart_hash,
        subtotal=subtotal,
        delivery_fee=delivery_fee,
        taxes=taxes,
        total_amount=total_amount,
        eta_minutes=eta_minutes,
        delivery_address=delivery_address,
        requires_high_value_confirm=requires_high_value,
        created_at=now,
        expires_at=expires_at,
        used_at=None,
    )
    db.add(conf)
    await db.commit()

    warnings: list[str] = []
    if requires_high_value:
        warnings.append(
            f"HIGH-VALUE ORDER: Total ₹{total_amount} exceeds ₹{HIGH_VALUE_THRESHOLD_INR}. "
            "Confirm explicitly a second time (high_value_confirmed=true) to place this order."
        )
    if user.budget is not None and total_amount > user.budget:
        warnings.append(f"Total ₹{total_amount} exceeds your saved budget of ₹{user.budget}.")

    items = [
        CartItemResponse(
            dish_id=dish.id,
            dish_name=dish.name,
            veg_type=dish.veg_type,
            jain_friendly=dish.jain_friendly,
            spice_level=dish.spice_level,
            allergens=list(dish.allergens or []),
            unit_price=dish.price,
            quantity=ci.quantity,
            line_total=dish.price * ci.quantity,
            prep_minutes=dish.prep_minutes,
            image_url=dish.image_url,
        )
        for ci, dish in rows
    ]

    return OrderPreviewResponse(
        confirmation_id=conf.id,
        expires_at=conf.expires_at,
        restaurant_id=rest.id,
        restaurant_name=rest.name,
        restaurant_image_url=rest.image_url,
        items=items,
        subtotal=subtotal,
        delivery_fee=delivery_fee,
        taxes=taxes,
        total_amount=total_amount,
        eta_minutes=eta_minutes,
        delivery_address=delivery_address,
        requires_high_value_confirm=requires_high_value,
        high_value_threshold_inr=HIGH_VALUE_THRESHOLD_INR,
        warnings=warnings,
    )


@router.post("", response_model=OrderResponse, status_code=status.HTTP_201_CREATED)
async def place_order(
    req: PlaceOrderRequest,
    user: TwiggyUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> OrderResponse:
    """Atomically verify confirmation_id, cart_hash, safety guardrails, and place order."""
    conf_id = req.confirmation_id.strip()

    # 1. Exclusive row lock on confirmation prevents replay & concurrent double-submit
    conf = (
        await db.execute(
            select(OrderConfirmation)
            .where(OrderConfirmation.id == conf_id)
            .with_for_update()
        )
    ).scalar_one_or_none()

    if conf is None:
        raise GuardrailError(
            error_code="INVALID_CONFIRMATION_ID",
            message="Invalid confirmation_id. Call preview_order first to obtain a valid confirmation_id.",
            status_code=status.HTTP_400_BAD_REQUEST,
        )

    if conf.user_id != user.id:
        raise GuardrailError(
            error_code="CONFIRMATION_FORBIDDEN",
            message="This confirmation_id does not belong to your account.",
            status_code=status.HTTP_403_FORBIDDEN,
        )

    if conf.used_at is not None:
        raise GuardrailError(
            error_code="CONFIRMATION_ALREADY_USED",
            message="This confirmation_id has already been used. Call preview_order to start a new order.",
            status_code=status.HTTP_409_CONFLICT,
        )

    now = datetime.now(timezone.utc)
    if now > conf.expires_at:
        raise GuardrailError(
            error_code="CONFIRMATION_EXPIRED",
            message="This confirmation_id has expired (5-minute limit). Call preview_order again.",
            status_code=status.HTTP_400_BAD_REQUEST,
        )

    # 2. Row-lock cart and re-verify EVERY safety guardrail (open restaurant, diet, allergens)
    (
        cart,
        rest,
        rows,
        subtotal,
        delivery_fee,
        taxes,
        total_amount,
        eta_minutes,
        current_cart_hash,
    ) = await _load_and_validate_cart_snapshot(db, user)

    # 3. Verify cart has not been mutated since preview_order
    if not hmac.compare_digest(current_cart_hash, conf.cart_hash):
        raise GuardrailError(
            error_code="CART_MODIFIED_AFTER_PREVIEW",
            message="Your cart changed after preview_order was called. Please call preview_order again.",
            status_code=status.HTTP_409_CONFLICT,
        )

    # 4. High-value (> ₹2,000) double-confirmation enforcement
    if total_amount > HIGH_VALUE_THRESHOLD_INR and not req.high_value_confirmed:
        raise GuardrailError(
            error_code="HIGH_VALUE_RECONFIRM_REQUIRED",
            message=(
                f"Order total is ₹{total_amount}, which exceeds ₹{HIGH_VALUE_THRESHOLD_INR}. "
                "Please explicitly confirm a second time (high_value_confirmed=true) to place this order."
            ),
            status_code=status.HTTP_409_CONFLICT,
            details={
                "confirmation_id": conf.id,
                "total_amount": total_amount,
                "high_value_threshold_inr": HIGH_VALUE_THRESHOLD_INR,
            },
        )

    # 5. Atomic state transition: consume confirmation, create order + items, clear cart
    conf.used_at = now
    order_id = generate_order_id()
    order = FoodOrder(
        id=order_id,
        user_id=user.id,
        restaurant_id=rest.id,
        confirmation_id=conf.id,
        status="PLACED",
        status_history=[
            {
                "status": "PLACED",
                "at": now.isoformat(),
                "note": f"Order placed at {rest.name}.",
            }
        ],
        subtotal=subtotal,
        delivery_fee=delivery_fee,
        taxes=taxes,
        total_amount=total_amount,
        eta_minutes=eta_minutes,
        delivery_address=conf.delivery_address,
        created_at=now,
        updated_at=now,
    )
    db.add(order)
    await db.flush()

    order_items: list[FoodOrderItem] = []
    for ci, dish in rows:
        oi = FoodOrderItem(
            order_id=order.id,
            dish_id=dish.id,
            dish_name=dish.name,
            unit_price=dish.price,
            quantity=ci.quantity,
            line_total=dish.price * ci.quantity,
        )
        db.add(oi)
        order_items.append(oi)

    await db.execute(delete(CartItem).where(CartItem.user_id == user.id))
    cart.restaurant_id = None
    await db.commit()

    # Load relationships cleanly for response
    loaded_order = (
        await db.execute(
            select(FoodOrder)
            .options(selectinload(FoodOrder.items))
            .where(FoodOrder.id == order.id)
        )
    ).scalar_one()

    await persist_and_broadcast(
        db,
        channel=f"user:{user.id}",
        order_id=loaded_order.id,
        title=f"Order Confirmed — {rest.name}",
        message=f"Thank you! Order {loaded_order.id} (₹{total_amount}) has been sent to the kitchen. Estimated delivery in ~{eta_minutes} mins.",
        event_type="order_placed",
        payload={
            "order_id": loaded_order.id,
            "restaurant_id": rest.id,
            "restaurant_name": rest.name,
            "status": loaded_order.status,
            "total_amount": total_amount,
            "eta_minutes": eta_minutes,
        },
    )
    await persist_and_broadcast(
        db,
        channel=f"partner:{rest.id}",
        order_id=loaded_order.id,
        title=f"New Order Received ({loaded_order.id})",
        message=f"{user.full_name} placed an order worth ₹{total_amount}. Kindly accept and start preparing.",
        event_type="partner_new_order",
        payload={
            "order_id": loaded_order.id,
            "restaurant_id": rest.id,
            "total_amount": total_amount,
            "status": loaded_order.status,
            "tab": "orders",
        },
    )

    dish_images = {dish.id: dish.image_url for _ci, dish in rows}
    return _to_order_response(loaded_order, rest.name, rest.image_url, dish_images)


@router.get("", response_model=list[OrderResponse])
async def list_orders(
    user: TwiggyUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> list[OrderResponse]:
    orders = list(
        (
            await db.execute(
                select(FoodOrder)
                .options(selectinload(FoodOrder.items), selectinload(FoodOrder.restaurant))
                .where(FoodOrder.user_id == user.id)
                .order_by(FoodOrder.created_at.desc())
            )
        ).scalars().all()
    )
    dish_ids = {it.dish_id for o in orders for it in o.items}
    dish_images = await _load_dish_images(db, dish_ids)
    reviewed_order_ids = set(
        (
            await db.execute(
                select(DishReview.order_id).where(
                    DishReview.user_id == user.id,
                    DishReview.order_id.is_not(None),
                )
            )
        )
        .scalars()
        .all()
    )
    return [
        _to_order_response(
            o,
            o.restaurant.name if o.restaurant else o.restaurant_id,
            o.restaurant.image_url if o.restaurant else None,
            dish_images,
            is_reviewed=o.id in reviewed_order_ids,
        )
        for o in orders
    ]


@router.get("/{order_id}", response_model=OrderResponse)
async def track_order(
    order_id: str,
    user: TwiggyUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> OrderResponse:
    oid = order_id.strip().upper()
    order = (
        await db.execute(
            select(FoodOrder)
            .options(selectinload(FoodOrder.items), selectinload(FoodOrder.restaurant))
            .where(FoodOrder.id == oid)
        )
    ).scalar_one_or_none()

    if order is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Order '{oid}' not found.")

    # Strict per-user isolation (partners can only inspect orders for their own restaurant)
    is_owner = order.user_id == user.id
    is_own_partner = user.role == "partner" and user.partner_restaurant_id == order.restaurant_id
    if not (is_owner or is_own_partner):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Order '{oid}' not found.")

    dish_images = await _load_dish_images(db, {it.dish_id for it in order.items})
    reviewed_hit = (
        await db.execute(
            select(DishReview.id).where(
                DishReview.user_id == order.user_id,
                DishReview.order_id == order.id,
            ).limit(1)
        )
    ).scalar_one_or_none()
    return _to_order_response(
        order,
        order.restaurant.name if order.restaurant else order.restaurant_id,
        order.restaurant.image_url if order.restaurant else None,
        dish_images,
        is_reviewed=reviewed_hit is not None,
    )


@router.post("/{order_id}/cancel", response_model=OrderResponse)
async def cancel_order(
    order_id: str,
    user: TwiggyUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> OrderResponse:
    """Cancel an order ONLY if status is PLACED, ACCEPTED, or PREPARING (row-locked against simulator)."""
    oid = order_id.strip().upper()
    order = (
        await db.execute(
            select(FoodOrder)
            .options(selectinload(FoodOrder.items), selectinload(FoodOrder.restaurant))
            .where(FoodOrder.id == oid)
            .with_for_update()
        )
    ).scalar_one_or_none()

    if order is None or order.user_id != user.id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Order '{oid}' not found.")

    if not is_cancellable_status(order.status):
        raise GuardrailError(
            error_code="ORDER_NOT_CANCELLABLE",
            message=(
                f"Order {order.id} is currently '{order.status}' and can no longer be cancelled "
                "(cancellation is only allowed before OUT_FOR_DELIVERY)."
            ),
            status_code=status.HTTP_409_CONFLICT,
            details={"order_id": order.id, "status": order.status},
        )

    now = datetime.now(timezone.utc)
    history = list(order.status_history or [])
    history.append(
        {
            "status": "CANCELLED",
            "at": now.isoformat(),
            "note": "Cancelled by customer.",
        }
    )
    order.status = "CANCELLED"
    order.status_history = history
    order.cancelled_at = now
    order.updated_at = now
    await db.commit()

    rname = order.restaurant.name if order.restaurant else order.restaurant_id
    rimg = order.restaurant.image_url if order.restaurant else None
    await persist_and_broadcast(
        db,
        channel=f"user:{user.id}",
        order_id=order.id,
        title=f"Order Cancelled — {rname}",
        message=f"Order {order.id} has been cancelled. You can place a fresh order anytime.",
        event_type="order_cancelled",
        payload={"order_id": order.id, "status": "CANCELLED", "restaurant_id": order.restaurant_id},
    )
    await persist_and_broadcast(
        db,
        channel=f"partner:{order.restaurant_id}",
        order_id=order.id,
        title=f"Order Cancelled ({order.id})",
        message=f"The customer has cancelled order {order.id}. Please pause preparation if not dispatched.",
        event_type="partner_order_cancelled",
        payload={"order_id": order.id, "status": "CANCELLED", "tab": "orders"},
    )

    dish_images = await _load_dish_images(db, {it.dish_id for it in order.items})
    return _to_order_response(order, rname, rimg, dish_images)
