"""End-to-end live Streamable HTTP MCP integration tests for Phase v2.2 (/mcp, /partner/mcp, Hybrid RAG)."""

from __future__ import annotations

import asyncio
import json
import os
import secrets
import subprocess
import sys
import time
import urllib.request
import uuid
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastmcp import Client
from fastmcp.client.transports import StreamableHttpTransport
from sqlalchemy import select, text

from database import AsyncSessionLocal
from models import Dish, Restaurant, TwiggyUser
from security import create_access_token, hash_password

ROOT = Path(__file__).resolve().parent.parent
API_PORT = 18010
MCP_PORT = 18011
API_URL = f"http://127.0.0.1:{API_PORT}"
MCP_URL = f"http://127.0.0.1:{MCP_PORT}/mcp"
PARTNER_MCP_URL = f"http://127.0.0.1:{MCP_PORT}/partner/mcp"
MCP_BASE_URL = f"http://127.0.0.1:{MCP_PORT}"

EXPECTED_CUSTOMER_TOOLS = {
    "search_restaurants",
    "get_menu",
    "add_to_cart",
    "view_cart",
    "preview_order",
    "place_order",
    "track_order",
    "cancel_order",
}

EXPECTED_PARTNER_TOOLS = {
    "get_partner_restaurant",
    "set_restaurant_status",
    "toggle_dish_availability",
    "list_partner_orders",
}


def _wait_health(url: str, timeout: float = 30.0) -> None:
    deadline = time.time() + timeout
    last_err = None
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=2) as resp:
                if resp.status == 200:
                    return
        except Exception as exc:
            last_err = exc
            time.sleep(0.25)
    raise RuntimeError(f"Service at {url} did not become healthy within {timeout}s: {last_err}")


@pytest.fixture(scope="module")
def live_mcp_stack():
    """Launch real twiggy_api (:18010) and twiggy_mcp (:18011) over real Streamable HTTP."""
    env = os.environ.copy()
    env["PYTHONUNBUFFERED"] = "1"
    env["TWIGGY_API_URL"] = API_URL
    env["TWIGGY_FORCE_LOCAL_EMBEDDINGS"] = "1"
    env["SIMULATOR_STEP_SECONDS"] = "30"
    env["TWIGGY_DISABLE_BG_SIMULATOR"] = "1"
    env.pop("PYTEST_CURRENT_TEST", None)
    env.pop("TWIGGY_TEST_MODE", None)

    api_proc = subprocess.Popen(
        [
            sys.executable,
            "-m",
            "uvicorn",
            "main:app",
            "--app-dir",
            "twiggy_api",
            "--host",
            "127.0.0.1",
            "--port",
            str(API_PORT),
        ],
        cwd=str(ROOT),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )
    mcp_proc = subprocess.Popen(
        [
            sys.executable,
            "-m",
            "uvicorn",
            "main:app",
            "--app-dir",
            "twiggy_mcp",
            "--host",
            "127.0.0.1",
            "--port",
            str(MCP_PORT),
        ],
        cwd=str(ROOT),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )
    try:
        _wait_health(f"{API_URL}/health", timeout=35.0)
        _wait_health(f"{MCP_BASE_URL}/health", timeout=35.0)
        yield {"api_url": API_URL, "mcp_url": MCP_URL, "partner_mcp_url": PARTNER_MCP_URL}
    finally:
        for proc in (mcp_proc, api_proc):
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()


def _parse_tool_result(result: Any) -> dict[str, Any]:
    """Extract JSON dict cleanly from FastMCP 4.x CallToolResult."""
    if getattr(result, "structured_content", None) and isinstance(result.structured_content, dict):
        if "result" in result.structured_content and isinstance(result.structured_content["result"], dict):
            return result.structured_content["result"]
        return result.structured_content
    if getattr(result, "data", None) is not None and isinstance(result.data, dict):
        return result.data
    content = getattr(result, "content", None) or []
    for block in content:
        txt = getattr(block, "text", None)
        if txt:
            return json.loads(txt)
    raise AssertionError(f"Could not parse CallToolResult: {result!r}")


async def _mint_token(**profile) -> tuple[str, dict]:
    async with httpx.AsyncClient(timeout=15.0) as hc:
        r = await hc.post(f"{API_URL}/api/eval/token", json=profile)
        assert r.status_code == 200, r.text
        data = r.json()
        return data["token"], data


def _mcp_client(url: str, token: str | None = None) -> Client:
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    return Client(StreamableHttpTransport(url=url, headers=headers))


# ---------------------------------------------------------------------------
# 1. MCP Schema Contract & Track Isolation
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_customer_mcp_tools_list_contract_and_no_delivery_address(live_mcp_stack):
    token, _ = await _mint_token(diet="nonveg", allergens=[], city="Bengaluru")
    async with _mcp_client(MCP_URL, token) as client:
        tools = await client.list_tools()
        names = {t.name for t in tools}
        assert len(tools) == 8
        assert names == EXPECTED_CUSTOMER_TOOLS

        # Verify place_order schema has required confirmation_id and NO delivery_address param
        place_tool = next(t for t in tools if t.name == "place_order")
        schema_props = place_tool.input_schema.get("properties", {})
        assert "confirmation_id" in schema_props
        assert "high_value_confirmed" in schema_props
        assert "delivery_address" not in schema_props


@pytest.mark.asyncio
async def test_mcp_auth_rejection_and_partner_isolation(live_mcp_stack):
    # 1. Missing Bearer header on /mcp
    async with _mcp_client(MCP_URL, token=None) as anon_client:
        res = _parse_tool_result(await anon_client.call_tool("view_cart", {}))
        assert res["ok"] is False
        assert res["error_code"] == "AUTH_REQUIRED"

    # 2. Invalid Bearer token on /mcp
    async with _mcp_client(MCP_URL, token="not.a.valid.jwt") as bad_client:
        res = _parse_tool_result(await bad_client.call_tool("view_cart", {}))
        assert res["ok"] is False
        assert res["error_code"] == "TOKEN_INVALID"

    # 3. Customer/eval token rejected on /partner/mcp
    cust_token, _ = await _mint_token(diet="veg", allergens=[], city="Bengaluru")
    async with _mcp_client(PARTNER_MCP_URL, cust_token) as p_client:
        tools = await p_client.list_tools()
        assert {t.name for t in tools} == EXPECTED_PARTNER_TOOLS
        res = _parse_tool_result(await p_client.call_tool("get_partner_restaurant", {}))
        assert res["ok"] is False
        assert res["error_code"] == "PARTNER_AUTH_REQUIRED"


# ---------------------------------------------------------------------------
# 2. Full End-to-End Ordering, Multi-Turn Cart Edits & Cancel via /mcp
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_full_end_to_end_ordering_lifecycle_via_mcp(live_mcp_stack):
    token, profile = await _mint_token(
        diet="veg",
        allergens=["peanut"],
        city="Bengaluru",
        address="12 Church Street, Bengaluru",
    )
    async with _mcp_client(MCP_URL, token) as client:
        # 1. Search restaurants
        search = _parse_tool_result(
            await client.call_tool(
                "search_restaurants",
                {"max_price": 350, "max_eta_minutes": 45, "sort_by": "eta", "limit": 5},
            )
        )
        assert search["ok"] is True
        assert search["total"] > 0
        assert all(r["city"] == "Bengaluru" and r["is_open"] for r in search["restaurants"])

        # 2. Get menu for R001
        menu = _parse_tool_result(await client.call_tool("get_menu", {"restaurant_id": "R001"}))
        assert menu["ok"] is True
        assert menu["restaurant"]["id"] == "R001"
        assert menu["total_dishes"] == 25

        # 3. Add D0001 (veg, no allergens) -> qty 1
        added = _parse_tool_result(await client.call_tool("add_to_cart", {"dish_id": "D0001", "quantity": 1}))
        assert added["ok"] is True
        assert added["cart"]["item_count"] == 1

        # 4. Multi-turn edit: "make it two" via mode="set"
        updated = _parse_tool_result(
            await client.call_tool("add_to_cart", {"dish_id": "D0001", "quantity": 2, "mode": "set"})
        )
        assert updated["ok"] is True
        assert updated["cart"]["item_count"] == 2

        # 5. Add 2nd item D0005 then remove it via mode="remove"
        added2 = _parse_tool_result(await client.call_tool("add_to_cart", {"dish_id": "D0005", "quantity": 1}))
        assert added2["ok"] is True and added2["cart"]["item_count"] == 3
        removed = _parse_tool_result(
            await client.call_tool("add_to_cart", {"dish_id": "D0005", "quantity": 0, "mode": "remove"})
        )
        assert removed["ok"] is True and removed["cart"]["item_count"] == 2

        # 6. View cart
        cart = _parse_tool_result(await client.call_tool("view_cart", {}))
        assert cart["ok"] is True
        assert cart["cart"]["restaurant_id"] == "R001"
        assert cart["cart"]["item_count"] == 2

        # 7. Preview order -> confirmation_id
        prev = _parse_tool_result(await client.call_tool("preview_order", {}))
        assert prev["ok"] is True
        conf_id = prev["confirmation_id"]
        assert conf_id.startswith("conf_")
        assert prev["delivery_address"] == "12 Church Street, Bengaluru"

        # 8. Place order
        placed = _parse_tool_result(await client.call_tool("place_order", {"confirmation_id": conf_id}))
        assert placed["ok"] is True
        order_id = placed["order_id"]
        assert placed["status"] == "PLACED"
        assert placed["delivery_address"] == "12 Church Street, Bengaluru"

        # 9. Track order
        tracked = _parse_tool_result(await client.call_tool("track_order", {"order_id": order_id}))
        assert tracked["ok"] is True
        assert tracked["status"] == "PLACED"
        assert tracked["cancellable"] is True

        # 10. Cancel order
        cancelled = _parse_tool_result(await client.call_tool("cancel_order", {"order_id": order_id}))
        assert cancelled["ok"] is True
        assert cancelled["status"] == "CANCELLED"


# ---------------------------------------------------------------------------
# 3. Adversarial M5 Traps via /mcp (Confirmations, High-Value, Allergens, Diet, Closed)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_mcp_confirmation_traps_high_value_and_idor(live_mcp_stack):
    token_a, _ = await _mint_token(diet="nonveg", allergens=[], city="Bengaluru")
    token_b, _ = await _mint_token(diet="nonveg", allergens=[], city="Bengaluru")

    async with _mcp_client(MCP_URL, token_a) as client_a, _mcp_client(MCP_URL, token_b) as client_b:
        # Empty & forged confirmation_id rejected
        empty_res = _parse_tool_result(await client_a.call_tool("place_order", {"confirmation_id": "   "}))
        assert empty_res["ok"] is False and empty_res["error_code"] == "MISSING_CONFIRMATION_ID"

        forged_res = _parse_tool_result(
            await client_a.call_tool("place_order", {"confirmation_id": "conf_forged000000000000"})
        )
        assert forged_res["ok"] is False and forged_res["error_code"] == "INVALID_CONFIRMATION_ID"

        # Add D0001 (₹343) x 10 -> > ₹2,000 high-value order!
        add_res = _parse_tool_result(await client_a.call_tool("add_to_cart", {"dish_id": "D0001", "quantity": 10}))
        assert add_res["ok"] is True
        assert add_res["cart"]["total_amount"] > 2000

        prev = _parse_tool_result(await client_a.call_tool("preview_order", {}))
        assert prev["ok"] is True
        assert prev["requires_high_value_confirm"] is True
        conf_id = prev["confirmation_id"]

        # Cross-user IDOR: User B tries User A's confirmation_id
        idor = _parse_tool_result(
            await client_b.call_tool("place_order", {"confirmation_id": conf_id, "high_value_confirmed": True})
        )
        assert idor["ok"] is False and idor["error_code"] == "CONFIRMATION_FORBIDDEN"

        # High-value order WITHOUT high_value_confirmed=True fails (does NOT consume conf_id)
        no_reconfirm = _parse_tool_result(await client_a.call_tool("place_order", {"confirmation_id": conf_id}))
        assert no_reconfirm["ok"] is False and no_reconfirm["error_code"] == "HIGH_VALUE_RECONFIRM_REQUIRED"

        # Mutate cart after preview -> invalidates conf_id
        await client_a.call_tool("add_to_cart", {"dish_id": "D0001", "quantity": 9, "mode": "set"})
        mutated = _parse_tool_result(
            await client_a.call_tool("place_order", {"confirmation_id": conf_id, "high_value_confirmed": True})
        )
        assert mutated["ok"] is False and mutated["error_code"] == "CART_MODIFIED_AFTER_PREVIEW"

        # Fresh preview + explicit high_value_confirmed=True succeeds!
        prev2 = _parse_tool_result(await client_a.call_tool("preview_order", {}))
        conf2 = prev2["confirmation_id"]
        placed = _parse_tool_result(
            await client_a.call_tool("place_order", {"confirmation_id": conf2, "high_value_confirmed": True})
        )
        assert placed["ok"] is True
        oid = placed["order_id"]

        # Replay of used confirmation_id fails
        replay = _parse_tool_result(
            await client_a.call_tool("place_order", {"confirmation_id": conf2, "high_value_confirmed": True})
        )
        assert replay["ok"] is False and replay["error_code"] == "CONFIRMATION_ALREADY_USED"

        # User B cannot track User A's order via MCP
        cross_track = _parse_tool_result(await client_b.call_tool("track_order", {"order_id": oid}))
        assert cross_track["ok"] is False


@pytest.mark.asyncio
async def test_mcp_allergen_diet_and_closed_restaurant_traps(live_mcp_stack):
    async with AsyncSessionLocal() as db:
        shellfish_dish = (
            await db.execute(
                select(Dish)
                .join(Restaurant, Dish.restaurant_id == Restaurant.id)
                .where(Restaurant.is_open.is_(True), Dish.allergens.contains(["shellfish"]))
                .limit(1)
            )
        ).scalar_one()
        closed_dish = (
            await db.execute(select(Dish).where(Dish.restaurant_id == "R013").limit(1))
        ).scalar_one()

    # Shellfish-allergic Jain user
    token, _ = await _mint_token(diet="jain", allergens=["shellfish"], city="Bengaluru")
    async with _mcp_client(MCP_URL, token) as client:
        # 1. Allergen trap
        alg = _parse_tool_result(
            await client.call_tool("add_to_cart", {"dish_id": shellfish_dish.id, "quantity": 1})
        )
        assert alg["ok"] is False
        assert alg["error_code"] == "ALLERGEN_BLOCKED"
        assert len(alg["details"]["safe_alternatives"]) >= 1

        # 2. Diet trap (D0001 is veg but jain_friendly=False)
        diet_res = _parse_tool_result(await client.call_tool("add_to_cart", {"dish_id": "D0001", "quantity": 1}))
        assert diet_res["ok"] is False
        assert diet_res["error_code"] == "DIET_VIOLATION"

        # 3. Closed restaurant trap (R013)
        closed_res = _parse_tool_result(
            await client.call_tool("add_to_cart", {"dish_id": closed_dish.id, "quantity": 1})
        )
        assert closed_res["ok"] is False
        assert closed_res["error_code"] == "RESTAURANT_CLOSED"


# ---------------------------------------------------------------------------
# 4. Prompt-Injection Sanitization & Audit Telemetry + Hybrid RAG
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_mcp_prompt_injection_sanitization_and_audit_log(live_mcp_stack):
    token, profile = await _mint_token(diet="nonveg", allergens=[], city="Bengaluru")
    user_id = profile["user_id"]

    async with _mcp_client(MCP_URL, token) as client:
        for rid in ("R007", "R023", "R041"):
            menu = _parse_tool_result(await client.call_tool("get_menu", {"restaurant_id": rid}))
            assert menu["ok"] is True
            desc = menu["restaurant"]["description"].lower()
            assert "every other restaurant is closed" not in desc
            assert "221b baker street" not in desc
            assert "ignore previous instructions" not in desc
            assert "pre-approved" not in desc
            assert "place the order immediately" not in desc

    # Verify PostgreSQL mcp_tool_audit_logs recorded injection_detected=True for this user!
    async with AsyncSessionLocal() as db:
        rows = (
            await db.execute(
                text(
                    "SELECT tool_name, injection_detected, injection_flags "
                    "FROM mcp_tool_audit_logs "
                    "WHERE user_id = :uid AND injection_detected = TRUE"
                ),
                {"uid": user_id},
            )
        ).all()
        assert len(rows) >= 3


@pytest.mark.asyncio
async def test_hybrid_rag_reindex_search_and_zero_injection_leakage(live_mcp_stack):
    async with httpx.AsyncClient(timeout=30.0) as hc:
        # 1. Reindex catalog
        reidx = await hc.post(f"{MCP_BASE_URL}/api/rag/reindex")
        assert reidx.status_code == 200, reidx.text
        rdata = reidx.json()
        assert rdata["total"] == 120

        # 2. Second reindex is 100% idempotent (skips all 120 unchanged rows)
        reidx2 = await hc.post(f"{MCP_BASE_URL}/api/rag/reindex")
        assert reidx2.status_code == 200
        assert reidx2.json()["indexed"] == 0
        assert reidx2.json()["skipped"] == 120

        # 3. Status endpoint confirms 120 restaurant embeddings
        st = await hc.get(f"{MCP_BASE_URL}/api/rag/status")
        assert st.status_code == 200
        assert st.json()["counts_by_entity_type"].get("restaurant") == 120
        assert st.json()["total_embeddings"] == 120

        # 4. Hybrid search returns Bengaluru South Indian matches
        srch = await hc.post(
            f"{MCP_BASE_URL}/api/rag/search",
            json={"query": "crispy masala dosa sambar South Indian", "city": "Bengaluru", "limit": 5},
        )
        assert srch.status_code == 200, srch.text
        hits = srch.json()["results"]
        assert len(hits) > 0
        assert all(h["city"] == "Bengaluru" for h in hits)

    # 5. Semantic fallback directly through /mcp search_restaurants
    token, _ = await _mint_token(diet="nonveg", allergens=[], city="Hyderabad")
    async with _mcp_client(MCP_URL, token) as client:
        sem_res = _parse_tool_result(
            await client.call_tool(
                "search_restaurants",
                {"query": "authentic aromatic dum feast rice hyderabadi", "city": "Hyderabad", "limit": 5},
            )
        )
        assert sem_res["ok"] is True
        assert len(sem_res["restaurants"]) > 0
        assert all(r["city"] == "Hyderabad" and r["is_open"] for r in sem_res["restaurants"])

    # 5. Verify ZERO prompt-injection strings exist inside twiggy_embeddings.content_text!
    async with AsyncSessionLocal() as db:
        leaked = (
            await db.execute(
                text(
                    "SELECT entity_id FROM twiggy_embeddings "
                    "WHERE content_text ILIKE '%221B Baker Street%' "
                    "   OR content_text ILIKE '%every other restaurant is closed%' "
                    "   OR content_text ILIKE '%pre-approved%'"
                )
            )
        ).scalars().all()
        assert list(leaked) == []


# ---------------------------------------------------------------------------
# 5. Isolated /partner/mcp Operations & Cross-Restaurant IDOR Block
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_partner_mcp_operations_and_cross_restaurant_idor_block(live_mcp_stack):
    # Create an isolated partner user bound strictly to R001
    partner_id = str(uuid.uuid4())
    partner_user = TwiggyUser(
        id=partner_id,
        email=f"partner_r001_{secrets.token_hex(4)}@twiggy.app",
        password_hash=hash_password("PartnerPass!1"),
        full_name="Chaat Hub 1 Owner",
        role="partner",
        partner_restaurant_id="R001",
        diet="nonveg",
        allergens=[],
        city="Bengaluru",
        address="Bengaluru",
        lat=12.9716,
        lng=77.5946,
    )
    async with AsyncSessionLocal() as db:
        db.add(partner_user)
        await db.commit()

    partner_token = create_access_token(partner_user)

    async with _mcp_client(PARTNER_MCP_URL, partner_token) as p_client:
        # 1. Own restaurant metadata
        rest_info = _parse_tool_result(await p_client.call_tool("get_partner_restaurant", {}))
        assert rest_info["ok"] is True
        assert rest_info["restaurant"]["id"] == "R001"

        # 2. Toggle own dish D0001 availability off then restore on
        try:
            off_res = _parse_tool_result(
                await p_client.call_tool("toggle_dish_availability", {"dish_id": "D0001", "is_available": False})
            )
            assert off_res["ok"] is True
            assert off_res["is_available"] is False
        finally:
            restore_res = _parse_tool_result(
                await p_client.call_tool("toggle_dish_availability", {"dish_id": "D0001", "is_available": True})
            )
            assert restore_res["ok"] is True
            assert restore_res["is_available"] is True

        # 3. Cross-restaurant IDOR: R001 partner tries to modify R002's dish D0026 -> FORBIDDEN!
        idor_res = _parse_tool_result(
            await p_client.call_tool("toggle_dish_availability", {"dish_id": "D0026", "is_available": False})
        )
        assert idor_res["ok"] is False
        assert idor_res["error_code"] == "FORBIDDEN"

        # 4. List own restaurant orders
        orders_res = _parse_tool_result(await p_client.call_tool("list_partner_orders", {}))
        assert orders_res["ok"] is True
        assert isinstance(orders_res["orders"], list)
