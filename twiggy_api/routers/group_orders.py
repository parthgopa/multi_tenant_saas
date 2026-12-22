"""Bonus Feature 3: Shareable Group Orders with strict JWT member auth & safety guardrails."""

from __future__ import annotations

import hmac
import secrets
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from database import get_db
from geo import calculate_order_totals, default_address_for_city, estimate_eta, estimate_road_eta
from guardrails import (
    CONFIRMATION_TTL_MINUTES,
    HIGH_VALUE_THRESHOLD_INR,
    GuardrailError,
    compute_cart_hash,
    evaluate_dish_safety,
    find_safe_alternatives,
    generate_confirmation_id,
    generate_order_id,
    is_cancellable_status,
)
from models import (
    Dish,
    FoodOrder,
    FoodOrderItem,
    GroupOrder,
    GroupOrderItem,
    OrderConfirmation,
    Restaurant,
    TwiggyUser,
)
from schemas import (
    AddGroupItemRequest,
    CreateGroupOrderRequest,
    GroupOrderItemResponse,
    GroupOrderMemberSummary,
    GroupOrderPreviewResponse,
    GroupOrderResponse,
    OrderItemResponse,
    OrderResponse,
    PlaceGroupOrderRequest,
    UpdateGroupItemQuantityRequest,
    UpdateGroupPermissionsRequest,
)
from security import get_current_user
from ws_manager import persist_and_broadcast

router = APIRouter(prefix="/api/group-orders", tags=["Group Orders"])

GROUP_ORDER_TTL_HOURS = 2
MAX_MEMBER_ITEM_QTY = 20

_REMAINING_ETA_FRACTION: dict[str, float] = {
    "PLACED": 1.0,
    "ACCEPTED": 0.85,
    "PREPARING": 0.60,
    "OUT_FOR_DELIVERY": 0.25,
    "DELIVERED": 0.0,
    "CANCELLED": 0.0,
}


def _normalize_code(code: str) -> str:
    return code.strip().upper()


def _generate_group_code() -> str:
    return f"GRP-{secrets.token_hex(3).upper()}"


def _to_order_response(
    order: FoodOrder,
    restaurant_name: str,
    restaurant_image_url: str | None = None,
    dish_images: dict[str, str | None] | None = None,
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
        created_at=order.created_at,
        updated_at=order.updated_at,
        cancelled_at=order.cancelled_at,
    )


def _build_item_and_member_views(
    items_with_dishes: list[tuple[GroupOrderItem, Dish]],
) -> tuple[list[GroupOrderItemResponse], list[GroupOrderMemberSummary], int]:
    item_responses: list[GroupOrderItemResponse] = []
    member_totals: dict[str, dict[str, object]] = {}
    subtotal = 0

    for gi, dish in items_with_dishes:
        line_total = dish.price * gi.quantity
        subtotal += line_total
        item_responses.append(
            GroupOrderItemResponse(
                id=gi.id,
                member_user_id=gi.member_user_id,
                member_name=gi.member_name,
                member_diet=gi.member_diet,
                member_allergens=list(gi.member_allergens or []),
                dish_id=dish.id,
                dish_name=dish.name,
                veg_type=dish.veg_type,
                jain_friendly=dish.jain_friendly,
                unit_price=dish.price,
                quantity=gi.quantity,
                line_total=line_total,
                image_url=dish.image_url,
            )
        )
        entry = member_totals.get(gi.member_user_id)
        if entry is None:
            member_totals[gi.member_user_id] = {
                "member_user_id": gi.member_user_id,
                "member_name": gi.member_name,
                "member_diet": gi.member_diet,
                "member_allergens": list(gi.member_allergens or []),
                "item_count": gi.quantity,
                "subtotal": line_total,
            }
        else:
            entry["item_count"] = int(entry["item_count"]) + gi.quantity  # type: ignore[arg-type]
            entry["subtotal"] = int(entry["subtotal"]) + line_total  # type: ignore[arg-type]

    members = [
        GroupOrderMemberSummary(
            member_user_id=str(v["member_user_id"]),
            member_name=str(v["member_name"]),
            member_diet=str(v["member_diet"]),
            member_allergens=list(v["member_allergens"]),  # type: ignore[arg-type]
            item_count=int(v["item_count"]),  # type: ignore[arg-type]
            subtotal=int(v["subtotal"]),  # type: ignore[arg-type]
        )
        for v in member_totals.values()
    ]
    return item_responses, members, subtotal


async def _load_group_response(db: AsyncSession, group_code: str) -> GroupOrderResponse:
    norm_code = _normalize_code(group_code)
    group = (
        await db.execute(select(GroupOrder).where(GroupOrder.code == norm_code))
    ).scalar_one_or_none()
    if group is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Group order '{norm_code}' not found.",
        )

    rest: Optional[Restaurant] = None
    if group.restaurant_id:
        rest = (
            await db.execute(select(Restaurant).where(Restaurant.id == group.restaurant_id))
        ).scalar_one_or_none()

    rows = list(
        (
            await db.execute(
                select(GroupOrderItem, Dish)
                .join(Dish, GroupOrderItem.dish_id == Dish.id)
                .where(GroupOrderItem.group_code == norm_code)
                .order_by(GroupOrderItem.id.asc())
            )
        ).all()
    )
    items, members, subtotal = _build_item_and_member_views(rows)
    delivery_fee, taxes, total_amount = calculate_order_totals(subtotal)
    eta_minutes: Optional[int] = None
    if rest is not None and rows:
        max_prep = max(dish.prep_minutes for _gi, dish in rows)
        host = (
            await db.execute(select(TwiggyUser).where(TwiggyUser.id == group.host_user_id))
        ).scalar_one_or_none()
        if host is not None:
            _, _, eta_minutes = estimate_eta(
                prep_minutes=max_prep,
                rest_lat=rest.lat,
                rest_lng=rest.lng,
                user_lat=host.lat,
                user_lng=host.lng,
            )

    now = datetime.now(timezone.utc)
    return GroupOrderResponse(
        code=group.code,
        share_path=f"/group/{group.code}",
        host_user_id=group.host_user_id,
        title=group.title,
        city=group.city,
        restaurant_id=group.restaurant_id,
        restaurant_slug=rest.slug if rest else None,
        restaurant_name=rest.name if rest else None,
        restaurant_image_url=rest.image_url if rest else None,
        restaurant_is_open=rest.is_open if rest else None,
        status=group.status,
        allow_member_checkout=bool(getattr(group, "allow_member_checkout", True)),
        order_request_by_user_id=getattr(group, "order_request_by_user_id", None),
        order_request_by_name=getattr(group, "order_request_by_name", None),
        order_request_at=getattr(group, "order_request_at", None),
        confirmation_id=group.confirmation_id,
        placed_order_id=group.placed_order_id,
        item_count=sum(it.quantity for it in items),
        items=items,
        members=members,
        subtotal=subtotal,
        delivery_fee=delivery_fee,
        taxes=taxes,
        total_amount=total_amount,
        eta_minutes=eta_minutes,
        requires_high_value_confirm=total_amount > HIGH_VALUE_THRESHOLD_INR,
        is_expired=now > group.expires_at,
        expires_at=group.expires_at,
        created_at=group.created_at,
        updated_at=group.updated_at,
    )


def _assert_group_mutable(group: GroupOrder) -> None:
    now = datetime.now(timezone.utc)
    if now > group.expires_at:
        raise GuardrailError(
            error_code="GROUP_ORDER_EXPIRED",
            message=f"Group order '{group.code}' has expired (2-hour limit).",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    if group.status not in ("OPEN", "PREVIEWED"):
        raise GuardrailError(
            error_code="GROUP_ORDER_CLOSED",
            message=f"Group order '{group.code}' is already '{group.status}' and cannot be modified.",
            status_code=status.HTTP_409_CONFLICT,
            details={"code": group.code, "status": group.status},
        )


def _aggregate_items_for_hash(
    items_with_dishes: list[tuple[GroupOrderItem, Dish]],
) -> list[tuple[str, int, int]]:
    qty_by_dish: dict[str, int] = defaultdict(int)
    price_by_dish: dict[str, int] = {}
    for gi, dish in items_with_dishes:
        qty_by_dish[dish.id] += gi.quantity
        price_by_dish[dish.id] = dish.price
    return [(dish_id, qty, price_by_dish[dish_id]) for dish_id, qty in sorted(qty_by_dish.items())]


@router.get("", response_model=list[GroupOrderResponse])
async def list_my_group_orders(
    user: TwiggyUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> list[GroupOrderResponse]:
    """List all group orders hosted or joined by the authenticated user (newest first)."""
    joined_codes = list(
        (
            await db.execute(
                select(GroupOrderItem.group_code)
                .where(GroupOrderItem.member_user_id == user.id)
                .distinct()
            )
        )
        .scalars()
        .all()
    )
    stmt = select(GroupOrder).where(GroupOrder.host_user_id == user.id)
    if joined_codes:
        stmt = select(GroupOrder).where(
            (GroupOrder.host_user_id == user.id) | (GroupOrder.code.in_(joined_codes))
        )
    stmt = stmt.order_by(GroupOrder.updated_at.desc()).limit(30)
    groups = list((await db.execute(stmt)).scalars().all())
    return [await _load_group_response(db, g.code) for g in groups]


@router.post("", response_model=GroupOrderResponse, status_code=status.HTTP_201_CREATED)
async def create_group_order(
    req: CreateGroupOrderRequest,
    user: TwiggyUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> GroupOrderResponse:
    """Create a shareable group order session hosted by the authenticated user."""
    rest_id: Optional[str] = None
    if req.restaurant_id and req.restaurant_id.strip():
        candidate_id = req.restaurant_id.strip().upper()
        rest = (
            await db.execute(select(Restaurant).where(Restaurant.id == candidate_id))
        ).scalar_one_or_none()
        if rest is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Restaurant '{candidate_id}' not found.",
            )
        if not rest.is_open:
            raise GuardrailError(
                error_code="RESTAURANT_CLOSED",
                message=f"Restaurant '{rest.name}' ({rest.id}) is currently closed.",
                status_code=status.HTTP_400_BAD_REQUEST,
                details={"restaurant_id": rest.id, "restaurant_name": rest.name},
            )
        rest_id = rest.id

    code = _generate_group_code()
    for _ in range(5):
        exists = (
            await db.execute(select(GroupOrder.code).where(GroupOrder.code == code))
        ).scalar_one_or_none()
        if exists is None:
            break
        code = _generate_group_code()

    now = datetime.now(timezone.utc)
    group = GroupOrder(
        code=code,
        host_user_id=user.id,
        title=req.title.strip() or "Group Feast",
        city=user.city,
        restaurant_id=rest_id,
        status="OPEN",
        allow_member_checkout=bool(req.allow_member_checkout),
        confirmation_id=None,
        placed_order_id=None,
        expires_at=now + timedelta(hours=GROUP_ORDER_TTL_HOURS),
        created_at=now,
        updated_at=now,
    )
    db.add(group)
    await db.commit()
    return await _load_group_response(db, code)


@router.get("/{code}", response_model=GroupOrderResponse)
async def get_group_order(
    code: str,
    db: AsyncSession = Depends(get_db),
) -> GroupOrderResponse:
    """Public read by share code so friends can preview the group before signing in."""
    return await _load_group_response(db, code)


@router.post("/{code}/items", response_model=GroupOrderResponse)
async def add_group_order_item(
    code: str,
    req: AddGroupItemRequest,
    user: TwiggyUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> GroupOrderResponse:
    """Add an item as an authenticated member using their verified diet & allergen profile."""
    norm_code = _normalize_code(code)
    group = (
        await db.execute(
            select(GroupOrder).where(GroupOrder.code == norm_code).with_for_update()
        )
    ).scalar_one_or_none()
    if group is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Group order '{norm_code}' not found.",
        )
    _assert_group_mutable(group)

    dish_id = req.dish_id.strip().upper()
    row = (
        await db.execute(
            select(Dish, Restaurant)
            .join(Restaurant, Dish.restaurant_id == Restaurant.id)
            .where(Dish.id == dish_id)
        )
    ).one_or_none()
    if row is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Dish '{dish_id}' not found.",
        )
    dish, rest = row

    # Enforce restaurant open, dish available, and authenticated member's own diet/allergens
    safety = evaluate_dish_safety(
        user_diet=user.diet,
        user_allergens=user.allergens or [],
        dish=dish,
        restaurant=rest,
    )
    if not safety.is_safe:
        # Strictly keep safe alternatives locked to the group's restaurant once chosen (fixes cross-restaurant add bug!)
        alternatives = await find_safe_alternatives(
            db,
            user=user,
            restaurant_id=group.restaurant_id or rest.id,
            exclude_dish_id=dish.id,
            limit=3,
            same_restaurant_only=bool(group.restaurant_id),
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

    existing_items = list(
        (
            await db.execute(
                select(GroupOrderItem).where(GroupOrderItem.group_code == norm_code)
            )
        ).scalars().all()
    )

    # Single-restaurant consistency
    if group.restaurant_id and group.restaurant_id != rest.id and existing_items:
        if not req.replace_restaurant:
            curr_rest_name = (
                await db.execute(select(Restaurant.name).where(Restaurant.id == group.restaurant_id))
            ).scalar_one_or_none() or "the current restaurant"
            raise GuardrailError(
                error_code="DIFFERENT_RESTAURANT_IN_CART",
                message=(
                    f"This group order is locked to {curr_rest_name}. "
                    "Please pick a dish from the same restaurant, or ask the host to switch kitchens."
                ),
                status_code=status.HTTP_409_CONFLICT,
                details={
                    "current_restaurant_id": group.restaurant_id,
                    "current_restaurant_name": curr_rest_name,
                    "requested_restaurant_id": rest.id,
                    "requested_restaurant_name": rest.name,
                },
            )
        if user.id != group.host_user_id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Only the group host can replace the group's restaurant.",
            )
        for old_item in existing_items:
            await db.delete(old_item)
        existing_items = []

    group.restaurant_id = rest.id
    # Check if this member already added this dish
    matching = next(
        (it for it in existing_items if it.member_user_id == user.id and it.dish_id == dish.id),
        None,
    )
    if matching is not None:
        new_qty = matching.quantity + req.quantity
        if new_qty > MAX_MEMBER_ITEM_QTY:
            raise GuardrailError(
                error_code="MAX_QUANTITY_EXCEEDED",
                message=f"Quantity per member per dish cannot exceed {MAX_MEMBER_ITEM_QTY}.",
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        matching.quantity = new_qty
        matching.member_name = user.full_name
        matching.member_diet = user.diet
        matching.member_allergens = list(user.allergens or [])
    else:
        db.add(
            GroupOrderItem(
                group_code=norm_code,
                member_user_id=user.id,
                member_name=user.full_name,
                member_diet=user.diet,
                member_allergens=list(user.allergens or []),
                dish_id=dish.id,
                quantity=req.quantity,
                created_at=datetime.now(timezone.utc),
            )
        )

    # Any cart mutation invalidates any prior preview confirmation & resets status to OPEN
    group.confirmation_id = None
    group.status = "OPEN"
    group.updated_at = datetime.now(timezone.utc)
    await db.commit()

    resp = await _load_group_response(db, norm_code)
    if user.id != group.host_user_id:
        await persist_and_broadcast(
            db,
            channel=f"user:{group.host_user_id}",
            order_id=None,
            title=f"{user.full_name.split(' ')[0]} Added a Dish",
            message=f"{req.quantity}× {dish.name} was added to your group order '{group.title}' ({norm_code}).",
            event_type="group_item_added",
            payload={"code": norm_code, "dish_id": dish.id},
        )
    await persist_and_broadcast(
        db,
        channel=f"group:{norm_code}",
        order_id=None,
        title=f"Group Updated — {group.title}",
        message=f"{user.full_name} added {req.quantity}x {dish.name}.",
        event_type="group_updated",
        payload={
            "code": norm_code,
            "action": "item_added",
            "actor_user_id": user.id,
            "actor_name": user.full_name,
            "dish_id": dish.id,
            "item_count": resp.item_count,
            "total_amount": resp.total_amount,
            "status": resp.status,
        },
    )
    return resp


@router.patch("/{code}/items/{item_id}", response_model=GroupOrderResponse)
async def update_group_order_item_quantity(
    code: str,
    item_id: int,
    req: UpdateGroupItemQuantityRequest,
    user: TwiggyUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> GroupOrderResponse:
    """Update item quantity (item owner, host, or any member when allow_member_checkout is ON)."""
    norm_code = _normalize_code(code)
    group = (
        await db.execute(
            select(GroupOrder).where(GroupOrder.code == norm_code).with_for_update()
        )
    ).scalar_one_or_none()
    if group is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Group order '{norm_code}' not found.",
        )
    _assert_group_mutable(group)

    item = (
        await db.execute(
            select(GroupOrderItem).where(
                GroupOrderItem.id == item_id,
                GroupOrderItem.group_code == norm_code,
            )
        )
    ).scalar_one_or_none()
    if item is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Item {item_id} not found in group '{norm_code}'.",
        )

    is_host = user.id == group.host_user_id
    is_owner = item.member_user_id == user.id
    member_can_edit = bool(getattr(group, "allow_member_checkout", True))
    if not (is_host or is_owner or member_can_edit):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You don't have permission to edit this member's item.",
        )

    if req.quantity == 0:
        await db.delete(item)
        await db.flush()
        remaining = list(
            (
                await db.execute(
                    select(GroupOrderItem.id).where(GroupOrderItem.group_code == norm_code)
                )
            )
            .scalars()
            .all()
        )
        if not remaining:
            group.restaurant_id = None
        action_label = "item_removed"
        event_msg = f"{user.full_name} removed an item from the group order."
    else:
        item.quantity = req.quantity
        action_label = "quantity_updated"
        event_msg = f"{user.full_name} updated quantity to {req.quantity}x."

    group.confirmation_id = None
    group.status = "OPEN"
    group.updated_at = datetime.now(timezone.utc)
    await db.commit()

    resp = await _load_group_response(db, norm_code)
    await persist_and_broadcast(
        db,
        channel=f"group:{norm_code}",
        order_id=None,
        title=f"Group Updated — {group.title}",
        message=event_msg,
        event_type="group_updated",
        payload={
            "code": norm_code,
            "action": action_label,
            "actor_user_id": user.id,
            "actor_name": user.full_name,
            "item_id": item_id,
            "item_count": resp.item_count,
            "total_amount": resp.total_amount,
            "status": resp.status,
        },
    )
    return resp


@router.delete("/{code}/items/{item_id}", response_model=GroupOrderResponse)
async def remove_group_order_item(
    code: str,
    item_id: int,
    user: TwiggyUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> GroupOrderResponse:
    """Remove an item (item owner, host, or any member when allow_member_checkout is ON)."""
    norm_code = _normalize_code(code)
    group = (
        await db.execute(
            select(GroupOrder).where(GroupOrder.code == norm_code).with_for_update()
        )
    ).scalar_one_or_none()
    if group is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Group order '{norm_code}' not found.",
        )
    _assert_group_mutable(group)

    item = (
        await db.execute(
            select(GroupOrderItem).where(
                GroupOrderItem.id == item_id,
                GroupOrderItem.group_code == norm_code,
            )
        )
    ).scalar_one_or_none()
    if item is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Item {item_id} not found in group '{norm_code}'.",
        )

    is_host = user.id == group.host_user_id
    is_owner = item.member_user_id == user.id
    member_can_edit = bool(getattr(group, "allow_member_checkout", True))
    if not (is_host or is_owner or member_can_edit):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only the item owner or the group host can remove this item.",
        )

    await db.delete(item)
    await db.flush()

    remaining_count = list(
        (
            await db.execute(
                select(GroupOrderItem.id).where(GroupOrderItem.group_code == norm_code)
            )
        ).scalars().all()
    )
    if not remaining_count:
        group.restaurant_id = None

    group.confirmation_id = None
    group.status = "OPEN"
    group.updated_at = datetime.now(timezone.utc)
    await db.commit()

    resp = await _load_group_response(db, norm_code)
    await persist_and_broadcast(
        db,
        channel=f"group:{norm_code}",
        order_id=None,
        title=f"Group Updated — {group.title}",
        message=f"{user.full_name} removed an item from the group order.",
        event_type="group_updated",
        payload={
            "code": norm_code,
            "action": "item_removed",
            "actor_user_id": user.id,
            "actor_name": user.full_name,
            "removed_item_id": item_id,
            "item_count": resp.item_count,
            "total_amount": resp.total_amount,
            "status": resp.status,
        },
    )
    return resp


async def _validate_group_snapshot(
    db: AsyncSession,
    group: GroupOrder,
) -> tuple[Restaurant, list[tuple[GroupOrderItem, Dish]], int, int, int, int, str]:
    if not group.restaurant_id:
        raise GuardrailError(
            error_code="EMPTY_GROUP_ORDER",
            message="Group order has no items yet.",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    rows = list(
        (
            await db.execute(
                select(GroupOrderItem, Dish)
                .join(Dish, GroupOrderItem.dish_id == Dish.id)
                .where(GroupOrderItem.group_code == group.code)
                .order_by(GroupOrderItem.id.asc())
            )
        ).all()
    )
    if not rows:
        raise GuardrailError(
            error_code="EMPTY_GROUP_ORDER",
            message="Group order has no items yet.",
            status_code=status.HTTP_400_BAD_REQUEST,
        )

    rest = (
        await db.execute(select(Restaurant).where(Restaurant.id == group.restaurant_id))
    ).scalar_one_or_none()
    if rest is None:
        raise GuardrailError(
            error_code="RESTAURANT_NOT_FOUND",
            message=f"Restaurant '{group.restaurant_id}' no longer exists.",
            status_code=status.HTTP_404_NOT_FOUND,
        )
    if not rest.is_open:
        raise GuardrailError(
            error_code="RESTAURANT_CLOSED",
            message=f"Restaurant '{rest.name}' ({rest.id}) is currently closed.",
            status_code=status.HTTP_400_BAD_REQUEST,
            details={"restaurant_id": rest.id, "restaurant_name": rest.name},
        )

    # Re-verify every member's saved dietary & allergen safety
    for gi, dish in rows:
        safety = evaluate_dish_safety(
            user_diet=gi.member_diet,
            user_allergens=gi.member_allergens or [],
            dish=dish,
            restaurant=rest,
        )
        if not safety.is_safe:
            raise GuardrailError(
                error_code=safety.error_code or "SAFETY_VIOLATION",
                message=f"[{gi.member_name}] " + " ".join(safety.blocked_reasons),
                status_code=status.HTTP_400_BAD_REQUEST,
                details={
                    "member_user_id": gi.member_user_id,
                    "member_name": gi.member_name,
                    "dish_id": dish.id,
                    "dish_name": dish.name,
                    "blocked_reasons": safety.blocked_reasons,
                    "matched_allergens": safety.matched_allergens,
                },
            )

    subtotal = sum(dish.price * gi.quantity for gi, dish in rows)
    delivery_fee, taxes, total_amount = calculate_order_totals(subtotal)
    cart_hash = compute_cart_hash(rest.id, _aggregate_items_for_hash(rows))
    return rest, rows, subtotal, delivery_fee, taxes, total_amount, cart_hash


@router.patch("/{code}/permissions", response_model=GroupOrderResponse)
async def update_group_permissions(
    code: str,
    req: UpdateGroupPermissionsRequest,
    user: TwiggyUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> GroupOrderResponse:
    """Host-only toggle allowing/disallowing group members to place the order."""
    norm_code = _normalize_code(code)
    group = (
        await db.execute(
            select(GroupOrder).where(GroupOrder.code == norm_code).with_for_update()
        )
    ).scalar_one_or_none()
    if group is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Group order '{norm_code}' not found.",
        )
    if user.id != group.host_user_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only the group host can change checkout permissions.",
        )
    _assert_group_mutable(group)
    group.allow_member_checkout = bool(req.allow_member_checkout)
    group.updated_at = datetime.now(timezone.utc)
    await db.commit()

    resp = await _load_group_response(db, norm_code)
    await persist_and_broadcast(
        db,
        channel=f"group:{norm_code}",
        order_id=None,
        title=f"Permissions Updated — {group.title}",
        message=(
            "Host allowed any member to place the group order."
            if group.allow_member_checkout
            else "Host restricted checkout to host-only."
        ),
        event_type="group_updated",
        payload={
            "code": norm_code,
            "action": "permissions_updated",
            "allow_member_checkout": group.allow_member_checkout,
        },
    )
    return resp


@router.post("/{code}/request-order", response_model=GroupOrderResponse)
async def request_host_to_order(
    code: str,
    user: TwiggyUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> GroupOrderResponse:
    """Allow a non-host member to notify the host that they are ready to place the order."""
    norm_code = _normalize_code(code)
    group = (
        await db.execute(
            select(GroupOrder).where(GroupOrder.code == norm_code).with_for_update()
        )
    ).scalar_one_or_none()
    if group is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Group order '{norm_code}' not found.",
        )
    _assert_group_mutable(group)

    now = datetime.now(timezone.utc)
    group.order_request_by_user_id = user.id
    group.order_request_by_name = user.full_name
    group.order_request_at = now
    group.updated_at = now
    await db.commit()

    resp = await _load_group_response(db, norm_code)
    await persist_and_broadcast(
        db,
        channel=f"user:{group.host_user_id}",
        order_id=None,
        title=f"Ready to Order — {group.title}",
        message=f"{user.full_name} has requested you to place group order {norm_code}.",
        event_type="group_order_requested",
        payload={
            "code": norm_code,
            "requested_by_user_id": user.id,
            "requested_by_name": user.full_name,
        },
    )
    await persist_and_broadcast(
        db,
        channel=f"group:{norm_code}",
        order_id=None,
        title=f"Ready to Order — {group.title}",
        message=f"{user.full_name} asked you to place the group order!",
        event_type="group_order_requested",
        payload={
            "code": norm_code,
            "requested_by_user_id": user.id,
            "requested_by_name": user.full_name,
        },
    )
    return resp


@router.post("/{code}/preview", response_model=GroupOrderPreviewResponse)
async def preview_group_order(
    code: str,
    user: TwiggyUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> GroupOrderPreviewResponse:
    """Preview creating a real cart-hash-bound OrderConfirmation (host or allowed member)."""
    norm_code = _normalize_code(code)
    group = (
        await db.execute(
            select(GroupOrder).where(GroupOrder.code == norm_code).with_for_update()
        )
    ).scalar_one_or_none()
    if group is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Group order '{norm_code}' not found.",
        )
    is_host = user.id == group.host_user_id
    if not is_host and not bool(getattr(group, "allow_member_checkout", True)):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only the group host can preview and place this group order. Click 'Ask Host to Order' to request permission.",
        )
    _assert_group_mutable(group)

    rest, rows, subtotal, delivery_fee, taxes, total_amount, cart_hash = (
        await _validate_group_snapshot(db, group)
    )
    max_prep = max(dish.prep_minutes for _gi, dish in rows)
    _dist_km, _travel_min, eta_minutes, eta_source = await estimate_road_eta(
        prep_minutes=max_prep,
        rest_lat=rest.lat,
        rest_lng=rest.lng,
        user_lat=user.lat,
        user_lng=user.lng,
    )

    now = datetime.now(timezone.utc)
    expires_at = now + timedelta(minutes=CONFIRMATION_TTL_MINUTES)
    delivery_address = (
        user.address.strip()
        if user.address and user.address.strip()
        else default_address_for_city(user.city)
    )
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
    await db.flush()

    group.confirmation_id = conf.id
    group.status = "PREVIEWED"
    group.updated_at = now
    await db.commit()

    items, members, _ = _build_item_and_member_views(rows)
    warnings: list[str] = []
    if requires_high_value:
        warnings.append(
            f"HIGH-VALUE GROUP ORDER: Total ₹{total_amount} exceeds ₹{HIGH_VALUE_THRESHOLD_INR}. "
            "Confirm explicitly a second time (high_value_confirmed=true) to place this order."
        )

    return GroupOrderPreviewResponse(
        code=group.code,
        confirmation_id=conf.id,
        expires_at=conf.expires_at,
        restaurant_id=rest.id,
        restaurant_slug=rest.slug,
        restaurant_name=rest.name,
        restaurant_image_url=rest.image_url,
        members=members,
        items=items,
        subtotal=subtotal,
        delivery_fee=delivery_fee,
        taxes=taxes,
        total_amount=total_amount,
        eta_minutes=eta_minutes,
        eta_source=eta_source,
        delivery_address=delivery_address,
        requires_high_value_confirm=requires_high_value,
        high_value_threshold_inr=HIGH_VALUE_THRESHOLD_INR,
        warnings=warnings,
    )


@router.post("/{code}/place", response_model=OrderResponse, status_code=status.HTTP_201_CREATED)
async def place_group_order(
    code: str,
    req: PlaceGroupOrderRequest,
    user: TwiggyUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> OrderResponse:
    """Atomic placement converting the group order into a live FoodOrder (host or allowed member)."""
    norm_code = _normalize_code(code)
    group = (
        await db.execute(
            select(GroupOrder).where(GroupOrder.code == norm_code).with_for_update()
        )
    ).scalar_one_or_none()
    if group is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Group order '{norm_code}' not found.",
        )
    is_host = user.id == group.host_user_id
    if not is_host and not bool(getattr(group, "allow_member_checkout", True)):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only the group host can place this group order.",
        )
    _assert_group_mutable(group)

    conf_id = req.confirmation_id.strip()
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
            message="Invalid confirmation_id. Preview the group order first.",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    if conf.user_id != user.id:
        raise GuardrailError(
            error_code="CONFIRMATION_FORBIDDEN",
            message="This confirmation_id does not belong to your account.",
            status_code=status.HTTP_403_FORBIDDEN,
        )
    if group.confirmation_id != conf.id:
        raise GuardrailError(
            error_code="CONFIRMATION_MISMATCH",
            message="This confirmation_id is stale or does not match this group order. Preview again.",
            status_code=status.HTTP_409_CONFLICT,
        )
    if conf.used_at is not None:
        raise GuardrailError(
            error_code="CONFIRMATION_ALREADY_USED",
            message="This confirmation_id has already been used.",
            status_code=status.HTTP_409_CONFLICT,
        )
    now = datetime.now(timezone.utc)
    if now > conf.expires_at:
        raise GuardrailError(
            error_code="CONFIRMATION_EXPIRED",
            message="This confirmation_id has expired (5-minute limit). Preview again.",
            status_code=status.HTTP_400_BAD_REQUEST,
        )

    rest, rows, subtotal, delivery_fee, taxes, total_amount, current_hash = (
        await _validate_group_snapshot(db, group)
    )
    if not hmac.compare_digest(current_hash, conf.cart_hash):
        raise GuardrailError(
            error_code="CART_MODIFIED_AFTER_PREVIEW",
            message="Group items changed after preview. Please preview again.",
            status_code=status.HTTP_409_CONFLICT,
        )

    if total_amount > HIGH_VALUE_THRESHOLD_INR and not req.high_value_confirmed:
        raise GuardrailError(
            error_code="HIGH_VALUE_RECONFIRM_REQUIRED",
            message=(
                f"Group order total is ₹{total_amount}, which exceeds ₹{HIGH_VALUE_THRESHOLD_INR}. "
                "Please explicitly confirm a second time (high_value_confirmed=true)."
            ),
            status_code=status.HTTP_409_CONFLICT,
            details={
                "confirmation_id": conf.id,
                "total_amount": total_amount,
                "high_value_threshold_inr": HIGH_VALUE_THRESHOLD_INR,
            },
        )

    # Aggregate identical dishes into FoodOrderItem rows
    dish_map: dict[str, tuple[Dish, int]] = {}
    for gi, dish in rows:
        prev = dish_map.get(dish.id)
        if prev is None:
            dish_map[dish.id] = (dish, gi.quantity)
        else:
            dish_map[dish.id] = (dish, prev[1] + gi.quantity)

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
                "note": f"Group order {group.code} placed at {rest.name}.",
            }
        ],
        subtotal=subtotal,
        delivery_fee=delivery_fee,
        taxes=taxes,
        total_amount=total_amount,
        eta_minutes=conf.eta_minutes,
        delivery_address=conf.delivery_address,
        created_at=now,
        updated_at=now,
    )
    db.add(order)
    await db.flush()

    for dish_id in sorted(dish_map.keys()):
        dish, qty = dish_map[dish_id]
        db.add(
            FoodOrderItem(
                order_id=order.id,
                dish_id=dish.id,
                dish_name=dish.name,
                unit_price=dish.price,
                quantity=qty,
                line_total=dish.price * qty,
            )
        )

    group.status = "PLACED"
    group.placed_order_id = order.id
    group.updated_at = now
    await db.commit()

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
        title=f"Group Order Confirmed — {rest.name}",
        message=(
            f"Thank you! Group order {group.code} → {loaded_order.id} (₹{total_amount}) has been placed. "
            f"Estimated arrival in ~{conf.eta_minutes} mins."
        ),
        event_type="order_placed",
        payload={
            "order_id": loaded_order.id,
            "group_code": group.code,
            "restaurant_id": rest.id,
            "restaurant_name": rest.name,
            "status": loaded_order.status,
            "total_amount": total_amount,
            "eta_minutes": conf.eta_minutes,
        },
    )
    # Notify every other participating member in the group + the restaurant partner!
    other_member_ids = sorted({gi.member_user_id for gi, _d in rows if gi.member_user_id != user.id})
    for member_id in other_member_ids:
        await persist_and_broadcast(
            db,
            channel=f"user:{member_id}",
            order_id=loaded_order.id,
            title=f"Group Order Confirmed — {group.title}",
            message=f"{user.full_name} placed your group order {group.code} from {rest.name} (₹{total_amount}).",
            event_type="group_order_placed",
            payload={
                "code": norm_code,
                "order_id": loaded_order.id,
                "status": "PLACED",
                "total_amount": total_amount,
                "eta_minutes": conf.eta_minutes,
            },
        )
    await persist_and_broadcast(
        db,
        channel=f"partner:{rest.id}",
        order_id=loaded_order.id,
        title=f"Group Order Received ({loaded_order.id})",
        message=f"{group.title} ({len(other_member_ids) + 1} diners, ₹{total_amount}) has been placed. Kindly begin preparation.",
        event_type="partner_new_order",
        payload={
            "order_id": loaded_order.id,
            "group_code": group.code,
            "restaurant_id": rest.id,
            "total_amount": total_amount,
            "tab": "orders",
        },
    )
    await persist_and_broadcast(
        db,
        channel=f"group:{norm_code}",
        order_id=loaded_order.id,
        title=f"Group Order Placed — {group.title}",
        message=f"{user.full_name} placed order {loaded_order.id} (₹{total_amount})!",
        event_type="group_order_placed",
        payload={
            "code": norm_code,
            "order_id": loaded_order.id,
            "status": "PLACED",
            "total_amount": total_amount,
            "eta_minutes": conf.eta_minutes,
        },
    )

    dish_images = {dish.id: dish.image_url for _gi, dish in rows}
    return _to_order_response(loaded_order, rest.name, rest.image_url, dish_images)


@router.post("/{code}/cancel", response_model=GroupOrderResponse)
async def cancel_group_order(
    code: str,
    user: TwiggyUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> GroupOrderResponse:
    """Host-only cancellation of an OPEN or PREVIEWED group order."""
    norm_code = _normalize_code(code)
    group = (
        await db.execute(
            select(GroupOrder).where(GroupOrder.code == norm_code).with_for_update()
        )
    ).scalar_one_or_none()
    if group is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Group order '{norm_code}' not found.",
        )
    if user.id != group.host_user_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only the group host can cancel this group order.",
        )
    if group.status not in ("OPEN", "PREVIEWED"):
        raise GuardrailError(
            error_code="GROUP_ORDER_NOT_CANCELLABLE",
            message=f"Group order '{norm_code}' is already '{group.status}'.",
            status_code=status.HTTP_409_CONFLICT,
            details={"code": norm_code, "status": group.status},
        )

    group.status = "CANCELLED"
    group.confirmation_id = None
    group.updated_at = datetime.now(timezone.utc)
    await db.commit()

    resp = await _load_group_response(db, norm_code)
    await persist_and_broadcast(
        db,
        channel=f"group:{norm_code}",
        order_id=None,
        title=f"Group Order Cancelled — {group.title}",
        message=f"Host {user.full_name} cancelled group order {norm_code}.",
        event_type="group_cancelled",
        payload={"code": norm_code, "status": "CANCELLED"},
    )
    return resp
