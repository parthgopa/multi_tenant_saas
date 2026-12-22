"""Partner AI Ops REST endpoints: Kitchen Inventory, Suppliers, and HITL Purchase Orders (v2.4)."""

from __future__ import annotations

import secrets
from typing import Any, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from database import get_db
from models import KitchenInventoryItem, PurchaseOrder, Supplier, TwiggyUser
from security import get_current_partner
from ws_manager import persist_and_broadcast

router = APIRouter(prefix="/api/partner", tags=["Partner AI Ops"])


class UpdateInventoryRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    current_stock: Optional[float] = Field(default=None, ge=0.0)
    reorder_point: Optional[float] = Field(default=None, ge=0.0)


class CreateSupplierRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=160)
    contact_email: str = Field(min_length=3, max_length=200)
    phone: str = Field(default="", max_length=32)
    lead_time_days: int = Field(default=2, ge=0, le=60)
    categories: list[str] = Field(default_factory=list)

    @field_validator("name", "contact_email")
    @classmethod
    def _strip_required(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Field cannot be blank.")
        return cleaned


class CreatePurchaseOrderRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    inventory_item_id: int = Field(gt=0)
    quantity: float = Field(gt=0.0)
    notes: str = Field(default="", max_length=1000)
    created_by: Literal["partner", "ai_copilot"] = "partner"


def _serialize_inventory_item(
    item: KitchenInventoryItem,
    supplier_name: Optional[str],
) -> dict[str, Any]:
    return {
        "id": item.id,
        "restaurant_id": item.restaurant_id,
        "ingredient_name": item.ingredient_name,
        "sku": item.sku,
        "unit": item.unit,
        "current_stock": item.current_stock,
        "reorder_point": item.reorder_point,
        "unit_cost": item.unit_cost,
        "supplier_id": item.supplier_id,
        "supplier_name": supplier_name,
        "is_low_stock": item.current_stock < item.reorder_point,
        "updated_at": item.updated_at.isoformat(),
    }


def _serialize_supplier(supplier: Supplier) -> dict[str, Any]:
    return {
        "id": supplier.id,
        "restaurant_id": supplier.restaurant_id,
        "name": supplier.name,
        "contact_email": supplier.contact_email,
        "phone": supplier.phone,
        "lead_time_days": supplier.lead_time_days,
        "categories": list(supplier.categories or []),
        "created_at": supplier.created_at.isoformat(),
    }


def _serialize_po(
    po: PurchaseOrder,
    *,
    ingredient_name: Optional[str] = None,
    unit: Optional[str] = None,
    supplier_name: Optional[str] = None,
) -> dict[str, Any]:
    return {
        "id": po.id,
        "restaurant_id": po.restaurant_id,
        "supplier_id": po.supplier_id,
        "supplier_name": supplier_name,
        "inventory_item_id": po.inventory_item_id,
        "ingredient_name": ingredient_name,
        "unit": unit,
        "quantity": po.quantity,
        "unit_cost": po.unit_cost,
        "total_cost": po.total_cost,
        "status": po.status,
        "created_by": po.created_by,
        "notes": po.notes,
        "created_at": po.created_at.isoformat(),
        "updated_at": po.updated_at.isoformat(),
    }


async def _find_purchase_order(
    db: AsyncSession,
    po_id: str,
    *,
    for_update: bool = False,
) -> Optional[PurchaseOrder]:
    cleaned = po_id.strip()
    upper = cleaned.upper()
    candidates = [cleaned] if cleaned == upper else [cleaned, upper]
    for candidate in candidates:
        stmt = select(PurchaseOrder).where(PurchaseOrder.id == candidate)
        if for_update:
            stmt = stmt.with_for_update()
        po = (await db.execute(stmt)).scalar_one_or_none()
        if po is not None:
            return po
    return None


@router.get("/inventory")
async def list_partner_inventory(
    low_stock_only: bool = Query(default=False),
    partner: TwiggyUser = Depends(get_current_partner),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """List kitchen inventory items scoped strictly to the authenticated partner's restaurant."""
    rid = str(partner.partner_restaurant_id)
    all_items = list(
        (
            await db.execute(
                select(KitchenInventoryItem)
                .where(KitchenInventoryItem.restaurant_id == rid)
                .order_by(KitchenInventoryItem.id.asc())
            )
        )
        .scalars()
        .all()
    )

    supplier_rows = (
        await db.execute(select(Supplier.id, Supplier.name).where(Supplier.restaurant_id == rid))
    ).all()
    supplier_map: dict[int, str] = {row[0]: row[1] for row in supplier_rows}

    serialized_all = [
        _serialize_inventory_item(item, supplier_map.get(item.supplier_id) if item.supplier_id else None)
        for item in all_items
    ]
    low_stock_count = sum(1 for entry in serialized_all if entry["is_low_stock"])
    visible_items = (
        [entry for entry in serialized_all if entry["is_low_stock"]]
        if low_stock_only
        else serialized_all
    )

    return {
        "restaurant_id": rid,
        "total_items": len(serialized_all),
        "low_stock_count": low_stock_count,
        "items": visible_items,
    }


@router.patch("/inventory/{item_id}")
async def update_partner_inventory_item(
    item_id: int,
    req: UpdateInventoryRequest,
    partner: TwiggyUser = Depends(get_current_partner),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Update current_stock and/or reorder_point for a partner-owned inventory item."""
    if req.current_stock is None and req.reorder_point is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Provide at least one of 'current_stock' or 'reorder_point'.",
        )

    item = (
        await db.execute(select(KitchenInventoryItem).where(KitchenInventoryItem.id == item_id))
    ).scalar_one_or_none()
    if item is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Inventory item '{item_id}' not found.",
        )
    if item.restaurant_id != partner.partner_restaurant_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You can only modify inventory belonging to your own restaurant.",
        )

    if req.current_stock is not None:
        item.current_stock = round(float(req.current_stock), 3)
    if req.reorder_point is not None:
        item.reorder_point = round(float(req.reorder_point), 3)

    await db.commit()
    await db.refresh(item)

    supplier_name: Optional[str] = None
    if item.supplier_id is not None:
        supplier_name = (
            await db.execute(select(Supplier.name).where(Supplier.id == item.supplier_id))
        ).scalar_one_or_none()

    is_low = float(item.current_stock) < float(item.reorder_point)
    if is_low:
        await persist_and_broadcast(
            db,
            channel=f"partner:{item.restaurant_id}",
            order_id=None,
            title=f"Low Stock Alert — {item.ingredient_name}",
            message=f"Only {item.current_stock} {item.unit} remaining (reorder level: {item.reorder_point} {item.unit}). Kindly raise a restock PO soon.",
            event_type="inventory_low_stock",
            payload={"inventory_item_id": item.id, "tab": "inventory"},
        )
    else:
        await persist_and_broadcast(
            db,
            channel=f"partner:{item.restaurant_id}",
            order_id=None,
            title=f"Inventory Updated — {item.ingredient_name}",
            message=f"Current stock for {item.ingredient_name} is now {item.current_stock} {item.unit}.",
            event_type="inventory_updated",
            payload={"inventory_item_id": item.id, "tab": "inventory"},
        )

    return _serialize_inventory_item(item, supplier_name)


@router.get("/suppliers")
async def list_partner_suppliers(
    partner: TwiggyUser = Depends(get_current_partner),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """List suppliers scoped strictly to the authenticated partner's restaurant."""
    rid = str(partner.partner_restaurant_id)
    suppliers = list(
        (
            await db.execute(
                select(Supplier)
                .where(Supplier.restaurant_id == rid)
                .order_by(Supplier.id.asc())
            )
        )
        .scalars()
        .all()
    )
    return {
        "restaurant_id": rid,
        "count": len(suppliers),
        "suppliers": [_serialize_supplier(s) for s in suppliers],
    }


@router.post("/suppliers", status_code=status.HTTP_201_CREATED)
async def create_partner_supplier(
    req: CreateSupplierRequest,
    partner: TwiggyUser = Depends(get_current_partner),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Create a new supplier scoped strictly to the authenticated partner's restaurant."""
    rid = str(partner.partner_restaurant_id)
    cleaned_cats = [c.strip().lower() for c in req.categories if isinstance(c, str) and c.strip()]
    supplier = Supplier(
        restaurant_id=rid,
        name=req.name,
        contact_email=req.contact_email,
        phone=req.phone.strip(),
        lead_time_days=req.lead_time_days,
        categories=cleaned_cats,
    )
    db.add(supplier)
    await db.commit()
    await db.refresh(supplier)
    return _serialize_supplier(supplier)


@router.get("/purchase-orders")
async def list_partner_purchase_orders(
    partner: TwiggyUser = Depends(get_current_partner),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """List partner's purchase orders newest first with ingredient & supplier names."""
    rid = str(partner.partner_restaurant_id)
    pos = list(
        (
            await db.execute(
                select(PurchaseOrder)
                .where(PurchaseOrder.restaurant_id == rid)
                .order_by(PurchaseOrder.created_at.desc(), PurchaseOrder.id.desc())
            )
        )
        .scalars()
        .all()
    )

    inv_ids = {po.inventory_item_id for po in pos}
    sup_ids = {po.supplier_id for po in pos}

    inv_map: dict[int, tuple[str, str]] = {}
    if inv_ids:
        inv_rows = (
            await db.execute(
                select(
                    KitchenInventoryItem.id,
                    KitchenInventoryItem.ingredient_name,
                    KitchenInventoryItem.unit,
                ).where(KitchenInventoryItem.id.in_(inv_ids))
            )
        ).all()
        inv_map = {row[0]: (row[1], row[2]) for row in inv_rows}

    sup_map: dict[int, str] = {}
    if sup_ids:
        sup_rows = (
            await db.execute(select(Supplier.id, Supplier.name).where(Supplier.id.in_(sup_ids)))
        ).all()
        sup_map = {row[0]: row[1] for row in sup_rows}

    serialized = [
        _serialize_po(
            po,
            ingredient_name=inv_map.get(po.inventory_item_id, (None, None))[0],
            unit=inv_map.get(po.inventory_item_id, (None, None))[1],
            supplier_name=sup_map.get(po.supplier_id),
        )
        for po in pos
    ]
    pending_count = sum(1 for po in pos if po.status == "PENDING_APPROVAL")

    return {
        "restaurant_id": rid,
        "count": len(serialized),
        "pending_count": pending_count,
        "purchase_orders": serialized,
    }


@router.post("/purchase-orders", status_code=status.HTTP_201_CREATED)
async def create_partner_purchase_order(
    req: CreatePurchaseOrderRequest,
    partner: TwiggyUser = Depends(get_current_partner),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Draft a PENDING_APPROVAL supplier purchase order for a partner-owned inventory item."""
    rid = str(partner.partner_restaurant_id)
    item = (
        await db.execute(
            select(KitchenInventoryItem).where(KitchenInventoryItem.id == req.inventory_item_id)
        )
    ).scalar_one_or_none()
    if item is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Inventory item '{req.inventory_item_id}' not found.",
        )
    if item.restaurant_id != rid:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You can only create purchase orders for your own restaurant's inventory.",
        )

    supplier: Optional[Supplier] = None
    if item.supplier_id is not None:
        supplier = (
            await db.execute(select(Supplier).where(Supplier.id == item.supplier_id))
        ).scalar_one_or_none()
        if supplier is not None and supplier.restaurant_id != rid:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Linked supplier does not belong to your restaurant.",
            )

    if supplier is None:
        supplier = (
            await db.execute(
                select(Supplier)
                .where(Supplier.restaurant_id == rid)
                .order_by(Supplier.id.asc())
                .limit(1)
            )
        ).scalar_one_or_none()
        if supplier is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="No supplier is configured for this restaurant. Add a supplier first.",
            )

    quantity = round(float(req.quantity), 3)
    total_cost = int(round(quantity * item.unit_cost))

    po = PurchaseOrder(
        id=f"PO-{secrets.token_hex(4).upper()}",
        restaurant_id=rid,
        supplier_id=supplier.id,
        inventory_item_id=item.id,
        quantity=quantity,
        unit_cost=item.unit_cost,
        total_cost=total_cost,
        status="PENDING_APPROVAL",
        created_by=req.created_by,
        notes=req.notes.strip(),
    )
    db.add(po)
    await db.commit()
    await db.refresh(po)

    await persist_and_broadcast(
        db,
        channel=f"partner:{rid}",
        order_id=None,
        title=f"New Restock PO Awaiting Approval ({po.id})",
        message=f"Purchase order for {quantity} {item.unit} of {item.ingredient_name} (₹{total_cost}) from {supplier.name} is pending your approval.",
        event_type="po_drafted",
        payload={"po_id": po.id, "tab": "inventory"},
    )

    return _serialize_po(
        po,
        ingredient_name=item.ingredient_name,
        unit=item.unit,
        supplier_name=supplier.name,
    )


@router.post("/purchase-orders/{po_id}/approve")
async def approve_partner_purchase_order(
    po_id: str,
    partner: TwiggyUser = Depends(get_current_partner),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Partner HITL approval: transitions PO to APPROVED and atomically increments kitchen stock."""
    rid = str(partner.partner_restaurant_id)
    po = await _find_purchase_order(db, po_id, for_update=True)
    if po is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Purchase order '{po_id}' not found.",
        )
    if po.restaurant_id != rid:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You can only approve purchase orders belonging to your own restaurant.",
        )
    if po.status != "PENDING_APPROVAL":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Purchase order '{po.id}' cannot be approved (current status: {po.status}).",
        )

    item = (
        await db.execute(
            select(KitchenInventoryItem)
            .where(KitchenInventoryItem.id == po.inventory_item_id)
            .with_for_update()
        )
    ).scalar_one_or_none()
    if item is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Linked inventory item '{po.inventory_item_id}' not found.",
        )
    if item.restaurant_id != rid:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Linked inventory item does not belong to your restaurant.",
        )

    po.status = "APPROVED"
    item.current_stock = round(float(item.current_stock) + float(po.quantity), 3)

    await db.commit()
    await db.refresh(po)
    await db.refresh(item)

    supplier_name = (
        await db.execute(select(Supplier.name).where(Supplier.id == po.supplier_id))
    ).scalar_one_or_none()

    await persist_and_broadcast(
        db,
        channel=f"partner:{rid}",
        order_id=None,
        title=f"Purchase Order Approved ({po.id})",
        message=f"Stock for {item.ingredient_name} has been updated to {item.current_stock} {item.unit}.",
        event_type="po_approved",
        payload={"po_id": po.id, "tab": "inventory"},
    )

    payload = _serialize_po(
        po,
        ingredient_name=item.ingredient_name,
        unit=item.unit,
        supplier_name=supplier_name,
    )
    payload["new_stock"] = item.current_stock
    payload["is_low_stock"] = item.current_stock < item.reorder_point
    return payload


@router.post("/purchase-orders/{po_id}/reject")
async def reject_partner_purchase_order(
    po_id: str,
    partner: TwiggyUser = Depends(get_current_partner),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Partner HITL rejection: transitions PENDING_APPROVAL PO to REJECTED without altering stock."""
    rid = str(partner.partner_restaurant_id)
    po = await _find_purchase_order(db, po_id, for_update=True)
    if po is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Purchase order '{po_id}' not found.",
        )
    if po.restaurant_id != rid:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You can only reject purchase orders belonging to your own restaurant.",
        )
    if po.status != "PENDING_APPROVAL":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Purchase order '{po.id}' cannot be rejected (current status: {po.status}).",
        )

    po.status = "REJECTED"
    await db.commit()
    await db.refresh(po)

    item_row = (
        await db.execute(
            select(KitchenInventoryItem.ingredient_name, KitchenInventoryItem.unit).where(
                KitchenInventoryItem.id == po.inventory_item_id
            )
        )
    ).first()
    supplier_name = (
        await db.execute(select(Supplier.name).where(Supplier.id == po.supplier_id))
    ).scalar_one_or_none()

    await persist_and_broadcast(
        db,
        channel=f"partner:{rid}",
        order_id=None,
        title=f"Purchase Order Rejected ({po.id})",
        message=f"The restock PO for {item_row[0] if item_row else 'this ingredient'} was rejected. Kitchen stock remains unchanged.",
        event_type="po_rejected",
        payload={"po_id": po.id, "tab": "inventory"},
    )

    return _serialize_po(
        po,
        ingredient_name=item_row[0] if item_row else None,
        unit=item_row[1] if item_row else None,
        supplier_name=supplier_name,
    )
