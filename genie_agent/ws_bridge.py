"""G3 Live WebSocket bridge: streams Twiggy order status updates into Genie chat sessions."""

from __future__ import annotations

import asyncio
import json
import logging
from typing import Any, Optional

import websockets
from fastapi import WebSocket, WebSocketDisconnect
from sqlalchemy import select
from websockets.exceptions import ConnectionClosed, WebSocketException

from auth import AuthUser, get_twiggy_ws_url
from database import AsyncSessionLocal, GenieChatMessage, GenieChatSession, utcnow

logger = logging.getLogger("twiggy.genie.ws_bridge")

SUPPORTED_ORDER_EVENTS: frozenset[str] = frozenset(
    {
        "order_placed",
        "order_status_updated",
        "order_cancelled",
    }
)

_DEFAULT_STATUS_BY_EVENT: dict[str, str] = {
    "order_placed": "PLACED",
    "order_status_updated": "UPDATED",
    "order_cancelled": "CANCELLED",
}


def format_order_event_card(raw_event: dict[str, Any]) -> Optional[dict[str, Any]]:
    """Convert an upstream twiggy_api /ws/orders event into a Genie chat tracking card.

    Ignores control frames (`connected`, `pong`, `ping`) and unrecognized event types.
    """
    if not isinstance(raw_event, dict):
        return None

    event_type = str(raw_event.get("type") or raw_event.get("event_type") or "").strip()
    if event_type not in SUPPORTED_ORDER_EVENTS:
        return None

    data = raw_event.get("data") if isinstance(raw_event.get("data"), dict) else raw_event
    payload = data.get("payload") if isinstance(data.get("payload"), dict) else {}

    order_id = str(
        data.get("order_id")
        or payload.get("order_id")
        or raw_event.get("order_id")
        or ""
    ).strip()
    restaurant_id = str(
        payload.get("restaurant_id")
        or data.get("restaurant_id")
        or raw_event.get("restaurant_id")
        or ""
    ).strip()
    status_val = str(
        payload.get("status")
        or data.get("status")
        or raw_event.get("status")
        or _DEFAULT_STATUS_BY_EVENT.get(event_type, "")
    ).strip()
    title = str(
        data.get("title")
        or raw_event.get("title")
        or f"Order {status_val or event_type}"
    ).strip()

    restaurant_name = str(
        payload.get("restaurant_name")
        or data.get("restaurant_name")
        or raw_event.get("restaurant_name")
        or ""
    ).strip()
    if not restaurant_name and "—" in title:
        restaurant_name = title.split("—", 1)[1].strip()

    message = str(
        data.get("message")
        or raw_event.get("message")
        or f"Order {order_id} is now {status_val}."
    ).strip()
    created_at = str(
        data.get("created_at")
        or payload.get("updated_at")
        or raw_event.get("created_at")
        or utcnow().isoformat()
    ).strip()

    return {
        "type": "order_status_card",
        "data": {
            "order_id": order_id,
            "restaurant_id": restaurant_id,
            "restaurant_name": restaurant_name,
            "status": status_val,
            "title": title,
            "message": message,
            "event_type": event_type,
            "created_at": created_at,
        },
    }


async def persist_order_event_message(
    session_id: str,
    card: dict[str, Any],
) -> Optional[int]:
    """Persist an order tracking card into `genie_chat_messages` and touch `session.updated_at`."""
    data = card.get("data")
    if not isinstance(data, dict):
        return None

    title = str(data.get("title") or "Order Update").strip()
    message = str(data.get("message") or "").strip()
    content = f"{title}: {message}" if message else title

    try:
        async with AsyncSessionLocal() as db:
            session = (
                await db.execute(
                    select(GenieChatSession).where(GenieChatSession.id == session_id)
                )
            ).scalar_one_or_none()
            if session is None:
                return None

            now = utcnow()
            msg = GenieChatMessage(
                session_id=session_id,
                role="order_event",
                content=content,
                tool_calls=[],
                meta=dict(data),
                created_at=now,
            )
            session.updated_at = now
            db.add(msg)
            await db.commit()
            await db.refresh(msg)
            return msg.id
    except Exception as exc:
        logger.warning("Failed to persist order_event for session %s: %s", session_id, exc)
        return None


async def _client_keepalive(ws: WebSocket) -> None:
    """Read client frames and reply to text `ping` with JSON `pong` until disconnect."""
    try:
        while True:
            msg = await ws.receive_text()
            if msg.strip().lower() == "ping":
                await ws.send_json({"type": "pong"})
    except (WebSocketDisconnect, asyncio.CancelledError):
        return
    except Exception:
        return


async def bridge_order_updates_to_chat(
    ws: WebSocket,
    *,
    user: AuthUser,
    session_id: str,
) -> None:
    """Bridge live upstream `/ws/orders` updates into a Genie chat WebSocket session."""
    upstream_url = f"{get_twiggy_ws_url()}/ws/orders?token={user.token}"

    try:
        async with websockets.connect(
            upstream_url,
            ping_interval=20,
            ping_timeout=20,
        ) as upstream_ws:
            try:
                await ws.send_json(
                    {
                        "type": "connected",
                        "session_id": session_id,
                        "user_id": user.user_id,
                    }
                )
            except (WebSocketDisconnect, Exception):
                return

            async def upstream_to_client() -> None:
                try:
                    async for raw_message in upstream_ws:
                        if isinstance(raw_message, bytes):
                            raw_message = raw_message.decode("utf-8", errors="ignore")
                        try:
                            parsed = json.loads(raw_message)
                        except (TypeError, ValueError):
                            continue

                        card = format_order_event_card(parsed)
                        if card is None:
                            continue

                        await persist_order_event_message(session_id, card)
                        await ws.send_json(card)
                except (ConnectionClosed, WebSocketDisconnect, asyncio.CancelledError):
                    return
                except Exception as exc:
                    logger.warning(
                        "Upstream WS read/forward error for session %s: %s",
                        session_id,
                        exc,
                    )
                    return

            upstream_task = asyncio.create_task(
                upstream_to_client(),
                name=f"genie-ws-upstream-{session_id}",
            )
            keepalive_task = asyncio.create_task(
                _client_keepalive(ws),
                name=f"genie-ws-keepalive-{session_id}",
            )
            tasks = {upstream_task, keepalive_task}
            try:
                _done, pending = await asyncio.wait(
                    tasks,
                    return_when=asyncio.FIRST_COMPLETED,
                )
                for task in pending:
                    task.cancel()
                if pending:
                    await asyncio.gather(*pending, return_exceptions=True)
            finally:
                for task in tasks:
                    if not task.done():
                        task.cancel()
                await asyncio.gather(*tasks, return_exceptions=True)

    except (OSError, WebSocketException, asyncio.TimeoutError) as exc:
        logger.warning(
            "Upstream /ws/orders unavailable for session %s (%s); degrading cleanly.",
            session_id,
            exc,
        )
        try:
            await ws.send_json(
                {
                    "type": "connected",
                    "session_id": session_id,
                    "user_id": user.user_id,
                }
            )
            await _client_keepalive(ws)
        except (WebSocketDisconnect, Exception):
            return
    except (WebSocketDisconnect, asyncio.CancelledError):
        return
    except Exception as exc:
        logger.warning("Unexpected WS bridge error for session %s: %s", session_id, exc)
        return
