import asyncio
from datetime import datetime, timezone
from typing import Any, Optional, Sequence

from fastapi import WebSocket
from sqlalchemy.ext.asyncio import AsyncSession

from models import Notification


def format_order_code(order_id: int) -> str:
    return f"ET-{order_id:04d}"


def summarize_product_names(names: Sequence[str], fallback: str = "your items") -> str:
    clean = [n.strip() for n in names if n and n.strip()]
    if not clean:
        return fallback
    if len(clean) == 1:
        return clean[0]
    return f"{clean[0]} +{len(clean) - 1} more"


class NotificationHub:
    """Manages live WebSocket connections keyed by customer email or vendor:<id> channel."""

    def __init__(self) -> None:
        self._connections: dict[str, set[WebSocket]] = {}

    async def connect(self, channel_key: str, ws: WebSocket) -> None:
        await ws.accept()
        key = channel_key.lower()
        self._connections.setdefault(key, set()).add(ws)

    def disconnect(self, channel_key: str, ws: WebSocket) -> None:
        key = channel_key.lower()
        conns = self._connections.get(key)
        if conns:
            conns.discard(ws)
            if not conns:
                self._connections.pop(key, None)

    async def push(self, channel_key: str, payload: dict[str, Any]) -> None:
        key = channel_key.lower()
        conns = list(self._connections.get(key, set()))
        if not conns:
            return
        dead: list[WebSocket] = []
        for ws in conns:
            try:
                await ws.send_json(payload)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self.disconnect(key, ws)


notification_hub = NotificationHub()


async def create_and_push_notification(
    db: AsyncSession,
    *,
    customer_email: str,
    order_id: Optional[int],
    title: str,
    message: str,
    event_type: str,
) -> Notification:
    """Persist a notification in PostgreSQL and push it immediately via WebSocket."""
    channel = customer_email.lower()
    notif = Notification(
        customer_email=channel,
        order_id=order_id,
        title=title[:200],
        message=message,
        event_type=event_type,
        is_read=False,
    )
    db.add(notif)
    await db.commit()
    await db.refresh(notif)

    payload = {
        "type": "notification",
        "data": {
            "id": notif.id,
            "order_id": notif.order_id,
            "title": notif.title,
            "message": notif.message,
            "event_type": notif.event_type,
            "is_read": notif.is_read,
            "created_at": (
                notif.created_at.isoformat()
                if notif.created_at
                else datetime.now(timezone.utc).isoformat()
            ),
        },
    }
    asyncio.create_task(notification_hub.push(channel, payload))
    return notif


async def create_and_push_vendor_notification(
    db: AsyncSession,
    *,
    vendor_id: int,
    order_id: Optional[int],
    title: str,
    message: str,
    event_type: str,
) -> Notification:
    """Persist a seller-side notification and push it live to vendor:<vendor_id>."""
    return await create_and_push_notification(
        db,
        customer_email=f"vendor:{vendor_id}",
        order_id=order_id,
        title=title,
        message=message,
        event_type=event_type,
    )
