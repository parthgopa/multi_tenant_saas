"""Real-time WebSocket notification hub for Twiggy customer order tracking & partner alerts."""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
from typing import Any, Optional

from fastapi import WebSocket
from sqlalchemy.ext.asyncio import AsyncSession

from models import Notification


class WebSocketHub:
    """In-process pub/sub hub keyed by channel (`user:<id>` or `partner:<restaurant_id>`)."""

    def __init__(self) -> None:
        self._connections: dict[str, set[WebSocket]] = {}

    async def connect(self, channel: str, ws: WebSocket) -> None:
        await ws.accept()
        key = channel.lower()
        self._connections.setdefault(key, set()).add(ws)

    def disconnect(self, channel: str, ws: WebSocket) -> None:
        key = channel.lower()
        conns = self._connections.get(key)
        if conns:
            conns.discard(ws)
            if not conns:
                self._connections.pop(key, None)

    def active_count(self, channel: str) -> int:
        return len(self._connections.get(channel.lower(), set()))

    async def push(self, channel: str, message: dict[str, Any]) -> None:
        key = channel.lower()
        conns = list(self._connections.get(key, set()))
        if not conns:
            return
        dead: list[WebSocket] = []
        for ws in conns:
            try:
                await ws.send_json(message)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self.disconnect(key, ws)


ws_hub = WebSocketHub()


async def persist_and_broadcast(
    db: AsyncSession,
    *,
    channel: str,
    order_id: Optional[str],
    title: str,
    message: str,
    event_type: str,
    payload: Optional[dict[str, Any]] = None,
) -> Notification:
    """Persist a notification row and broadcast it to live WebSocket listeners."""
    now = datetime.now(timezone.utc)
    notif = Notification(
        channel=channel.lower(),
        order_id=order_id,
        title=title[:200],
        message=message,
        event_type=event_type,
        payload=payload or {},
        is_read=False,
        created_at=now,
    )
    db.add(notif)
    await db.commit()
    await db.refresh(notif)

    envelope = {
        "type": event_type,
        "data": {
            "id": notif.id,
            "order_id": notif.order_id,
            "title": notif.title,
            "message": notif.message,
            "event_type": notif.event_type,
            "payload": notif.payload,
            "created_at": notif.created_at.isoformat(),
        },
    }
    try:
        asyncio.get_running_loop().create_task(ws_hub.push(channel, envelope))
    except RuntimeError:
        pass
    return notif
