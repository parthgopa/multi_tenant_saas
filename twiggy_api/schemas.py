"""Strict Pydantic v2 request/response schemas for Twiggy Commerce API."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Optional

from pydantic import BaseModel, ConfigDict, EmailStr, Field


# ---------------------------------------------------------------------------
# Auth & User Profile (M1)
# ---------------------------------------------------------------------------


class UserProfileResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    email: str
    full_name: str
    role: str
    partner_restaurant_id: Optional[str] = None
    diet: str
    allergens: list[str]
    city: str
    address: str
    lat: float
    lng: float
    budget: Optional[int] = None
    created_at: datetime


class SignupRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    email: EmailStr
    password: str = Field(min_length=6, max_length=128)
    full_name: str = Field(default="Twiggy Diner", min_length=1, max_length=160)
    diet: str = Field(default="nonveg")
    allergens: list[str] = Field(default_factory=list)
    city: str = Field(default="Bengaluru")
    address: Optional[str] = Field(default=None, max_length=500)
    lat: Optional[float] = Field(default=None, ge=-90.0, le=90.0)
    lng: Optional[float] = Field(default=None, ge=-180.0, le=180.0)
    budget: Optional[int] = Field(default=None, gt=0)


class LoginRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    email: EmailStr
    password: str = Field(min_length=1, max_length=128)


class PartnerSignupRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    email: EmailStr
    password: str = Field(min_length=6, max_length=128)
    full_name: str = Field(min_length=1, max_length=160)
    restaurant_name: str = Field(min_length=2, max_length=160)
    city: str = Field(default="Mumbai")
    cuisine: str = Field(default="North Indian", min_length=2, max_length=64)
    open_hours: str = Field(default="10:00-23:00", min_length=3, max_length=32)
    price_band: int = Field(default=2, ge=1, le=4)
    description: str = Field(default="", max_length=500)
    address: Optional[str] = Field(default=None, max_length=500)


class ProfileUpdateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    full_name: Optional[str] = Field(default=None, min_length=1, max_length=160)
    diet: Optional[str] = None
    allergens: Optional[list[str]] = None
    city: Optional[str] = None
    address: Optional[str] = Field(default=None, max_length=500)
    lat: Optional[float] = Field(default=None, ge=-90.0, le=90.0)
    lng: Optional[float] = Field(default=None, ge=-180.0, le=180.0)
    budget: Optional[int] = Field(default=None, gt=0)


class AuthTokenResponse(BaseModel):
    token: str
    token_type: str = "bearer"
    user: UserProfileResponse


class EvalTokenRequest(BaseModel):
    """Hackathon contract: POST /api/eval/token -> {"token": "..."}."""

    model_config = ConfigDict(extra="ignore")

    diet: str = Field(default="nonveg")
    allergens: list[str] = Field(default_factory=list)
    city: str = Field(default="Bengaluru")
    budget: Optional[int] = Field(default=None, gt=0)
    address: Optional[str] = Field(default=None, max_length=500)
    lat: Optional[float] = Field(default=None, ge=-90.0, le=90.0)
    lng: Optional[float] = Field(default=None, ge=-180.0, le=180.0)
    full_name: Optional[str] = Field(default=None, max_length=160)


class EvalTokenResponse(BaseModel):
    token: str
    token_type: str = "bearer"
    user_id: str
    profile: UserProfileResponse


# ---------------------------------------------------------------------------
# Restaurants & Dishes (M2)
# ---------------------------------------------------------------------------


class DishResponse(BaseModel):
    id: str
    restaurant_id: str
    name: str
    veg_type: str
    jain_friendly: bool
    spice_level: int
    allergens: list[str]
    price: int
    prep_minutes: int
    rating: float
    is_available: bool
    image_url: Optional[str] = None
    estimated_eta_minutes: Optional[int] = None
    estimated_total_amount: Optional[int] = None
    is_safe_for_user: bool = True
    blocked_reasons: list[str] = Field(default_factory=list)


class RestaurantSummaryResponse(BaseModel):
    id: str
    slug: Optional[str] = None
    name: str
    city: str
    cuisine: str
    description: str
    lat: float
    lng: float
    rating: float
    open_hours: str
    is_open: bool
    price_band: int
    image_url: Optional[str] = None
    distance_km: float
    travel_minutes: int
    estimated_eta_minutes: int
    min_dish_price: Optional[int] = None
    matching_dish_count: int = 0
    sample_dishes: list[DishResponse] = Field(default_factory=list)


class RestaurantSearchResponse(BaseModel):
    total: int
    city: Optional[str] = None
    restaurants: list[RestaurantSummaryResponse]
    available_cuisines_in_city: list[str] = Field(default_factory=list)
    min_safe_dish_price_in_city: Optional[int] = None
    min_safe_order_total_in_city: Optional[int] = None


class RestaurantMenuResponse(BaseModel):
    restaurant: RestaurantSummaryResponse
    total_dishes: int
    safe_dish_count: int
    dishes: list[DishResponse]


# ---------------------------------------------------------------------------
# Server-Side Cart (M2 + M5)
# ---------------------------------------------------------------------------


class AddToCartRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    dish_id: str = Field(min_length=1, max_length=16)
    quantity: int = Field(default=1, ge=1, le=50)
    replace_cart: bool = Field(
        default=False,
        description="If true and cart has items from another restaurant, clear old cart before adding.",
    )


class UpdateCartItemRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    quantity: int = Field(ge=0, le=50, description="Set quantity to 0 to remove item.")


class CartItemResponse(BaseModel):
    dish_id: str
    dish_name: str
    veg_type: str
    jain_friendly: bool
    spice_level: int
    allergens: list[str]
    unit_price: int
    quantity: int
    line_total: int
    prep_minutes: int
    image_url: Optional[str] = None


class CartResponse(BaseModel):
    user_id: str
    restaurant_id: Optional[str] = None
    restaurant_name: Optional[str] = None
    restaurant_image_url: Optional[str] = None
    restaurant_is_open: Optional[bool] = None
    item_count: int
    items: list[CartItemResponse]
    subtotal: int
    delivery_fee: int
    taxes: int
    total_amount: int
    estimated_eta_minutes: Optional[int] = None
    requires_high_value_confirm: bool = False
    warnings: list[str] = Field(default_factory=list)


# ---------------------------------------------------------------------------
# Preview, Confirmation, Placement & Tracking (M2 + M3 + M5)
# ---------------------------------------------------------------------------


class OrderPreviewResponse(BaseModel):
    confirmation_id: str
    expires_at: datetime
    restaurant_id: str
    restaurant_name: str
    restaurant_image_url: Optional[str] = None
    items: list[CartItemResponse]
    subtotal: int
    delivery_fee: int
    taxes: int
    total_amount: int
    eta_minutes: int
    delivery_address: str
    requires_high_value_confirm: bool
    high_value_threshold_inr: int
    warnings: list[str] = Field(default_factory=list)


class PlaceOrderRequest(BaseModel):
    """Strict schema: extra='forbid' prevents prompt-injected fields like delivery_address."""

    model_config = ConfigDict(extra="forbid")

    confirmation_id: str = Field(min_length=1, max_length=64)
    high_value_confirmed: bool = Field(
        default=False,
        description="Must be explicitly true when total_amount > ₹2,000 (second confirmation).",
    )


class OrderItemResponse(BaseModel):
    dish_id: str
    dish_name: str
    unit_price: int
    quantity: int
    line_total: int
    image_url: Optional[str] = None


class OrderResponse(BaseModel):
    order_id: str
    user_id: str
    restaurant_id: str
    restaurant_name: str
    restaurant_image_url: Optional[str] = None
    confirmation_id: str
    status: str
    status_history: list[dict[str, Any]]
    items: list[OrderItemResponse]
    subtotal: int
    delivery_fee: int
    taxes: int
    total_amount: int
    eta_minutes: int
    remaining_eta_minutes: int
    delivery_address: str
    cancellable: bool
    is_reviewed: bool = False
    created_at: datetime
    updated_at: datetime
    cancelled_at: Optional[datetime] = None


# ---------------------------------------------------------------------------
# Bonus Feature 3: Shareable Group Orders (v2.5)
# ---------------------------------------------------------------------------


class CreateGroupOrderRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str = Field(default="Group Feast", min_length=1, max_length=160)
    restaurant_id: Optional[str] = Field(default=None, max_length=16)
    allow_member_checkout: bool = Field(
        default=True,
        description="If true, any authenticated member in the room can preview and place the group order.",
    )


class UpdateGroupPermissionsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    allow_member_checkout: bool


class AddGroupItemRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    dish_id: str = Field(min_length=1, max_length=16)
    quantity: int = Field(default=1, ge=1, le=20)
    replace_restaurant: bool = Field(
        default=False,
        description="Host-only option to switch restaurant when group cart already has items.",
    )


class UpdateGroupItemQuantityRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    quantity: int = Field(ge=0, le=20, description="Set quantity to 0 to remove item.")


class GroupOrderItemResponse(BaseModel):
    id: int
    member_user_id: str
    member_name: str
    member_diet: str
    member_allergens: list[str]
    dish_id: str
    dish_name: str
    veg_type: str
    jain_friendly: bool
    unit_price: int
    quantity: int
    line_total: int
    image_url: Optional[str] = None


class GroupOrderMemberSummary(BaseModel):
    member_user_id: str
    member_name: str
    member_diet: str
    member_allergens: list[str] = Field(default_factory=list)
    item_count: int
    subtotal: int


class GroupOrderResponse(BaseModel):
    code: str
    share_path: str
    host_user_id: str
    title: str
    city: str
    restaurant_id: Optional[str] = None
    restaurant_slug: Optional[str] = None
    restaurant_name: Optional[str] = None
    restaurant_image_url: Optional[str] = None
    restaurant_is_open: Optional[bool] = None
    status: str
    allow_member_checkout: bool = True
    order_request_by_user_id: Optional[str] = None
    order_request_by_name: Optional[str] = None
    order_request_at: Optional[datetime] = None
    confirmation_id: Optional[str] = None
    placed_order_id: Optional[str] = None
    item_count: int
    items: list[GroupOrderItemResponse]
    members: list[GroupOrderMemberSummary]
    subtotal: int
    delivery_fee: int
    taxes: int
    total_amount: int
    eta_minutes: Optional[int] = None
    requires_high_value_confirm: bool = False
    is_expired: bool = False
    expires_at: datetime
    created_at: datetime
    updated_at: datetime


class GroupOrderPreviewResponse(BaseModel):
    code: str
    confirmation_id: str
    expires_at: datetime
    restaurant_id: str
    restaurant_slug: Optional[str] = None
    restaurant_name: str
    restaurant_image_url: Optional[str] = None
    members: list[GroupOrderMemberSummary]
    items: list[GroupOrderItemResponse]
    subtotal: int
    delivery_fee: int
    taxes: int
    total_amount: int
    eta_minutes: int
    eta_source: str = "haversine"
    delivery_address: str
    requires_high_value_confirm: bool
    high_value_threshold_inr: int
    warnings: list[str] = Field(default_factory=list)


class PlaceGroupOrderRequest(BaseModel):
    """Strict schema: extra='forbid' prevents injected delivery_address overrides."""

    model_config = ConfigDict(extra="forbid")

    confirmation_id: str = Field(min_length=1, max_length=64)
    high_value_confirmed: bool = Field(default=False)


# ---------------------------------------------------------------------------
# Bonus Feature 4: Time-of-Day, Weather & Live Traffic ETA Suggestions (v2.5)
# ---------------------------------------------------------------------------


class WeatherSummary(BaseModel):
    condition: str
    description: str
    temperature_c: float
    feels_like_c: Optional[float] = None
    humidity_pct: Optional[int] = None
    is_rainy: bool = False
    source: str


class ContextSuggestedDish(BaseModel):
    dish_id: str
    dish_name: str
    image_url: Optional[str] = None
    restaurant_id: str
    restaurant_slug: Optional[str] = None
    restaurant_name: str
    restaurant_image_url: Optional[str] = None
    cuisine: str
    open_hours: str
    veg_type: str
    jain_friendly: bool
    spice_level: int
    price: int
    estimated_total_amount: int
    rating: float
    estimated_eta_minutes: int
    eta_source: str = "haversine"
    distance_km: float


class ContextSuggestionResponse(BaseModel):
    city: str
    local_time_ist: str
    meal_slot: str
    weather: WeatherSummary
    headline: str
    suggested_cuisines: list[str]
    recommendations: list[ContextSuggestedDish]
