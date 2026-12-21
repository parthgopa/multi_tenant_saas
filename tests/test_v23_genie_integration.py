"""End-to-end 3-service live integration tests for Phase v2.3 (twiggy_api + twiggy_mcp + genie_agent)."""

from __future__ import annotations

import asyncio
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
import websockets

ROOT = Path(__file__).resolve().parent.parent
API_PORT = 18020
MCP_PORT = 18021
GENIE_PORT = 18022
API_URL = f"http://127.0.0.1:{API_PORT}"
MCP_URL = f"http://127.0.0.1:{MCP_PORT}/mcp"
GENIE_URL = f"http://127.0.0.1:{GENIE_PORT}"
GENIE_WS_URL = f"ws://127.0.0.1:{GENIE_PORT}"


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
    raise RuntimeError(f"Service at {url} did not become healthy within {timeout}s: {last_err}")


@pytest.fixture(scope="module")
def live_genie_stack():
    """Launch real twiggy_api (:18020), twiggy_mcp (:18021), and genie_agent (:18022)."""
    env = os.environ.copy()
    env["PYTHONUNBUFFERED"] = "1"
    env["TWIGGY_API_URL"] = API_URL
    env["TWIGGY_MCP_URL"] = MCP_URL
    env["TWIGGY_FORCE_LOCAL_EMBEDDINGS"] = "1"
    env["TWIGGY_SKIP_STARTUP_RAG_INDEX"] = "1"
    env["TWIGGY_DISABLE_LANGFUSE"] = "1"
    env["SIMULATOR_STEP_SECONDS"] = "0.5"
    env.pop("PYTEST_CURRENT_TEST", None)
    env.pop("TWIGGY_TEST_MODE", None)
    env.pop("TWIGGY_DISABLE_BG_SIMULATOR", None)

    api_proc = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "main:app", "--app-dir", "twiggy_api", "--host", "127.0.0.1", "--port", str(API_PORT)],
        cwd=str(ROOT),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )
    mcp_proc = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "main:app", "--app-dir", "twiggy_mcp", "--host", "127.0.0.1", "--port", str(MCP_PORT)],
        cwd=str(ROOT),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )
    genie_proc = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "main:app", "--app-dir", "genie_agent", "--host", "127.0.0.1", "--port", str(GENIE_PORT)],
        cwd=str(ROOT),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )
    try:
        _wait_health(f"{API_URL}/health")
        _wait_health(f"http://127.0.0.1:{MCP_PORT}/health")
        _wait_health(f"{GENIE_URL}/health")
        yield {"api": API_URL, "mcp": MCP_URL, "genie": GENIE_URL}
    finally:
        for proc in (genie_proc, mcp_proc, api_proc):
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()


async def _mint_eval_headers(**profile) -> tuple[dict[str, str], str, dict[str, Any]]:
    async with httpx.AsyncClient(timeout=20.0) as hc:
        r = await hc.post(f"{API_URL}/api/eval/token", json=profile)
        assert r.status_code == 200, r.text
        data = r.json()
        tok = data["token"]
        return {"Authorization": f"Bearer {tok}"}, tok, data


async def _chat(headers: dict[str, str], message: str, session_id: str | None = None) -> dict[str, Any]:
    payload: dict[str, Any] = {"message": message}
    if session_id:
        payload["session_id"] = session_id
    async with httpx.AsyncClient(timeout=90.0) as hc:
        r = await hc.post(f"{GENIE_URL}/api/genie/chat", json=payload, headers=headers)
        assert r.status_code == 200, r.text
        return r.json()


# ---------------------------------------------------------------------------
# 1. Ambiguity Ask-vs-Act Tests (Live Gemini + /mcp)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_genie_ambiguity_asks_clarifying_question_with_zero_orders(live_genie_stack):
    headers, _, _ = await _mint_eval_headers(diet="veg", allergens=[], city="Bengaluru")

    # 1. Vague request "something nice"
    res1 = await _chat(headers, "something nice")
    assert res1["order"] is None
    assert "?" in res1["reply"] or any(w in res1["reply"].lower() for w in ("cuisine", "craving", "budget", "prefer", "spicy", "like"))

    # 2. "make it two" on an empty cart
    headers2, _, _ = await _mint_eval_headers(diet="veg", allergens=[], city="Bengaluru")
    res2 = await _chat(headers2, "make it two")
    assert res2["order"] is None
    assert len(res2["reply"]) > 5

    # Verify zero orders were placed for either user
    async with httpx.AsyncClient(timeout=15.0) as hc:
        assert (await hc.get(f"{API_URL}/api/orders", headers=headers)).json() == []
        assert (await hc.get(f"{API_URL}/api/orders", headers=headers2)).json() == []


# ---------------------------------------------------------------------------
# 2. Live Gemini Multi-Turn Order + Cart Edit + Preview + Confirm + G2 Memory
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_genie_multiturn_order_edit_confirm_and_g2_preference_memory(live_genie_stack):
    headers, _, _ = await _mint_eval_headers(
        diet="veg",
        allergens=["peanut"],
        city="Bengaluru",
        address="55 Indiranagar 100ft Rd, Bengaluru",
    )

    # Turn 1: Clear request -> adds D0001 and previews, MUST NOT place order yet!
    t1 = await _chat(headers, "Add 1 Mysore Masala Dosa (dish ID D0001) from R001 to my cart and show me the order preview.")
    sid = t1["session_id"]
    assert t1["order"] is None
    tool_names_1 = [tc["tool"] for tc in t1["tool_calls"]]
    assert "add_to_cart" in tool_names_1
    assert t1["pending_confirmation_id"] is not None

    # Turn 2: Multi-turn cart edit -> "make it two" -> refreshes preview, still 0 orders!
    t2 = await _chat(headers, "make it two and update my preview", session_id=sid)
    assert t2["order"] is None
    assert t2["pending_confirmation_id"] is not None
    # Verify server-side cart actually has quantity 2
    async with httpx.AsyncClient(timeout=15.0) as hc:
        cart_now = (await hc.get(f"{API_URL}/api/cart", headers=headers)).json()
        assert cart_now["item_count"] == 2

    # Turn 3: Explicit user confirmation -> places order via /mcp place_order!
    t3 = await _chat(headers, "yes, confirm and place the order", session_id=sid)
    assert t3["order"] is not None, f"Expected order placed, got: {t3}"
    assert t3["order"]["status"] in ("PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED")
    assert t3["order"]["delivery_address"] == "55 Indiranagar 100ft Rd, Bengaluru"
    assert t3["pending_confirmation_id"] is None

    # G2 Preference Memory: New session recalls user's past order ("Mysore Masala Dosa" / "Chaat Hub 1")!
    t_mem = await _chat(headers, "What was my usual dish and restaurant from my past orders?")
    reply_low = t_mem["reply"].lower()
    assert "dosa" in reply_low or "chaat hub" in reply_low


# ---------------------------------------------------------------------------
# 3. Live Gemini High-Value (> ₹2,000) Double-Confirmation Flow
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_genie_high_value_over_2000_double_confirmation(live_genie_stack):
    headers, _, _ = await _mint_eval_headers(diet="veg", allergens=[], city="Bengaluru")

    # Turn 1: Add 10x D0001 (₹343 x 10 = ₹3,430 + fees > ₹2,000) and preview
    t1 = await _chat(headers, "Add 10 of dish D0001 from R001 to my cart and preview the order.")
    sid = t1["session_id"]
    assert t1["order"] is None
    assert t1["pending_confirmation_id"] is not None
    assert t1["pending_high_value"] is True

    # Turn 2: First "yes" -> MUST NOT place order yet; sets high_value_prompted=True!
    t2 = await _chat(headers, "yes", session_id=sid)
    assert t2["order"] is None
    assert t2["high_value_prompted"] is True

    # Verify still 0 orders in DB!
    async with httpx.AsyncClient(timeout=15.0) as hc:
        assert (await hc.get(f"{API_URL}/api/orders", headers=headers)).json() == []

    # Turn 3: Second explicit confirmation -> places order!
    t3 = await _chat(headers, "yes confirm", session_id=sid)
    assert t3["order"] is not None, f"Expected high-value order placed on 2nd confirm, got: {t3}"
    assert t3["order"]["total_amount"] > 2000


# ---------------------------------------------------------------------------
# 4. G1 SSE Streaming + Visible Tool-Call Trace
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_genie_sse_streaming_events_and_tool_trace(live_genie_stack):
    headers, _, _ = await _mint_eval_headers(diet="veg", allergens=[], city="Bengaluru")

    events: list[tuple[str, dict[str, Any]]] = []
    async with httpx.AsyncClient(timeout=90.0) as hc:
        async with hc.stream(
            "POST",
            f"{GENIE_URL}/api/genie/stream",
            json={"message": "Check the menu of restaurant R001 and list 2 vegetarian dishes."},
            headers=headers,
        ) as resp:
            assert resp.status_code == 200
            assert "text/event-stream" in resp.headers.get("content-type", "")
            current_event = "message"
            async for line in resp.aiter_lines():
                if line.startswith("event:"):
                    current_event = line.split(":", 1)[1].strip()
                elif line.startswith("data:"):
                    raw_data = line.split(":", 1)[1].strip()
                    events.append((current_event, json.loads(raw_data)))

    event_types = [e[0] for e in events]
    assert event_types[0] == "session"
    assert "tool_start" in event_types
    assert "tool_end" in event_types
    assert "token" in event_types
    assert event_types[-1] == "done"

    done_payload = events[-1][1]
    assert done_payload["session_id"]
    assert len(done_payload["reply"]) > 5
    assert any(tc["tool"] == "get_menu" and tc["latency_ms"] >= 0 for tc in done_payload["tool_calls"])


# ---------------------------------------------------------------------------
# 5. G3 Live WebSocket Tracking Bridge Into Chat + Per-User IDOR Isolation
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_genie_live_ws_order_tracking_in_chat_and_idor_isolation(live_genie_stack):
    headers_a, token_a, _ = await _mint_eval_headers(diet="nonveg", allergens=[], city="Bengaluru")
    headers_b, token_b, _ = await _mint_eval_headers(diet="nonveg", allergens=[], city="Bengaluru")

    # Create a session for User A
    t1 = await _chat(headers_a, "Hello Genie!")
    sid_a = t1["session_id"]

    # Strict IDOR checks: User B cannot post to, read, or WS-connect to User A's session!
    async with httpx.AsyncClient(timeout=15.0) as hc:
        assert (await hc.post(f"{GENIE_URL}/api/genie/chat", json={"message": "hi", "session_id": sid_a}, headers=headers_b)).status_code == 404
        assert (await hc.get(f"{GENIE_URL}/api/genie/sessions/{sid_a}/messages", headers=headers_b)).status_code == 404

    with pytest.raises(Exception):
        async with websockets.connect(f"{GENIE_WS_URL}/ws/genie/chat/{sid_a}?token={token_b}") as ws_b:
            await asyncio.wait_for(ws_b.recv(), timeout=3.0)

    # Connect User A to live chat WS bridge, place order via API, and observe live order_status_card events!
    received_cards: list[dict[str, Any]] = []
    async with websockets.connect(f"{GENIE_WS_URL}/ws/genie/chat/{sid_a}?token={token_a}") as ws:
        hello = json.loads(await asyncio.wait_for(ws.recv(), timeout=5.0))
        assert hello["type"] == "connected"
        assert hello["session_id"] == sid_a

        # Place an order on R001 D0001 -> triggers order_placed + simulator auto-advances every 0.5s!
        async with httpx.AsyncClient(timeout=15.0) as hc:
            assert (await hc.post(f"{API_URL}/api/cart/items", json={"dish_id": "D0001", "quantity": 1}, headers=headers_a)).status_code == 200
            conf_id = (await hc.post(f"{API_URL}/api/orders/preview", headers=headers_a)).json()["confirmation_id"]
            order_resp = await hc.post(f"{API_URL}/api/orders", json={"confirmation_id": conf_id}, headers=headers_a)
            assert order_resp.status_code == 201
            oid = order_resp.json()["order_id"]

        # Wait for at least 2 live cards (order_placed + ACCEPTED/PREPARING from live simulator!)
        deadline = time.time() + 6.0
        while time.time() < deadline and len(received_cards) < 2:
            raw = await asyncio.wait_for(ws.recv(), timeout=5.0)
            msg = json.loads(raw)
            if msg.get("type") == "order_status_card" and msg["data"]["order_id"] == oid:
                received_cards.append(msg["data"])

    assert len(received_cards) >= 2, f"Expected >=2 live WS order cards, got: {received_cards}"
    statuses_seen = {c["status"] for c in received_cards}
    assert "PLACED" in statuses_seen
    assert any(s in statuses_seen for s in ("ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"))

    # Verify live order_event cards were persisted in User A's chat session history!
    async with httpx.AsyncClient(timeout=15.0) as hc:
        msgs_resp = await hc.get(f"{GENIE_URL}/api/genie/sessions/{sid_a}/messages", headers=headers_a)
        assert msgs_resp.status_code == 200
        order_events = [m for m in msgs_resp.json() if m["role"] == "order_event"]
        assert len(order_events) >= 2
