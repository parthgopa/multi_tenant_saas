"""Real-time WebSocket notification hub for Twiggy customer order tracking & partner alerts.

Uses PostgreSQL `LISTEN / NOTIFY` (`twiggy_ws_events`) so notifications inserted by ANY
`twiggy_api` process/worker/replica fan out immediately to all connected WebSockets, with
bounded in-process `(channel, notif_id)` deduplication for exact-once delivery.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
from collections import deque
from datetime import datetime, timezone
from typing import Any, Optional

import asyncpg
from fastapi import WebSocket
from sqlalchemy.ext.asyncio import AsyncSession

from database import DATABASE_URL
from models import Notification

logger = logging.getLogger("twiggy.ws")
PG_NOTIFY_CHANNEL = "twiggy_ws_events"


def _asyncpg_dsn(url: str) -> str:
    if url.startswith("postgresql+asyncpg://"):
        return url.replace("postgresql+asyncpg://", "postgresql://", 1)
    if url.startswith("postgres://"):
        return url.replace("postgres://", "postgresql://", 1)
    return url


class WebSocketHub:
    """Pub/sub hub keyed by channel (`user:<id>`, `partner:<rid>`, `group:<code>`)."""

    def __init__(self) -> None:
        self._connections: dict[str, set[WebSocket]] = {}
        self._dedupe_order: deque[tuple[str, int]] = deque()
        self._dedupe_set: set[tuple[str, int]] = set()
        self._dedupe_limit = 512
        self._listener_task: Optional[asyncio.Task] = None
        self._listener_stop = asyncio.Event()
        self._pg_conn: Optional[asyncpg.Connection] = None
        self._ready_event = asyncio.Event()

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

    def _mark_pushed(self, channel: str, notif_id: Optional[int]) -> bool:
        """Return True if this `(channel, notif_id)` has NOT been pushed yet."""
        if notif_id is None:
            return True
        key = (channel.lower(), int(notif_id))
        if key in self._dedupe_set:
            return False
        self._dedupe_set.add(key)
        self._dedupe_order.append(key)
        while len(self._dedupe_order) > self._dedupe_limit:
            oldest = self._dedupe_order.popleft()
            self._dedupe_set.discard(oldest)
        return True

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

    async def push_notification(
        self,
        channel: str,
        notif_id: Optional[int],
        envelope: dict[str, Any],
    ) -> None:
        """Deduplicated push for persisted notification events."""
        if not self._mark_pushed(channel, notif_id):
            return
        await self.push(channel, envelope)

    def _handle_pg_notify(
        self,
        _conn: asyncpg.Connection,
        _pid: int,
        _channel_name: str,
        payload: str,
    ) -> None:
        try:
            data = json.loads(payload)
        except Exception:
            return
        target_channel = str(data.get("channel") or "").strip().lower()
        if not target_channel or not self._connections.get(target_channel):
            return
        notif_id = data.get("id")
        envelope = {
            "type": data.get("event_type") or "notification",
            "data": {
                "id": notif_id,
                "channel": target_channel,
                "order_id": data.get("order_id"),
                "title": data.get("title") or "New Update",
                "message": data.get("message") or "",
                "event_type": data.get("event_type") or "notification",
                "payload": data.get("payload") if isinstance(data.get("payload"), dict) else {},
                "created_at": data.get("created_at") or datetime.now(timezone.utc).isoformat(),
            },
        }
        try:
            asyncio.get_running_loop().create_task(
                self.push_notification(target_channel, notif_id, envelope)
            )
        except RuntimeError:
            pass

    async def _pg_listener_loop(self) -> None:
        dsn = _asyncpg_dsn(DATABASE_URL)
        backoff = 1.0
        while not self._listener_stop.is_set():
            conn: Optional[asyncpg.Connection] = None
            try:
                conn = await asyncpg.connect(dsn)
                self._pg_conn = conn
                await conn.add_listener(PG_NOTIFY_CHANNEL, self._handle_pg_notify)
                self._ready_event.set()
                backoff = 1.0
                logger.info("PostgreSQL LISTEN active on channel '%s'", PG_NOTIFY_CHANNEL)
                while not self._listener_stop.is_set() and not conn.is_closed():
                    await asyncio.sleep(1.0)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                self._ready_event.clear()
                logger.warning("PG LISTEN interrupted (%s); retrying in %.1fs", exc, backoff)
                try:
                    await asyncio.wait_for(self._listener_stop.wait(), timeout=backoff)
                except asyncio.TimeoutError:
                    pass
                backoff = min(10.0, backoff * 2.0)
            finally:
                self._ready_event.clear()
                if conn is not None and not conn.is_closed():
                    try:
                        await conn.remove_listener(PG_NOTIFY_CHANNEL, self._handle_pg_notify)
                    except Exception:
                        pass
                    try:
                        await conn.close()
                    except Exception:
                        pass
                if self._pg_conn is conn:
                    self._pg_conn = None

    def start_pg_listener(self, *, force: bool = False) -> None:
        if not force and (os.getenv("PYTEST_CURRENT_TEST") or os.getenv("TWIGGY_TEST_MODE") == "1"):
            return
        if self._listener_task is None or self._listener_task.done():
            self._listener_stop = asyncio.Event()
            self._ready_event = asyncio.Event()
            self._listener_task = asyncio.create_task(
                self._pg_listener_loop(),
                name="twiggy-pg-ws-listener",
            )

    async def wait_listener_ready(self, timeout: float = 5.0) -> bool:
        try:
            await asyncio.wait_for(self._ready_event.wait(), timeout=timeout)
            return True
        except asyncio.TimeoutError:
            return False

    async def stop_pg_listener(self) -> None:
        if self._listener_task is None:
            return
        self._listener_stop.set()
        self._listener_task.cancel()
        try:
            await self._listener_task
        except asyncio.CancelledError:
            pass
        self._listener_task = None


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
    norm_channel = channel.lower()
    notif = Notification(
        channel=norm_channel,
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
            "channel": norm_channel,
            "order_id": notif.order_id,
            "title": notif.title,
            "message": notif.message,
            "event_type": notif.event_type,
            "payload": notif.payload,
            "created_at": notif.created_at.isoformat(),
        },
    }
    try:
        asyncio.get_running_loop().create_task(
            ws_hub.push_notification(norm_channel, notif.id, envelope)
        )
    except RuntimeError:
        pass
    return notif
