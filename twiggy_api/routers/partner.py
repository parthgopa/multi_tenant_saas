"""Restaurant Partner Ops REST endpoints (strictly isolated to partner_restaurant_id)."""

from __future__ import annotations

import hashlib
import io
import math
import re
import secrets
from datetime import datetime, timedelta, timezone
from typing import Literal, Optional

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile, status
from PIL import Image, ImageOps
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import asc, desc, func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from database import get_db
from guardrails import normalize_allergens
from models import (
    CartItem,
    Dish,
    DishReview,
    FoodOrder,
    FoodOrderItem,
    GroupOrderItem,
    PartnerPendingAction,
    Restaurant,
    TwiggyMedia,
    TwiggyUser,
)
from routers.orders import _load_dish_images, _to_order_response
from schemas import OrderResponse
from security import get_current_partner
from simulator import STATUS_MESSAGES
from ws_manager import persist_and_broadcast

router = APIRouter(prefix="/api/partner", tags=["Partner Ops"])

MAX_DISH_IMAGE_BYTES = 5 * 1024 * 1024  # 5 MB
DELETE_ACTION_TTL_MINUTES = 10
_DISH_NUM_RE = re.compile(r"^D(\d+)$")


class ToggleRestaurantStatusRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    is_open: bool


class UpdatePartnerRestaurantRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Optional[str] = Field(default=None, min_length=2, max_length=160)
    cuisine: Optional[str] = Field(default=None, min_length=2, max_length=64)
    city: Optional[str] = Field(default=None, min_length=2, max_length=64)
    open_hours: Optional[str] = Field(default=None, min_length=3, max_length=32)
    price_band: Optional[int] = Field(default=None, ge=1, le=4)
    description: Optional[str] = Field(default=None, max_length=500)
    auto_order_status: Optional[bool] = None


class ManualOrderStatusRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: Literal["ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"]
    note: Optional[str] = Field(default=None, max_length=240)


class ToggleDishAvailabilityRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    is_available: bool


class CreatePartnerDishRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=2, max_length=200)
    veg_type: Literal["veg", "egg", "nonveg"] = "veg"
    jain_friendly: bool = False
    spice_level: int = Field(default=1, ge=0, le=5)
    allergens: list[str] = Field(default_factory=list)
    price: int = Field(gt=0, le=50000)
    prep_minutes: int = Field(default=15, ge=1, le=240)
    is_available: bool = True
    image_url: Optional[str] = Field(default=None, max_length=255)


class UpdatePartnerDishRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Optional[str] = Field(default=None, min_length=2, max_length=200)
    veg_type: Optional[Literal["veg", "egg", "nonveg"]] = None
    jain_friendly: Optional[bool] = None
    spice_level: Optional[int] = Field(default=None, ge=0, le=5)
    allergens: Optional[list[str]] = None
    price: Optional[int] = Field(default=None, gt=0, le=50000)
    prep_minutes: Optional[int] = Field(default=None, ge=1, le=240)
    is_available: Optional[bool] = None
    image_url: Optional[str] = Field(default=None, max_length=255)


class DeleteDishRequestBody(BaseModel):
    model_config = ConfigDict(extra="ignore")
    reason: str = Field(default="", max_length=300)


def _serialize_partner_dish(dish: Dish) -> dict:
    return {
        "id": dish.id,
        "restaurant_id": dish.restaurant_id,
        "name": dish.name,
        "veg_type": dish.veg_type,
        "jain_friendly": dish.jain_friendly,
        "spice_level": dish.spice_level,
        "allergens": list(dish.allergens or []),
        "price": dish.price,
        "prep_minutes": dish.prep_minutes,
        "rating": dish.rating,
        "is_available": dish.is_available,
        "image_url": dish.image_url,
    }


def _serialize_pending_action(action: PartnerPendingAction) -> dict:
    return {
        "action_id": action.id,
        "restaurant_id": action.restaurant_id,
        "action_type": action.action_type,
        "target_id": action.target_id,
        "summary": action.summary,
        "payload": dict(action.payload or {}),
        "status": action.status,
        "created_at": action.created_at.isoformat(),
        "expires_at": action.expires_at.isoformat(),
        "resolved_at": action.resolved_at.isoformat() if action.resolved_at else None,
    }


async def _get_owned_dish_or_403(db: AsyncSession, partner: TwiggyUser, dish_id: str) -> Dish:
    did = dish_id.strip().upper()
    dish = (await db.execute(select(Dish).where(Dish.id == did))).scalar_one_or_none()
    if dish is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Dish '{did}' not found.")
    if dish.restaurant_id != partner.partner_restaurant_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You can only modify dishes belonging to your own restaurant.",
        )
    return dish


async def _generate_next_dish_id(db: AsyncSession) -> str:
    ids = (await db.execute(select(Dish.id))).scalars().all()
    max_num = 3000
    for did in ids:
        m = _DISH_NUM_RE.match(str(did))
        if m:
            max_num = max(max_num, int(m.group(1)))
    return f"D{max_num + 1:04d}"


def _compress_dish_upload(raw: bytes) -> tuple[bytes, int, int]:
    """Validate, center-crop, and compress uploaded dish image into crisp 560×420 WebP."""
    try:
        with Image.open(io.BytesIO(raw)) as img:
            img = ImageOps.exif_transpose(img)
            if img.mode not in ("RGB", "RGBA"):
                img = img.convert("RGB")
            if img.mode == "RGBA":
                bg = Image.new("RGB", img.size, (250, 247, 242))
                bg.paste(img, mask=img.split()[-1])
                img = bg
            fitted = ImageOps.fit(img, (560, 420), method=Image.Resampling.LANCZOS, centering=(0.5, 0.5))
            buf = io.BytesIO()
            fitted.save(buf, format="WEBP", quality=82, method=6)
            return buf.getvalue(), fitted.width, fitted.height
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Uploaded file is not a valid image (supported: JPEG, PNG, WebP).",
        ) from exc


async def _execute_delete_dish(db: AsyncSession, dish: Dish) -> dict:
    """Safely remove dish references in carts/group carts/reviews if needed, keeping order history intact."""
    order_ref = (
        await db.execute(select(FoodOrderItem.id).where(FoodOrderItem.dish_id == dish.id).limit(1))
    ).scalar_one_or_none()
    if order_ref is not None:
        # Preserve historical order line-items cleanly by failing with a clear explanation instead of DB FK crash
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                f"Cannot permanently delete '{dish.name}' ({dish.id}) because it appears in past customer orders. "
                "Mark it Out of Stock instead to hide it from ordering."
            ),
        )
    # Remove non-historical transient cart/group references
    for model in (CartItem, GroupOrderItem, DishReview):
        rows = (await db.execute(select(model).where(model.dish_id == dish.id))).scalars().all()
        for row in rows:
            await db.delete(row)
    deleted_info = {"dish_id": dish.id, "name": dish.name, "restaurant_id": dish.restaurant_id}
    await db.delete(dish)
    await db.flush()
    return deleted_info


@router.get("/restaurant")
async def get_partner_restaurant(
    partner: TwiggyUser = Depends(get_current_partner),
    db: AsyncSession = Depends(get_db),
) -> dict:
    rest = (
        await db.execute(select(Restaurant).where(Restaurant.id == partner.partner_restaurant_id))
    ).scalar_one_or_none()
    if rest is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Partner restaurant not found.")
    return {
        "id": rest.id,
        "slug": rest.slug,
        "name": rest.name,
        "city": rest.city,
        "cuisine": rest.cuisine,
        "description": rest.description,
        "is_open": rest.is_open,
        "auto_order_status": bool(rest.auto_order_status),
        "open_hours": rest.open_hours,
        "price_band": rest.price_band,
        "rating": rest.rating,
        "image_url": rest.image_url,
    }


@router.patch("/restaurant")
async def update_partner_restaurant(
    req: UpdatePartnerRestaurantRequest,
    partner: TwiggyUser = Depends(get_current_partner),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Update restaurant profile settings (open hours, price tier, description, Auto vs Manual order mode)."""
    rest = (
        await db.execute(select(Restaurant).where(Restaurant.id == partner.partner_restaurant_id))
    ).scalar_one_or_none()
    if rest is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Partner restaurant not found.")

    if req.name is not None:
        rest.name = req.name.strip()
    if req.cuisine is not None:
        rest.cuisine = req.cuisine.strip()
    if req.city is not None:
        rest.city = req.city.strip()
    if req.open_hours is not None:
        rest.open_hours = req.open_hours.strip()
    if req.price_band is not None:
        rest.price_band = req.price_band
    if req.description is not None:
        rest.description = req.description.strip()
    auto_changed = req.auto_order_status is not None and bool(req.auto_order_status) != bool(rest.auto_order_status)
    if req.auto_order_status is not None:
        rest.auto_order_status = bool(req.auto_order_status)

    await db.commit()
    await db.refresh(rest)

    if auto_changed:
        await persist_and_broadcast(
            db,
            channel=f"partner:{rest.id}",
            order_id=None,
            title=(
                "Order Status Mode: Automatic"
                if rest.auto_order_status
                else "Order Status Mode: Manual"
            ),
            message=(
                "Orders will now advance automatically across kitchen stages."
                if rest.auto_order_status
                else "Auto-progression is paused. Update each order status manually from Live Orders."
            ),
            event_type="restaurant_status_changed",
            payload={"auto_order_status": bool(rest.auto_order_status), "tab": "orders"},
        )

    return {
        "id": rest.id,
        "slug": rest.slug,
        "name": rest.name,
        "city": rest.city,
        "cuisine": rest.cuisine,
        "description": rest.description,
        "is_open": rest.is_open,
        "auto_order_status": bool(rest.auto_order_status),
        "open_hours": rest.open_hours,
        "price_band": rest.price_band,
        "rating": rest.rating,
        "image_url": rest.image_url,
    }


@router.patch("/restaurant/status")
async def set_partner_restaurant_status(
    req: ToggleRestaurantStatusRequest,
    partner: TwiggyUser = Depends(get_current_partner),
    db: AsyncSession = Depends(get_db),
) -> dict:
    rest = (
        await db.execute(select(Restaurant).where(Restaurant.id == partner.partner_restaurant_id))
    ).scalar_one_or_none()
    if rest is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Partner restaurant not found.")
    rest.is_open = req.is_open
    await db.commit()
    await persist_and_broadcast(
        db,
        channel=f"partner:{rest.id}",
        order_id=None,
        title=(
            "Kitchen Is Open for Business"
            if rest.is_open
            else "Kitchen Is Temporarily Closed"
        ),
        message=(
            f"{rest.name} is now live and accepting customer orders."
            if rest.is_open
            else f"{rest.name} is paused and not accepting new orders right now."
        ),
        event_type="restaurant_status_changed",
        payload={"is_open": rest.is_open, "tab": "orders"},
    )
    return {"restaurant_id": rest.id, "name": rest.name, "is_open": rest.is_open}


@router.get("/dishes")
async def list_partner_dishes(
    search: Optional[str] = Query(default=None, max_length=120),
    availability: Literal["all", "in_stock", "out_of_stock"] = Query(default="all"),
    veg_type: Optional[Literal["veg", "egg", "nonveg"]] = Query(default=None),
    sort_by: Literal["name", "price", "rating", "prep_minutes", "id"] = Query(default="id"),
    sort_dir: Literal["asc", "desc"] = Query(default="asc"),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=10, ge=1, le=50),
    partner: TwiggyUser = Depends(get_current_partner),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Paginated, filterable partner menu management table."""
    rid = str(partner.partner_restaurant_id)
    base_where = [Dish.restaurant_id == rid]

    in_stock_count = int(
        (
            await db.execute(
                select(func.count()).select_from(Dish).where(Dish.restaurant_id == rid, Dish.is_available.is_(True))
            )
        ).scalar_one()
    )
    out_of_stock_count = int(
        (
            await db.execute(
                select(func.count()).select_from(Dish).where(Dish.restaurant_id == rid, Dish.is_available.is_(False))
            )
        ).scalar_one()
    )

    if search and search.strip():
        q = f"%{search.strip()}%"
        base_where.append(Dish.name.ilike(q) | Dish.id.ilike(q))
    if availability == "in_stock":
        base_where.append(Dish.is_available.is_(True))
    elif availability == "out_of_stock":
        base_where.append(Dish.is_available.is_(False))
    if veg_type:
        base_where.append(Dish.veg_type == veg_type)

    total = int(
        (await db.execute(select(func.count()).select_from(Dish).where(*base_where))).scalar_one()
    )
    col_map = {
        "name": Dish.name,
        "price": Dish.price,
        "rating": Dish.rating,
        "prep_minutes": Dish.prep_minutes,
        "id": Dish.id,
    }
    sort_col = col_map[sort_by]
    order_clause = desc(sort_col) if sort_dir == "desc" else asc(sort_col)

    dishes = list(
        (
            await db.execute(
                select(Dish)
                .where(*base_where)
                .order_by(order_clause, Dish.id.asc())
                .offset((page - 1) * page_size)
                .limit(page_size)
            )
        )
        .scalars()
        .all()
    )

    return {
        "items": [_serialize_partner_dish(d) for d in dishes],
        "total": total,
        "page": page,
        "page_size": page_size,
        "total_pages": max(1, math.ceil(total / page_size)) if total else 1,
        "in_stock_count": in_stock_count,
        "out_of_stock_count": out_of_stock_count,
    }


@router.post("/dishes", status_code=status.HTTP_201_CREATED)
async def create_partner_dish(
    req: CreatePartnerDishRequest,
    partner: TwiggyUser = Depends(get_current_partner),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Create a new dish strictly under the partner's restaurant."""
    rid = str(partner.partner_restaurant_id)
    new_id = await _generate_next_dish_id(db)
    dish = Dish(
        id=new_id,
        restaurant_id=rid,
        name=req.name.strip(),
        veg_type=req.veg_type,
        jain_friendly=bool(req.jain_friendly and req.veg_type == "veg"),
        spice_level=req.spice_level,
        allergens=normalize_allergens(req.allergens),
        price=req.price,
        prep_minutes=req.prep_minutes,
        rating=0.0,
        is_available=req.is_available,
        image_url=req.image_url.strip() if req.image_url else None,
    )
    db.add(dish)
    await db.commit()
    await db.refresh(dish)
    await persist_and_broadcast(
        db,
        channel=f"partner:{rid}",
        order_id=None,
        title=f"New Dish Added — {dish.name}",
        message=f"{dish.name} (₹{dish.price}) has been added and is now live on your menu.",
        event_type="menu_updated",
        payload={"dish_id": dish.id, "tab": "menu"},
    )
    return _serialize_partner_dish(dish)


@router.patch("/dishes/{dish_id}")
async def update_partner_dish(
    dish_id: str,
    req: UpdatePartnerDishRequest,
    partner: TwiggyUser = Depends(get_current_partner),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Update any editable dish field (name, price, veg/jain, spice, allergens, prep time, availability, image)."""
    dish = await _get_owned_dish_or_403(db, partner, dish_id)

    if req.name is not None:
        dish.name = req.name.strip()
    if req.veg_type is not None:
        dish.veg_type = req.veg_type
        if req.veg_type != "veg":
            dish.jain_friendly = False
    if req.jain_friendly is not None:
        dish.jain_friendly = bool(req.jain_friendly and dish.veg_type == "veg")
    if req.spice_level is not None:
        dish.spice_level = req.spice_level
    if req.allergens is not None:
        dish.allergens = normalize_allergens(req.allergens)
    if req.price is not None:
        dish.price = req.price
    if req.prep_minutes is not None:
        dish.prep_minutes = req.prep_minutes
    if req.is_available is not None:
        dish.is_available = req.is_available
    if req.image_url is not None:
        dish.image_url = req.image_url.strip() or None

    await db.commit()
    await db.refresh(dish)
    await persist_and_broadcast(
        db,
        channel=f"partner:{dish.restaurant_id}",
        order_id=None,
        title=f"Dish Updated — {dish.name}",
        message=f"Details for {dish.name} (₹{dish.price}) have been saved.",
        event_type="menu_updated",
        payload={"dish_id": dish.id, "tab": "menu"},
    )
    return _serialize_partner_dish(dish)


@router.post("/dishes/{dish_id}/image")
async def upload_partner_dish_image(
    dish_id: str,
    image: UploadFile = File(...),
    partner: TwiggyUser = Depends(get_current_partner),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Upload & compress a dish photo (<=5 MB) directly into PostgreSQL `twiggy_media` as WebP."""
    dish = await _get_owned_dish_or_403(db, partner, dish_id)
    raw = await image.read(MAX_DISH_IMAGE_BYTES + 1)
    if not raw:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Uploaded image is empty.")
    if len(raw) > MAX_DISH_IMAGE_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail="Image exceeds the 5 MB upload limit.",
        )

    webp_bytes, width, height = _compress_dish_upload(raw)
    sha = hashlib.sha256(webp_bytes).hexdigest()
    media_id = f"dish_{dish.id.lower()}_{sha[:8]}"

    stmt = pg_insert(TwiggyMedia).values(
        id=media_id,
        kind="dish",
        label=dish.name,
        content_type="image/webp",
        data=webp_bytes,
        width=width,
        height=height,
        size_bytes=len(webp_bytes),
        sha256=sha,
        source_url="partner_upload",
    )
    stmt = stmt.on_conflict_do_update(
        index_elements=[TwiggyMedia.id],
        set_={
            "label": stmt.excluded.label,
            "data": stmt.excluded.data,
            "width": stmt.excluded.width,
            "height": stmt.excluded.height,
            "size_bytes": stmt.excluded.size_bytes,
            "sha256": stmt.excluded.sha256,
        },
    )
    await db.execute(stmt)
    dish.image_url = f"/api/media/{media_id}"
    await db.commit()
    await db.refresh(dish)
    await persist_and_broadcast(
        db,
        channel=f"partner:{dish.restaurant_id}",
        order_id=None,
        title=f"Dish Photo Updated — {dish.name}",
        message=f"The new WebP photograph for {dish.name} is now live on your menu.",
        event_type="menu_updated",
        payload={"dish_id": dish.id, "tab": "menu"},
    )
    return _serialize_partner_dish(dish)


@router.patch("/dishes/{dish_id}/availability")
async def toggle_partner_dish_availability(
    dish_id: str,
    req: ToggleDishAvailabilityRequest,
    partner: TwiggyUser = Depends(get_current_partner),
    db: AsyncSession = Depends(get_db),
) -> dict:
    dish = await _get_owned_dish_or_403(db, partner, dish_id)
    dish.is_available = req.is_available
    await db.commit()
    await persist_and_broadcast(
        db,
        channel=f"partner:{dish.restaurant_id}",
        order_id=None,
        title=(
            f"Dish Marked In Stock — {dish.name}"
            if dish.is_available
            else f"Dish Marked Out of Stock — {dish.name}"
        ),
        message=(
            f"{dish.name} is now visible and available for customer orders."
            if dish.is_available
            else f"{dish.name} is temporarily paused on your menu."
        ),
        event_type="menu_updated",
        payload={"dish_id": dish.id, "is_available": dish.is_available, "tab": "menu"},
    )
    return {
        "dish_id": dish.id,
        "restaurant_id": dish.restaurant_id,
        "name": dish.name,
        "is_available": dish.is_available,
    }


@router.post("/dishes/{dish_id}/delete-request", status_code=status.HTTP_201_CREATED)
async def request_delete_partner_dish(
    dish_id: str,
    req: DeleteDishRequestBody = DeleteDishRequestBody(),
    partner: TwiggyUser = Depends(get_current_partner),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Stage a LangGraph HITL confirmation record for deleting a dish (NEVER deletes immediately)."""
    dish = await _get_owned_dish_or_403(db, partner, dish_id)
    now = datetime.now(timezone.utc)
    action_id = f"pact_{secrets.token_hex(6)}"
    action = PartnerPendingAction(
        id=action_id,
        restaurant_id=str(partner.partner_restaurant_id),
        user_id=partner.id,
        action_type="DELETE_DISH",
        target_id=dish.id,
        summary=f"Delete dish '{dish.name}' ({dish.id}, ₹{dish.price})",
        payload={
            "dish_id": dish.id,
            "dish_name": dish.name,
            "price": dish.price,
            "veg_type": dish.veg_type,
            "image_url": dish.image_url,
            "reason": req.reason.strip(),
        },
        status="PENDING_APPROVAL",
        created_at=now,
        expires_at=now + timedelta(minutes=DELETE_ACTION_TTL_MINUTES),
    )
    db.add(action)
    await db.commit()
    await db.refresh(action)
    await persist_and_broadcast(
        db,
        channel=f"partner:{partner.partner_restaurant_id}",
        order_id=None,
        title=f"Delete Confirmation Pending — {dish.name}",
        message=f"Please confirm or cancel the deletion request for {dish.name} ({dish.id}) in AI Ops Co-Pilot.",
        event_type="menu_delete_pending",
        payload={"action_id": action.id, "dish_id": dish.id, "tab": "copilot"},
    )
    return _serialize_pending_action(action)


@router.post("/actions/{action_id}/confirm")
async def confirm_partner_pending_action(
    action_id: str,
    partner: TwiggyUser = Depends(get_current_partner),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Execute a staged HITL partner action (e.g. confirmed DELETE_DISH) after explicit partner approval."""
    aid = action_id.strip()
    action = (
        await db.execute(
            select(PartnerPendingAction)
            .where(PartnerPendingAction.id == aid)
            .with_for_update()
        )
    ).scalar_one_or_none()
    if action is None or action.restaurant_id != partner.partner_restaurant_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pending action not found.")
    if action.status != "PENDING_APPROVAL":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Action '{aid}' is already {action.status}.",
        )
    now = datetime.now(timezone.utc)
    if now > action.expires_at:
        action.status = "EXPIRED"
        action.resolved_at = now
        await db.commit()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Action '{aid}' has expired. Please request it again.",
        )

    result_payload: dict = {}
    if action.action_type == "DELETE_DISH":
        dish = await _get_owned_dish_or_403(db, partner, action.target_id)
        result_payload = await _execute_delete_dish(db, dish)
    else:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Unsupported action type: {action.action_type}",
        )

    action.status = "CONFIRMED"
    action.resolved_at = now
    await db.commit()
    return {**_serialize_pending_action(action), "result": result_payload}


@router.post("/actions/{action_id}/cancel")
async def cancel_partner_pending_action(
    action_id: str,
    partner: TwiggyUser = Depends(get_current_partner),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Cancel a staged HITL partner action without executing it."""
    aid = action_id.strip()
    action = (
        await db.execute(
            select(PartnerPendingAction)
            .where(PartnerPendingAction.id == aid)
            .with_for_update()
        )
    ).scalar_one_or_none()
    if action is None or action.restaurant_id != partner.partner_restaurant_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pending action not found.")
    if action.status != "PENDING_APPROVAL":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Action '{aid}' is already {action.status}.",
        )
    action.status = "CANCELLED"
    action.resolved_at = datetime.now(timezone.utc)
    await db.commit()
    return _serialize_pending_action(action)


@router.delete("/dishes/{dish_id}")
async def delete_partner_dish(
    dish_id: str,
    confirm: bool = Query(default=False, description="Must be explicitly true to delete a dish."),
    partner: TwiggyUser = Depends(get_current_partner),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Direct confirmed UI delete endpoint (requires confirm=true)."""
    if not confirm:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Explicit confirmation required (confirm=true) before deleting a dish.",
        )
    dish = await _get_owned_dish_or_403(db, partner, dish_id)
    deleted = await _execute_delete_dish(db, dish)
    await db.commit()
    return {"ok": True, "deleted": deleted}


@router.get("/orders", response_model=list[OrderResponse])
async def list_partner_orders(
    status_filter: Optional[str] = Query(default=None, alias="status"),
    partner: TwiggyUser = Depends(get_current_partner),
    db: AsyncSession = Depends(get_db),
) -> list[OrderResponse]:
    stmt = (
        select(FoodOrder)
        .options(selectinload(FoodOrder.items), selectinload(FoodOrder.restaurant))
        .where(FoodOrder.restaurant_id == partner.partner_restaurant_id)
    )
    if status_filter and status_filter.strip().upper() != "ALL":
        stmt = stmt.where(FoodOrder.status == status_filter.strip().upper())
    orders = list((await db.execute(stmt.order_by(FoodOrder.created_at.desc()).limit(100))).scalars().all())
    dish_images = await _load_dish_images(db, {it.dish_id for o in orders for it in o.items})
    return [
        _to_order_response(
            o,
            o.restaurant.name if o.restaurant else o.restaurant_id,
            o.restaurant.image_url if o.restaurant else None,
            dish_images,
        )
        for o in orders
    ]


_PARTNER_ALLOWED_TRANSITIONS: dict[str, set[str]] = {
    "PLACED": {"ACCEPTED", "CANCELLED"},
    "ACCEPTED": {"PREPARING", "CANCELLED"},
    "PREPARING": {"OUT_FOR_DELIVERY", "CANCELLED"},
    "OUT_FOR_DELIVERY": {"DELIVERED"},
    "DELIVERED": set(),
    "CANCELLED": set(),
}


@router.patch("/orders/{order_id}/status", response_model=OrderResponse)
async def update_partner_order_status(
    order_id: str,
    req: ManualOrderStatusRequest,
    partner: TwiggyUser = Depends(get_current_partner),
    db: AsyncSession = Depends(get_db),
) -> OrderResponse:
    """Allow a restaurant partner to advance or cancel their own order manually."""
    oid = order_id.strip().upper()
    order = (
        await db.execute(
            select(FoodOrder)
            .options(selectinload(FoodOrder.items), selectinload(FoodOrder.restaurant))
            .where(FoodOrder.id == oid)
            .with_for_update()
        )
    ).scalar_one_or_none()
    if order is None or order.restaurant_id != partner.partner_restaurant_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Order not found.")

    target = req.status
    allowed = _PARTNER_ALLOWED_TRANSITIONS.get(order.status, set())
    if target not in allowed:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Cannot change order status from {order.status} to {target}.",
        )

    now = datetime.now(timezone.utc)
    default_title, default_note = STATUS_MESSAGES.get(
        target,
        ("Order Cancelled", f"Sorry, the kitchen cancelled order {order.id}.")
        if target == "CANCELLED"
        else (target, f"Order status updated to {target}."),
    )
    note = (req.note.strip() if req.note and req.note.strip() else default_note)
    rname = order.restaurant.name if order.restaurant else order.restaurant_id

    history = list(order.status_history or [])
    history.append({"status": target, "at": now.isoformat(), "note": note, "by": "partner"})
    order.status = target
    order.status_history = history
    order.updated_at = now
    if target == "CANCELLED":
        order.cancelled_at = now

    await db.commit()
    await db.refresh(order)

    event_payload = {
        "order_id": order.id,
        "restaurant_id": order.restaurant_id,
        "restaurant_name": rname,
        "status": target,
        "updated_at": now.isoformat(),
    }
    await persist_and_broadcast(
        db,
        channel=f"user:{order.user_id}",
        order_id=order.id,
        title=f"{default_title} — {rname}",
        message=note,
        event_type="order_cancelled" if target == "CANCELLED" else "order_status_updated",
        payload=event_payload,
    )
    await persist_and_broadcast(
        db,
        channel=f"partner:{order.restaurant_id}",
        order_id=order.id,
        title=f"Order {order.id}: {target.replace('_', ' ').title()}",
        message=note,
        event_type="order_cancelled" if target == "CANCELLED" else "order_status_updated",
        payload={**event_payload, "tab": "orders"},
    )
    dish_images = await _load_dish_images(db, {it.dish_id for it in order.items})
    return _to_order_response(
        order,
        rname,
        order.restaurant.image_url if order.restaurant else None,
        dish_images,
    )
