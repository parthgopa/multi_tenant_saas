"""Async Order Lifecycle Simulator (PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED).

Uses row-level locking (`FOR UPDATE SKIP LOCKED`) so concurrent `cancel_order` requests can never
race with automatic stage progression. Configurable via `SIMULATOR_STEP_SECONDS` env var.
"""

from __future__ import annotations

import asyncio
import logging
import os
from datetime import datetime, timedelta, timezone
from typing import Optional

from sqlalchemy import select

from database import AsyncSessionLocal
from guardrails import ACTIVE_SIMULATOR_STATUSES, NEXT_STATUS_MAP
from models import FoodOrder, Restaurant
from ws_manager import persist_and_broadcast

logger = logging.getLogger("twiggy.simulator")

STATUS_MESSAGES: dict[str, tuple[str, str]] = {
    "ACCEPTED": (
        "Order Accepted",
        "Lovely! The kitchen has accepted your order and is getting started.",
    ),
    "PREPARING": (
        "Preparing Your Meal",
        "Our chef is freshly preparing your dishes right now.",
    ),
    "OUT_FOR_DELIVERY": (
        "Out for Delivery",
        "Your delivery partner is on the way — arriving shortly!",
    ),
    "DELIVERED": (
        "Order Delivered",
        "Your meal has arrived. Enjoy your food and do share a quick rating!",
    ),
}


def get_step_seconds() -> float:
    raw = os.getenv("SIMULATOR_STEP_SECONDS", "8")
    try:
        val = float(raw)
        return max(0.05, val)
    except ValueError:
        return 8.0


async def advance_orders_once(
    *,
    min_age_seconds: Optional[float] = None,
    order_id: Optional[str] = None,
) -> list[dict[str, str]]:
    """Advance eligible active orders by one lifecycle stage with row-level lock safety.

    Returns a list of `{"order_id", "from_status", "to_status"}` transitions performed.
    """
    step = get_step_seconds() if min_age_seconds is None else max(0.0, float(min_age_seconds))
    now = datetime.now(timezone.utc)
    cutoff = now - timedelta(seconds=step)
    transitions: list[dict[str, str]] = []

    async with AsyncSessionLocal() as db:
        stmt = (
            select(FoodOrder)
            .where(
                FoodOrder.status.in_(ACTIVE_SIMULATOR_STATUSES),
                FoodOrder.updated_at <= cutoff,
            )
            .with_for_update(skip_locked=True)
        )
        if order_id is not None:
            stmt = stmt.where(FoodOrder.id == order_id)

        orders = list((await db.execute(stmt)).scalars().all())
        if not orders:
            return transitions

        rest_ids = {o.restaurant_id for o in orders}
        rest_rows = (
            await db.execute(
                select(Restaurant.id, Restaurant.name, Restaurant.auto_order_status).where(
                    Restaurant.id.in_(rest_ids)
                )
            )
        ).all()
        rest_names = {rid: rname for rid, rname, _ in rest_rows}
        auto_mode_map = {rid: bool(auto_flag) for rid, _, auto_flag in rest_rows}

        broadcast_queue: list[tuple[str, str, str, str, dict]] = []

        for order in orders:
            # Respect restaurant's Manual status control mode
            if not auto_mode_map.get(order.restaurant_id, True):
                continue
            old_status = order.status
            new_status = NEXT_STATUS_MAP.get(old_status)
            if not new_status:
                continue

            title, note = STATUS_MESSAGES.get(new_status, (new_status, f"Status updated to {new_status}"))
            rname = rest_names.get(order.restaurant_id, order.restaurant_id)
            history = list(order.status_history or [])
            history.append(
                {
                    "status": new_status,
                    "at": now.isoformat(),
                    "note": note,
                }
            )
            order.status = new_status
            order.status_history = history
            order.updated_at = now

            transitions.append(
                {
                    "order_id": order.id,
                    "from_status": old_status,
                    "to_status": new_status,
                }
            )
            event_payload = {
                "order_id": order.id,
                "restaurant_id": order.restaurant_id,
                "restaurant_name": rname,
                "status": new_status,
                "previous_status": old_status,
                "updated_at": now.isoformat(),
            }
            broadcast_queue.append(
                (f"user:{order.user_id}", order.id, f"{title} — {rname}", note, event_payload)
            )
            broadcast_queue.append(
                (
                    f"partner:{order.restaurant_id}",
                    order.id,
                    f"Order {order.id}: {new_status}",
                    note,
                    event_payload,
                )
            )

        await db.commit()

        for channel, oid, title, note, payload in broadcast_queue:
            await persist_and_broadcast(
                db,
                channel=channel,
                order_id=oid,
                title=title,
                message=note,
                event_type="order_status_updated",
                payload=payload,
            )

    return transitions


class OrderLifecycleSimulator:
    """Managed background asyncio task advancing orders every tick."""

    def __init__(self) -> None:
        self._task: Optional[asyncio.Task] = None
        self._stop_event = asyncio.Event()

    def start(self) -> None:
        if os.getenv("TWIGGY_DISABLE_BG_SIMULATOR") == "1":
            return
        if os.getenv("ENABLE_ORDER_SIMULATOR", "true").strip().lower() in ("0", "false", "no", "off"):
            return
        if self._task is None or self._task.done():
            self._stop_event = asyncio.Event()
            self._task = asyncio.create_task(self._run_loop(), name="twiggy-order-simulator")

    async def stop(self) -> None:
        if self._task is None:
            return
        self._stop_event.set()
        self._task.cancel()
        try:
            await self._task
        except asyncio.CancelledError:
            pass
        self._task = None

    async def _run_loop(self) -> None:
        while not self._stop_event.is_set():
            poll_interval = min(1.0, max(0.05, get_step_seconds() / 2.0))
            try:
                await advance_orders_once()
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.warning("Simulator tick error: %s", exc)
            try:
                await asyncio.wait_for(self._stop_event.wait(), timeout=poll_interval)
            except asyncio.TimeoutError:
                continue


simulator = OrderLifecycleSimulator()
