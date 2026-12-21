"""Exhaustive unit & live integration tests for Phase v2.4 Restaurant Partner AI Operations."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import time
import urllib.request
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastmcp import Client
from fastmcp.client.transports import StreamableHttpTransport

from sentiment import analyze_dish_review

ROOT = Path(__file__).resolve().parent.parent
API_PORT = 18030
MCP_PORT = 18031
GENIE_PORT = 18032
API_URL = f"http://127.0.0.1:{API_PORT}"
MCP_URL = f"http://127.0.0.1:{MCP_PORT}/mcp"
PARTNER_MCP_URL = f"http://127.0.0.1:{MCP_PORT}/partner/mcp"
GENIE_URL = f"http://127.0.0.1:{GENIE_PORT}"

EXPECTED_PARTNER_MCP_TOOLS = {
    "get_partner_restaurant",
    "set_restaurant_status",
    "toggle_dish_availability",
    "list_partner_orders",
    "get_review_sentiment_summary",
    "list_kitchen_inventory",
    "list_suppliers",
    "draft_purchase_order",
}


def _wait_health(url: str, timeout: float = 35.0) -> None:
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
    raise RuntimeError(f"Service {url} not healthy: {last_err}")


@pytest.fixture(scope="module")
def live_partner_stack():
    env = os.environ.copy()
    env["PYTHONUNBUFFERED"] = "1"
    env["TWIGGY_API_URL"] = API_URL
    env["TWIGGY_MCP_URL"] = MCP_URL
    env["TWIGGY_PARTNER_MCP_URL"] = PARTNER_MCP_URL
    env["TWIGGY_FORCE_LOCAL_EMBEDDINGS"] = "1"
    env["TWIGGY_SKIP_STARTUP_RAG_INDEX"] = "1"
    env["TWIGGY_DISABLE_LANGFUSE"] = "1"
    env["TWIGGY_DISABLE_BG_SIMULATOR"] = "1"
    env.pop("PYTEST_CURRENT_TEST", None)
    env.pop("TWIGGY_TEST_MODE", None)

    api_p = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "main:app", "--app-dir", "twiggy_api", "--host", "127.0.0.1", "--port", str(API_PORT)],
        cwd=str(ROOT), env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
    )
    mcp_p = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "main:app", "--app-dir", "twiggy_mcp", "--host", "127.0.0.1", "--port", str(MCP_PORT)],
        cwd=str(ROOT), env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
    )
    genie_p = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "main:app", "--app-dir", "genie_agent", "--host", "127.0.0.1", "--port", str(GENIE_PORT)],
        cwd=str(ROOT), env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
    )
    try:
        _wait_health(f"{API_URL}/health")
        _wait_health(f"http://127.0.0.1:{MCP_PORT}/health")
        _wait_health(f"{GENIE_URL}/health")
        yield {"api": API_URL, "mcp": MCP_URL, "partner_mcp": PARTNER_MCP_URL, "genie": GENIE_URL}
    finally:
        for p in (genie_p, mcp_p, api_p):
            if p.poll() is None:
                p.terminate()
                try:
                    p.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    p.kill()


def _parse_mcp(result: Any) -> dict[str, Any]:
    if getattr(result, "structured_content", None) and isinstance(result.structured_content, dict):
        if "result" in result.structured_content and isinstance(result.structured_content["result"], dict):
            return result.structured_content["result"]
        return result.structured_content
    if getattr(result, "data", None) is not None and isinstance(result.data, dict):
        return result.data
    for blk in getattr(result, "content", None) or []:
        txt = getattr(blk, "text", None)
        if txt:
            return json.loads(txt)
    raise AssertionError(f"Unparseable MCP result: {result!r}")


async def _login_partner(email: str) -> tuple[str, dict[str, str]]:
    async with httpx.AsyncClient(timeout=15.0) as hc:
        r = await hc.post(f"{API_URL}/api/auth/login", json={"email": email, "password": "Partner@123"})
        assert r.status_code == 200, r.text
        tok = r.json()["token"]
        return tok, {"Authorization": f"Bearer {tok}"}


# ---------------------------------------------------------------------------
# 1. Pure Unit Tests: Deterministic Sentiment & Topic Tagger
# ---------------------------------------------------------------------------


def test_sentiment_and_topic_analyzer():
    pos = analyze_dish_review(rating=5, comment="Super crispy dosa, fresh authentic masala and fast delivery!")
    assert pos.sentiment == "positive"
    assert pos.score > 0.5
    assert {"freshness", "spice", "delivery"}.issubset(set(pos.topics))

    neg = analyze_dish_review(rating=1, comment="Container leaked, food arrived cold and soggy, not fresh at all.")
    assert neg.sentiment == "negative"
    assert neg.score < -0.5
    assert {"packaging", "freshness"}.issubset(set(neg.topics))

    neu = analyze_dish_review(rating=3, comment="Okay meal, average portion.")
    assert neu.sentiment == "neutral"
    assert "portion" in neu.topics


# ---------------------------------------------------------------------------
# 2. Reviews, Inventory, Suppliers, HITL Purchase Orders & Cross-Restaurant IDOR
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_partner_reviews_inventory_suppliers_po_hitl_and_idor(live_partner_stack):
    tok_r1, h_r1 = await _login_partner("partner_r001@twiggy.app")
    tok_r2, h_r2 = await _login_partner("partner_r002@twiggy.app")

    async with httpx.AsyncClient(timeout=20.0) as hc:
        # Customer submits a dish review on D0001 -> auto-tagged sentiment/topics
        eval_tok = (await hc.post(f"{API_URL}/api/eval/token", json={"diet": "veg", "city": "Bengaluru"})).json()["token"]
        h_cust = {"Authorization": f"Bearer {eval_tok}"}
        rev = await hc.post(
            f"{API_URL}/api/dishes/D0001/reviews",
            json={"rating": 5, "comment": "Crispy hot dosa, loved the authentic spicy sambar!"},
            headers=h_cust,
        )
        assert rev.status_code == 201, rev.text
        assert rev.json()["sentiment"] == "positive"

        # Public review feed & partner sentiment summary
        pub_revs = await hc.get(f"{API_URL}/api/restaurants/R001/reviews")
        assert pub_revs.status_code == 200
        assert pub_revs.json()["total_reviews"] >= 6

        summary = await hc.get(f"{API_URL}/api/partner/reviews/summary", headers=h_r1)
        assert summary.status_code == 200
        assert summary.json()["total_reviews"] >= 6
        assert "sentiment_breakdown" in summary.json()

        # Customer rejected on partner ops endpoints (403)
        assert (await hc.get(f"{API_URL}/api/partner/inventory", headers=h_cust)).status_code == 403
        assert (await hc.get(f"{API_URL}/api/partner/reviews/summary", headers=h_cust)).status_code == 403

        # Partner R001 inventory & low-stock filter
        inv = (await hc.get(f"{API_URL}/api/partner/inventory", headers=h_r1)).json()
        assert len(inv["items"]) >= 5
        assert inv["low_stock_count"] >= 1
        item_r1 = inv["items"][0]
        old_stock = item_r1["current_stock"]

        # Cross-restaurant IDOR: R002 partner CANNOT patch R001 inventory or draft PO on it!
        assert (
            await hc.patch(f"{API_URL}/api/partner/inventory/{item_r1['id']}", json={"current_stock": 999}, headers=h_r2)
        ).status_code == 403
        assert (
            await hc.post(
                f"{API_URL}/api/partner/purchase-orders",
                json={"inventory_item_id": item_r1["id"], "quantity": 10},
                headers=h_r2,
            )
        ).status_code == 403

        # R001 creates a PENDING_APPROVAL PO
        po_res = await hc.post(
            f"{API_URL}/api/partner/purchase-orders",
            json={"inventory_item_id": item_r1["id"], "quantity": 5.0, "notes": "Urgent weekend restock"},
            headers=h_r1,
        )
        assert po_res.status_code == 201, po_res.text
        po = po_res.json()
        assert po["status"] == "PENDING_APPROVAL"
        po_id = po["id"]

        # R002 cannot approve or reject R001's PO (403 IDOR block)
        assert (await hc.post(f"{API_URL}/api/partner/purchase-orders/{po_id}/approve", headers=h_r2)).status_code == 403
        assert (await hc.post(f"{API_URL}/api/partner/purchase-orders/{po_id}/reject", headers=h_r2)).status_code == 403

        # R001 approves PO -> status=APPROVED & current_stock atomically incremented by +5.0!
        approved = await hc.post(f"{API_URL}/api/partner/purchase-orders/{po_id}/approve", headers=h_r1)
        assert approved.status_code == 200, approved.text
        assert approved.json()["status"] == "APPROVED"
        assert approved.json()["new_stock"] == pytest.approx(old_stock + 5.0)

        # Re-approving or rejecting an already-approved PO returns 409!
        assert (await hc.post(f"{API_URL}/api/partner/purchase-orders/{po_id}/approve", headers=h_r1)).status_code == 409
        assert (await hc.post(f"{API_URL}/api/partner/purchase-orders/{po_id}/reject", headers=h_r1)).status_code == 409

        # Draft a 2nd PO and reject it cleanly
        po2_id = (
            await hc.post(
                f"{API_URL}/api/partner/purchase-orders",
                json={"inventory_item_id": item_r1["id"], "quantity": 2.0},
                headers=h_r1,
            )
        ).json()["id"]
        rej = await hc.post(f"{API_URL}/api/partner/purchase-orders/{po2_id}/reject", headers=h_r1)
        assert rej.status_code == 200 and rej.json()["status"] == "REJECTED"

        # Restore original stock cleanly
        await hc.patch(f"{API_URL}/api/partner/inventory/{item_r1['id']}", json={"current_stock": old_stock}, headers=h_r1)


# ---------------------------------------------------------------------------
# 3. /partner/mcp 8-Tool Contract, Zero Leakage into /mcp, and Partner Co-Pilot HITL
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_partner_mcp_eight_tools_and_copilot_hitl(live_partner_stack):
    tok_r1, h_r1 = await _login_partner("partner_r001@twiggy.app")

    # Verify /mcp STILL exposes strictly 8 customer tools (zero partner leakage!)
    async with Client(StreamableHttpTransport(url=MCP_URL, headers=h_r1)) as c_mcp:
        c_tools = {t.name for t in await c_mcp.list_tools()}
        assert len(c_tools) == 8
        assert "draft_purchase_order" not in c_tools

    # Verify /partner/mcp exposes all 8 partner tools and works cleanly
    async with Client(StreamableHttpTransport(url=PARTNER_MCP_URL, headers=h_r1)) as p_mcp:
        p_tools = {t.name for t in await p_mcp.list_tools()}
        assert p_tools == EXPECTED_PARTNER_MCP_TOOLS

        rev_sum = _parse_mcp(await p_mcp.call_tool("get_review_sentiment_summary", {}))
        assert rev_sum["ok"] is True

        inv_low = _parse_mcp(await p_mcp.call_tool("list_kitchen_inventory", {"low_stock_only": True}))
        assert inv_low["ok"] is True
        assert len(inv_low["items"]) >= 1
        target_item_id = inv_low["items"][0]["id"]

        sups = _parse_mcp(await p_mcp.call_tool("list_suppliers", {}))
        assert sups["ok"] is True and len(sups["suppliers"]) >= 1

        draft = _parse_mcp(
            await p_mcp.call_tool(
                "draft_purchase_order",
                {"inventory_item_id": target_item_id, "quantity": 3.0, "notes": "MCP Co-Pilot draft"},
            )
        )
        assert draft["ok"] is True
        assert draft["purchase_order"]["status"] == "PENDING_APPROVAL"
        assert draft["purchase_order"]["created_by"] == "ai_copilot"
        draft_po_id = draft["purchase_order"]["id"]

    # Partner Co-Pilot REST API: customer rejected (403); partner runs live Gemini Co-Pilot & rejects drafted PO via HITL endpoint
    async with httpx.AsyncClient(timeout=90.0) as hc:
        eval_tok = (await hc.post(f"{API_URL}/api/eval/token", json={"diet": "veg", "city": "Bengaluru"})).json()["token"]
        assert (
            await hc.post(
                f"{GENIE_URL}/api/partner/copilot/chat",
                json={"message": "Show low stock items"},
                headers={"Authorization": f"Bearer {eval_tok}"},
            )
        ).status_code == 403

        chat_res = await hc.post(
            f"{GENIE_URL}/api/partner/copilot/chat",
            json={"message": "Summarize my restaurant review sentiment and list which kitchen ingredients are currently low stock."},
            headers=h_r1,
        )
        assert chat_res.status_code == 200, chat_res.text
        body = chat_res.json()
        assert len(body["reply"]) > 20
        tool_names = {tc["tool"] for tc in body["tool_calls"]}
        assert "get_review_sentiment_summary" in tool_names or "list_kitchen_inventory" in tool_names

        # HITL Reject via Partner Co-Pilot proxy endpoint
        rej_res = await hc.post(f"{GENIE_URL}/api/partner/copilot/po/{draft_po_id}/reject", headers=h_r1)
        assert rej_res.status_code == 200 and rej_res.json()["status"] == "REJECTED"
