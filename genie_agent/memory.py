"""G2 Past-Order Preference Memory & Authenticated Profile Loader."""

from __future__ import annotations

import asyncio
from collections import Counter
from typing import Any

import httpx

if __package__:
    from .auth import AuthUser, get_twiggy_api_url
else:
    from auth import AuthUser, get_twiggy_api_url


def summarize_preference_memory(orders: list[dict[str, Any]]) -> str:
    """Summarize non-cancelled order history in O(N) into compact preference memory."""
    if not isinstance(orders, list) or not orders:
        return "No past orders yet."

    dish_counts: Counter[str] = Counter()
    restaurant_counts: Counter[str] = Counter()
    order_count = 0
    total_spend = 0

    for order in orders:
        if not isinstance(order, dict):
            continue
        status = str(order.get("status") or "").strip().upper()
        if status == "CANCELLED":
            continue

        order_count += 1

        raw_total = order.get("total_amount")
        if isinstance(raw_total, (int, float)):
            total_spend += int(round(raw_total))

        restaurant_name = str(
            order.get("restaurant_name") or order.get("restaurant_id") or ""
        ).strip()
        if restaurant_name:
            restaurant_counts[restaurant_name] += 1

        items = order.get("items") or []
        if isinstance(items, list):
            for item in items:
                if not isinstance(item, dict):
                    continue
                dish_name = str(item.get("dish_name") or item.get("name") or "").strip()
                if not dish_name:
                    continue
                qty = item.get("quantity", 1)
                safe_qty = int(qty) if isinstance(qty, (int, float)) and int(qty) > 0 else 1
                dish_counts[dish_name] += safe_qty

    if order_count == 0:
        return "No past orders yet."

    avg_spend = int(round(total_spend / order_count))
    top_dishes = dish_counts.most_common(3)
    top_restaurants = restaurant_counts.most_common(2)

    parts: list[str] = [
        f"Past non-cancelled orders: {order_count}",
        f"Average spend: ₹{avg_spend}",
    ]
    if top_dishes:
        dishes_str = ", ".join(f"{name} ({count}x)" for name, count in top_dishes)
        parts.append(f'Top dishes ("your usual"): {dishes_str}')
    if top_restaurants:
        rests_str = ", ".join(
            f"{name} ({count} {'order' if count == 1 else 'orders'})"
            for name, count in top_restaurants
        )
        parts.append(f"Favorite restaurants: {rests_str}")

    return " | ".join(parts) + "."


async def fetch_user_profile_and_memory(user: AuthUser) -> tuple[dict[str, Any], str]:
    """Fetch user profile (`/api/auth/me`) and order history (`/api/orders`) gracefully."""
    fallback_profile: dict[str, Any] = {
        "id": user.user_id,
        "email": user.email,
        "full_name": user.email.split("@")[0] if user.email else "Twiggy Diner",
        "role": user.role,
        "diet": user.diet,
        "allergens": [],
        "city": user.city,
        "address": f"{user.city} (profile default)",
        "budget": None,
    }
    memory_summary = "No past orders yet."

    headers = {"Authorization": f"Bearer {user.token}"}
    try:
        async with httpx.AsyncClient(
            base_url=get_twiggy_api_url(),
            headers=headers,
            timeout=8.0,
        ) as client:
            me_result, orders_result = await asyncio.gather(
                client.get("/api/auth/me"),
                client.get("/api/orders"),
                return_exceptions=True,
            )

        if isinstance(me_result, httpx.Response) and me_result.is_success:
            try:
                me_data = me_result.json()
                if isinstance(me_data, dict):
                    fallback_profile.update(me_data)
            except ValueError:
                pass

        if isinstance(orders_result, httpx.Response) and orders_result.is_success:
            try:
                orders_data = orders_result.json()
                if isinstance(orders_data, list):
                    memory_summary = summarize_preference_memory(orders_data)
            except ValueError:
                pass
    except Exception:
        pass

    return fallback_profile, memory_summary


async def fetch_live_meal_context(user: AuthUser) -> str:
    """Fetch compact live IST meal slot & weather context from `/api/suggestions/context`."""
    headers = {"Authorization": f"Bearer {user.token}"}
    try:
        async with httpx.AsyncClient(
            base_url=get_twiggy_api_url(),
            headers=headers,
            timeout=3.0,
        ) as client:
            resp = await client.get("/api/suggestions/context", params={"limit": 3})
        if not resp.is_success:
            return ""
        data = resp.json()
        if not isinstance(data, dict):
            return ""
        city = str(data.get("city") or user.city)
        time_ist = str(data.get("local_time_ist") or "")
        meal_slot = str(data.get("meal_slot") or "")
        weather = data.get("weather") or {}
        w_desc = str(weather.get("description") or weather.get("condition") or "")
        w_temp = weather.get("temperature_c")
        cuisines = data.get("suggested_cuisines") or []
        parts = [f"City: {city}"]
        if time_ist:
            parts.append(f"IST: {time_ist}")
        if meal_slot:
            parts.append(f"Meal slot: {meal_slot}")
        if w_desc or w_temp is not None:
            temp_part = f"{int(round(w_temp))}°C" if isinstance(w_temp, (int, float)) else ""
            parts.append(f"Weather: {' '.join(p for p in (w_desc, temp_part) if p)}")
        if isinstance(cuisines, list) and cuisines:
            parts.append(f"Suggested cuisines: {', '.join(str(c) for c in cuisines[:4])}")
        return " | ".join(parts)
    except Exception:
        return ""


def _truncate_text(text: str, max_chars: int) -> str:
    cleaned = " ".join((text or "").split())
    if len(cleaned) <= max_chars:
        return cleaned
    return cleaned[: max_chars - 1].rstrip() + "…"


def compact_chat_history(
    rows: list[Any],
    *,
    existing_summary: str = "",
    summary_upto_id: int = 0,
    keep_recent: int = 8,
    max_recent_chars: int = 900,
    max_summary_chars: int = 1100,
) -> tuple[list[dict[str, str]], str, int]:
    """Deterministically bound LLM prompt token usage with ZERO extra LLM summarization calls.

    - Keeps the most recent `keep_recent` messages verbatim (capped at `max_recent_chars` each).
    - Folds older unseen messages into a crisp rolling `context_summary` capped at `max_summary_chars`.
    Returns: (recent_history, updated_summary, new_summary_upto_id).
    """
    if not rows:
        return [], (existing_summary or "")[:max_summary_chars], int(summary_upto_id or 0)

    if len(rows) <= keep_recent:
        recent = [
            {
                "role": str(r.role),
                "content": _truncate_text(str(r.content or ""), max_recent_chars),
            }
            for r in rows
            if str(r.role) in ("user", "assistant")
        ]
        return recent, (existing_summary or "")[:max_summary_chars], int(summary_upto_id or 0)

    cutoff_idx = len(rows) - keep_recent
    older = rows[:cutoff_idx]
    recent_rows = rows[cutoff_idx:]

    summary_lines: list[str] = []
    if existing_summary and existing_summary.strip():
        summary_lines.extend(
            line.strip() for line in existing_summary.strip().splitlines() if line.strip()
        )

    new_upto = int(summary_upto_id or 0)
    for row in older:
        rid = int(getattr(row, "id", 0) or 0)
        if rid and rid <= summary_upto_id:
            continue
        role = str(getattr(row, "role", "")).lower()
        if role not in ("user", "assistant"):
            continue
        snippet = _truncate_text(str(getattr(row, "content", "") or ""), 130)
        if not snippet:
            continue
        tag = "U" if role == "user" else "A"
        summary_lines.append(f"- {tag}: {snippet}")
        if rid > new_upto:
            new_upto = rid

    # Keep the rolling summary bounded by dropping the oldest bullets first
    while summary_lines and len("\n".join(summary_lines)) > max_summary_chars:
        summary_lines.pop(0)

    updated_summary = "\n".join(summary_lines)[:max_summary_chars]
    recent_history = [
        {
            "role": str(r.role),
            "content": _truncate_text(str(r.content or ""), max_recent_chars),
        }
        for r in recent_rows
        if str(r.role) in ("user", "assistant")
    ]
    return recent_history, updated_summary, new_upto
