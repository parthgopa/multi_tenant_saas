"""G2 Past-Order & Group-Order Preference Memory, Exact History Formatting & Visual Cards."""

from __future__ import annotations

import asyncio
import re
from collections import Counter
from typing import Any

import httpx

if __package__:
    from .auth import AuthUser, get_twiggy_api_url
else:
    from auth import AuthUser, get_twiggy_api_url

_HISTORY_QUERY_RE = re.compile(
    r"\b("
    r"last\s+order|latest\s+order|recent\s+order|previous\s+order|past\s+order|"
    r"order\s+history|my\s+orders?|what\s+did\s+i\s+order|what\s+i\s+ordered|"
    r"group\s+order|group\s+orders|grp-[a-z0-9]+|shared\s+order|"
    r"last\s+time|pichla\s+order|mera\s+order|mera\s+last"
    r")\b",
    re.IGNORECASE,
)


def is_order_history_query(message: str) -> bool:
    """Return True when the user is asking about past/recent orders or group orders."""
    return bool(_HISTORY_QUERY_RE.search(message or ""))


def summarize_preference_memory(
    orders: list[dict[str, Any]],
    group_orders: list[dict[str, Any]] | None = None,
) -> str:
    """Summarize preference aggregates + exact latest orders & group orders for Genie."""
    sections: list[str] = []

    if isinstance(orders, list) and orders:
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

        if order_count > 0:
            avg_spend = int(round(total_spend / order_count))
            parts = [
                f"Past non-cancelled orders: {order_count}",
                f"Average spend: ₹{avg_spend}",
            ]
            top_dishes = dish_counts.most_common(3)
            top_rests = restaurant_counts.most_common(2)
            if top_dishes:
                parts.append(
                    'Top dishes ("your usual"): '
                    + ", ".join(f"{name} ({count}x)" for name, count in top_dishes)
                )
            if top_rests:
                parts.append(
                    "Favorite restaurants: "
                    + ", ".join(
                        f"{name} ({count} {'order' if count == 1 else 'orders'})"
                        for name, count in top_rests
                    )
                )
            sections.append(" | ".join(parts) + ".")

        # Exact latest 4 orders (so Genie NEVER claims exact order IDs/items are unavailable!)
        recent_lines: list[str] = ["Recent Exact Orders (newest first):"]
        for order in orders[:4]:
            if not isinstance(order, dict):
                continue
            oid = str(order.get("order_id") or "")
            rname = str(order.get("restaurant_name") or order.get("restaurant_id") or "")
            st = str(order.get("status") or "")
            tot = order.get("total_amount", 0)
            items = order.get("items") or []
            item_desc = ", ".join(
                f"{it.get('quantity', 1)}x {it.get('dish_name', 'Item')} (₹{it.get('line_total', 0)})"
                for it in items[:5]
                if isinstance(it, dict)
            )
            recent_lines.append(
                f"- {oid} | {rname} | Status: {st} | Total: ₹{tot} | Items: {item_desc or 'none'}"
            )
        sections.append("\n".join(recent_lines))
    else:
        sections.append("No past orders yet.")

    if isinstance(group_orders, list) and group_orders:
        g_lines: list[str] = ["Recent Group Orders (hosted or joined, newest first):"]
        for g in group_orders[:4]:
            if not isinstance(g, dict):
                continue
            code = str(g.get("code") or "")
            title = str(g.get("title") or "Group Order")
            st = str(g.get("status") or "")
            rname = str(g.get("restaurant_name") or g.get("city") or "No kitchen yet")
            tot = g.get("total_amount", 0)
            placed_oid = g.get("placed_order_id") or ""
            members = g.get("members") or []
            m_count = len(members) if isinstance(members, list) else 0
            items = g.get("items") or []
            item_desc = ", ".join(
                f"{it.get('quantity', 1)}x {it.get('dish_name', 'Item')} ({str(it.get('member_name') or '').split(' ')[0]})"
                for it in items[:6]
                if isinstance(it, dict)
            )
            placed_note = f" | Placed Order ID: {placed_oid}" if placed_oid else ""
            g_lines.append(
                f"- {code} \"{title}\" | {rname} | Status: {st} | Members: {m_count} | Total: ₹{tot}{placed_note} | Items: {item_desc or 'none'}"
            )
        sections.append("\n".join(g_lines))

    return "\n\n".join(sections)


def build_history_cards(
    message: str,
    orders: list[dict[str, Any]],
    group_orders: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Build compact visual cards (with real WebP DB image_url) when user asks about past/group orders."""
    if not is_order_history_query(message):
        return []

    low = (message or "").lower()
    wants_group = "group" in low or "grp-" in low or "shared" in low
    cards: list[dict[str, Any]] = []

    if wants_group and group_orders:
        for g in group_orders[:3]:
            if not isinstance(g, dict):
                continue
            cards.append(
                {
                    "kind": "group_order",
                    "id": str(g.get("code") or ""),
                    "title": str(g.get("title") or "Group Order"),
                    "restaurant_name": str(g.get("restaurant_name") or g.get("city") or ""),
                    "restaurant_slug": g.get("restaurant_slug"),
                    "restaurant_image_url": g.get("restaurant_image_url"),
                    "status": str(g.get("status") or ""),
                    "total_amount": int(g.get("total_amount") or 0),
                    "placed_order_id": g.get("placed_order_id"),
                    "member_count": len(g.get("members") or []),
                    "created_at": str(g.get("updated_at") or g.get("created_at") or ""),
                    "items": [
                        {
                            "dish_id": str(it.get("dish_id") or ""),
                            "dish_name": str(it.get("dish_name") or ""),
                            "quantity": int(it.get("quantity") or 1),
                            "line_total": int(it.get("line_total") or 0),
                            "image_url": it.get("image_url"),
                            "member_name": str(it.get("member_name") or ""),
                        }
                        for it in (g.get("items") or [])[:6]
                        if isinstance(it, dict)
                    ],
                }
            )
    else:
        for o in (orders or [])[:2]:
            if not isinstance(o, dict):
                continue
            oid = str(o.get("order_id") or "")
            linked_group = next(
                (g for g in (group_orders or []) if isinstance(g, dict) and g.get("placed_order_id") == oid),
                None,
            )
            cards.append(
                {
                    "kind": "group_order" if linked_group else "order",
                    "id": oid,
                    "group_code": str(linked_group.get("code")) if linked_group else None,
                    "title": str(linked_group.get("title")) if linked_group else str(o.get("restaurant_name") or ""),
                    "restaurant_name": str(o.get("restaurant_name") or ""),
                    "restaurant_image_url": o.get("restaurant_image_url"),
                    "status": str(o.get("status") or ""),
                    "total_amount": int(o.get("total_amount") or 0),
                    "member_count": len(linked_group.get("members") or []) if linked_group else None,
                    "created_at": str(o.get("created_at") or ""),
                    "items": [
                        {
                            "dish_id": str(it.get("dish_id") or ""),
                            "dish_name": str(it.get("dish_name") or ""),
                            "quantity": int(it.get("quantity") or 1),
                            "line_total": int(it.get("line_total") or 0),
                            "image_url": it.get("image_url"),
                        }
                        for it in (o.get("items") or [])[:6]
                        if isinstance(it, dict)
                    ],
                }
            )
        if not cards and group_orders:
            # Show latest active/placed group order if user has no solo orders yet
            g = group_orders[0]
            if isinstance(g, dict):
                cards.append(
                    {
                        "kind": "group_order",
                        "id": str(g.get("code") or ""),
                        "group_code": str(g.get("code") or ""),
                        "title": str(g.get("title") or "Group Order"),
                        "restaurant_name": str(g.get("restaurant_name") or g.get("city") or ""),
                        "restaurant_image_url": g.get("restaurant_image_url"),
                        "status": str(g.get("status") or ""),
                        "total_amount": int(g.get("total_amount") or 0),
                        "placed_order_id": g.get("placed_order_id"),
                        "member_count": len(g.get("members") or []),
                        "created_at": str(g.get("updated_at") or g.get("created_at") or ""),
                        "items": [
                            {
                                "dish_id": str(it.get("dish_id") or ""),
                                "dish_name": str(it.get("dish_name") or ""),
                                "quantity": int(it.get("quantity") or 1),
                                "line_total": int(it.get("line_total") or 0),
                                "image_url": it.get("image_url"),
                                "member_name": str(it.get("member_name") or ""),
                            }
                            for it in (g.get("items") or [])[:6]
                            if isinstance(it, dict)
                        ],
                    }
                )
    return cards


async def fetch_user_profile_and_memory(
    user: AuthUser,
) -> tuple[dict[str, Any], str, list[dict[str, Any]], list[dict[str, Any]]]:
    """Fetch user profile (`/api/auth/me`), order history (`/api/orders`), and group orders (`/api/group-orders`)."""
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
    orders_data: list[dict[str, Any]] = []
    groups_data: list[dict[str, Any]] = []

    headers = {"Authorization": f"Bearer {user.token}"}
    try:
        async with httpx.AsyncClient(
            base_url=get_twiggy_api_url(),
            headers=headers,
            timeout=8.0,
        ) as client:
            me_result, orders_result, groups_result = await asyncio.gather(
                client.get("/api/auth/me"),
                client.get("/api/orders"),
                client.get("/api/group-orders"),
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
                parsed_orders = orders_result.json()
                if isinstance(parsed_orders, list):
                    orders_data = parsed_orders
            except ValueError:
                pass

        if isinstance(groups_result, httpx.Response) and groups_result.is_success:
            try:
                parsed_groups = groups_result.json()
                if isinstance(parsed_groups, list):
                    groups_data = parsed_groups
            except ValueError:
                pass
    except Exception:
        pass

    memory_summary = summarize_preference_memory(orders_data, groups_data)
    return fallback_profile, memory_summary, orders_data, groups_data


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
    """Deterministically bound LLM prompt token usage with ZERO extra LLM summarization calls."""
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
