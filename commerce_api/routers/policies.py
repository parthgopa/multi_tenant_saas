from decimal import Decimal
from typing import List

from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from auth import get_current_vendor
from database import get_db
from models import Order, Policy, Product, Vendor
from schemas import AnalyticsSummaryResponse, PolicyResponse

router = APIRouter(tags=["Policies & Analytics"])


@router.get(
    "/api/policies",
    response_model=List[PolicyResponse],
    operation_id="list_vendor_policies",
    summary="List return, shipping, refund, and warranty policies for the vendor",
    description=(
        "Retrieves all official store policies scoped to the authenticated vendor, "
        "such as return windows, restocking fees, shipping rules, and warranties."
    ),
)
async def list_vendor_policies(
    vendor: Vendor = Depends(get_current_vendor),
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(
        select(Policy).where(Policy.vendor_id == vendor.id).order_by(Policy.id.asc())
    )
    return list(result.scalars().all())


@router.get(
    "/api/analytics/summary",
    response_model=AnalyticsSummaryResponse,
    operation_id="get_vendor_analytics_summary",
    summary="Get revenue, order counts, and inventory analytics for the vendor",
    description=(
        "Computes a real-time summary of the authenticated vendor's balance, gross paid revenue, "
        "refund totals, order counts by status, and low-stock product alerts."
    ),
)
async def get_vendor_analytics_summary(
    vendor: Vendor = Depends(get_current_vendor),
    db: AsyncSession = Depends(get_db),
):
    orders_res = await db.execute(select(Order).where(Order.vendor_id == vendor.id))
    orders = list(orders_res.scalars().all())

    products_res = await db.execute(select(Product).where(Product.vendor_id == vendor.id))
    products = list(products_res.scalars().all())

    gross_paid = sum(
        (o.total_amount for o in orders if o.status in ("paid", "shipped", "delivered")),
        Decimal("0.00"),
    )
    total_refunded = sum(
        (o.total_amount for o in orders if o.status == "refunded"),
        Decimal("0.00"),
    )
    paid_count = sum(1 for o in orders if o.status in ("paid", "shipped", "delivered"))
    pending_count = sum(1 for o in orders if o.status == "pending")
    refunded_count = sum(1 for o in orders if o.status == "refunded")
    low_stock_count = sum(1 for p in products if p.stock_quantity <= 5)

    return AnalyticsSummaryResponse(
        vendor_id=vendor.id,
        vendor_name=vendor.name,
        current_balance=vendor.balance,
        gross_paid_revenue=gross_paid,
        total_refunded_amount=total_refunded,
        total_orders=len(orders),
        paid_orders=paid_count,
        pending_orders=pending_count,
        refunded_orders=refunded_count,
        total_products=len(products),
        low_stock_products=low_stock_count,
    )
