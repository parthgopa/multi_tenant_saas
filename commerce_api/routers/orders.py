import uuid
from decimal import Decimal
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from auth import get_current_vendor
from database import get_db
from models import Order, OrderItem, Payment, Product, Vendor
from schemas import (
    OrderCreateRequest,
    OrderDetailResponse,
    OrderResponse,
    OrderStatusUpdateRequest,
    PaymentChargeRequest,
    PaymentResponse,
    RefundResponse,
)
from ws_notifications import (
    create_and_push_notification,
    create_and_push_vendor_notification,
    format_order_code,
    summarize_product_names,
)

router = APIRouter(tags=["Orders & Payments"])


@router.post(
    "/api/orders",
    response_model=OrderResponse,
    status_code=status.HTTP_201_CREATED,
    operation_id="create_order",
    summary="Create a new customer order for a vendor-owned product",
    description=(
        "Places a new order in 'pending' status for a product owned by the authenticated vendor, "
        "verifies sufficient stock, calculates total_amount, records order line items, and decrements product inventory."
    ),
)
async def create_order(
    payload: OrderCreateRequest,
    vendor: Vendor = Depends(get_current_vendor),
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(
        select(Product).where(Product.id == payload.product_id, Product.vendor_id == vendor.id)
    )
    product = result.scalar_one_or_none()
    if product is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Product {payload.product_id} not found for this vendor.",
        )
    if product.stock_quantity < payload.quantity:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                f"Insufficient stock for '{product.name}': requested {payload.quantity}, "
                f"available {product.stock_quantity}."
            ),
        )

    total_amount = (product.price * payload.quantity).quantize(Decimal("0.01"))
    product.stock_quantity -= payload.quantity

    order = Order(
        vendor_id=vendor.id,
        product_id=product.id,
        customer_name=payload.customer_name,
        customer_email=payload.customer_email,
        quantity=payload.quantity,
        total_amount=total_amount,
        status="pending",
        notes=payload.notes,
    )
    db.add(order)
    await db.flush()

    db.add(
        OrderItem(
            order_id=order.id,
            vendor_id=vendor.id,
            product_id=product.id,
            product_name=product.name,
            product_sku=product.sku,
            unit_price=product.price,
            quantity=payload.quantity,
            line_total=total_amount,
        )
    )
    await db.commit()

    code = format_order_code(order.id)
    await create_and_push_vendor_notification(
        db,
        vendor_id=vendor.id,
        order_id=order.id,
        title=f"New Order • {product.name}",
        message=f"{payload.customer_name} ordered {payload.quantity} unit(s) ({code}) for ₹{total_amount:,.0f}.",
        event_type="new_order",
    )
    if product.stock_quantity <= 5:
        await create_and_push_vendor_notification(
            db,
            vendor_id=vendor.id,
            order_id=None,
            title=f"Low Stock Alert • {product.name}",
            message=f"Only {product.stock_quantity} unit(s) left in stock ({product.sku}).",
            event_type="low_stock",
        )

    loaded = await db.execute(
        select(Order).options(selectinload(Order.items)).where(Order.id == order.id)
    )
    return loaded.scalar_one()


@router.get(
    "/api/orders",
    response_model=List[OrderResponse],
    operation_id="list_orders",
    summary="List orders belonging to the authenticated vendor",
    description=(
        "Returns all customer orders (including all line items) scoped to the authenticated vendor. "
        "Optionally filter by order status (pending, paid, shipped, delivered, refunded, cancelled)."
    ),
)
async def list_orders(
    order_status: Optional[str] = Query(
        default=None,
        alias="status",
        description="Optional filter by order status (e.g., pending, paid, shipped, delivered, refunded).",
    ),
    vendor: Vendor = Depends(get_current_vendor),
    db: AsyncSession = Depends(get_db),
):
    stmt = (
        select(Order)
        .options(selectinload(Order.items))
        .where(Order.vendor_id == vendor.id)
        .order_by(Order.id.desc())
    )
    if order_status:
        stmt = stmt.where(Order.status == order_status.lower())
    result = await db.execute(stmt)
    return list(result.scalars().all())


@router.get(
    "/api/orders/{id}",
    response_model=OrderDetailResponse,
    operation_id="get_order_details",
    summary="Get full details of a single vendor-owned order",
    description=(
        "Fetches a specific order by ID along with all of its line items and payment transactions, "
        "strictly scoped to the authenticated vendor."
    ),
)
async def get_order_details(
    id: int,
    vendor: Vendor = Depends(get_current_vendor),
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(
        select(Order)
        .options(selectinload(Order.payments), selectinload(Order.items))
        .where(Order.id == id, Order.vendor_id == vendor.id)
    )
    order = result.scalar_one_or_none()
    if order is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Order {id} not found for this vendor.",
        )
    return order


@router.post(
    "/api/payments/charge",
    response_model=PaymentResponse,
    status_code=status.HTTP_201_CREATED,
    operation_id="charge_order_payment",
    summary="Charge a pending order using the dummy payment processor",
    description=(
        "Simulates charging a customer for a pending vendor-owned order. Records a Payment "
        "with a generated transaction_id and status='succeeded', marks the order as 'paid', "
        "and credits the vendor's balance. Write action."
    ),
)
async def charge_order_payment(
    payload: PaymentChargeRequest,
    vendor: Vendor = Depends(get_current_vendor),
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(
        select(Order)
        .options(selectinload(Order.items))
        .where(Order.id == payload.order_id, Order.vendor_id == vendor.id)
    )
    order = result.scalar_one_or_none()
    if order is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Order {payload.order_id} not found for this vendor.",
        )
    if order.status != "pending":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Order {order.id} cannot be charged because its status is '{order.status}'.",
        )

    txn_id = f"txn_{uuid.uuid4().hex[:14]}"
    payment = Payment(
        vendor_id=vendor.id,
        order_id=order.id,
        transaction_id=txn_id,
        amount=order.total_amount,
        currency="INR",
        payment_method=payload.payment_method,
        status="succeeded",
    )
    order.status = "paid"
    vendor.balance = (vendor.balance + order.total_amount).quantize(Decimal("0.01"))

    db.add(payment)
    await db.commit()
    await db.refresh(payment)

    code = format_order_code(order.id)
    item_summary = summarize_product_names([i.product_name for i in order.items])
    await create_and_push_notification(
        db,
        customer_email=order.customer_email,
        order_id=order.id,
        title=f"Order Confirmed • {item_summary}",
        message=f"Payment of ₹{order.total_amount:,.0f} for {code} was confirmed by {vendor.name}.",
        event_type="status_updated",
    )
    return payment


@router.patch(
    "/api/orders/{id}/status",
    response_model=OrderResponse,
    operation_id="update_order_status",
    summary="Update fulfillment status of a vendor-owned order (paid, shipped, delivered)",
    description=(
        "Advances or updates the fulfillment stage of a vendor-owned order across the 3 active "
        "delivery stages: 'paid' (Order Confirmed), 'shipped' (In Transit), or 'delivered'. "
        "Notifies the customer in real time. Write action."
    ),
)
async def update_order_status(
    id: int,
    payload: OrderStatusUpdateRequest,
    vendor: Vendor = Depends(get_current_vendor),
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(
        select(Order)
        .options(selectinload(Order.items))
        .where(Order.id == id, Order.vendor_id == vendor.id)
    )
    order = result.scalar_one_or_none()
    if order is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Order {id} not found for this vendor.",
        )
    if order.status in ("refunded", "cancelled"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Order {id} is already '{order.status}' and its fulfillment status cannot be changed.",
        )
    if order.status == "pending":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Order {id} is unpaid ('pending'). Charge payment before updating fulfillment status.",
        )

    order.status = payload.status
    await db.commit()
    await db.refresh(order)

    code = format_order_code(order.id)
    item_summary = summarize_product_names([i.product_name for i in order.items])
    stage_labels = {
        "paid": (
            f"Confirmed • {item_summary}",
            f"{vendor.name} confirmed your order {code}.",
        ),
        "shipped": (
            f"Shipped • {item_summary}",
            f"Great news! {vendor.name} shipped {item_summary} ({code}).",
        ),
        "delivered": (
            f"Delivered • {item_summary}",
            f"{item_summary} ({code}) from {vendor.name} has been delivered.",
        ),
    }
    title, msg = stage_labels[payload.status]
    await create_and_push_notification(
        db,
        customer_email=order.customer_email,
        order_id=order.id,
        title=title,
        message=msg,
        event_type="status_updated",
    )

    loaded = await db.execute(
        select(Order).options(selectinload(Order.items)).where(Order.id == order.id)
    )
    return loaded.scalar_one()


@router.post(
    "/api/orders/{id}/refund",
    response_model=RefundResponse,
    operation_id="refund_order",
    summary="Refund an entire paid vendor-owned order",
    description=(
        "Issues a full refund for an ENTIRE order belonging to the authenticated vendor (all line items). "
        "Updates order status to 'refunded', marks succeeded payments as 'refunded', "
        "deducts the full order total from the vendor's balance, restores stock for every line item, "
        "and notifies the customer in real time. High-impact write action."
    ),
)
async def refund_order(
    id: int,
    vendor: Vendor = Depends(get_current_vendor),
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(
        select(Order)
        .options(selectinload(Order.payments), selectinload(Order.items))
        .where(Order.id == id, Order.vendor_id == vendor.id)
    )
    order = result.scalar_one_or_none()
    if order is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Order {id} not found for this vendor.",
        )
    if order.status == "refunded":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Order {id} has already been refunded.",
        )
    if order.status not in ("paid", "shipped", "delivered"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Order {id} cannot be refunded in status '{order.status}'. Only paid/shipped/delivered orders can be refunded.",
        )

    order.status = "refunded"
    for pmt in order.payments:
        if pmt.status == "succeeded":
            pmt.status = "refunded"

    vendor.balance = (vendor.balance - order.total_amount).quantize(Decimal("0.01"))

    # Restore stock for EVERY line item in the order (entire-order refund)
    if order.items:
        for item in order.items:
            if item.product_id is not None:
                prod_res = await db.execute(
                    select(Product).where(Product.id == item.product_id, Product.vendor_id == vendor.id)
                )
                prod = prod_res.scalar_one_or_none()
                if prod is not None:
                    prod.stock_quantity += item.quantity
    elif order.product_id is not None:
        prod_result = await db.execute(
            select(Product).where(Product.id == order.product_id, Product.vendor_id == vendor.id)
        )
        product = prod_result.scalar_one_or_none()
        if product is not None:
            product.stock_quantity += order.quantity

    await db.commit()
    await db.refresh(vendor)

    code = format_order_code(order.id)
    item_summary = summarize_product_names([i.product_name for i in order.items])
    await create_and_push_notification(
        db,
        customer_email=order.customer_email,
        order_id=order.id,
        title=f"Refund Issued • {item_summary}",
        message=f"Full refund of ₹{order.total_amount:,.0f} for {item_summary} ({code}) was issued by {vendor.name}.",
        event_type="order_refunded",
    )

    return RefundResponse(
        order_id=order.id,
        status=order.status,
        refunded_amount=order.total_amount,
        updated_vendor_balance=vendor.balance,
        message=f"Entire order {code} ({item_summary}) refunded for ₹{order.total_amount:,.0f}. Updated vendor balance: ₹{vendor.balance:,.0f}.",
    )
