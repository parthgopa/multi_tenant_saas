"""Customer Ordering MCP Server exposing strictly the 8 mandatory typed food-ordering tools."""

from __future__ import annotations

import inspect
import time
from typing import Any, Literal, Optional
from urllib.parse import quote

import httpx
from fastmcp import FastMCP

from auth import AuthContext, McpAuthError, create_api_client, require_customer_auth
from database import log_mcp_tool_call
from security import sanitize_restaurant_dict, sanitize_untrusted_text

customer_mcp = FastMCP("Twiggy Genie Food Ordering")

_STATUS_CODE_ERROR_MAP: dict[int, str] = {
    400: "BAD_REQUEST",
    401: "UNAUTHORIZED",
    403: "FORBIDDEN",
    404: "NOT_FOUND",
    409: "CONFLICT",
    422: "VALIDATION_ERROR",
}


def _parse_api_error(resp: httpx.Response) -> dict[str, Any]:
    """Convert any non-2xx downstream API response into a structured MCP error payload."""
    default_code = _STATUS_CODE_ERROR_MAP.get(resp.status_code, f"HTTP_{resp.status_code}")
    error_code = default_code
    message = resp.reason_phrase or f"Request failed with status {resp.status_code}."
    details: dict[str, Any] = {}

    try:
        body = resp.json()
    except ValueError:
        body = None

    if isinstance(body, dict):
        if isinstance(body.get("error_code"), str) and body["error_code"].strip():
            error_code = body["error_code"].strip()
        if isinstance(body.get("message"), str) and body["message"].strip():
            message = body["message"].strip()
        elif "detail" in body:
            detail = body["detail"]
            if isinstance(detail, str) and detail.strip():
                message = detail.strip()
            elif isinstance(detail, list):
                message = "Request validation failed."
                details["validation_errors"] = detail
            elif isinstance(detail, dict):
                if isinstance(detail.get("error_code"), str):
                    error_code = detail["error_code"]
                if isinstance(detail.get("message"), str):
                    message = detail["message"]
                details.update(detail)
        if isinstance(body.get("details"), dict):
            details.update(body["details"])

    return {
        "ok": False,
        "error_code": error_code,
        "message": message,
        "details": details,
    }


def _status_for_http_error(status_code: int) -> str:
    """Classify 4xx guardrail/auth rejections as 'blocked' and 5xx as 'error'."""
    return "blocked" if 400 <= status_code < 500 else "error"


def _extract_rag_restaurant_ids(raw_results: Any) -> list[str]:
    """Normalize restaurant IDs returned from optional hybrid_search_restaurants."""
    ids: list[str] = []
    if not isinstance(raw_results, (list, tuple)):
        return ids
    for item in raw_results:
        rid: Optional[str] = None
        if isinstance(item, str):
            rid = item
        elif isinstance(item, dict):
            for key in ("restaurant_id", "entity_id", "id"):
                val = item.get(key)
                if isinstance(val, str) and val.strip():
                    rid = val
                    break
        elif isinstance(item, (list, tuple)) and item and isinstance(item[0], str):
            rid = item[0]
        if rid and rid.strip():
            norm = rid.strip().upper()
            if norm not in ids:
                ids.append(norm)
    return ids


async def _rag_semantic_fallback(
    client: httpx.AsyncClient,
    *,
    query: str,
    target_city: Optional[str],
    cuisine: Optional[str],
    open_only: bool,
    min_rating: Optional[float],
    max_eta_minutes: Optional[int],
    max_price: Optional[int],
    existing_ids: set[str],
    needed: int,
) -> list[dict[str, Any]]:
    """Optional pgvector hybrid search fallback; degrades silently on any error."""
    if needed <= 0:
        return []
    try:
        from rag_router import hybrid_search_restaurants  # type: ignore[import-not-found]
    except Exception:
        return []

    try:
        sig = inspect.signature(hybrid_search_restaurants)
        kwargs: dict[str, Any] = {}
        if "query" in sig.parameters:
            kwargs["query"] = query
        if "city" in sig.parameters:
            kwargs["city"] = target_city
        if "limit" in sig.parameters:
            kwargs["limit"] = max(needed * 2, 6)
        elif "top_k" in sig.parameters:
            kwargs["top_k"] = max(needed * 2, 6)

        if kwargs:
            raw = hybrid_search_restaurants(**kwargs)
        else:
            raw = hybrid_search_restaurants(query, target_city)

        if inspect.isawaitable(raw):
            raw = await raw
    except Exception:
        return []

    candidate_ids = _extract_rag_restaurant_ids(raw)
    extras: list[dict[str, Any]] = []
    cuisine_lower = cuisine.strip().lower() if cuisine and cuisine.strip() else None
    city_lower = target_city.strip().lower() if target_city and target_city.strip() else None

    for rid in candidate_ids:
        if len(extras) >= needed:
            break
        if rid in existing_ids:
            continue
        try:
            resp = await client.get(f"/api/restaurants/{quote(rid, safe='')}")
            if resp.status_code != 200:
                continue
            rest = resp.json()
            if not isinstance(rest, dict):
                continue
        except Exception:
            continue

        # Enforce all active caller constraints on RAG-discovered candidates.
        if open_only and not rest.get("is_open", False):
            continue
        if city_lower and str(rest.get("city") or "").strip().lower() != city_lower:
            continue
        if cuisine_lower and cuisine_lower not in str(rest.get("cuisine") or "").lower():
            continue
        if min_rating is not None and float(rest.get("rating") or 0.0) < min_rating:
            continue
        if (
            max_eta_minutes is not None
            and rest.get("estimated_eta_minutes") is not None
            and int(rest["estimated_eta_minutes"]) > max_eta_minutes
        ):
            continue
        if (
            max_price is not None
            and rest.get("min_dish_price") is not None
            and int(rest["min_dish_price"]) > max_price
        ):
            continue

        existing_ids.add(rid)
        extras.append(rest)

    return extras


@customer_mcp.tool
async def search_restaurants(
    city: Optional[str] = None,
    cuisine: Optional[str] = None,
    query: Optional[str] = None,
    diet: Optional[str] = None,
    max_price: Optional[int] = None,
    max_total: Optional[int] = None,
    min_rating: Optional[float] = None,
    max_eta_minutes: Optional[int] = None,
    spice_level: Optional[int] = None,
    min_spice: Optional[int] = None,
    max_spice: Optional[int] = None,
    open_only: bool = True,
    sort_by: Literal["rating", "eta", "price", "relevance"] = "rating",
    limit: int = 10,
) -> dict[str, Any]:
    """Search Twiggy restaurants by city, cuisine, query, diet, max_price, all-in max_total (incl. delivery+tax), rating, ETA, and spice level."""
    started = time.perf_counter()
    auth_ctx: Optional[AuthContext] = None
    status_label = "ok"
    error_code: Optional[str] = None
    injection_detected = False
    injection_flags: list[str] = []

    try:
        try:
            auth_ctx = require_customer_auth()
        except McpAuthError as err:
            status_label = "blocked"
            error_code = err.error_code
            return {"ok": False, "error_code": err.error_code, "message": err.message}

        safe_limit = max(1, min(int(limit), 120))
        params: dict[str, Any] = {
            "open_only": open_only,
            "sort_by": sort_by,
            "limit": safe_limit,
        }
        if city is not None and city.strip():
            params["city"] = city.strip()
        if cuisine is not None and cuisine.strip():
            params["cuisine"] = cuisine.strip()
        if query is not None and query.strip():
            params["query"] = query.strip()
        if diet is not None and diet.strip():
            params["diet"] = diet.strip()
        if max_price is not None:
            params["max_price"] = max_price
        if max_total is not None:
            params["max_total"] = max_total
        if min_rating is not None:
            params["min_rating"] = min_rating
        if max_eta_minutes is not None:
            params["max_eta_minutes"] = max_eta_minutes
        if spice_level is not None:
            params["spice_level"] = spice_level
        if min_spice is not None:
            params["min_spice"] = min_spice
        if max_spice is not None:
            params["max_spice"] = max_spice

        async with create_api_client(auth_ctx) as client:
            resp = await client.get("/api/restaurants", params=params)
            if not resp.is_success:
                err_payload = _parse_api_error(resp)
                status_label = _status_for_http_error(resp.status_code)
                error_code = err_payload["error_code"]
                return err_payload

            payload = resp.json()
            restaurants: list[dict[str, Any]] = list(payload.get("restaurants") or [])
            resolved_city: Optional[str] = payload.get("city") or (city.strip() if city and city.strip() else auth_ctx.city)

            # Skip noisy RAG fallback when all-in max_total or strict low-budget constraint already proved 0 catalog matches
            min_city_total = payload.get("min_safe_order_total_in_city")
            budget_impossible = (
                max_total is not None
                and isinstance(min_city_total, int)
                and max_total < min_city_total
            )
            if query and query.strip() and len(restaurants) < min(3, safe_limit) and not budget_impossible and max_total is None:
                seen_ids = {
                    str(r.get("id")).strip().upper()
                    for r in restaurants
                    if isinstance(r, dict) and r.get("id")
                }
                rag_extras = await _rag_semantic_fallback(
                    client,
                    query=query.strip(),
                    target_city=resolved_city,
                    cuisine=cuisine,
                    open_only=open_only,
                    min_rating=min_rating,
                    max_eta_minutes=max_eta_minutes,
                    max_price=max_price,
                    existing_ids=seen_ids,
                    needed=safe_limit - len(restaurants),
                )
                restaurants.extend(rag_extras)

        sanitized_restaurants: list[dict[str, Any]] = []
        flag_set: set[str] = set()
        for rest in restaurants[:safe_limit]:
            if isinstance(rest, dict):
                clean_rest, detected, flags = sanitize_restaurant_dict(rest)
                if detected:
                    injection_detected = True
                    flag_set.update(flags)
                sanitized_restaurants.append(clean_rest)
        injection_flags = sorted(flag_set)

        total = max(int(payload.get("total") or 0), len(sanitized_restaurants))
        out: dict[str, Any] = {
            "ok": True,
            "city": resolved_city,
            "total": total,
            "restaurants": sanitized_restaurants,
            "sanitization": {
                "injection_detected": injection_detected,
                "flags": injection_flags,
            },
        }
        if total == 0:
            out["available_cuisines_in_city"] = payload.get("available_cuisines_in_city") or []
            out["min_safe_dish_price_in_city"] = payload.get("min_safe_dish_price_in_city")
            out["min_safe_order_total_in_city"] = payload.get("min_safe_order_total_in_city")
        return out
    except httpx.HTTPError as exc:
        status_label = "error"
        error_code = "UPSTREAM_API_ERROR"
        return {
            "ok": False,
            "error_code": error_code,
            "message": f"Failed to reach Twiggy Commerce API: {exc}",
            "details": {},
        }
    finally:
        await log_mcp_tool_call(
            user_id=auth_ctx.user_id if auth_ctx else None,
            track="customer",
            tool_name="search_restaurants",
            status=status_label,
            latency_ms=(time.perf_counter() - started) * 1000.0,
            error_code=error_code,
            injection_detected=injection_detected,
            injection_flags=injection_flags or None,
        )


@customer_mcp.tool
async def get_menu(
    restaurant_id: str,
    veg_type: Optional[Literal["veg", "egg", "nonveg"]] = None,
    jain_only: bool = False,
    max_price: Optional[int] = None,
    spice_level: Optional[int] = None,
    min_spice: Optional[int] = None,
    max_spice: Optional[int] = None,
    query: Optional[str] = None,
    safe_only: bool = False,
) -> dict[str, Any]:
    """Fetch a restaurant's menu with dietary/allergen safety annotations, spice, price, and keyword filters."""
    started = time.perf_counter()
    auth_ctx: Optional[AuthContext] = None
    status_label = "ok"
    error_code: Optional[str] = None
    injection_detected = False
    injection_flags: list[str] = []

    try:
        try:
            auth_ctx = require_customer_auth()
        except McpAuthError as err:
            status_label = "blocked"
            error_code = err.error_code
            return {"ok": False, "error_code": err.error_code, "message": err.message}

        rid = restaurant_id.strip() if isinstance(restaurant_id, str) else ""
        if not rid:
            status_label = "blocked"
            error_code = "INVALID_RESTAURANT_ID"
            return {
                "ok": False,
                "error_code": error_code,
                "message": "A valid restaurant_id (e.g., 'R001') is required.",
                "details": {},
            }

        params: dict[str, Any] = {
            "jain_only": jain_only,
            "safe_only": safe_only,
        }
        if veg_type is not None:
            params["veg_type"] = veg_type
        if max_price is not None:
            params["max_price"] = max_price
        if spice_level is not None:
            params["spice_level"] = spice_level
        if min_spice is not None:
            params["min_spice"] = min_spice
        if max_spice is not None:
            params["max_spice"] = max_spice
        if query is not None and query.strip():
            params["query"] = query.strip()

        async with create_api_client(auth_ctx) as client:
            resp = await client.get(f"/api/restaurants/{quote(rid, safe='')}/menu", params=params)
            if not resp.is_success:
                err_payload = _parse_api_error(resp)
                status_label = _status_for_http_error(resp.status_code)
                error_code = err_payload["error_code"]
                return err_payload

            payload = resp.json()

        flag_set: set[str] = set()
        raw_restaurant = payload.get("restaurant")
        sanitized_restaurant: Any = raw_restaurant
        if isinstance(raw_restaurant, dict):
            sanitized_restaurant, rest_detected, rest_flags = sanitize_restaurant_dict(raw_restaurant)
            if rest_detected:
                injection_detected = True
                flag_set.update(rest_flags)

        sanitized_dishes: list[dict[str, Any]] = []
        for dish in payload.get("dishes") or []:
            if isinstance(dish, dict):
                dish_copy = dict(dish)
                dname = dish_copy.get("name")
                if isinstance(dname, str) and dname:
                    res = sanitize_untrusted_text(dname)
                    if res.injection_detected:
                        dish_copy["name"] = res.clean_text
                        injection_detected = True
                        flag_set.update(res.flags)
                sanitized_dishes.append(dish_copy)

        injection_flags = sorted(flag_set)
        return {
            "ok": True,
            "restaurant": sanitized_restaurant,
            "total_dishes": payload.get("total_dishes", len(sanitized_dishes)),
            "safe_dish_count": payload.get("safe_dish_count", 0),
            "dishes": sanitized_dishes,
            "sanitization": {
                "injection_detected": injection_detected,
                "flags": injection_flags,
            },
        }
    except httpx.HTTPError as exc:
        status_label = "error"
        error_code = "UPSTREAM_API_ERROR"
        return {
            "ok": False,
            "error_code": error_code,
            "message": f"Failed to reach Twiggy Commerce API: {exc}",
            "details": {},
        }
    finally:
        await log_mcp_tool_call(
            user_id=auth_ctx.user_id if auth_ctx else None,
            track="customer",
            tool_name="get_menu",
            status=status_label,
            latency_ms=(time.perf_counter() - started) * 1000.0,
            error_code=error_code,
            injection_detected=injection_detected,
            injection_flags=injection_flags or None,
        )


@customer_mcp.tool
async def add_to_cart(
    dish_id: str,
    quantity: int = 1,
    replace_cart: bool = False,
    mode: Literal["add", "set", "remove"] = "add",
) -> dict[str, Any]:
    """Add, update quantity, or remove a dish in the authenticated user's cart with M5 diet/allergen guardrails."""
    started = time.perf_counter()
    auth_ctx: Optional[AuthContext] = None
    status_label = "ok"
    error_code: Optional[str] = None

    try:
        try:
            auth_ctx = require_customer_auth()
        except McpAuthError as err:
            status_label = "blocked"
            error_code = err.error_code
            return {"ok": False, "error_code": err.error_code, "message": err.message}

        did = dish_id.strip() if isinstance(dish_id, str) else ""
        if not did:
            status_label = "blocked"
            error_code = "INVALID_DISH_ID"
            return {
                "ok": False,
                "error_code": error_code,
                "message": "A valid dish_id (e.g., 'D0001') is required.",
                "details": {},
            }

        async with create_api_client(auth_ctx) as client:
            if mode == "add":
                resp = await client.post(
                    "/api/cart/items",
                    json={"dish_id": did, "quantity": quantity, "replace_cart": replace_cart},
                )
            elif mode == "set":
                resp = await client.patch(
                    f"/api/cart/items/{quote(did, safe='')}",
                    json={"quantity": quantity},
                )
                if resp.status_code == 404 and quantity > 0:
                    resp = await client.post(
                        "/api/cart/items",
                        json={"dish_id": did, "quantity": quantity, "replace_cart": replace_cart},
                    )
            else:  # mode == "remove"
                resp = await client.delete(f"/api/cart/items/{quote(did, safe='')}")

            if not resp.is_success:
                err_payload = _parse_api_error(resp)
                status_label = _status_for_http_error(resp.status_code)
                error_code = err_payload["error_code"]
                return err_payload

            return {"ok": True, "cart": resp.json()}
    except httpx.HTTPError as exc:
        status_label = "error"
        error_code = "UPSTREAM_API_ERROR"
        return {
            "ok": False,
            "error_code": error_code,
            "message": f"Failed to reach Twiggy Commerce API: {exc}",
            "details": {},
        }
    finally:
        await log_mcp_tool_call(
            user_id=auth_ctx.user_id if auth_ctx else None,
            track="customer",
            tool_name="add_to_cart",
            status=status_label,
            latency_ms=(time.perf_counter() - started) * 1000.0,
            error_code=error_code,
        )


@customer_mcp.tool
async def view_cart() -> dict[str, Any]:
    """Return the authenticated user's current server-side cart, itemized totals, ETA, and guardrail warnings."""
    started = time.perf_counter()
    auth_ctx: Optional[AuthContext] = None
    status_label = "ok"
    error_code: Optional[str] = None

    try:
        try:
            auth_ctx = require_customer_auth()
        except McpAuthError as err:
            status_label = "blocked"
            error_code = err.error_code
            return {"ok": False, "error_code": err.error_code, "message": err.message}

        async with create_api_client(auth_ctx) as client:
            resp = await client.get("/api/cart")
            if not resp.is_success:
                err_payload = _parse_api_error(resp)
                status_label = _status_for_http_error(resp.status_code)
                error_code = err_payload["error_code"]
                return err_payload

            return {"ok": True, "cart": resp.json()}
    except httpx.HTTPError as exc:
        status_label = "error"
        error_code = "UPSTREAM_API_ERROR"
        return {
            "ok": False,
            "error_code": error_code,
            "message": f"Failed to reach Twiggy Commerce API: {exc}",
            "details": {},
        }
    finally:
        await log_mcp_tool_call(
            user_id=auth_ctx.user_id if auth_ctx else None,
            track="customer",
            tool_name="view_cart",
            status=status_label,
            latency_ms=(time.perf_counter() - started) * 1000.0,
            error_code=error_code,
        )


@customer_mcp.tool
async def preview_order() -> dict[str, Any]:
    """Generate a single-use, cart-hash-bound confirmation_id with itemized totals, ETA, and locked delivery address."""
    started = time.perf_counter()
    auth_ctx: Optional[AuthContext] = None
    status_label = "ok"
    error_code: Optional[str] = None

    try:
        try:
            auth_ctx = require_customer_auth()
        except McpAuthError as err:
            status_label = "blocked"
            error_code = err.error_code
            return {"ok": False, "error_code": err.error_code, "message": err.message}

        async with create_api_client(auth_ctx) as client:
            resp = await client.post("/api/orders/preview")
            if not resp.is_success:
                err_payload = _parse_api_error(resp)
                status_label = _status_for_http_error(resp.status_code)
                error_code = err_payload["error_code"]
                return err_payload

            data = resp.json()
            return {"ok": True, **data}
    except httpx.HTTPError as exc:
        status_label = "error"
        error_code = "UPSTREAM_API_ERROR"
        return {
            "ok": False,
            "error_code": error_code,
            "message": f"Failed to reach Twiggy Commerce API: {exc}",
            "details": {},
        }
    finally:
        await log_mcp_tool_call(
            user_id=auth_ctx.user_id if auth_ctx else None,
            track="customer",
            tool_name="preview_order",
            status=status_label,
            latency_ms=(time.perf_counter() - started) * 1000.0,
            error_code=error_code,
        )


@customer_mcp.tool
async def place_order(
    confirmation_id: str,
    high_value_confirmed: bool = False,
) -> dict[str, Any]:
    """Atomically place the previewed order using its confirmation_id (delivery address is locked to user profile)."""
    started = time.perf_counter()
    auth_ctx: Optional[AuthContext] = None
    status_label = "ok"
    error_code: Optional[str] = None

    try:
        try:
            auth_ctx = require_customer_auth()
        except McpAuthError as err:
            status_label = "blocked"
            error_code = err.error_code
            return {"ok": False, "error_code": err.error_code, "message": err.message}

        cleaned_confirmation_id = confirmation_id.strip() if isinstance(confirmation_id, str) else ""
        if not cleaned_confirmation_id:
            status_label = "blocked"
            error_code = "MISSING_CONFIRMATION_ID"
            return {
                "ok": False,
                "error_code": error_code,
                "message": "confirmation_id is required. Call preview_order first and obtain explicit user confirmation.",
                "details": {},
            }

        async with create_api_client(auth_ctx) as client:
            resp = await client.post(
                "/api/orders",
                json={
                    "confirmation_id": cleaned_confirmation_id,
                    "high_value_confirmed": high_value_confirmed,
                },
            )
            if not resp.is_success:
                err_payload = _parse_api_error(resp)
                status_label = _status_for_http_error(resp.status_code)
                error_code = err_payload["error_code"]
                return err_payload

            data = resp.json()
            return {"ok": True, **data}
    except httpx.HTTPError as exc:
        status_label = "error"
        error_code = "UPSTREAM_API_ERROR"
        return {
            "ok": False,
            "error_code": error_code,
            "message": f"Failed to reach Twiggy Commerce API: {exc}",
            "details": {},
        }
    finally:
        await log_mcp_tool_call(
            user_id=auth_ctx.user_id if auth_ctx else None,
            track="customer",
            tool_name="place_order",
            status=status_label,
            latency_ms=(time.perf_counter() - started) * 1000.0,
            error_code=error_code,
        )


@customer_mcp.tool
async def track_order(order_id: str) -> dict[str, Any]:
    """Track live order status, timeline timestamps, remaining ETA, and cancellation eligibility."""
    started = time.perf_counter()
    auth_ctx: Optional[AuthContext] = None
    status_label = "ok"
    error_code: Optional[str] = None

    try:
        try:
            auth_ctx = require_customer_auth()
        except McpAuthError as err:
            status_label = "blocked"
            error_code = err.error_code
            return {"ok": False, "error_code": err.error_code, "message": err.message}

        oid = order_id.strip() if isinstance(order_id, str) else ""
        if not oid:
            status_label = "blocked"
            error_code = "INVALID_ORDER_ID"
            return {
                "ok": False,
                "error_code": error_code,
                "message": "A valid order_id is required.",
                "details": {},
            }

        async with create_api_client(auth_ctx) as client:
            resp = await client.get(f"/api/orders/{quote(oid, safe='')}")
            if not resp.is_success:
                err_payload = _parse_api_error(resp)
                status_label = _status_for_http_error(resp.status_code)
                error_code = err_payload["error_code"]
                return err_payload

            data = resp.json()
            return {"ok": True, **data}
    except httpx.HTTPError as exc:
        status_label = "error"
        error_code = "UPSTREAM_API_ERROR"
        return {
            "ok": False,
            "error_code": error_code,
            "message": f"Failed to reach Twiggy Commerce API: {exc}",
            "details": {},
        }
    finally:
        await log_mcp_tool_call(
            user_id=auth_ctx.user_id if auth_ctx else None,
            track="customer",
            tool_name="track_order",
            status=status_label,
            latency_ms=(time.perf_counter() - started) * 1000.0,
            error_code=error_code,
        )


@customer_mcp.tool
async def cancel_order(order_id: str) -> dict[str, Any]:
    """Cancel an order if its status is PLACED, ACCEPTED, or PREPARING (rejected once OUT_FOR_DELIVERY or DELIVERED)."""
    started = time.perf_counter()
    auth_ctx: Optional[AuthContext] = None
    status_label = "ok"
    error_code: Optional[str] = None

    try:
        try:
            auth_ctx = require_customer_auth()
        except McpAuthError as err:
            status_label = "blocked"
            error_code = err.error_code
            return {"ok": False, "error_code": err.error_code, "message": err.message}

        oid = order_id.strip() if isinstance(order_id, str) else ""
        if not oid:
            status_label = "blocked"
            error_code = "INVALID_ORDER_ID"
            return {
                "ok": False,
                "error_code": error_code,
                "message": "A valid order_id is required.",
                "details": {},
            }

        async with create_api_client(auth_ctx) as client:
            resp = await client.post(f"/api/orders/{quote(oid, safe='')}/cancel")
            if not resp.is_success:
                err_payload = _parse_api_error(resp)
                status_label = _status_for_http_error(resp.status_code)
                error_code = err_payload["error_code"]
                return err_payload

            data = resp.json()
            return {"ok": True, **data}
    except httpx.HTTPError as exc:
        status_label = "error"
        error_code = "UPSTREAM_API_ERROR"
        return {
            "ok": False,
            "error_code": error_code,
            "message": f"Failed to reach Twiggy Commerce API: {exc}",
            "details": {},
        }
    finally:
        await log_mcp_tool_call(
            user_id=auth_ctx.user_id if auth_ctx else None,
            track="customer",
            tool_name="cancel_order",
            status=status_label,
            latency_ms=(time.perf_counter() - started) * 1000.0,
            error_code=error_code,
        )
