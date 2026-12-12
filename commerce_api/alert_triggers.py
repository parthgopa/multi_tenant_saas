from datetime import datetime, timezone
from decimal import Decimal
from typing import Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from models import Product, ProductAlert
from ws_notifications import create_and_push_notification


async def check_and_trigger_product_alerts(
    db: AsyncSession,
    product: Product,
    *,
    old_price: Optional[Decimal] = None,
    old_stock: Optional[int] = None,
) -> int:
    """
    Evaluate active customer product_alerts whenever a seller lowers a product's
    price or restocks an out-of-stock item (manually or via Purchase Order receipt).
    Pushes live WebSocket notifications immediately to every matching shopper.
    """
    triggered_count = 0
    now = datetime.now(timezone.utc)

    # 1. Price-Drop Alerts
    if old_price is not None and Decimal(product.price) < Decimal(old_price):
        new_p = Decimal(product.price)
        prev_p = Decimal(old_price)
        drop_amt = prev_p - new_p

        res = await db.execute(
            select(ProductAlert).where(
                ProductAlert.product_id == product.id,
                ProductAlert.alert_type == "price_drop",
                ProductAlert.is_active.is_(True),
            )
        )
        alerts = list(res.scalars().all())
        for alert in alerts:
            if alert.target_price is not None and new_p > Decimal(alert.target_price):
                continue
            alert.is_active = False
            alert.triggered_at = now
            triggered_count += 1
            await create_and_push_notification(
                db,
                customer_email=alert.customer_email,
                order_id=None,
                title=f"Price Drop Alert • {product.name}",
                message=(
                    f"{product.name} ({product.sku}) just dropped from "
                    f"₹{prev_p:,.0f} to ₹{new_p:,.0f} (save ₹{drop_amt:,.0f})!"
                ),
                event_type="price_drop",
            )

    # 2. Back-in-Stock Alerts
    if old_stock is not None and int(old_stock) <= 0 and int(product.stock_quantity) > 0:
        res = await db.execute(
            select(ProductAlert).where(
                ProductAlert.product_id == product.id,
                ProductAlert.alert_type == "back_in_stock",
                ProductAlert.is_active.is_(True),
            )
        )
        alerts = list(res.scalars().all())
        for alert in alerts:
            alert.is_active = False
            alert.triggered_at = now
            triggered_count += 1
            await create_and_push_notification(
                db,
                customer_email=alert.customer_email,
                order_id=None,
                title=f"Back in Stock • {product.name}",
                message=(
                    f"Great news! {product.name} ({product.sku}) is back in stock "
                    f"({product.stock_quantity} units available at ₹{Decimal(product.price):,.0f})."
                ),
                event_type="back_in_stock",
            )

    if triggered_count > 0:
        await db.commit()

    return triggered_count
