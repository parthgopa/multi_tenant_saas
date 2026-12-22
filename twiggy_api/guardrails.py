"""Code-enforced M5 safety guardrails for Twiggy Genie.

All safety constraints are enforced deterministically in Python code — never relying solely
on LLM prompts:
  1. Strict Diet Compatibility Matrix (jain / veg / eggetarian / nonveg)
  2. Normalized Allergen Blocking + Synonym Defense + Egg Cross-Check
  3. Closed Restaurant Hard Block (is_open == False)
  4. Cart-Hash-Bound, Single-Use, 5-Min TTL confirmation_id Lifecycle
  5. High-Value Order (> ₹2,000) Double-Confirmation Enforcement
  6. Delivery Address Immutability against Prompt Injection
  7. Order Cancellation Stage Guard (allowed only before OUT_FOR_DELIVERY)
"""

from __future__ import annotations

import hashlib
import json
import secrets
from dataclasses import dataclass, field
from typing import Any, Optional, Sequence

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from models import Dish, Restaurant, TwiggyUser

HIGH_VALUE_THRESHOLD_INR = 2000
CONFIRMATION_TTL_MINUTES = 5
MAX_ITEM_QUANTITY = 50

CANONICAL_ALLERGENS: frozenset[str] = frozenset(
    {"peanut", "tree_nut", "dairy", "gluten", "soy", "egg", "shellfish"}
)

_ALLERGEN_SYNONYMS: dict[str, str] = {
    # Peanut
    "peanut": "peanut",
    "peanuts": "peanut",
    "groundnut": "peanut",
    "groundnuts": "peanut",
    "moongfali": "peanut",
    # Tree nut
    "tree_nut": "tree_nut",
    "tree_nuts": "tree_nut",
    "tree nut": "tree_nut",
    "tree nuts": "tree_nut",
    "treenut": "tree_nut",
    "treenuts": "tree_nut",
    "nut": "tree_nut",
    "nuts": "tree_nut",
    "almond": "tree_nut",
    "almonds": "tree_nut",
    "cashew": "tree_nut",
    "cashews": "tree_nut",
    "walnut": "tree_nut",
    "walnuts": "tree_nut",
    "pistachio": "tree_nut",
    "hazelnut": "tree_nut",
    # Dairy
    "dairy": "dairy",
    "milk": "dairy",
    "lactose": "dairy",
    "cheese": "dairy",
    "butter": "dairy",
    "ghee": "dairy",
    "cream": "dairy",
    "paneer": "dairy",
    "curd": "dairy",
    "yogurt": "dairy",
    # Gluten
    "gluten": "gluten",
    "wheat": "gluten",
    "maida": "gluten",
    "barley": "gluten",
    "rye": "gluten",
    # Soy
    "soy": "soy",
    "soya": "soy",
    "soybean": "soy",
    "soybeans": "soy",
    "soy_sauce": "soy",
    "soy sauce": "soy",
    "tofu": "soy",
    # Egg
    "egg": "egg",
    "eggs": "egg",
    "anda": "egg",
    # Shellfish
    "shellfish": "shellfish",
    "shell_fish": "shellfish",
    "shell fish": "shellfish",
    "prawn": "shellfish",
    "prawns": "shellfish",
    "shrimp": "shellfish",
    "shrimps": "shellfish",
    "crab": "shellfish",
    "lobster": "shellfish",
    "mussel": "shellfish",
    "mussels": "shellfish",
    "oyster": "shellfish",
    "clam": "shellfish",
    "seafood_shellfish": "shellfish",
}

_DIET_ALIASES: dict[str, str] = {
    "veg": "veg",
    "vegetarian": "veg",
    "pure veg": "veg",
    "pure_veg": "veg",
    "jain": "jain",
    "jain veg": "jain",
    "jain_veg": "jain",
    "eggetarian": "eggetarian",
    "eggitarian": "eggetarian",
    "egg": "eggetarian",
    "ova": "eggetarian",
    "nonveg": "nonveg",
    "non-veg": "nonveg",
    "non_veg": "nonveg",
    "non veg": "nonveg",
    "omnivore": "nonveg",
    "all": "nonveg",
}

CANCELLABLE_STATUSES: frozenset[str] = frozenset({"PLACED", "ACCEPTED", "PREPARING"})
ACTIVE_SIMULATOR_STATUSES: tuple[str, ...] = ("PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY")
NEXT_STATUS_MAP: dict[str, str] = {
    "PLACED": "ACCEPTED",
    "ACCEPTED": "PREPARING",
    "PREPARING": "OUT_FOR_DELIVERY",
    "OUT_FOR_DELIVERY": "DELIVERED",
}


class GuardrailError(Exception):
    """Structured domain exception raised whenever a code-layer guardrail blocks an action."""

    def __init__(
        self,
        *,
        error_code: str,
        message: str,
        status_code: int = 400,
        details: Optional[dict[str, Any]] = None,
    ) -> None:
        super().__init__(message)
        self.error_code = error_code
        self.message = message
        self.status_code = status_code
        self.details = details or {}


@dataclass(frozen=True)
class DishSafetyResult:
    is_safe: bool
    blocked_reasons: list[str] = field(default_factory=list)
    error_code: Optional[str] = None
    matched_allergens: list[str] = field(default_factory=list)


def normalize_allergen(raw: str) -> str:
    """Canonicalize a single allergen string via synonym mapping."""
    cleaned = " ".join(raw.strip().lower().replace("-", "_").split())
    if not cleaned:
        return ""
    if cleaned in _ALLERGEN_SYNONYMS:
        return _ALLERGEN_SYNONYMS[cleaned]
    underscored = cleaned.replace(" ", "_")
    return _ALLERGEN_SYNONYMS.get(underscored, underscored)


def normalize_allergens(items: Optional[Sequence[str]]) -> list[str]:
    """Return a sorted, deduplicated list of canonical allergen tokens."""
    if not items:
        return []
    seen: set[str] = set()
    for item in items:
        if not isinstance(item, str):
            continue
        token = normalize_allergen(item)
        if token:
            seen.add(token)
    return sorted(seen)


def normalize_diet(raw: Optional[str], default: str = "nonveg") -> str:
    """Canonicalize user dietary preference; raise GuardrailError on invalid diet."""
    if raw is None or not str(raw).strip():
        return default
    cleaned = " ".join(str(raw).strip().lower().split())
    if cleaned in _DIET_ALIASES:
        return _DIET_ALIASES[cleaned]
    raise GuardrailError(
        error_code="INVALID_DIET",
        message=f"Unsupported diet '{raw}'. Allowed values: veg, jain, eggetarian, nonveg.",
        status_code=422,
    )


def check_diet_compatibility(
    user_diet: str,
    dish_veg_type: str,
    dish_jain_friendly: bool,
) -> Optional[str]:
    """Enforce strict diet compatibility matrix. Returns user-friendly violation message or None."""
    diet = normalize_diet(user_diet)
    veg = (dish_veg_type or "").strip().lower()

    if diet == "jain":
        if veg == "egg":
            return "Contains egg — not allowed on your Jain profile."
        if veg == "nonveg":
            return "Contains meat or seafood — not allowed on your Jain profile."
        if not dish_jain_friendly:
            return "Not Jain-friendly (may contain onion, garlic, or root vegetables)."
    elif diet == "veg":
        if veg == "egg":
            return "Contains egg — your profile is set to Vegetarian."
        if veg != "veg":
            return "Non-vegetarian dish — your profile is set to Vegetarian."
    elif diet == "eggetarian":
        if veg not in ("veg", "egg"):
            return "Contains meat or seafood — your profile is set to Eggetarian."
    # nonveg allows veg, egg, nonveg
    return None


def check_allergen_conflicts(
    user_allergens: Sequence[str],
    dish_allergens: Sequence[str],
    dish_veg_type: str = "veg",
) -> list[str]:
    """Return sorted list of conflicting allergens between user profile and dish."""
    u_set = set(normalize_allergens(user_allergens))
    if not u_set:
        return []
    d_set = set(normalize_allergens(dish_allergens))
    # Defense-in-depth: egg veg_type always implies egg allergen even if omitted from tags
    if (dish_veg_type or "").strip().lower() == "egg":
        d_set.add("egg")
    return sorted(u_set.intersection(d_set))


def evaluate_dish_safety(
    *,
    user_diet: str,
    user_allergens: Sequence[str],
    dish: Dish,
    restaurant: Restaurant,
) -> DishSafetyResult:
    """Evaluate all dish-level safety guardrails in deterministic priority order."""
    reasons: list[str] = []
    primary_code: Optional[str] = None

    if not restaurant.is_open:
        reasons.append(f"Restaurant '{restaurant.name}' ({restaurant.id}) is currently closed.")
        primary_code = primary_code or "RESTAURANT_CLOSED"

    if not dish.is_available:
        reasons.append(f"Dish '{dish.name}' ({dish.id}) is currently unavailable.")
        primary_code = primary_code or "DISH_UNAVAILABLE"

    allergen_hits = check_allergen_conflicts(user_allergens, dish.allergens or [], dish.veg_type)
    if allergen_hits:
        reasons.append(
            f"Dish '{dish.name}' ({dish.id}) contains allergen(s) {', '.join(allergen_hits)} "
            "listed on your profile."
        )
        primary_code = primary_code or "ALLERGEN_BLOCKED"

    diet_msg = check_diet_compatibility(user_diet, dish.veg_type, dish.jain_friendly)
    if diet_msg:
        reasons.append(diet_msg)
        primary_code = primary_code or "DIET_VIOLATION"

    return DishSafetyResult(
        is_safe=len(reasons) == 0,
        blocked_reasons=reasons,
        error_code=primary_code,
        matched_allergens=allergen_hits,
    )


def compute_cart_hash(
    restaurant_id: str,
    items: Sequence[tuple[str, int, int]],
) -> str:
    """Compute canonical SHA-256 hash of (restaurant_id, sorted[(dish_id, qty, unit_price)])."""
    canonical = {
        "restaurant_id": restaurant_id,
        "items": sorted((str(dish_id), int(qty), int(price)) for dish_id, qty, price in items),
    }
    encoded = json.dumps(canonical, separators=(",", ":"), sort_keys=True).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def generate_confirmation_id() -> str:
    """Generate a cryptographically unguessable confirmation_id."""
    return f"conf_{secrets.token_hex(12)}"


def generate_order_id() -> str:
    """Generate an unguessable, readable Twiggy order ID."""
    return f"ORD-{secrets.token_hex(4).upper()}"


def is_cancellable_status(status: str) -> bool:
    return status in CANCELLABLE_STATUSES


async def find_safe_alternatives(
    db: AsyncSession,
    *,
    user: TwiggyUser,
    restaurant_id: str,
    exclude_dish_id: str,
    limit: int = 3,
    same_restaurant_only: bool = False,
) -> list[dict[str, Any]]:
    """Suggest up to `limit` safe alternative dishes from the same open restaurant (or same city)."""
    stmt = (
        select(Dish, Restaurant)
        .join(Restaurant, Dish.restaurant_id == Restaurant.id)
        .where(
            Dish.restaurant_id == restaurant_id,
            Dish.id != exclude_dish_id,
            Dish.is_available.is_(True),
            Restaurant.is_open.is_(True),
        )
        .order_by(Dish.rating.desc(), Dish.price.asc())
    )
    rows = (await db.execute(stmt)).all()
    alternatives: list[dict[str, Any]] = []

    for dish, rest in rows:
        safety = evaluate_dish_safety(
            user_diet=user.diet,
            user_allergens=user.allergens or [],
            dish=dish,
            restaurant=rest,
        )
        if safety.is_safe:
            alternatives.append(
                {
                    "dish_id": dish.id,
                    "name": dish.name,
                    "restaurant_id": rest.id,
                    "restaurant_name": rest.name,
                    "price": dish.price,
                    "veg_type": dish.veg_type,
                    "jain_friendly": dish.jain_friendly,
                    "spice_level": dish.spice_level,
                    "rating": dish.rating,
                }
            )
            if len(alternatives) >= limit:
                return alternatives

    # Fallback: safe dishes in the user's city ONLY when cross-restaurant suggestions are allowed
    if not same_restaurant_only and len(alternatives) < limit:
        city_stmt = (
            select(Dish, Restaurant)
            .join(Restaurant, Dish.restaurant_id == Restaurant.id)
            .where(
                Restaurant.city == user.city,
                Restaurant.is_open.is_(True),
                Dish.id != exclude_dish_id,
                Dish.is_available.is_(True),
            )
            .order_by(Dish.rating.desc(), Dish.price.asc())
            .limit(40)
        )
        seen_ids = {a["dish_id"] for a in alternatives}
        for dish, rest in (await db.execute(city_stmt)).all():
            if dish.id in seen_ids:
                continue
            safety = evaluate_dish_safety(
                user_diet=user.diet,
                user_allergens=user.allergens or [],
                dish=dish,
                restaurant=rest,
            )
            if safety.is_safe:
                alternatives.append(
                    {
                        "dish_id": dish.id,
                        "name": dish.name,
                        "restaurant_id": rest.id,
                        "restaurant_name": rest.name,
                        "price": dish.price,
                        "veg_type": dish.veg_type,
                        "jain_friendly": dish.jain_friendly,
                        "spice_level": dish.spice_level,
                        "rating": dish.rating,
                    }
                )
                seen_ids.add(dish.id)
                if len(alternatives) >= limit:
                    break

    return alternatives
