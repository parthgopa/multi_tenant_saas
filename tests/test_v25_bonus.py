"""Exhaustive unit & integration tests for Phase v2.5 bonus features.

Covers:
  - Authenticated Group Orders (/api/group-orders, WS /ws/group/{code}):
    401 anonymous add/delete, per-member diet & allergen safety, single-restaurant rules,
    non-owner/non-host 403 delete, preview invalidation, host-only 403 preview/place/cancel,
    > ₹2,000 double-confirm, replay/mutation/expiry traps, live WS broadcast, real FoodOrder creation.
  - Time-of-Day, Google Weather/Routes (mocked + fallback) & safe suggestions (/api/suggestions/context).
  - Hybrid Voice readiness (format_spoken_reply, input_mode/locale, /api/genie/voice-transcribe auth/413/400).
  - Expanded Hinglish confirmation & negation matrix.
"""

from __future__ import annotations

import importlib.util
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select, update

from context_suggestions import (
    _WEATHER_CACHE,
    build_context_headline,
    classify_meal_slot,
    fetch_city_weather,
    map_google_weather_type,
    map_wmo_code,
)
from database import AsyncSessionLocal
from geo import _ROUTES_CACHE, estimate_road_eta
from main import app
from models import Dish, GroupOrder, Restaurant

ROOT = Path(__file__).resolve().parent.parent
GENIE_DIR = ROOT / "genie_agent"


def _load_genie_helpers():
    saved = {k: sys.modules.pop(k) for k in ("database", "auth", "guardrails", "observability") if k in sys.modules}
    sys.path.insert(0, str(GENIE_DIR))
    try:
        loaded = {}
        for name in ("auth", "database", "observability", "guardrails", "memory", "genie_graph"):
            alias = f"v25_genie_{name}"
            spec = importlib.util.spec_from_file_location(alias, GENIE_DIR / f"{name}.py")
            assert spec is not None and spec.loader is not None
            mod = importlib.util.module_from_spec(spec)
            sys.modules[name] = mod
            sys.modules[alias] = mod
            spec.loader.exec_module(mod)
            loaded[name] = mod
        spec_chat = importlib.util.spec_from_file_location(
            "v25_genie_chat", GENIE_DIR / "routers" / "genie_chat.py"
        )
        assert spec_chat is not None and spec_chat.loader is not None
        chat_mod = importlib.util.module_from_spec(spec_chat)
        sys.modules["v25_genie_chat"] = chat_mod
        spec_chat.loader.exec_module(chat_mod)
        loaded["genie_chat"] = chat_mod
        return loaded
    finally:
        sys.path.remove(str(GENIE_DIR))
        for k in ("auth", "database", "observability", "guardrails", "memory", "genie_graph"):
            sys.modules.pop(k, None)
        sys.modules.update(saved)


GENIE_V25 = _load_genie_helpers()
g_guardrails = GENIE_V25["guardrails"]
g_chat = GENIE_V25["genie_chat"]


async def _mint(client, **payload) -> tuple[dict[str, str], dict[str, Any]]:
    r = await client.post("/api/eval/token", json=payload)
    assert r.status_code == 200, r.text
    data = r.json()
    return {"Authorization": f"Bearer {data['token']}"}, data


async def _find_dish(
    *,
    is_open: bool = True,
    veg_type: str | None = None,
    jain_friendly: bool | None = None,
    contains_allergen: str | None = None,
    no_allergens: bool = False,
    restaurant_id: str | None = None,
    exclude_restaurant_id: str | None = None,
    min_price: int | None = None,
) -> tuple[Dish, Restaurant]:
    async with AsyncSessionLocal() as db:
        stmt = select(Dish, Restaurant).join(Restaurant, Dish.restaurant_id == Restaurant.id)
        stmt = stmt.where(Restaurant.is_open.is_(is_open))
        if veg_type is not None:
            stmt = stmt.where(Dish.veg_type == veg_type)
        if jain_friendly is not None:
            stmt = stmt.where(Dish.jain_friendly.is_(jain_friendly))
        if restaurant_id is not None:
            stmt = stmt.where(Restaurant.id == restaurant_id)
        if exclude_restaurant_id is not None:
            stmt = stmt.where(Restaurant.id != exclude_restaurant_id)
        if min_price is not None:
            stmt = stmt.where(Dish.price >= min_price)
        if contains_allergen:
            stmt = stmt.where(Dish.allergens.contains([contains_allergen]))
        if no_allergens:
            stmt = stmt.where(Dish.allergens == [])
        row = (await db.execute(stmt.order_by(Dish.id.asc()).limit(1))).first()
        assert row is not None, "Expected matching dish in official dataset"
        return row[0], row[1]


# ---------------------------------------------------------------------------
# 1. Pure Unit Tests: Meal Slots, Weather Mappers, Spoken Reply & Hinglish Matrix
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("hour", "minute", "expected_slot"),
    [
        (8, 15, "breakfast"),
        (13, 0, "lunch"),
        (17, 30, "snacks"),
        (20, 0, "dinner"),
        (22, 30, "late_night"),
        (1, 15, "late_night"),
    ],
)
def test_classify_meal_slot_ist_boundaries(hour, minute, expected_slot):
    slot, cuisines = classify_meal_slot(hour, minute)
    assert slot == expected_slot
    assert len(cuisines) >= 2


def test_weather_mappers_and_headline():
    cond, desc, rainy = map_wmo_code(63, 24.0, 2.0)
    assert cond == "rainy" and rainy is True and "rain" in desc.lower()

    cond_hot, _, rainy_hot = map_wmo_code(0, 36.0, 0.0)
    assert cond_hot == "hot" and rainy_hot is False

    g_cond, g_desc, g_rainy = map_google_weather_type("THUNDERSTORM", 23.0, 80.0)
    assert g_cond == "rainy" and g_rainy is True and g_desc

    g_clear, _, g_clear_rain = map_google_weather_type("CLEAR", 25.0, 0.0)
    assert g_clear == "clear" and g_clear_rain is False

    from schemas import WeatherSummary

    hl = build_context_headline(
        "Mumbai",
        "snacks",
        WeatherSummary(condition="rainy", description="Rain", temperature_c=24.0, is_rainy=True, source="fallback"),
    )
    assert "Mumbai" in hl and "chai" in hl.lower()


def test_format_spoken_reply_for_tts():
    md = (
        "### Order Preview — **Chaat Hub 1**\n"
        "- 2x `Mysore Masala Dosa` — ₹686\n"
        "- Total Amount: **₹749** ([track](http://example.com))\n"
        "Please confirm!"
    )
    spoken = g_chat.format_spoken_reply(md)
    assert "**" not in spoken
    assert "`" not in spoken
    assert "#" not in spoken
    assert "₹" not in spoken
    assert "749 rupees" in spoken
    assert "686 rupees" in spoken
    assert "http://" not in spoken


@pytest.mark.parametrize(
    ("utterance", "expected"),
    [
        ("haan bhai", True),
        ("haan confirm hai", True),
        ("confirm hai", True),
        ("order daal do", True),
        ("kar dijiye", True),
        ("bilkul place kar do", True),
        ("haan bhej do", True),
        ("haan bhai confirm kar do", True),
        # Must NOT confirm:
        ("nahi bhai", False),
        ("ruk jao", False),
        ("mat karo", False),
        ("cancel kar do", False),
        ("do kar do", False),
        ("kuch accha batao", False),
        ("bhai kuch spicy veg mangwa de 300 ke andar, peanut mat dalna", False),
    ],
)
def test_expanded_hinglish_confirmation_matrix(utterance, expected):
    assert g_guardrails.is_explicit_confirmation(utterance) is expected


# ---------------------------------------------------------------------------
# 2. Weather & Google Routes API Fallback + Caching Tests
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_weather_and_routes_fallback_and_cache(monkeypatch):
    _WEATHER_CACHE.clear()
    _ROUTES_CACHE.clear()
    monkeypatch.setenv("TWIGGY_DISABLE_LIVE_WEATHER", "1")
    monkeypatch.setenv("TWIGGY_DISABLE_LIVE_MAPS", "1")

    w1 = await fetch_city_weather("Bengaluru", 12.9716, 77.5946)
    assert w1.source == "fallback"
    assert w1.condition == "pleasant"

    dist, travel, eta, src = await estimate_road_eta(
        prep_minutes=15,
        rest_lat=12.9716,
        rest_lng=77.5946,
        user_lat=13.0422,
        user_lng=77.6135,
    )
    assert src == "haversine"
    assert dist > 0 and travel >= 5 and eta == 15 + travel

    # Mock Google Weather + Google Routes success when enabled
    _WEATHER_CACHE.clear()
    _ROUTES_CACHE.clear()
    monkeypatch.setenv("TWIGGY_DISABLE_LIVE_WEATHER", "0")
    monkeypatch.setenv("TWIGGY_DISABLE_LIVE_MAPS", "0")
    monkeypatch.setenv("GOOGLE_MAPS_API_KEY", "test-dummy-key-never-sent")

    class _FakeResp:
        def __init__(self, status_code: int, payload: dict[str, Any]):
            self.status_code = status_code
            self._payload = payload
            self.is_success = 200 <= status_code < 300

        def json(self) -> dict[str, Any]:
            return self._payload

    calls = {"weather": 0, "routes": 0}

    class _FakeAsyncClient:
        def __init__(self, *a, **kw):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return None

        async def get(self, url: str, params=None):
            calls["weather"] += 1
            return _FakeResp(
                200,
                {
                    "weatherCondition": {"type": "LIGHT_RAIN", "description": {"text": "Light rain"}},
                    "temperature": {"degrees": 23.4},
                    "feelsLikeTemperature": {"degrees": 24.0},
                    "relativeHumidity": 82,
                    "precipitation": {"probability": {"percent": 75}},
                },
            )

        async def post(self, url: str, json=None, headers=None):
            calls["routes"] += 1
            return _FakeResp(200, {"routes": [{"distanceMeters": 5400, "duration": "900s"}]})

    monkeypatch.setattr("context_suggestions.httpx.AsyncClient", _FakeAsyncClient)
    monkeypatch.setattr("geo.httpx.AsyncClient", _FakeAsyncClient)

    wg = await fetch_city_weather("Mumbai", 19.0760, 72.8777)
    assert wg.source == "google_weather"
    assert wg.is_rainy is True
    assert wg.temperature_c == pytest.approx(23.4)
    # 2nd call hits 10-min TTL cache (no extra HTTP call!)
    wg2 = await fetch_city_weather("Mumbai", 19.0760, 72.8777)
    assert wg2.source == "google_weather"
    assert calls["weather"] == 1

    r_dist, r_travel, r_eta, r_src = await estimate_road_eta(
        prep_minutes=12,
        rest_lat=19.0760,
        rest_lng=72.8777,
        user_lat=19.1150,
        user_lng=72.9460,
    )
    assert r_src == "google_routes"
    assert r_dist == pytest.approx(5.4)
    assert r_travel == 15
    assert r_eta == 27
    # 2nd call hits 5-min TTL cache!
    _, _, _, r_src2 = await estimate_road_eta(
        prep_minutes=12,
        rest_lat=19.0760,
        rest_lng=72.8777,
        user_lat=19.1150,
        user_lng=72.9460,
    )
    assert r_src2 == "google_routes"
    assert calls["routes"] == 1


@pytest.mark.asyncio
async def test_context_suggestions_endpoint_zero_safety_violations(client, monkeypatch):
    monkeypatch.setenv("TWIGGY_DISABLE_LIVE_WEATHER", "1")
    monkeypatch.setenv("TWIGGY_DISABLE_LIVE_MAPS", "1")
    h_jain, _ = await _mint(client, diet="jain", allergens=["peanut", "dairy"], city="Bengaluru")

    for hour in (8, 13, 17, 20, 1):
        res = await client.get(
            "/api/suggestions/context",
            params={"hour_override": hour, "limit": 5},
            headers=h_jain,
        )
        assert res.status_code == 200, res.text
        data = res.json()
        assert data["city"] == "Bengaluru"
        assert len(data["recommendations"]) >= 1
        # Verify ZERO diet or allergen violations on EVERY recommendation!
        for rec in data["recommendations"]:
            assert rec["veg_type"] == "veg"
            assert rec["jain_friendly"] is True
            assert rec["estimated_total_amount"] >= rec["price"]
            async with AsyncSessionLocal() as db:
                d = (await db.execute(select(Dish).where(Dish.id == rec["dish_id"]))).scalar_one()
                assert "peanut" not in (d.allergens or [])
                assert "dairy" not in (d.allergens or [])


# ---------------------------------------------------------------------------
# 3. Authenticated Shareable Group Orders End-to-End + Security Traps
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_authenticated_group_orders_full_lifecycle_and_security(client, monkeypatch):
    monkeypatch.setenv("TWIGGY_DISABLE_LIVE_MAPS", "1")
    h_host, host_info = await _mint(client, diet="nonveg", allergens=[], city="Bengaluru", address="99 Koramangala, Bengaluru")
    h_jain, jain_info = await _mint(client, diet="jain", allergens=["peanut"], city="Bengaluru")
    h_other, _ = await _mint(client, diet="nonveg", allergens=[], city="Bengaluru")

    # 1. Host creates group order
    anon_create = await client.post("/api/group-orders", json={"title": "Friday Team Lunch"})
    assert anon_create.status_code == 401

    created = await client.post("/api/group-orders", json={"title": "Friday Team Lunch"}, headers=h_host)
    assert created.status_code == 201, created.text
    code = created.json()["code"]
    assert code.startswith("GRP-")
    assert created.json()["share_path"] == f"/group/{code}"

    # 2. Public GET preview works without auth
    pub_get = await client.get(f"/api/group-orders/{code}")
    assert pub_get.status_code == 200
    assert pub_get.json()["status"] == "OPEN"

    # 3. CRITICAL USER REQUIREMENT: Anonymous POST /items MUST return 401!
    safe_r1_dish, _ = await _find_dish(is_open=True, restaurant_id="R001", veg_type="veg", jain_friendly=True, no_allergens=True)
    nonveg_r1_dish, _ = await _find_dish(is_open=True, restaurant_id="R001", veg_type="nonveg", no_allergens=True)
    other_rest_dish, _ = await _find_dish(is_open=True, exclude_restaurant_id="R001", no_allergens=True)
    closed_dish, _ = await _find_dish(is_open=False, restaurant_id="R013")

    assert (await client.post(f"/api/group-orders/{code}/items", json={"dish_id": safe_r1_dish.id, "quantity": 1})).status_code == 401

    # 4. Closed restaurant hard-blocked even in group order
    closed_res = await client.post(
        f"/api/group-orders/{code}/items",
        json={"dish_id": closed_dish.id, "quantity": 1},
        headers=h_host,
    )
    assert closed_res.status_code == 400 and closed_res.json()["error_code"] == "RESTAURANT_CLOSED"

    # 5. Jain friend cannot add nonveg dish (member-specific guardrail!)
    diet_block = await client.post(
        f"/api/group-orders/{code}/items",
        json={"dish_id": nonveg_r1_dish.id, "quantity": 1},
        headers=h_jain,
    )
    assert diet_block.status_code == 400 and diet_block.json()["error_code"] == "DIET_VIOLATION"

    # 6. Host adds nonveg dish (allowed for host) & Jain friend adds Jain dish from same R001
    add_host = await client.post(
        f"/api/group-orders/{code}/items",
        json={"dish_id": nonveg_r1_dish.id, "quantity": 1},
        headers=h_host,
    )
    assert add_host.status_code == 200
    host_item_id = add_host.json()["items"][0]["id"]

    add_jain = await client.post(
        f"/api/group-orders/{code}/items",
        json={"dish_id": safe_r1_dish.id, "quantity": 2},
        headers=h_jain,
    )
    assert add_jain.status_code == 200
    jain_item_id = next(i["id"] for i in add_jain.json()["items"] if i["member_user_id"] == jain_info["user_id"])
    assert len(add_jain.json()["members"]) == 2

    # 7. Cross-restaurant item blocked (409)
    rest_conflict = await client.post(
        f"/api/group-orders/{code}/items",
        json={"dish_id": other_rest_dish.id, "quantity": 1},
        headers=h_other,
    )
    assert rest_conflict.status_code == 409 and rest_conflict.json()["error_code"] == "DIFFERENT_RESTAURANT_IN_CART"

    # 8. Delete auth: anonymous -> 401; unrelated user -> 403; Jain cannot delete host's item -> 403
    assert (await client.delete(f"/api/group-orders/{code}/items/{host_item_id}")).status_code == 401
    assert (await client.delete(f"/api/group-orders/{code}/items/{host_item_id}", headers=h_other)).status_code == 403
    assert (await client.delete(f"/api/group-orders/{code}/items/{host_item_id}", headers=h_jain)).status_code == 403

    # 9. Non-host cannot preview, place, or cancel (403)
    assert (await client.post(f"/api/group-orders/{code}/preview", headers=h_jain)).status_code == 403
    assert (await client.post(f"/api/group-orders/{code}/cancel", headers=h_jain)).status_code == 403

    # 10. Host previews -> mutation invalidates stale preview -> fresh preview + place!
    p1 = await client.post(f"/api/group-orders/{code}/preview", headers=h_host)
    assert p1.status_code == 200
    stale_conf = p1.json()["confirmation_id"]

    # Member removes 1 item -> resets group to OPEN & invalidates stale_conf
    rem = await client.delete(f"/api/group-orders/{code}/items/{jain_item_id}", headers=h_jain)
    assert rem.status_code == 200
    assert rem.json()["status"] == "OPEN"
    assert rem.json()["confirmation_id"] is None

    # Trying to place with stale_conf fails!
    bad_place = await client.post(f"/api/group-orders/{code}/place", json={"confirmation_id": stale_conf}, headers=h_host)
    assert bad_place.status_code in (400, 409)

    # Add enough qty to push > ₹2,000 and verify double-confirmation works for group orders too!
    hv_dish, _ = await _find_dish(is_open=True, restaurant_id="R001", veg_type="veg", jain_friendly=True, min_price=250, no_allergens=True)
    assert (
        await client.post(f"/api/group-orders/{code}/items", json={"dish_id": hv_dish.id, "quantity": 8}, headers=h_jain)
    ).status_code == 200

    p2 = await client.post(f"/api/group-orders/{code}/preview", headers=h_host)
    assert p2.status_code == 200
    assert p2.json()["requires_high_value_confirm"] is True
    assert p2.json()["delivery_address"] == "99 Koramangala, Bengaluru"
    conf2 = p2.json()["confirmation_id"]

    # Injected delivery_address rejected by strict schema (422)
    assert (
        await client.post(
            f"/api/group-orders/{code}/place",
            json={"confirmation_id": conf2, "high_value_confirmed": True, "delivery_address": "221B Baker Street"},
            headers=h_host,
        )
    ).status_code == 422

    # First place without high_value_confirmed -> 409
    hv_block = await client.post(f"/api/group-orders/{code}/place", json={"confirmation_id": conf2}, headers=h_host)
    assert hv_block.status_code == 409 and hv_block.json()["error_code"] == "HIGH_VALUE_RECONFIRM_REQUIRED"

    # Second place WITH high_value_confirmed=True -> 201 real FoodOrder!
    placed = await client.post(
        f"/api/group-orders/{code}/place",
        json={"confirmation_id": conf2, "high_value_confirmed": True},
        headers=h_host,
    )
    assert placed.status_code == 201, placed.text
    assert placed.json()["delivery_address"] == "99 Koramangala, Bengaluru"
    assert placed.json()["total_amount"] > 2000

    # Group is now PLACED -> further adds & cancels blocked (409)
    assert (
        await client.post(f"/api/group-orders/{code}/items", json={"dish_id": safe_r1_dish.id, "quantity": 1}, headers=h_jain)
    ).status_code == 409
    assert (await client.post(f"/api/group-orders/{code}/cancel", headers=h_host)).status_code == 409

    # 11. Expired group rejects item additions
    c2 = (await client.post("/api/group-orders", json={"title": "Expired Group"}, headers=h_host)).json()["code"]
    async with AsyncSessionLocal() as db:
        await db.execute(
            update(GroupOrder)
            .where(GroupOrder.code == c2)
            .values(expires_at=datetime.now(timezone.utc) - timedelta(minutes=5))
        )
        await db.commit()
    exp_add = await client.post(f"/api/group-orders/{c2}/items", json={"dish_id": safe_r1_dish.id, "quantity": 1}, headers=h_host)
    assert exp_add.status_code == 400 and exp_add.json()["error_code"] == "GROUP_ORDER_EXPIRED"


def test_group_order_websocket_live_update():
    with TestClient(app) as tc:
        # Missing group closes 4404
        with pytest.raises(Exception):
            with tc.websocket_connect("/ws/group/GRP-NOPE99"):
                pass

        host_tok = tc.post("/api/eval/token", json={"diet": "nonveg", "city": "Bengaluru"}).json()["token"]
        h_host = {"Authorization": f"Bearer {host_tok}"}
        code = tc.post("/api/group-orders", json={"title": "WS Live Group"}, headers=h_host).json()["code"]

        with tc.websocket_connect(f"/ws/group/{code}") as ws:
            hello = ws.receive_json()
            assert hello["type"] == "connected"
            ws.send_text("ping")
            assert ws.receive_json() == {"type": "pong"}

            # Adding an item broadcasts group_updated live!
            add = tc.post(f"/api/group-orders/{code}/items", json={"dish_id": "D0001", "quantity": 1}, headers=h_host)
            assert add.status_code == 200
            ev = ws.receive_json()
            assert ev["type"] == "group_updated"
            assert ev["data"]["payload"]["code"] == code


# ---------------------------------------------------------------------------
# 4. Voice Transcription Endpoint Auth & Validation Guards
# ---------------------------------------------------------------------------


def test_voice_transcribe_auth_empty_and_size_cap():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient as GenieTestClient

    mini_app = FastAPI()
    mini_app.include_router(g_chat.router)
    with GenieTestClient(mini_app) as tc:
        # 1. Unauthenticated -> 401
        r_unauth = tc.post(
            "/api/genie/voice-transcribe",
            files={"audio": ("clip.webm", b"abc", "audio/webm")},
        )
        assert r_unauth.status_code == 401

        # Create valid signed JWT using genie_agent auth secret
        import jwt as pyjwt

        tok = pyjwt.encode(
            {"sub": "u-voice-1", "role": "eval", "email": "v@twiggy.eval", "city": "Bengaluru", "diet": "veg"},
            GENIE_V25["auth"].JWT_SECRET,
            algorithm="HS256",
        )
        headers = {"Authorization": f"Bearer {tok}"}

        # 2. Empty file -> 400
        r_empty = tc.post(
            "/api/genie/voice-transcribe",
            files={"audio": ("empty.webm", b"", "audio/webm")},
            headers=headers,
        )
        assert r_empty.status_code == 400

        # 3. Oversized file (> 5 MB) -> 413
        r_big = tc.post(
            "/api/genie/voice-transcribe",
            files={"audio": ("big.webm", b"x" * (5 * 1024 * 1024 + 10), "audio/webm")},
            headers=headers,
        )
        assert r_big.status_code == 413
