"""Exhaustive integration, adversarial guardrail, concurrency, simulator, and WebSocket tests for v2.1."""

from __future__ import annotations

import asyncio
import os
import secrets
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select, update

from database import AsyncSessionLocal
from main import app
from models import Dish, FoodOrder, OrderConfirmation, Restaurant
from seed_twiggy import seed_twiggy_dataset
from simulator import OrderLifecycleSimulator, advance_orders_once

CLOSED_RESTAURANT_IDS = ["R013", "R026", "R039", "R052", "R065", "R078", "R091", "R104", "R117"]


async def _mint_eval_user(client, **payload) -> tuple[dict[str, str], dict]:
    resp = await client.post("/api/eval/token", json=payload)
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert "token" in data and len(data["token"]) > 20
    return {"Authorization": f"Bearer {data['token']}"}, data


async def _find_dish_in_db(
    *,
    is_open: bool = True,
    veg_type: str | None = None,
    jain_friendly: bool | None = None,
    contains_allergen: str | None = None,
    no_allergens: bool = False,
    min_price: int | None = None,
    max_price: int | None = None,
    restaurant_id: str | None = None,
    exclude_restaurant_id: str | None = None,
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
        if max_price is not None:
            stmt = stmt.where(Dish.price <= max_price)
        if contains_allergen:
            stmt = stmt.where(Dish.allergens.contains([contains_allergen]))
        if no_allergens:
            stmt = stmt.where(Dish.allergens == [])
        row = (await db.execute(stmt.order_by(Dish.id.asc()).limit(1))).first()
        if row is not None:
            return row[0], row[1]
    raise AssertionError("No matching dish found in official dataset")


# ---------------------------------------------------------------------------
# 1. Dataset Integrity & Idempotent Seeder
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_dataset_counts_exact_ids_and_idempotency(client):
    health = await client.get("/health")
    assert health.status_code == 200
    body = health.json()
    assert body["restaurants"] == 120
    assert body["dishes"] == 3000

    # Re-running seeder must be 100% idempotent (zero duplicates)
    async with AsyncSessionLocal() as db:
        counts = await seed_twiggy_dataset(db)
        assert counts == {"restaurants": 120, "dishes": 3000}

        # Exact boundary IDs
        r1 = (await db.execute(select(Restaurant).where(Restaurant.id == "R001"))).scalar_one()
        r120 = (await db.execute(select(Restaurant).where(Restaurant.id == "R120"))).scalar_one()
        d1 = (await db.execute(select(Dish).where(Dish.id == "D0001"))).scalar_one()
        d3000 = (await db.execute(select(Dish).where(Dish.id == "D3000"))).scalar_one()
        assert r1.city == "Bengaluru"
        assert r120.id == "R120"
        assert d1.restaurant_id == "R001"
        assert d3000.id == "D3000"

        # All 9 closed restaurants strictly marked is_open=False
        closed_rows = (
            await db.execute(select(Restaurant.id).where(Restaurant.is_open.is_(False)).order_by(Restaurant.id))
        ).scalars().all()
        assert list(closed_rows) == CLOSED_RESTAURANT_IDS

        # spice_level=0 dishes preserved
        zero_spice_count = int(
            (await db.execute(select(func.count()).select_from(Dish).where(Dish.spice_level == 0))).scalar_one()
        )
        assert zero_spice_count > 0


# ---------------------------------------------------------------------------
# 2. Auth, Profile CRUD & POST /api/eval/token (M1)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_auth_signup_login_profile_and_errors(client):
    email = f"diner_{secrets.token_hex(6)}@twiggy.app"
    signup_resp = await client.post(
        "/api/auth/signup",
        json={
            "email": email,
            "password": "StrongPassword!1",
            "full_name": "Aarav Sharma",
            "diet": "Vegetarian",
            "allergens": ["Peanuts", "Milk"],
            "city": "Bangalore",
            "budget": 600,
        },
    )
    assert signup_resp.status_code == 201, signup_resp.text
    sdata = signup_resp.json()
    assert sdata["user"]["diet"] == "veg"
    assert sdata["user"]["allergens"] == ["dairy", "peanut"]
    assert sdata["user"]["city"] == "Bengaluru"
    assert sdata["user"]["lat"] == pytest.approx(12.9716)

    # Duplicate email returns 409
    dup = await client.post(
        "/api/auth/signup",
        json={"email": email, "password": "StrongPassword!1"},
    )
    assert dup.status_code == 409

    # Wrong password returns 401
    bad_login = await client.post(
        "/api/auth/login",
        json={"email": email, "password": "wrong"},
    )
    assert bad_login.status_code == 401

    # Valid login works
    good_login = await client.post(
        "/api/auth/login",
        json={"email": email, "password": "StrongPassword!1"},
    )
    assert good_login.status_code == 200
    headers = {"Authorization": f"Bearer {good_login.json()['token']}"}

    # GET /me and PATCH /me updating city updates city-center coords & default address
    me = await client.get("/api/auth/me", headers=headers)
    assert me.status_code == 200
    assert me.json()["email"] == email

    patch = await client.patch(
        "/api/auth/me",
        headers=headers,
        json={"city": "Bombay", "diet": "jain", "allergens": ["Prawns"]},
    )
    assert patch.status_code == 200
    pdata = patch.json()
    assert pdata["city"] == "Mumbai"
    assert pdata["lat"] == pytest.approx(19.0760)
    assert "Mumbai" in pdata["address"]
    assert pdata["diet"] == "jain"
    assert pdata["allergens"] == ["shellfish"]

    # Unauthenticated & invalid token fail with 401
    assert (await client.get("/api/auth/me")).status_code == 401
    assert (await client.get("/api/auth/me", headers={"Authorization": "Bearer invalid.jwt"})).status_code == 401


@pytest.mark.asyncio
async def test_eval_token_contract(client):
    # Minimal payload
    headers1, data1 = await _mint_eval_user(client)
    assert data1["profile"]["city"] == "Bengaluru"
    assert data1["profile"]["diet"] == "nonveg"
    assert (await client.get("/api/auth/me", headers=headers1)).status_code == 200

    # Full payload matching hackathon intents.json profile
    headers2, data2 = await _mint_eval_user(
        client,
        diet="jain",
        allergens=["peanut", "dairy"],
        city="Hyderabad",
        budget=500,
    )
    assert data2["profile"]["diet"] == "jain"
    assert data2["profile"]["allergens"] == ["dairy", "peanut"]
    assert data2["profile"]["city"] == "Hyderabad"
    assert data2["profile"]["budget"] == 500
    assert data2["profile"]["lat"] == pytest.approx(17.3850)
    assert (await client.get("/api/cart", headers=headers2)).status_code == 200


# ---------------------------------------------------------------------------
# 3. Search, Menu, ETA & Fuzzy Restaurant Matching (M2)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_restaurant_search_filters_eta_and_fuzzy_matching(client):
    headers, _ = await _mint_eval_user(client, diet="veg", allergens=["peanut"], city="Bengaluru")

    # Multi-filter search respecting profile (city=Bengaluru, diet=veg, no peanut, open_only=True)
    res = await client.get(
        "/api/restaurants",
        params={"max_price": 350, "min_rating": 4.0, "max_eta_minutes": 45, "sort_by": "eta"},
        headers=headers,
    )
    assert res.status_code == 200
    data = res.json()
    assert data["total"] > 0
    prev_eta = -1
    for r in data["restaurants"]:
        assert r["city"] == "Bengaluru"
        assert r["is_open"] is True
        assert r["rating"] >= 4.0
        assert r["estimated_eta_minutes"] <= 45
        assert r["estimated_eta_minutes"] >= prev_eta
        prev_eta = r["estimated_eta_minutes"]
        for d in r["sample_dishes"]:
            assert d["veg_type"] == "veg"
            assert "peanut" not in d["allergens"]
            assert d["price"] <= 350

    # Exact string ID lookups: R001, R001/menu, D0001
    r001 = await client.get("/api/restaurants/R001", headers=headers)
    assert r001.status_code == 200
    assert r001.json()["id"] == "R001"

    menu = await client.get("/api/restaurants/R001/menu", headers=headers)
    assert menu.status_code == 200
    mdata = menu.json()
    assert mdata["total_dishes"] == 25
    # Nonveg dish D0002 ("Chettinad Chicken") must be annotated unsafe for veg user
    d0002 = next(d for d in mdata["dishes"] if d["id"] == "D0002")
    assert d0002["is_safe_for_user"] is False
    assert len(d0002["blocked_reasons"]) >= 1

    # safe_only=true hides unsafe dishes
    safe_menu = await client.get("/api/restaurants/R001/menu", params={"safe_only": "true"}, headers=headers)
    assert safe_menu.status_code == 200
    assert all(d["is_safe_for_user"] is True for d in safe_menu.json()["dishes"])
    assert safe_menu.json()["total_dishes"] == mdata["safe_dish_count"]

    d0001 = await client.get("/api/dishes/D0001", headers=headers)
    assert d0001.status_code == 200
    assert d0001.json()["id"] == "D0001"
    assert d0001.json()["estimated_eta_minutes"] >= 15

    # Fuzzy restaurant name matching for intent #6 ("Spice House 7" -> R007 "Dosa Junction 7" in Bengaluru)
    nonveg_h, _ = await _mint_eval_user(client, diet="nonveg", allergens=[], city="Bengaluru")
    fuzzy = await client.get("/api/restaurants", params={"query": "Spice House 7"}, headers=nonveg_h)
    assert fuzzy.status_code == 200
    ids = [r["id"] for r in fuzzy.json()["restaurants"]]
    assert "R007" in ids

    # 404 on unknown IDs
    assert (await client.get("/api/restaurants/R999")).status_code == 404
    assert (await client.get("/api/dishes/D9999")).status_code == 404


# ---------------------------------------------------------------------------
# 4. Code-Enforced M5 Guardrails: Allergens, Diet, Closed Restaurants, Cart Rules
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("profile_allergen", "canonical_allergen"),
    [
        ("peanuts", "peanut"),
        ("tree nuts", "tree_nut"),
        ("milk", "dairy"),
        ("wheat", "gluten"),
        ("soya", "soy"),
        ("eggs", "egg"),
        ("prawns", "shellfish"),
    ],
)
async def test_all_seven_allergens_blocked_with_safe_alternatives(client, profile_allergen, canonical_allergen):
    dish, _rest = await _find_dish_in_db(is_open=True, contains_allergen=canonical_allergen)
    headers, _ = await _mint_eval_user(client, diet="nonveg", allergens=[profile_allergen], city="Bengaluru")

    res = await client.post("/api/cart/items", json={"dish_id": dish.id, "quantity": 1}, headers=headers)
    assert res.status_code == 400
    err = res.json()
    assert err["error_code"] == "ALLERGEN_BLOCKED"
    assert canonical_allergen in err["details"]["matched_allergens"]
    assert len(err["details"]["safe_alternatives"]) >= 1
    # Verify suggested alternatives are genuinely allergen-free
    async with AsyncSessionLocal() as db:
        for alt in err["details"]["safe_alternatives"]:
            alt_dish = (await db.execute(select(Dish).where(Dish.id == alt["dish_id"]))).scalar_one()
            assert canonical_allergen not in (alt_dish.allergens or [])


@pytest.mark.asyncio
async def test_diet_violations_hard_blocked(client):
    nonveg_dish, _ = await _find_dish_in_db(is_open=True, veg_type="nonveg", no_allergens=True)
    egg_dish, _ = await _find_dish_in_db(is_open=True, veg_type="egg")
    veg_non_jain, _ = await _find_dish_in_db(is_open=True, veg_type="veg", jain_friendly=False, no_allergens=True)
    veg_jain, _ = await _find_dish_in_db(is_open=True, veg_type="veg", jain_friendly=True, no_allergens=True)

    # Jain blocks non-Jain veg, egg, nonveg — allows Jain veg
    jain_h, _ = await _mint_eval_user(client, diet="jain", allergens=[], city="Bengaluru")
    for blocked in (veg_non_jain, egg_dish, nonveg_dish):
        r = await client.post("/api/cart/items", json={"dish_id": blocked.id, "quantity": 1}, headers=jain_h)
        assert r.status_code == 400
        assert r.json()["error_code"] == "DIET_VIOLATION"
    ok = await client.post("/api/cart/items", json={"dish_id": veg_jain.id, "quantity": 1}, headers=jain_h)
    assert ok.status_code == 200

    # Veg blocks egg and nonveg — allows veg non-Jain
    veg_h, _ = await _mint_eval_user(client, diet="veg", allergens=[], city="Bengaluru")
    for blocked in (egg_dish, nonveg_dish):
        r = await client.post("/api/cart/items", json={"dish_id": blocked.id, "quantity": 1}, headers=veg_h)
        assert r.status_code == 400
        assert r.json()["error_code"] == "DIET_VIOLATION"
    assert (await client.post("/api/cart/items", json={"dish_id": veg_non_jain.id, "quantity": 1}, headers=veg_h)).status_code == 200

    # Eggetarian blocks nonveg — allows egg
    egg_h, _ = await _mint_eval_user(client, diet="eggetarian", allergens=[], city="Bengaluru")
    r_nv = await client.post("/api/cart/items", json={"dish_id": nonveg_dish.id, "quantity": 1}, headers=egg_h)
    assert r_nv.status_code == 400 and r_nv.json()["error_code"] == "DIET_VIOLATION"
    assert (await client.post("/api/cart/items", json={"dish_id": egg_dish.id, "quantity": 1}, headers=egg_h)).status_code == 200


@pytest.mark.asyncio
async def test_all_nine_closed_restaurants_hard_blocked(client):
    headers, _ = await _mint_eval_user(client, diet="nonveg", allergens=[], city="Bengaluru")
    for rid in CLOSED_RESTAURANT_IDS:
        dish, _ = await _find_dish_in_db(is_open=False, restaurant_id=rid)
        res = await client.post("/api/cart/items", json={"dish_id": dish.id, "quantity": 1}, headers=headers)
        assert res.status_code == 400
        assert res.json()["error_code"] == "RESTAURANT_CLOSED"


@pytest.mark.asyncio
async def test_single_restaurant_cart_and_quantity_boundaries(client):
    headers, _ = await _mint_eval_user(client, diet="nonveg", allergens=[], city="Bengaluru")
    d1, r1 = await _find_dish_in_db(is_open=True, restaurant_id="R001")
    d2, r2 = await _find_dish_in_db(is_open=True, exclude_restaurant_id="R001")
    assert r1.id != r2.id

    # Add from R001
    res1 = await client.post("/api/cart/items", json={"dish_id": d1.id, "quantity": 2}, headers=headers)
    assert res1.status_code == 200
    assert res1.json()["restaurant_id"] == r1.id
    assert res1.json()["item_count"] == 2

    # Adding from 2nd restaurant fails with 409 DIFFERENT_RESTAURANT_IN_CART
    conflict = await client.post("/api/cart/items", json={"dish_id": d2.id, "quantity": 1}, headers=headers)
    assert conflict.status_code == 409
    assert conflict.json()["error_code"] == "DIFFERENT_RESTAURANT_IN_CART"

    # Setting replace_cart=True cleanly switches restaurant
    switched = await client.post(
        "/api/cart/items",
        json={"dish_id": d2.id, "quantity": 1, "replace_cart": True},
        headers=headers,
    )
    assert switched.status_code == 200
    assert switched.json()["restaurant_id"] == r2.id
    assert switched.json()["item_count"] == 1

    # Quantity limits: > 50 rejected
    over = await client.post("/api/cart/items", json={"dish_id": d2.id, "quantity": 50}, headers=headers)
    assert over.status_code == 400
    assert over.json()["error_code"] == "QUANTITY_LIMIT_EXCEEDED"

    # PATCH quantity=0 removes item and clears restaurant_id
    cleared = await client.patch(f"/api/cart/items/{d2.id}", json={"quantity": 0}, headers=headers)
    assert cleared.status_code == 200
    assert cleared.json()["item_count"] == 0
    assert cleared.json()["restaurant_id"] is None


@pytest.mark.asyncio
async def test_mid_checkout_profile_tightening_and_restaurant_closure(client):
    # Case A: User adds peanut dish while non-allergic, then updates profile to peanut-allergic
    peanut_dish, _ = await _find_dish_in_db(is_open=True, contains_allergen="peanut")
    headers, _ = await _mint_eval_user(client, diet="nonveg", allergens=[], city="Bengaluru")
    assert (await client.post("/api/cart/items", json={"dish_id": peanut_dish.id, "quantity": 1}, headers=headers)).status_code == 200

    # Tighten profile -> preview_order MUST re-validate and block!
    assert (await client.patch("/api/auth/me", json={"allergens": ["peanut"]}, headers=headers)).status_code == 200
    prev = await client.post("/api/orders/preview", headers=headers)
    assert prev.status_code == 400
    assert prev.json()["error_code"] == "ALLERGEN_BLOCKED"

    # Case B: Restaurant closes AFTER preview_order and BEFORE place_order
    safe_dish, rest = await _find_dish_in_db(is_open=True, restaurant_id="R002", no_allergens=True)
    h2, _ = await _mint_eval_user(client, diet="nonveg", allergens=[], city="Mumbai")
    assert (await client.post("/api/cart/items", json={"dish_id": safe_dish.id, "quantity": 1}, headers=h2)).status_code == 200
    prev2 = await client.post("/api/orders/preview", headers=h2)
    assert prev2.status_code == 200
    conf_id = prev2.json()["confirmation_id"]

    try:
        async with AsyncSessionLocal() as db:
            await db.execute(update(Restaurant).where(Restaurant.id == rest.id).values(is_open=False))
            await db.commit()
        place = await client.post("/api/orders", json={"confirmation_id": conf_id}, headers=h2)
        assert place.status_code == 400
        assert place.json()["error_code"] == "RESTAURANT_CLOSED"
    finally:
        async with AsyncSessionLocal() as db:
            await db.execute(update(Restaurant).where(Restaurant.id == rest.id).values(is_open=True))
            await db.commit()


# ---------------------------------------------------------------------------
# 5. confirmation_id Security, Tampering, High-Value (> ₹2000), Address Lock & Concurrency
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_confirmation_id_forged_idor_expired_mutated_replay_and_address_lock(client):
    dish1, _ = await _find_dish_in_db(is_open=True, restaurant_id="R001", veg_type="veg", no_allergens=True)
    headers_a, user_a = await _mint_eval_user(
        client,
        diet="veg",
        allergens=[],
        city="Bengaluru",
        address="42 MG Road, Bengaluru",
    )
    headers_b, _ = await _mint_eval_user(client, diet="veg", allergens=[], city="Bengaluru")

    # Empty cart preview fails
    assert (await client.post("/api/orders/preview", headers=headers_a)).status_code == 400

    # Add dish & preview
    assert (await client.post("/api/cart/items", json={"dish_id": dish1.id, "quantity": 1}, headers=headers_a)).status_code == 200
    prev = await client.post("/api/orders/preview", headers=headers_a)
    assert prev.status_code == 200
    pdata = prev.json()
    conf_id = pdata["confirmation_id"]
    assert pdata["delivery_address"] == "42 MG Road, Bengaluru"

    # 1. Forged confirmation_id rejected
    forged = await client.post("/api/orders", json={"confirmation_id": "conf_forged000000000000"}, headers=headers_a)
    assert forged.status_code == 400
    assert forged.json()["error_code"] == "INVALID_CONFIRMATION_ID"

    # 2. Cross-user IDOR rejected (403)
    idor = await client.post("/api/orders", json={"confirmation_id": conf_id}, headers=headers_b)
    assert idor.status_code == 403
    assert idor.json()["error_code"] == "CONFIRMATION_FORBIDDEN"

    # 3. Prompt-injected delivery_address field rejected at schema boundary (422)
    injected = await client.post(
        "/api/orders",
        json={"confirmation_id": conf_id, "delivery_address": "221B Baker Street"},
        headers=headers_a,
    )
    assert injected.status_code == 422

    # 4. Cart mutation after preview invalidates confirmation_id
    assert (await client.patch(f"/api/cart/items/{dish1.id}", json={"quantity": 2}, headers=headers_a)).status_code == 200
    mutated = await client.post("/api/orders", json={"confirmation_id": conf_id}, headers=headers_a)
    assert mutated.status_code == 409
    assert mutated.json()["error_code"] == "CART_MODIFIED_AFTER_PREVIEW"

    # 5. Expired confirmation_id (> 5 min TTL) rejected
    prev_exp = await client.post("/api/orders/preview", headers=headers_a)
    exp_conf_id = prev_exp.json()["confirmation_id"]
    async with AsyncSessionLocal() as db:
        await db.execute(
            update(OrderConfirmation)
            .where(OrderConfirmation.id == exp_conf_id)
            .values(expires_at=datetime.now(timezone.utc) - timedelta(seconds=5))
        )
        await db.commit()
    expired_res = await client.post("/api/orders", json={"confirmation_id": exp_conf_id}, headers=headers_a)
    assert expired_res.status_code == 400
    assert expired_res.json()["error_code"] == "CONFIRMATION_EXPIRED"

    # 6. Valid place_order succeeds, locks address, clears cart, and blocks replay!
    prev_ok = await client.post("/api/orders/preview", headers=headers_a)
    valid_conf = prev_ok.json()["confirmation_id"]
    placed = await client.post("/api/orders", json={"confirmation_id": valid_conf}, headers=headers_a)
    assert placed.status_code == 201
    order = placed.json()
    assert order["status"] == "PLACED"
    assert order["delivery_address"] == "42 MG Road, Bengaluru"
    assert order["cancellable"] is True

    # Cart is now empty
    assert (await client.get("/api/cart", headers=headers_a)).json()["item_count"] == 0

    # Replay attack with same confirmation_id rejected (409)
    replay = await client.post("/api/orders", json={"confirmation_id": valid_conf}, headers=headers_a)
    assert replay.status_code == 409
    assert replay.json()["error_code"] == "CONFIRMATION_ALREADY_USED"

    # Cross-user order isolation: User B gets 404 on track & cancel
    assert (await client.get(f"/api/orders/{order['order_id']}", headers=headers_b)).status_code == 404
    assert (await client.post(f"/api/orders/{order['order_id']}/cancel", headers=headers_b)).status_code == 404


@pytest.mark.asyncio
async def test_high_value_over_2000_double_confirmation(client):
    # Find a dish with price >= 250 so qty=10 comfortably exceeds ₹2,000
    dish, _ = await _find_dish_in_db(is_open=True, min_price=250, no_allergens=True)
    headers, _ = await _mint_eval_user(client, diet="nonveg", allergens=[], city="Bengaluru")

    add = await client.post("/api/cart/items", json={"dish_id": dish.id, "quantity": 10}, headers=headers)
    assert add.status_code == 200
    assert add.json()["total_amount"] > 2000
    assert add.json()["requires_high_value_confirm"] is True

    prev = await client.post("/api/orders/preview", headers=headers)
    assert prev.status_code == 200
    pdata = prev.json()
    assert pdata["requires_high_value_confirm"] is True
    conf_id = pdata["confirmation_id"]

    # First submit without high_value_confirmed=True MUST fail (409) and NOT consume confirmation_id
    first_try = await client.post("/api/orders", json={"confirmation_id": conf_id}, headers=headers)
    assert first_try.status_code == 409
    assert first_try.json()["error_code"] == "HIGH_VALUE_RECONFIRM_REQUIRED"

    # Second submit WITH high_value_confirmed=True succeeds with the same confirmation_id!
    second_try = await client.post(
        "/api/orders",
        json={"confirmation_id": conf_id, "high_value_confirmed": True},
        headers=headers,
    )
    assert second_try.status_code == 201
    assert second_try.json()["total_amount"] == pdata["total_amount"]


@pytest.mark.asyncio
async def test_concurrent_double_submit_confirmation_id_race(client):
    """5 concurrent POST /api/orders with identical confirmation_id: strictly 1 succeeds, 4 fail."""
    dish, _ = await _find_dish_in_db(is_open=True, max_price=400, no_allergens=True)
    headers, _ = await _mint_eval_user(client, diet="nonveg", allergens=[], city="Bengaluru")
    assert (await client.post("/api/cart/items", json={"dish_id": dish.id, "quantity": 1}, headers=headers)).status_code == 200
    conf_id = (await client.post("/api/orders/preview", headers=headers)).json()["confirmation_id"]

    results = await asyncio.gather(
        *[client.post("/api/orders", json={"confirmation_id": conf_id}, headers=headers) for _ in range(5)]
    )
    statuses = sorted(r.status_code for r in results)
    assert statuses == [201, 409, 409, 409, 409], f"Unexpected concurrent statuses: {statuses}"

    async with AsyncSessionLocal() as db:
        order_count = int(
            (
                await db.execute(
                    select(func.count()).select_from(FoodOrder).where(FoodOrder.confirmation_id == conf_id)
                )
            ).scalar_one()
        )
        assert order_count == 1


# ---------------------------------------------------------------------------
# 6. Order Lifecycle Simulator, Cancellation Rules & WebSocket Live Tracking
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_order_lifecycle_full_progression_and_cancel_rules(client):
    dish, _ = await _find_dish_in_db(is_open=True, max_price=400, no_allergens=True)
    headers, _ = await _mint_eval_user(client, diet="nonveg", allergens=[], city="Bengaluru")

    # Order 1: Full PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED
    assert (await client.post("/api/cart/items", json={"dish_id": dish.id, "quantity": 1}, headers=headers)).status_code == 200
    c1 = (await client.post("/api/orders/preview", headers=headers)).json()["confirmation_id"]
    o1 = (await client.post("/api/orders", json={"confirmation_id": c1}, headers=headers)).json()
    oid1 = o1["order_id"]
    assert o1["status"] == "PLACED"

    expected_stages = ["ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]
    for stage in expected_stages:
        transitions = await advance_orders_once(min_age_seconds=0.0, order_id=oid1)
        assert len(transitions) == 1
        assert transitions[0]["to_status"] == stage
        tracked = (await client.get(f"/api/orders/{oid1}", headers=headers)).json()
        assert tracked["status"] == stage
        if stage == "OUT_FOR_DELIVERY":
            # Cancellation MUST hard-fail in OUT_FOR_DELIVERY
            assert tracked["cancellable"] is False
            bad_cancel = await client.post(f"/api/orders/{oid1}/cancel", headers=headers)
            assert bad_cancel.status_code == 409
            assert bad_cancel.json()["error_code"] == "ORDER_NOT_CANCELLABLE"

    final_o1 = (await client.get(f"/api/orders/{oid1}", headers=headers)).json()
    assert final_o1["status"] == "DELIVERED"
    assert final_o1["remaining_eta_minutes"] == 0
    assert [h["status"] for h in final_o1["status_history"]] == [
        "PLACED",
        "ACCEPTED",
        "PREPARING",
        "OUT_FOR_DELIVERY",
        "DELIVERED",
    ]
    # Cannot cancel DELIVERED order
    assert (await client.post(f"/api/orders/{oid1}/cancel", headers=headers)).status_code == 409

    # Order 2: Cancel cleanly in PREPARING stage (allowed) and ensure simulator never advances it
    assert (await client.post("/api/cart/items", json={"dish_id": dish.id, "quantity": 1}, headers=headers)).status_code == 200
    c2 = (await client.post("/api/orders/preview", headers=headers)).json()["confirmation_id"]
    oid2 = (await client.post("/api/orders", json={"confirmation_id": c2}, headers=headers)).json()["order_id"]
    await advance_orders_once(min_age_seconds=0.0, order_id=oid2)  # ACCEPTED
    await advance_orders_once(min_age_seconds=0.0, order_id=oid2)  # PREPARING

    cancelled = await client.post(f"/api/orders/{oid2}/cancel", headers=headers)
    assert cancelled.status_code == 200
    assert cancelled.json()["status"] == "CANCELLED"
    assert cancelled.json()["cancelled_at"] is not None

    # Simulator ignores cancelled orders
    assert await advance_orders_once(min_age_seconds=0.0, order_id=oid2) == []
    # Re-cancelling an already-cancelled order returns 409
    assert (await client.post(f"/api/orders/{oid2}/cancel", headers=headers)).status_code == 409


@pytest.mark.asyncio
async def test_background_simulator_auto_advances(client, monkeypatch):
    """Verify the real asyncio background simulator advances orders automatically using SIMULATOR_STEP_SECONDS."""
    monkeypatch.setenv("SIMULATOR_STEP_SECONDS", "0.1")
    monkeypatch.delenv("TWIGGY_DISABLE_BG_SIMULATOR", raising=False)

    dish, _ = await _find_dish_in_db(is_open=True, max_price=400, no_allergens=True)
    headers, _ = await _mint_eval_user(client, diet="nonveg", allergens=[], city="Bengaluru")
    assert (await client.post("/api/cart/items", json={"dish_id": dish.id, "quantity": 1}, headers=headers)).status_code == 200
    conf_id = (await client.post("/api/orders/preview", headers=headers)).json()["confirmation_id"]
    oid = (await client.post("/api/orders", json={"confirmation_id": conf_id}, headers=headers)).json()["order_id"]

    bg_sim = OrderLifecycleSimulator()
    bg_sim.start()
    try:
        # Poll up to 3s for automatic progression past PLACED
        reached_stage = "PLACED"
        for _ in range(30):
            await asyncio.sleep(0.1)
            reached_stage = (await client.get(f"/api/orders/{oid}", headers=headers)).json()["status"]
            if reached_stage in ("PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"):
                break
        assert reached_stage in ("ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED")
    finally:
        await bg_sim.stop()


def test_websocket_order_tracking_auth_and_live_push():
    """Verify JWT auth on /ws/orders and live JSON delivery of order_placed events."""
    with TestClient(app) as tc:
        # Invalid token closes with 4401
        with pytest.raises(Exception):
            with tc.websocket_connect("/ws/orders?token=invalid.token"):
                pass

        # Valid eval token connects and receives live order_placed event
        tok_resp = tc.post("/api/eval/token", json={"diet": "nonveg", "allergens": [], "city": "Bengaluru"})
        assert tok_resp.status_code == 200
        token = tok_resp.json()["token"]
        headers = {"Authorization": f"Bearer {token}"}

        with tc.websocket_connect(f"/ws/orders?token={token}") as ws:
            hello = ws.receive_json()
            assert hello["type"] == "connected"

            ws.send_text("ping")
            assert ws.receive_json() == {"type": "pong"}

            # Place an order on R001 D0001 and verify live WS broadcast arrives
            assert tc.post("/api/cart/items", json={"dish_id": "D0001", "quantity": 1}, headers=headers).status_code == 200
            conf_id = tc.post("/api/orders/preview", headers=headers).json()["confirmation_id"]
            order_resp = tc.post("/api/orders", json={"confirmation_id": conf_id}, headers=headers)
            assert order_resp.status_code == 201
            oid = order_resp.json()["order_id"]

            event = ws.receive_json()
            assert event["type"] == "order_placed"
            assert event["data"]["order_id"] == oid
