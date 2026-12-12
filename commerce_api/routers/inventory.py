from collections import defaultdict
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from alert_triggers import check_and_trigger_product_alerts
from auth import get_current_vendor
from database import get_db
from models import Order, OrderItem, Product, PurchaseOrder, Supplier, Vendor
from schemas import (
    InventoryHealthItem,
    InventoryHealthSummaryResponse,
    InventorySettingsUpdateRequest,
    ProductResponse,
    PurchaseOrderCreateRequest,
    PurchaseOrderResponse,
    SupplierCreateRequest,
    SupplierResponse,
)
from ws_notifications import create_and_push_vendor_notification

router = APIRouter(tags=["Inventory & Restock"])


def _serialize_po(po: PurchaseOrder) -> PurchaseOrderResponse:
    return PurchaseOrderResponse(
        id=po.id,
        po_number=po.po_number,
        vendor_id=po.vendor_id,
        supplier_id=po.supplier_id,
        supplier_name=po.supplier_name,
        product_id=po.product_id,
        product_name=po.product_name,
        product_sku=po.product_sku,
        product_image_url=po.product.image_url if po.product else None,
        current_product_stock=po.product.stock_quantity if po.product else None,
        quantity=po.quantity,
        unit_cost=po.unit_cost,
        total_cost=po.total_cost,
        status=po.status,
        expected_delivery_date=po.expected_delivery_date,
        notes=po.notes,
        received_at=po.received_at,
        created_at=po.created_at,
    )


async def _next_po_number(db: AsyncSession) -> str:
    res = await db.execute(select(func.coalesce(func.max(PurchaseOrder.id), 0)))
    next_id = int(res.scalar_one() or 0) + 1
    return f"PO-{next_id:04d}"


@router.get(
    "/api/inventory/health",
    response_model=InventoryHealthSummaryResponse,
    operation_id="get_inventory_health",
    summary="Analyze store inventory health, stockout risks, incoming POs, and suggested restock quantities",
    description=(
        "Returns per-SKU stockout risk (out_of_stock, critical, low, healthy), 30-day sales velocity, "
        "days of cover, incoming Purchase Order units, suggested restock quantities, preferred supplier, "
        "wholesale cost, gross margin, and store-wide inventory valuation strictly scoped to the vendor."
    ),
)
async def get_inventory_health(
    vendor: Vendor = Depends(get_current_vendor),
    db: AsyncSession = Depends(get_db),
):
    products_res = await db.execute(
        select(Product)
        .where(Product.vendor_id == vendor.id, Product.is_active.is_(True))
        .order_by(Product.stock_quantity.asc(), Product.id.asc())
    )
    products = list(products_res.scalars().all())

    suppliers_res = await db.execute(
        select(Supplier).where(Supplier.vendor_id == vendor.id, Supplier.is_active.is_(True))
    )
    suppliers = {s.id: s for s in suppliers_res.scalars().all()}
    fallback_supplier = next(iter(suppliers.values()), None)

    # Incoming open PO quantities per product & totals
    po_res = await db.execute(
        select(PurchaseOrder).where(PurchaseOrder.vendor_id == vendor.id)
    )
    all_pos = list(po_res.scalars().all())
    incoming_by_product: dict[int, int] = defaultdict(int)
    open_po_count = 0
    open_po_units = 0
    open_po_value = Decimal("0.00")
    total_received_po_spend = Decimal("0.00")
    for po in all_pos:
        if po.status == "ordered":
            open_po_count += 1
            open_po_units += int(po.quantity)
            open_po_value += Decimal(po.total_cost)
            if po.product_id is not None:
                incoming_by_product[po.product_id] += int(po.quantity)
        elif po.status == "received":
            total_received_po_spend += Decimal(po.total_cost)

    # 30-day units sold per product (excluding refunded orders)
    cutoff = datetime.now(timezone.utc) - timedelta(days=30)
    sales_rows = (
        await db.execute(
            select(OrderItem.product_id, func.coalesce(func.sum(OrderItem.quantity), 0))
            .join(Order, Order.id == OrderItem.order_id)
            .where(
                Order.vendor_id == vendor.id,
                Order.status != "refunded",
                Order.created_at >= cutoff,
                OrderItem.product_id.is_not(None),
            )
            .group_by(OrderItem.product_id)
        )
    ).all()
    sold_30d_map = {int(pid): int(qty) for pid, qty in sales_rows if pid is not None}

    items: List[InventoryHealthItem] = []
    out_of_stock_count = 0
    critical_count = 0
    low_count = 0
    healthy_count = 0
    total_cost_value = Decimal("0.00")
    total_retail_value = Decimal("0.00")
    estimated_restock_budget = Decimal("0.00")

    for p in products:
        cost = (
            Decimal(p.cost_price)
            if p.cost_price is not None
            else (Decimal(p.price) * Decimal("0.60")).quantize(Decimal("0.01"))
        )
        price = Decimal(p.price)
        margin_pct = (
            round(((float(price) - float(cost)) / float(price)) * 100, 1)
            if float(price) > 0
            else 0.0
        )
        reorder_pt = max(1, int(p.reorder_point or 10))
        stock = int(p.stock_quantity)
        incoming = incoming_by_product.get(p.id, 0)
        effective = stock + incoming

        sold_30d = sold_30d_map.get(p.id, 0)
        daily_vel = round(sold_30d / 30.0, 2)
        days_cover = round(stock / daily_vel, 1) if daily_vel > 0 else None

        sup = suppliers.get(p.preferred_supplier_id) if p.preferred_supplier_id else fallback_supplier
        lead_days = sup.lead_time_days if sup else 5
        moq = sup.min_order_qty if sup else 10

        if stock == 0:
            st = "out_of_stock"
            out_of_stock_count += 1
        elif stock <= max(4, reorder_pt // 2):
            st = "critical"
            critical_count += 1
        elif stock <= reorder_pt:
            st = "low"
            low_count += 1
        else:
            st = "healthy"
            healthy_count += 1

        # Target stock = max(2.5x reorder_point, 21 days of sales + lead time buffer)
        velocity_target = int(round(daily_vel * (lead_days + 21)))
        target_stock = max(int(reorder_pt * 2.5), velocity_target, reorder_pt + moq)
        if effective <= reorder_pt:
            raw_need = max(target_stock - effective, moq)
            # Round nicely to nearest 5 units for clean wholesale POs
            suggested_qty = max(moq, int(((raw_need + 4) // 5) * 5))
        else:
            suggested_qty = 0

        est_cost = (Decimal(suggested_qty) * cost).quantize(Decimal("0.01"))
        total_cost_value += (Decimal(stock) * cost).quantize(Decimal("0.01"))
        total_retail_value += (Decimal(stock) * price).quantize(Decimal("0.01"))
        estimated_restock_budget += est_cost

        items.append(
            InventoryHealthItem(
                product_id=p.id,
                sku=p.sku,
                name=p.name,
                category=p.category,
                image_url=p.image_url,
                price=price,
                cost_price=cost,
                gross_margin_percent=margin_pct,
                stock_quantity=stock,
                reorder_point=reorder_pt,
                incoming_po_qty=incoming,
                effective_stock=effective,
                units_sold_30d=sold_30d,
                daily_velocity=daily_vel,
                days_of_cover=days_cover,
                stock_status=st,
                suggested_reorder_qty=suggested_qty,
                estimated_restock_cost=est_cost,
                preferred_supplier_id=sup.id if sup else None,
                preferred_supplier_name=sup.name if sup else None,
                lead_time_days=lead_days,
                min_order_qty=moq,
            )
        )

    # Sort urgently needed items first
    severity_rank = {"out_of_stock": 0, "critical": 1, "low": 2, "healthy": 3}
    items.sort(key=lambda x: (severity_rank[x.stock_status], x.effective_stock, x.sku))

    return InventoryHealthSummaryResponse(
        vendor_id=vendor.id,
        total_skus=len(items),
        out_of_stock_count=out_of_stock_count,
        critical_count=critical_count,
        low_count=low_count,
        healthy_count=healthy_count,
        open_po_count=open_po_count,
        open_po_units=open_po_units,
        open_po_value=open_po_value.quantize(Decimal("0.01")),
        total_inventory_cost_value=total_cost_value.quantize(Decimal("0.01")),
        total_inventory_retail_value=total_retail_value.quantize(Decimal("0.01")),
        total_received_po_spend=total_received_po_spend.quantize(Decimal("0.01")),
        estimated_restock_budget=estimated_restock_budget.quantize(Decimal("0.01")),
        items=items,
    )


@router.get(
    "/api/suppliers",
    response_model=List[SupplierResponse],
    operation_id="list_suppliers",
    summary="List wholesale suppliers for the authenticated vendor",
    description="Returns all wholesale suppliers configured for the authenticated vendor along with lead times, MOQs, payment terms, and linked SKU count.",
)
async def list_suppliers(
    vendor: Vendor = Depends(get_current_vendor),
    db: AsyncSession = Depends(get_db),
):
    sup_res = await db.execute(
        select(Supplier)
        .where(Supplier.vendor_id == vendor.id, Supplier.is_active.is_(True))
        .order_by(Supplier.name.asc())
    )
    suppliers = list(sup_res.scalars().all())

    counts_res = await db.execute(
        select(Product.preferred_supplier_id, func.count(Product.id))
        .where(Product.vendor_id == vendor.id, Product.preferred_supplier_id.is_not(None))
        .group_by(Product.preferred_supplier_id)
    )
    count_map = {int(sid): int(cnt) for sid, cnt in counts_res.all() if sid is not None}

    return [
        SupplierResponse(
            id=s.id,
            vendor_id=s.vendor_id,
            name=s.name,
            contact_name=s.contact_name,
            email=s.email,
            phone=s.phone,
            city=s.city,
            lead_time_days=s.lead_time_days,
            min_order_qty=s.min_order_qty,
            payment_terms=s.payment_terms,
            notes=s.notes,
            is_active=s.is_active,
            linked_product_count=count_map.get(s.id, 0),
            created_at=s.created_at,
        )
        for s in suppliers
    ]


@router.post(
    "/api/suppliers",
    response_model=SupplierResponse,
    status_code=status.HTTP_201_CREATED,
    operation_id="create_supplier",
    summary="Add a new wholesale supplier for the authenticated vendor",
    description="Creates a new wholesale supplier record with lead time, minimum order quantity, and payment terms. High-impact write action.",
)
async def create_supplier(
    payload: SupplierCreateRequest,
    vendor: Vendor = Depends(get_current_vendor),
    db: AsyncSession = Depends(get_db),
):
    sup = Supplier(
        vendor_id=vendor.id,
        name=payload.name.strip(),
        contact_name=payload.contact_name.strip(),
        email=str(payload.email),
        phone=payload.phone.strip(),
        city=payload.city.strip() or "India",
        lead_time_days=payload.lead_time_days,
        min_order_qty=payload.min_order_qty,
        payment_terms=payload.payment_terms.strip() or "Net 15",
        notes=payload.notes.strip() if payload.notes else None,
        is_active=True,
    )
    db.add(sup)
    await db.commit()
    await db.refresh(sup)
    return SupplierResponse(
        id=sup.id,
        vendor_id=sup.vendor_id,
        name=sup.name,
        contact_name=sup.contact_name,
        email=sup.email,
        phone=sup.phone,
        city=sup.city,
        lead_time_days=sup.lead_time_days,
        min_order_qty=sup.min_order_qty,
        payment_terms=sup.payment_terms,
        notes=sup.notes,
        is_active=sup.is_active,
        linked_product_count=0,
        created_at=sup.created_at,
    )


@router.patch(
    "/api/inventory/products/{id}/settings",
    response_model=ProductResponse,
    operation_id="update_inventory_settings",
    summary="Update reorder threshold, wholesale cost price, or preferred supplier for a product",
    description="Updates inventory restock parameters (reorder_point, cost_price, preferred_supplier_id) on a vendor-owned product.",
)
async def update_inventory_settings(
    id: int,
    payload: InventorySettingsUpdateRequest,
    vendor: Vendor = Depends(get_current_vendor),
    db: AsyncSession = Depends(get_db),
):
    res = await db.execute(
        select(Product).where(Product.id == id, Product.vendor_id == vendor.id)
    )
    product = res.scalar_one_or_none()
    if product is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Product {id} not found for this vendor.",
        )

    if payload.reorder_point is not None:
        product.reorder_point = payload.reorder_point
    if payload.cost_price is not None:
        product.cost_price = payload.cost_price
    if payload.preferred_supplier_id is not None:
        sup_res = await db.execute(
            select(Supplier).where(
                Supplier.id == payload.preferred_supplier_id,
                Supplier.vendor_id == vendor.id,
            )
        )
        if sup_res.scalar_one_or_none() is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Supplier {payload.preferred_supplier_id} not found for this vendor.",
            )
        product.preferred_supplier_id = payload.preferred_supplier_id

    await db.commit()
    await db.refresh(product)
    return product


@router.get(
    "/api/purchase-orders",
    response_model=List[PurchaseOrderResponse],
    operation_id="list_purchase_orders",
    summary="List wholesale purchase orders for the authenticated vendor",
    description="Returns all purchase orders (restock shipments) scoped to the authenticated vendor, optionally filtered by status ('ordered', 'received', or 'cancelled').",
)
async def list_purchase_orders(
    status_filter: Optional[str] = Query(
        default=None,
        alias="status",
        description="Optional status filter: ordered, received, or cancelled.",
    ),
    vendor: Vendor = Depends(get_current_vendor),
    db: AsyncSession = Depends(get_db),
):
    stmt = (
        select(PurchaseOrder)
        .options(selectinload(PurchaseOrder.product))
        .where(PurchaseOrder.vendor_id == vendor.id)
        .order_by(desc(PurchaseOrder.created_at), desc(PurchaseOrder.id))
    )
    if status_filter:
        stmt = stmt.where(PurchaseOrder.status == status_filter.lower().strip())
    res = await db.execute(stmt)
    return [_serialize_po(po) for po in res.scalars().all()]


@router.post(
    "/api/purchase-orders",
    response_model=PurchaseOrderResponse,
    status_code=status.HTTP_201_CREATED,
    operation_id="create_purchase_order",
    summary="Create a wholesale Purchase Order to restock a product from a supplier",
    description=(
        "Places a wholesale restock Purchase Order for a vendor-owned product. Automatically uses the "
        "product's preferred supplier and wholesale cost price if omitted. High-impact write action."
    ),
)
async def create_purchase_order(
    payload: PurchaseOrderCreateRequest,
    vendor: Vendor = Depends(get_current_vendor),
    db: AsyncSession = Depends(get_db),
):
    prod_res = await db.execute(
        select(Product).where(Product.id == payload.product_id, Product.vendor_id == vendor.id)
    )
    product = prod_res.scalar_one_or_none()
    if product is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Product {payload.product_id} not found for this vendor.",
        )

    target_supplier_id = payload.supplier_id or product.preferred_supplier_id
    supplier: Optional[Supplier] = None
    if target_supplier_id is not None:
        sup_res = await db.execute(
            select(Supplier).where(
                Supplier.id == target_supplier_id,
                Supplier.vendor_id == vendor.id,
            )
        )
        supplier = sup_res.scalar_one_or_none()
        if supplier is None and payload.supplier_id is not None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Supplier {payload.supplier_id} not found for this vendor.",
            )

    if supplier is None:
        sup_res = await db.execute(
            select(Supplier)
            .where(Supplier.vendor_id == vendor.id, Supplier.is_active.is_(True))
            .order_by(Supplier.id.asc())
            .limit(1)
        )
        supplier = sup_res.scalar_one_or_none()

    resolved_unit_cost = (
        payload.unit_cost
        if payload.unit_cost is not None
        else (
            Decimal(product.cost_price)
            if product.cost_price is not None
            else (Decimal(product.price) * Decimal("0.60")).quantize(Decimal("0.01"))
        )
    )
    total_cost = (resolved_unit_cost * Decimal(payload.quantity)).quantize(Decimal("0.01"))
    lead_days = supplier.lead_time_days if supplier else 5
    eta = datetime.now(timezone.utc) + timedelta(days=lead_days)
    po_num = await _next_po_number(db)

    po = PurchaseOrder(
        po_number=po_num,
        vendor_id=vendor.id,
        supplier_id=supplier.id if supplier else None,
        product_id=product.id,
        supplier_name=supplier.name if supplier else "Direct Wholesale Partner",
        product_name=product.name,
        product_sku=product.sku,
        quantity=payload.quantity,
        unit_cost=resolved_unit_cost,
        total_cost=total_cost,
        status="ordered",
        expected_delivery_date=eta,
        notes=payload.notes.strip() if payload.notes else None,
    )
    db.add(po)
    await db.commit()

    po_loaded = (
        await db.execute(
            select(PurchaseOrder)
            .options(selectinload(PurchaseOrder.product))
            .where(PurchaseOrder.id == po.id)
        )
    ).scalar_one()

    await create_and_push_vendor_notification(
        db,
        vendor_id=vendor.id,
        order_id=None,
        title=f"Purchase Order {po.po_number} Placed",
        message=(
            f"Ordered +{po.quantity} units of {product.name} ({product.sku}) from "
            f"{po.supplier_name} for ₹{po.total_cost:,.0f} (ETA {lead_days} days)."
        ),
        event_type="po_created",
    )
    return _serialize_po(po_loaded)


@router.post(
    "/api/purchase-orders/{id}/receive",
    response_model=PurchaseOrderResponse,
    operation_id="receive_purchase_order",
    summary="Mark a Purchase Order as received and automatically add units to live inventory",
    description=(
        "Marks an 'ordered' Purchase Order as 'received' and atomically increments the product's "
        "live stock_quantity by the PO quantity. High-impact write action."
    ),
)
async def receive_purchase_order(
    id: int,
    vendor: Vendor = Depends(get_current_vendor),
    db: AsyncSession = Depends(get_db),
):
    po = (
        await db.execute(
            select(PurchaseOrder)
            .options(selectinload(PurchaseOrder.product))
            .where(PurchaseOrder.id == id, PurchaseOrder.vendor_id == vendor.id)
        )
    ).scalar_one_or_none()
    if po is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Purchase Order {id} not found for this vendor.",
        )
    if po.status == "received":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Purchase Order {po.po_number} has already been received.",
        )
    if po.status == "cancelled":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Purchase Order {po.po_number} was cancelled and cannot be received.",
        )

    new_stock_note = ""
    old_stock = None
    if po.product is not None:
        old_stock = po.product.stock_quantity
        po.product.stock_quantity = old_stock + int(po.quantity)
        new_stock_note = f" Live stock updated {old_stock} → {po.product.stock_quantity} units."

    po.status = "received"
    po.received_at = datetime.now(timezone.utc)
    await db.commit()
    await db.refresh(po)

    await create_and_push_vendor_notification(
        db,
        vendor_id=vendor.id,
        order_id=None,
        title=f"Restock Received • {po.po_number}",
        message=f"Received +{po.quantity} units of {po.product_name} ({po.product_sku}).{new_stock_note}",
        event_type="po_received",
    )
    if po.product is not None and old_stock is not None:
        await check_and_trigger_product_alerts(db, po.product, old_stock=old_stock)
    return _serialize_po(po)


@router.post(
    "/api/purchase-orders/{id}/cancel",
    response_model=PurchaseOrderResponse,
    operation_id="cancel_purchase_order",
    summary="Cancel an open Purchase Order before delivery",
    description="Cancels an 'ordered' Purchase Order belonging to the authenticated vendor. Cannot cancel already received shipments.",
)
async def cancel_purchase_order(
    id: int,
    vendor: Vendor = Depends(get_current_vendor),
    db: AsyncSession = Depends(get_db),
):
    po = (
        await db.execute(
            select(PurchaseOrder)
            .options(selectinload(PurchaseOrder.product))
            .where(PurchaseOrder.id == id, PurchaseOrder.vendor_id == vendor.id)
        )
    ).scalar_one_or_none()
    if po is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Purchase Order {id} not found for this vendor.",
        )
    if po.status == "received":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Purchase Order {po.po_number} was already received and cannot be cancelled.",
        )
    if po.status == "cancelled":
        return _serialize_po(po)

    po.status = "cancelled"
    await db.commit()
    await db.refresh(po)
    return _serialize_po(po)
