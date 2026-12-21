"""Isolated Restaurant Partner Ops MCP Server (/partner/mcp) for Twiggy Genie (v2.2)."""

from __future__ import annotations

import inspect
import re
import time
from typing import Any, Optional

import httpx
from fastmcp import FastMCP

from auth import AuthContext, McpAuthError, create_api_client, require_partner_auth
from database import log_mcp_tool_call

partner_mcp = FastMCP("Twiggy Restaurant Partner Ops")

_DISH_ID_RE = re.compile(r"^[A-Z0-9_-]{1,32}$")

_STATUS_TO_ERROR_CODE: dict[int, str] = {
    400: "BAD_REQUEST",
    401: "UNAUTHORIZED",
    403: "FORBIDDEN",
    404: "NOT_FOUND",
    409: "CONFLICT",
    422: "VALIDATION_ERROR",
}


def _extract_auth_error(exc: McpAuthError) -> tuple[str, str]:
    error_code = (
        getattr(exc, "error_code", None)
        or getattr(exc, "code", None)
        or "UNAUTHORIZED"
    )
    message = getattr(exc, "message", None) or str(exc) or "Partner authentication failed."
    return str(error_code), str(message)


def _extract_http_error(resp: httpx.Response) -> tuple[str, str]:
    error_code = _STATUS_TO_ERROR_CODE.get(
        resp.status_code,
        "UPSTREAM_ERROR" if resp.status_code >= 500 else f"HTTP_{resp.status_code}",
    )
    message = f"Partner API request failed with HTTP {resp.status_code}."
    try:
        payload = resp.json()
        if isinstance(payload, dict):
            detail = payload.get("detail")
            if isinstance(detail, str) and detail.strip():
                message = detail.strip()
            elif isinstance(detail, dict):
                detail_msg = detail.get("message") or detail.get("detail")
                if isinstance(detail_msg, str) and detail_msg.strip():
                    message = detail_msg.strip()
                detail_code = detail.get("error_code") or detail.get("code")
                if isinstance(detail_code, str) and detail_code.strip():
                    error_code = detail_code.strip()
    except Exception:
        pass
    return error_code, message


async def _resolve_partner_auth() -> AuthContext:
    ctx_or_coro = require_partner_auth()
    if inspect.isawaitable(ctx_or_coro):
        return await ctx_or_coro
    return ctx_or_coro


async def _execute_partner_request(
    *,
    tool_name: str,
    method: str,
    path: str,
    params: Optional[dict[str, Any]] = None,
    json_body: Optional[dict[str, Any]] = None,
) -> tuple[Optional[Any], Optional[dict[str, Any]]]:
    """Authenticate partner, call Twiggy Commerce API, audit call, never leak tracebacks."""
    started = time.perf_counter()
    user_id: Optional[str] = None

    try:
        auth_ctx = await _resolve_partner_auth()
        user_id = getattr(auth_ctx, "user_id", None)
    except McpAuthError as exc:
        error_code, message = _extract_auth_error(exc)
        await log_mcp_tool_call(
            user_id=None,
            track="partner",
            tool_name=tool_name,
            status="error",
            error_code=error_code,
            latency_ms=(time.perf_counter() - started) * 1000.0,
        )
        return None, {"ok": False, "error_code": error_code, "message": message}
    except Exception:
        await log_mcp_tool_call(
            user_id=None,
            track="partner",
            tool_name=tool_name,
            status="error",
            error_code="AUTH_ERROR",
            latency_ms=(time.perf_counter() - started) * 1000.0,
        )
        return None, {
            "ok": False,
            "error_code": "AUTH_ERROR",
            "message": "Unable to verify partner credentials.",
        }

    try:
        async with create_api_client(auth_ctx) as client:
            response = await client.request(method, path, params=params, json=json_body)
    except httpx.TimeoutException:
        await log_mcp_tool_call(
            user_id=user_id,
            track="partner",
            tool_name=tool_name,
            status="error",
            error_code="UPSTREAM_TIMEOUT",
            latency_ms=(time.perf_counter() - started) * 1000.0,
        )
        return None, {
            "ok": False,
            "error_code": "UPSTREAM_TIMEOUT",
            "message": "Twiggy Commerce API timed out while processing the partner request.",
        }
    except httpx.HTTPError:
        await log_mcp_tool_call(
            user_id=user_id,
            track="partner",
            tool_name=tool_name,
            status="error",
            error_code="UPSTREAM_UNAVAILABLE",
            latency_ms=(time.perf_counter() - started) * 1000.0,
        )
        return None, {
            "ok": False,
            "error_code": "UPSTREAM_UNAVAILABLE",
            "message": "Unable to reach Twiggy Commerce API.",
        }
    except Exception:
        await log_mcp_tool_call(
            user_id=user_id,
            track="partner",
            tool_name=tool_name,
            status="error",
            error_code="INTERNAL_ERROR",
            latency_ms=(time.perf_counter() - started) * 1000.0,
        )
        return None, {
            "ok": False,
            "error_code": "INTERNAL_ERROR",
            "message": "An unexpected error occurred while executing the partner tool.",
        }

    latency_ms = (time.perf_counter() - started) * 1000.0

    if response.status_code >= 400:
        error_code, message = _extract_http_error(response)
        await log_mcp_tool_call(
            user_id=user_id,
            track="partner",
            tool_name=tool_name,
            status="error",
            error_code=error_code,
            latency_ms=latency_ms,
        )
        return None, {"ok": False, "error_code": error_code, "message": message}

    try:
        data = response.json()
    except Exception:
        await log_mcp_tool_call(
            user_id=user_id,
            track="partner",
            tool_name=tool_name,
            status="error",
            error_code="INVALID_UPSTREAM_RESPONSE",
            latency_ms=latency_ms,
        )
        return None, {
            "ok": False,
            "error_code": "INVALID_UPSTREAM_RESPONSE",
            "message": "Received a non-JSON response from Twiggy Commerce API.",
        }

    await log_mcp_tool_call(
        user_id=user_id,
        track="partner",
        tool_name=tool_name,
        status="ok",
        error_code=None,
        latency_ms=latency_ms,
    )
    return data, None


@partner_mcp.tool()
async def get_partner_restaurant() -> dict[str, Any]:
    """Fetch the authenticated restaurant partner's own restaurant profile and open status."""
    data, error = await _execute_partner_request(
        tool_name="get_partner_restaurant",
        method="GET",
        path="/api/partner/restaurant",
    )
    if error is not None:
        return error
    return {"ok": True, "restaurant": data}


@partner_mcp.tool()
async def set_restaurant_status(is_open: bool) -> dict[str, Any]:
    """Open or close the authenticated partner's restaurant for incoming orders."""
    data, error = await _execute_partner_request(
        tool_name="set_restaurant_status",
        method="PATCH",
        path="/api/partner/restaurant/status",
        json_body={"is_open": bool(is_open)},
    )
    if error is not None:
        return error
    return {
        "ok": True,
        "restaurant_id": data.get("restaurant_id"),
        "name": data.get("name"),
        "is_open": data.get("is_open"),
    }


@partner_mcp.tool()
async def toggle_dish_availability(dish_id: str, is_available: bool) -> dict[str, Any]:
    """Enable or pause a dish belonging to the authenticated partner's restaurant."""
    clean_dish_id = (dish_id or "").strip().upper()
    if not _DISH_ID_RE.fullmatch(clean_dish_id):
        started = time.perf_counter()
        user_id: Optional[str] = None
        try:
            auth_ctx = await _resolve_partner_auth()
            user_id = getattr(auth_ctx, "user_id", None)
        except McpAuthError as exc:
            error_code, message = _extract_auth_error(exc)
            await log_mcp_tool_call(
                user_id=None,
                track="partner",
                tool_name="toggle_dish_availability",
                status="error",
                error_code=error_code,
                latency_ms=(time.perf_counter() - started) * 1000.0,
            )
            return {"ok": False, "error_code": error_code, "message": message}
        except Exception:
            pass

        await log_mcp_tool_call(
            user_id=user_id,
            track="partner",
            tool_name="toggle_dish_availability",
            status="error",
            error_code="INVALID_INPUT",
            latency_ms=(time.perf_counter() - started) * 1000.0,
        )
        return {
            "ok": False,
            "error_code": "INVALID_INPUT",
            "message": "Invalid dish_id format. Expected an alphanumeric ID such as 'D0001'.",
        }

    data, error = await _execute_partner_request(
        tool_name="toggle_dish_availability",
        method="PATCH",
        path=f"/api/partner/dishes/{clean_dish_id}/availability",
        json_body={"is_available": bool(is_available)},
    )
    if error is not None:
        return error
    return {
        "ok": True,
        "dish_id": data.get("dish_id"),
        "restaurant_id": data.get("restaurant_id"),
        "name": data.get("name"),
        "is_available": data.get("is_available"),
    }


@partner_mcp.tool()
async def list_partner_orders() -> dict[str, Any]:
    """List recent orders placed at the authenticated partner's restaurant."""
    data, error = await _execute_partner_request(
        tool_name="list_partner_orders",
        method="GET",
        path="/api/partner/orders",
    )
    if error is not None:
        return error
    orders = data if isinstance(data, list) else []
    return {
        "ok": True,
        "count": len(orders),
        "orders": orders,
    }


@partner_mcp.tool()
async def get_review_sentiment_summary() -> dict[str, Any]:
    """Fetch customer review sentiment breakdown, praised dishes, complained topics, and recent negative reviews."""
    data, error = await _execute_partner_request(
        tool_name="get_review_sentiment_summary",
        method="GET",
        path="/api/partner/reviews/summary",
    )
    if error is not None:
        return error
    if isinstance(data, dict):
        return {"ok": True, **data}
    return {"ok": True, "summary": data}


@partner_mcp.tool()
async def list_kitchen_inventory(low_stock_only: bool = False) -> dict[str, Any]:
    """List kitchen ingredient stock levels and low-stock alerts for the authenticated partner's restaurant."""
    data, error = await _execute_partner_request(
        tool_name="list_kitchen_inventory",
        method="GET",
        path="/api/partner/inventory",
        params={"low_stock_only": "true" if low_stock_only else "false"},
    )
    if error is not None:
        return error
    if isinstance(data, dict):
        return {"ok": True, **data}
    return {"ok": True, "items": data if isinstance(data, list) else []}


@partner_mcp.tool()
async def list_suppliers() -> dict[str, Any]:
    """List approved ingredient suppliers configured for the authenticated partner's restaurant."""
    data, error = await _execute_partner_request(
        tool_name="list_suppliers",
        method="GET",
        path="/api/partner/suppliers",
    )
    if error is not None:
        return error
    if isinstance(data, dict):
        return {"ok": True, **data}
    return {"ok": True, "suppliers": data if isinstance(data, list) else []}


@partner_mcp.tool()
async def draft_purchase_order(
    inventory_item_id: int,
    quantity: float,
    notes: str = "",
) -> dict[str, Any]:
    """Draft a PENDING_APPROVAL supplier purchase order (requires explicit partner HITL approval; never auto-approved)."""
    if int(inventory_item_id) <= 0 or float(quantity) <= 0:
        started = time.perf_counter()
        user_id: Optional[str] = None
        try:
            auth_ctx = await _resolve_partner_auth()
            user_id = getattr(auth_ctx, "user_id", None)
        except McpAuthError as exc:
            error_code, message = _extract_auth_error(exc)
            await log_mcp_tool_call(
                user_id=None,
                track="partner",
                tool_name="draft_purchase_order",
                status="error",
                error_code=error_code,
                latency_ms=(time.perf_counter() - started) * 1000.0,
            )
            return {"ok": False, "error_code": error_code, "message": message}
        except Exception:
            pass

        await log_mcp_tool_call(
            user_id=user_id,
            track="partner",
            tool_name="draft_purchase_order",
            status="error",
            error_code="INVALID_INPUT",
            latency_ms=(time.perf_counter() - started) * 1000.0,
        )
        return {
            "ok": False,
            "error_code": "INVALID_INPUT",
            "message": "inventory_item_id and quantity must both be positive numbers.",
        }

    data, error = await _execute_partner_request(
        tool_name="draft_purchase_order",
        method="POST",
        path="/api/partner/purchase-orders",
        json_body={
            "inventory_item_id": int(inventory_item_id),
            "quantity": float(quantity),
            "notes": (notes or "").strip(),
            "created_by": "ai_copilot",
        },
    )
    if error is not None:
        return error
    return {
        "ok": True,
        "requires_partner_approval": True,
        "purchase_order": data,
    }


@partner_mcp.tool()
async def list_partner_dishes(
    search: str = "",
    availability: str = "all",
    page: int = 1,
    page_size: int = 25,
) -> dict[str, Any]:
    """List paginated menu dishes belonging strictly to the authenticated partner's restaurant."""
    safe_avail = availability if availability in ("all", "in_stock", "out_of_stock") else "all"
    params: dict[str, Any] = {
        "availability": safe_avail,
        "page": max(1, int(page)),
        "page_size": max(1, min(50, int(page_size))),
    }
    if search and search.strip():
        params["search"] = search.strip()
    data, error = await _execute_partner_request(
        tool_name="list_partner_dishes",
        method="GET",
        path="/api/partner/dishes",
        params=params,
    )
    if error is not None:
        return error
    return {"ok": True, **(data if isinstance(data, dict) else {"items": []})}


@partner_mcp.tool()
async def create_partner_dish(
    name: str,
    price: int,
    veg_type: str = "veg",
    jain_friendly: bool = False,
    spice_level: int = 1,
    prep_minutes: int = 15,
    allergens: Optional[list[str]] = None,
    is_available: bool = True,
) -> dict[str, Any]:
    """Create a new dish on the authenticated partner's restaurant menu."""
    body: dict[str, Any] = {
        "name": (name or "").strip(),
        "price": int(price),
        "veg_type": veg_type if veg_type in ("veg", "egg", "nonveg") else "veg",
        "jain_friendly": bool(jain_friendly),
        "spice_level": max(0, min(5, int(spice_level))),
        "prep_minutes": max(1, min(240, int(prep_minutes))),
        "allergens": list(allergens or []),
        "is_available": bool(is_available),
    }
    data, error = await _execute_partner_request(
        tool_name="create_partner_dish",
        method="POST",
        path="/api/partner/dishes",
        json_body=body,
    )
    if error is not None:
        return error
    return {"ok": True, "dish": data}


@partner_mcp.tool()
async def update_partner_dish(
    dish_id: str,
    name: Optional[str] = None,
    price: Optional[int] = None,
    veg_type: Optional[str] = None,
    jain_friendly: Optional[bool] = None,
    spice_level: Optional[int] = None,
    prep_minutes: Optional[int] = None,
    allergens: Optional[list[str]] = None,
    is_available: Optional[bool] = None,
) -> dict[str, Any]:
    """Edit any field of a dish belonging to the authenticated partner's restaurant (cannot delete)."""
    clean_dish_id = (dish_id or "").strip().upper()
    if not _DISH_ID_RE.fullmatch(clean_dish_id):
        return {
            "ok": False,
            "error_code": "INVALID_INPUT",
            "message": "Invalid dish_id format. Expected an ID like 'D0001'.",
        }
    body: dict[str, Any] = {}
    if name is not None:
        body["name"] = name.strip()
    if price is not None:
        body["price"] = int(price)
    if veg_type is not None and veg_type in ("veg", "egg", "nonveg"):
        body["veg_type"] = veg_type
    if jain_friendly is not None:
        body["jain_friendly"] = bool(jain_friendly)
    if spice_level is not None:
        body["spice_level"] = max(0, min(5, int(spice_level)))
    if prep_minutes is not None:
        body["prep_minutes"] = max(1, min(240, int(prep_minutes)))
    if allergens is not None:
        body["allergens"] = list(allergens)
    if is_available is not None:
        body["is_available"] = bool(is_available)

    if not body:
        return {
            "ok": False,
            "error_code": "INVALID_INPUT",
            "message": "Provide at least one dish field to update.",
        }

    data, error = await _execute_partner_request(
        tool_name="update_partner_dish",
        method="PATCH",
        path=f"/api/partner/dishes/{clean_dish_id}",
        json_body=body,
    )
    if error is not None:
        return error
    return {"ok": True, "dish": data}


@partner_mcp.tool()
async def request_delete_partner_dish(dish_id: str, reason: str = "") -> dict[str, Any]:
    """Stage a dish deletion for explicit partner HITL confirmation (NEVER deletes directly)."""
    clean_dish_id = (dish_id or "").strip().upper()
    if not _DISH_ID_RE.fullmatch(clean_dish_id):
        return {
            "ok": False,
            "error_code": "INVALID_INPUT",
            "message": "Invalid dish_id format. Expected an ID like 'D0001'.",
        }
    data, error = await _execute_partner_request(
        tool_name="request_delete_partner_dish",
        method="POST",
        path=f"/api/partner/dishes/{clean_dish_id}/delete-request",
        json_body={"reason": (reason or "").strip()},
    )
    if error is not None:
        return error
    return {
        "ok": True,
        "requires_partner_confirmation": True,
        "pending_action": data,
    }
