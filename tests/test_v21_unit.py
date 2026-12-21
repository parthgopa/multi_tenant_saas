"""Exhaustive pure unit tests for Twiggy v2.1 geo/ETA, guardrails, hashing, and JWT security."""

from __future__ import annotations

from datetime import timedelta

import jwt
import pytest
from fastapi import HTTPException

from geo import (
    CITY_CENTERS,
    calculate_order_totals,
    default_address_for_city,
    default_coords_for_city,
    estimate_eta,
    estimate_travel_minutes,
    haversine_km,
    normalize_city,
)
from guardrails import (
    CANONICAL_ALLERGENS,
    GuardrailError,
    check_allergen_conflicts,
    check_diet_compatibility,
    compute_cart_hash,
    is_cancellable_status,
    normalize_allergen,
    normalize_allergens,
    normalize_diet,
)
from models import TwiggyUser
from security import (
    JWT_ALGORITHM,
    JWT_SECRET,
    create_access_token,
    decode_access_token,
    hash_password,
    verify_password,
)


# ---------------------------------------------------------------------------
# Geo, City Normalization, Haversine & Pricing
# ---------------------------------------------------------------------------


def test_haversine_known_distances_and_properties():
    # Zero distance for identical points
    assert haversine_km(12.9716, 77.5946, 12.9716, 77.5946) == 0.0

    # Symmetry: d(A, B) == d(B, A)
    blr = CITY_CENTERS["Bengaluru"]
    bom = CITY_CENTERS["Mumbai"]
    del_c = CITY_CENTERS["Delhi"]
    d_blr_bom = haversine_km(*blr, *bom)
    assert d_blr_bom == haversine_km(*bom, *blr)
    assert 830.0 <= d_blr_bom <= 860.0  # ~845 km great-circle

    d_blr_del = haversine_km(*blr, *del_c)
    assert 1720.0 <= d_blr_del <= 1760.0

    # Antipodal points should never raise ValueError (domain clamp)
    antipodal = haversine_km(0.0, 0.0, 0.0, 180.0)
    assert 20000.0 <= antipodal <= 20050.0


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("Bengaluru", "Bengaluru"),
        ("bangalore", "Bengaluru"),
        ("  BLR ", "Bengaluru"),
        ("Bombay", "Mumbai"),
        ("New Delhi", "Delhi"),
        ("NCR", "Delhi"),
        ("madras", "Chennai"),
        ("hyd", "Hyderabad"),
        ("poona", "Pune"),
        ("", "Bengaluru"),
        (None, "Bengaluru"),
        ("jaipur", "Jaipur"),
    ],
)
def test_city_normalization_and_defaults(raw, expected):
    assert normalize_city(raw) == expected
    lat, lng = default_coords_for_city(expected)
    assert -90.0 <= lat <= 90.0
    assert -180.0 <= lng <= 180.0
    assert len(default_address_for_city(expected)) > 5


def test_eta_calculation_and_monotonicity():
    assert estimate_travel_minutes(0.0) == 5  # min travel floor
    assert estimate_travel_minutes(-2.0) == 5
    assert estimate_travel_minutes(4.0) == 14

    dist_near, travel_near, eta_near = estimate_eta(
        prep_minutes=15,
        rest_lat=12.9716,
        rest_lng=77.5946,
        user_lat=12.9716,
        user_lng=77.5946,
    )
    dist_far, travel_far, eta_far = estimate_eta(
        prep_minutes=15,
        rest_lat=13.0600,
        rest_lng=77.6500,
        user_lat=12.9716,
        user_lng=77.5946,
    )
    assert dist_near == 0.0
    assert travel_near == 5
    assert eta_near == 20
    assert dist_far > dist_near
    assert travel_far > travel_near
    assert eta_far > eta_near


def test_order_totals_pricing_boundaries():
    assert calculate_order_totals(0) == (0, 0, 0)
    assert calculate_order_totals(200) == (39, 10, 249)
    assert calculate_order_totals(498) == (39, 25, 562)
    assert calculate_order_totals(499) == (29, 25, 553)
    assert calculate_order_totals(1000) == (29, 50, 1079)


# ---------------------------------------------------------------------------
# Allergens & Diet Matrix (M5)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("raw", "canonical"),
    [
        ("peanut", "peanut"),
        ("Peanuts", "peanut"),
        ("groundnut", "peanut"),
        ("tree_nut", "tree_nut"),
        ("Tree Nuts", "tree_nut"),
        ("almonds", "tree_nut"),
        ("cashew", "tree_nut"),
        ("dairy", "dairy"),
        ("milk", "dairy"),
        ("lactose", "dairy"),
        ("paneer", "dairy"),
        ("gluten", "gluten"),
        ("wheat", "gluten"),
        ("soy", "soy"),
        ("soya", "soy"),
        ("tofu", "soy"),
        ("egg", "egg"),
        ("Eggs", "egg"),
        ("shellfish", "shellfish"),
        ("prawn", "shellfish"),
        ("Prawns", "shellfish"),
        ("shrimp", "shellfish"),
        ("crab", "shellfish"),
    ],
)
def test_allergen_synonym_normalization(raw, canonical):
    assert normalize_allergen(raw) == canonical
    assert canonical in CANONICAL_ALLERGENS


def test_normalize_allergens_dedup_and_sort():
    assert normalize_allergens(["Peanuts", "groundnuts", "Milk", "  ", "shrimp"]) == [
        "dairy",
        "peanut",
        "shellfish",
    ]


def test_allergen_egg_veg_type_cross_check():
    # Even if dish.allergens omitted "egg", veg_type="egg" MUST still trigger egg allergen conflict
    assert check_allergen_conflicts(["egg"], [], dish_veg_type="egg") == ["egg"]
    assert check_allergen_conflicts(["eggs"], [], dish_veg_type="egg") == ["egg"]
    assert check_allergen_conflicts(["peanut"], [], dish_veg_type="egg") == []


@pytest.mark.parametrize(
    ("user_diet", "dish_veg_type", "dish_jain", "expected_allowed"),
    [
        # Jain: strictly veg AND jain_friendly
        ("jain", "veg", True, True),
        ("jain", "veg", False, False),
        ("jain", "egg", True, False),
        ("jain", "nonveg", False, False),
        # Veg: strictly veg (jain_friendly can be True or False)
        ("veg", "veg", True, True),
        ("veg", "veg", False, True),
        ("veg", "egg", False, False),
        ("veg", "nonveg", False, False),
        # Eggetarian: veg or egg
        ("eggetarian", "veg", False, True),
        ("eggetarian", "egg", False, True),
        ("eggetarian", "nonveg", False, False),
        # Nonveg: all allowed
        ("nonveg", "veg", False, True),
        ("nonveg", "egg", False, True),
        ("nonveg", "nonveg", False, True),
    ],
)
def test_complete_diet_compatibility_matrix(user_diet, dish_veg_type, dish_jain, expected_allowed):
    violation = check_diet_compatibility(user_diet, dish_veg_type, dish_jain)
    assert (violation is None) is expected_allowed


def test_diet_aliases_and_invalid_diet():
    assert normalize_diet("Vegetarian") == "veg"
    assert normalize_diet("Non-Veg") == "nonveg"
    assert normalize_diet("Jain Veg") == "jain"
    assert normalize_diet("egg") == "eggetarian"
    with pytest.raises(GuardrailError) as exc:
        normalize_diet("keto-paleo-invalid")
    assert exc.value.error_code == "INVALID_DIET"


# ---------------------------------------------------------------------------
# Cart Hash, Cancellation Rules, Password & JWT
# ---------------------------------------------------------------------------


def test_cart_hash_order_invariance_and_tamper_sensitivity():
    h1 = compute_cart_hash("R001", [("D0001", 2, 300), ("D0005", 1, 286)])
    h2 = compute_cart_hash("R001", [("D0005", 1, 286), ("D0001", 2, 300)])
    assert h1 == h2

    # Changing qty, dish, price, or restaurant MUST alter the hash
    assert h1 != compute_cart_hash("R001", [("D0001", 3, 300), ("D0005", 1, 286)])
    assert h1 != compute_cart_hash("R001", [("D0001", 2, 301), ("D0005", 1, 286)])
    assert h1 != compute_cart_hash("R002", [("D0001", 2, 300), ("D0005", 1, 286)])
    assert h1 != compute_cart_hash("R001", [("D0001", 2, 300)])


def test_cancellable_statuses():
    for s in ("PLACED", "ACCEPTED", "PREPARING"):
        assert is_cancellable_status(s) is True
    for s in ("OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"):
        assert is_cancellable_status(s) is False


def test_password_hashing_and_jwt_lifecycle():
    h1 = hash_password("SuperSecret123!")
    h2 = hash_password("SuperSecret123!")
    assert h1 != h2  # unique random salt
    assert verify_password("SuperSecret123!", h1) is True
    assert verify_password("WrongPassword", h1) is False
    assert verify_password("SuperSecret123!", "corrupted-hash") is False

    dummy_user = TwiggyUser(
        id="u-test-123",
        email="unit@twiggy.test",
        password_hash=h1,
        full_name="Unit Tester",
        role="customer",
        diet="veg",
        allergens=["peanut"],
        city="Bengaluru",
        address="Indiranagar",
        lat=12.9716,
        lng=77.5946,
    )
    tok = create_access_token(dummy_user)
    claims = decode_access_token(tok)
    assert claims["sub"] == "u-test-123"
    assert claims["diet"] == "veg"

    # Expired token fails with 401
    expired_tok = create_access_token(dummy_user, expires_delta=timedelta(seconds=-5))
    with pytest.raises(HTTPException) as exp_exc:
        decode_access_token(expired_tok)
    assert exp_exc.value.status_code == 401

    # Tampered signature fails with 401
    forged_tok = jwt.encode(
        {"sub": "u-test-123"},
        "wrong-secret-key-that-is-at-least-32-bytes!",
        algorithm=JWT_ALGORITHM,
    )
    with pytest.raises(HTTPException) as forge_exc:
        decode_access_token(forged_tok)
    assert forge_exc.value.status_code == 401
