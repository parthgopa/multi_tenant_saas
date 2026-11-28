import asyncio
from datetime import datetime, timezone
from typing import Any, Optional

from fastapi import WebSocket
from sqlalchemy.ext.asyncio import AsyncSession

from models import Notification


class NotificationHub:
    """Manages live WebSocket connections keyed by customer email."""

    def __init__(self) -> None:
        self._connections: dict[str, set[WebSocket]] = {}

    async def connect(self, email: str, ws: WebSocket) -> None:
        await ws.accept()
        key = email.lower()
        self._connections.setdefault(key, set()).add(ws)

    def disconnect(self, email: str, ws: WebSocket) -> None:
        key = email.lower()
        conns = self._connections.get(key)
        if conns:
            conns.discard(ws)
            if not conns:
                self._connections.pop(key, None)

    async def push(self, email: str, payload: dict[str, Any]) -> None:
        key = email.lower()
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
    """Persist a customer notification in PostgreSQL and push it immediately via WebSocket."""
    notif = Notification(
        customer_email=customer_email.lower(),
        order_id=order_id,
        title=title,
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
    # Push non-blockingly so a slow client never stalls HTTP response
    asyncio.create_task(notification_hub.push(customer_email, payload))
    return notif
