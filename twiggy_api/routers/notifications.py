"""In-app notification inbox endpoints strictly isolated per customer or restaurant partner."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from database import get_db
from models import Notification, TwiggyUser
from security import get_current_user

router = APIRouter(prefix="/api/notifications", tags=["Notifications"])


def _channel_for_user(user: TwiggyUser) -> str:
    if user.role == "partner" and user.partner_restaurant_id:
        return f"partner:{user.partner_restaurant_id}".lower()
    return f"user:{user.id}".lower()


def _serialize_notification(n: Notification) -> dict[str, Any]:
    return {
        "id": n.id,
        "channel": n.channel,
        "order_id": n.order_id,
        "title": n.title,
        "message": n.message,
        "event_type": n.event_type,
        "payload": dict(n.payload or {}),
        "is_read": bool(n.is_read),
        "created_at": n.created_at.isoformat(),
    }


@router.get("")
async def list_notifications(
    limit: int = Query(default=40, ge=1, le=100),
    unread_only: bool = Query(default=False),
    user: TwiggyUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Return latest notifications & unread badge count scoped to the authenticated user/partner."""
    channel = _channel_for_user(user)
    unread_count = int(
        (
            await db.execute(
                select(func.count())
                .select_from(Notification)
                .where(Notification.channel == channel, Notification.is_read.is_(False))
            )
        ).scalar_one()
    )

    stmt = select(Notification).where(Notification.channel == channel)
    if unread_only:
        stmt = stmt.where(Notification.is_read.is_(False))
    stmt = stmt.order_by(Notification.created_at.desc(), Notification.id.desc()).limit(limit)

    rows = list((await db.execute(stmt)).scalars().all())
    return {
        "channel": channel,
        "unread_count": unread_count,
        "items": [_serialize_notification(n) for n in rows],
    }


@router.post("/{notification_id}/read")
async def mark_notification_read(
    notification_id: int,
    user: TwiggyUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Mark a single owned notification as read."""
    channel = _channel_for_user(user)
    notif = (
        await db.execute(
            select(Notification).where(
                Notification.id == notification_id,
                Notification.channel == channel,
            )
        )
    ).scalar_one_or_none()
    if notif is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Notification not found.",
        )
    notif.is_read = True
    await db.commit()
    return _serialize_notification(notif)


@router.post("/read-all")
async def mark_all_notifications_read(
    user: TwiggyUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Mark all unread notifications for the authenticated user/partner as read."""
    channel = _channel_for_user(user)
    res = await db.execute(
        update(Notification)
        .where(Notification.channel == channel, Notification.is_read.is_(False))
        .values(is_read=True)
    )
    await db.commit()
    return {"ok": True, "marked_read": int(res.rowcount or 0)}


@router.delete("/clear-read")
async def clear_read_notifications(
    user: TwiggyUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Clear already-read notifications for the authenticated user/partner."""
    channel = _channel_for_user(user)
    res = await db.execute(
        delete(Notification).where(
            Notification.channel == channel,
            Notification.is_read.is_(True),
        )
    )
    await db.commit()
    return {"ok": True, "deleted": int(res.rowcount or 0)}
