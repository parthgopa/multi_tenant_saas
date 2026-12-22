"""Normalized, indexed PostgreSQL ORM models for Twiggy Genie (v2.1)."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Optional

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from database import Base


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class Restaurant(Base):
    """Official Twiggy restaurant preserving exact string IDs R001..R120."""

    __tablename__ = "restaurants"

    id: Mapped[str] = mapped_column(String(16), primary_key=True)
    name: Mapped[str] = mapped_column(String(160), nullable=False, index=True)
    city: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    cuisine: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    description: Mapped[str] = mapped_column(Text, nullable=False, default="")
    lat: Mapped[float] = mapped_column(Float, nullable=False)
    lng: Mapped[float] = mapped_column(Float, nullable=False)
    rating: Mapped[float] = mapped_column(Float, nullable=False, index=True)
    open_hours: Mapped[str] = mapped_column(String(32), nullable=False, default="10:00-23:00")
    is_open: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, index=True)
    auto_order_status: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    price_band: Mapped[int] = mapped_column(Integer, nullable=False, default=2, index=True)
    slug: Mapped[Optional[str]] = mapped_column(String(180), nullable=True, unique=True, index=True)
    image_url: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)

    dishes: Mapped[list["Dish"]] = relationship(
        back_populates="restaurant",
        cascade="all, delete-orphan",
    )

    __table_args__ = (
        CheckConstraint("price_band >= 1 AND price_band <= 4", name="ck_restaurants_price_band"),
        CheckConstraint("rating >= 0.0 AND rating <= 5.0", name="ck_restaurants_rating"),
        Index("ix_restaurants_city_open_cuisine", "city", "is_open", "cuisine"),
        Index("ix_restaurants_city_rating", "city", "rating"),
    )


class Dish(Base):
    """Official Twiggy dish preserving exact string IDs D0001..D3000."""

    __tablename__ = "dishes"

    id: Mapped[str] = mapped_column(String(16), primary_key=True)
    restaurant_id: Mapped[str] = mapped_column(
        String(16),
        ForeignKey("restaurants.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    name: Mapped[str] = mapped_column(String(200), nullable=False, index=True)
    veg_type: Mapped[str] = mapped_column(String(16), nullable=False, index=True)
    jain_friendly: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, index=True)
    spice_level: Mapped[int] = mapped_column(Integer, nullable=False, default=1, index=True)
    allergens: Mapped[list[str]] = mapped_column(
        ARRAY(String(32)),
        nullable=False,
        default=list,
    )
    price: Mapped[int] = mapped_column(Integer, nullable=False, index=True)
    prep_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=15)
    rating: Mapped[float] = mapped_column(Float, nullable=False, default=4.0, index=True)
    is_available: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, index=True)
    image_url: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)

    restaurant: Mapped["Restaurant"] = relationship(back_populates="dishes")

    __table_args__ = (
        CheckConstraint("veg_type IN ('veg', 'egg', 'nonveg')", name="ck_dishes_veg_type"),
        CheckConstraint("spice_level >= 0 AND spice_level <= 5", name="ck_dishes_spice_level"),
        CheckConstraint("price > 0", name="ck_dishes_price_positive"),
        CheckConstraint("prep_minutes > 0", name="ck_dishes_prep_positive"),
        Index("ix_dishes_rest_veg_price", "restaurant_id", "veg_type", "price"),
        Index("ix_dishes_allergens_gin", "allergens", postgresql_using="gin"),
    )


class TwiggyUser(Base):
    """Authenticated Twiggy customer, eval user, or restaurant partner account (M1)."""

    __tablename__ = "twiggy_users"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    email: Mapped[str] = mapped_column(String(255), nullable=False, unique=True, index=True)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    full_name: Mapped[str] = mapped_column(String(160), nullable=False, default="Twiggy User")
    role: Mapped[str] = mapped_column(String(24), nullable=False, default="customer", index=True)
    partner_restaurant_id: Mapped[Optional[str]] = mapped_column(
        String(16),
        ForeignKey("restaurants.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )

    # M1 Dietary & Location Profile
    diet: Mapped[str] = mapped_column(String(24), nullable=False, default="nonveg")
    allergens: Mapped[list[str]] = mapped_column(
        ARRAY(String(32)),
        nullable=False,
        default=list,
    )
    city: Mapped[str] = mapped_column(String(64), nullable=False, default="Bengaluru")
    address: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    lat: Mapped[float] = mapped_column(Float, nullable=False, default=12.9716)
    lng: Mapped[float] = mapped_column(Float, nullable=False, default=77.5946)
    budget: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)

    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utcnow,
        onupdate=utcnow,
    )

    __table_args__ = (
        CheckConstraint(
            "diet IN ('veg', 'jain', 'eggetarian', 'nonveg')",
            name="ck_twiggy_users_diet",
        ),
        CheckConstraint(
            "role IN ('customer', 'partner', 'eval')",
            name="ck_twiggy_users_role",
        ),
        CheckConstraint("budget IS NULL OR budget > 0", name="ck_twiggy_users_budget"),
    )


class Cart(Base):
    """Per-user server-side active cart (shared between Genie, REST, and external MCP clients)."""

    __tablename__ = "carts"

    user_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("twiggy_users.id", ondelete="CASCADE"),
        primary_key=True,
    )
    restaurant_id: Mapped[Optional[str]] = mapped_column(
        String(16),
        ForeignKey("restaurants.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utcnow,
        onupdate=utcnow,
    )

    items: Mapped[list["CartItem"]] = relationship(
        back_populates="cart",
        cascade="all, delete-orphan",
    )


class CartItem(Base):
    """Line item inside a user's server-side cart."""

    __tablename__ = "cart_items"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("carts.user_id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    dish_id: Mapped[str] = mapped_column(
        String(16),
        ForeignKey("dishes.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    quantity: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    added_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)

    cart: Mapped["Cart"] = relationship(back_populates="items")
    dish: Mapped["Dish"] = relationship()

    __table_args__ = (
        UniqueConstraint("user_id", "dish_id", name="uq_cart_items_user_dish"),
        CheckConstraint("quantity >= 1 AND quantity <= 50", name="ck_cart_items_quantity"),
    )


class OrderConfirmation(Base):
    """Single-use, 5-minute TTL, cart-hash-bound preview confirmation token (M3/M5)."""

    __tablename__ = "order_confirmations"

    id: Mapped[str] = mapped_column(String(40), primary_key=True)
    user_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("twiggy_users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    restaurant_id: Mapped[str] = mapped_column(
        String(16),
        ForeignKey("restaurants.id", ondelete="CASCADE"),
        nullable=False,
    )
    cart_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    subtotal: Mapped[int] = mapped_column(Integer, nullable=False)
    delivery_fee: Mapped[int] = mapped_column(Integer, nullable=False)
    taxes: Mapped[int] = mapped_column(Integer, nullable=False)
    total_amount: Mapped[int] = mapped_column(Integer, nullable=False)
    eta_minutes: Mapped[int] = mapped_column(Integer, nullable=False)
    delivery_address: Mapped[str] = mapped_column(String(500), nullable=False)
    requires_high_value_confirm: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)
    used_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)


class FoodOrder(Base):
    """Placed food order with 5-stage automated simulator lifecycle (M2)."""

    __tablename__ = "food_orders"

    id: Mapped[str] = mapped_column(String(24), primary_key=True)
    user_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("twiggy_users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    restaurant_id: Mapped[str] = mapped_column(
        String(16),
        ForeignKey("restaurants.id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )
    confirmation_id: Mapped[str] = mapped_column(
        String(40),
        ForeignKey("order_confirmations.id", ondelete="RESTRICT"),
        nullable=False,
        unique=True,
    )
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="PLACED", index=True)
    status_history: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, nullable=False, default=list)
    subtotal: Mapped[int] = mapped_column(Integer, nullable=False)
    delivery_fee: Mapped[int] = mapped_column(Integer, nullable=False)
    taxes: Mapped[int] = mapped_column(Integer, nullable=False)
    total_amount: Mapped[int] = mapped_column(Integer, nullable=False)
    eta_minutes: Mapped[int] = mapped_column(Integer, nullable=False)
    delivery_address: Mapped[str] = mapped_column(String(500), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utcnow,
        onupdate=utcnow,
    )
    cancelled_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)

    items: Mapped[list["FoodOrderItem"]] = relationship(
        back_populates="order",
        cascade="all, delete-orphan",
    )
    restaurant: Mapped["Restaurant"] = relationship()

    __table_args__ = (
        CheckConstraint(
            "status IN ('PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED')",
            name="ck_food_orders_status",
        ),
        Index("ix_food_orders_user_created", "user_id", "created_at"),
        Index("ix_food_orders_status_updated", "status", "updated_at"),
    )


class FoodOrderItem(Base):
    """Immutable dish snapshot for a placed order."""

    __tablename__ = "food_order_items"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    order_id: Mapped[str] = mapped_column(
        String(24),
        ForeignKey("food_orders.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    dish_id: Mapped[str] = mapped_column(
        String(16),
        ForeignKey("dishes.id", ondelete="RESTRICT"),
        nullable=False,
    )
    dish_name: Mapped[str] = mapped_column(String(200), nullable=False)
    unit_price: Mapped[int] = mapped_column(Integer, nullable=False)
    quantity: Mapped[int] = mapped_column(Integer, nullable=False)
    line_total: Mapped[int] = mapped_column(Integer, nullable=False)

    order: Mapped["FoodOrder"] = relationship(back_populates="items")


class Notification(Base):
    """Persisted real-time notification pushed to users or restaurant partners via WebSocket."""

    __tablename__ = "notifications"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    channel: Mapped[str] = mapped_column(String(128), nullable=False, index=True)
    order_id: Mapped[Optional[str]] = mapped_column(String(24), nullable=True, index=True)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    message: Mapped[str] = mapped_column(Text, nullable=False)
    event_type: Mapped[str] = mapped_column(String(64), nullable=False)
    payload: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict)
    is_read: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


# ---------------------------------------------------------------------------
# Side-by-Side Restaurant Partner AI Operations (v2.4 — Additive, Non-Destructive)
# ---------------------------------------------------------------------------


class DishReview(Base):
    """Customer dish review with deterministic sentiment & topic tagging for Partner Ops."""

    __tablename__ = "dish_reviews"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    restaurant_id: Mapped[str] = mapped_column(
        String(16),
        ForeignKey("restaurants.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    dish_id: Mapped[str] = mapped_column(
        String(16),
        ForeignKey("dishes.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    user_id: Mapped[Optional[str]] = mapped_column(
        String(36),
        ForeignKey("twiggy_users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    order_id: Mapped[Optional[str]] = mapped_column(
        String(24),
        ForeignKey("food_orders.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    author_name: Mapped[str] = mapped_column(String(120), nullable=False, default="Verified Diner")
    rating: Mapped[int] = mapped_column(Integer, nullable=False)
    comment: Mapped[str] = mapped_column(Text, nullable=False, default="")
    sentiment: Mapped[str] = mapped_column(String(16), nullable=False, default="neutral", index=True)
    sentiment_score: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    topics: Mapped[list[str]] = mapped_column(ARRAY(String(32)), nullable=False, default=list)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)

    __table_args__ = (
        CheckConstraint("rating >= 1 AND rating <= 5", name="ck_dish_reviews_rating"),
        CheckConstraint("sentiment IN ('positive', 'neutral', 'negative')", name="ck_dish_reviews_sentiment"),
        Index("ix_dish_reviews_rest_created", "restaurant_id", "created_at"),
    )


class Supplier(Base):
    """Ingredient supplier scoped strictly to a single restaurant partner."""

    __tablename__ = "suppliers"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    restaurant_id: Mapped[str] = mapped_column(
        String(16),
        ForeignKey("restaurants.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    name: Mapped[str] = mapped_column(String(160), nullable=False)
    contact_email: Mapped[str] = mapped_column(String(200), nullable=False)
    phone: Mapped[str] = mapped_column(String(32), nullable=False, default="")
    lead_time_days: Mapped[int] = mapped_column(Integer, nullable=False, default=2)
    categories: Mapped[list[str]] = mapped_column(ARRAY(String(48)), nullable=False, default=list)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class KitchenInventoryItem(Base):
    """Restaurant kitchen ingredient stock with reorder point for automated restock alerts."""

    __tablename__ = "kitchen_inventory_items"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    restaurant_id: Mapped[str] = mapped_column(
        String(16),
        ForeignKey("restaurants.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    ingredient_name: Mapped[str] = mapped_column(String(160), nullable=False)
    sku: Mapped[str] = mapped_column(String(48), nullable=False)
    unit: Mapped[str] = mapped_column(String(24), nullable=False, default="kg")
    current_stock: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    reorder_point: Mapped[float] = mapped_column(Float, nullable=False, default=5.0)
    unit_cost: Mapped[int] = mapped_column(Integer, nullable=False, default=100)
    supplier_id: Mapped[Optional[int]] = mapped_column(
        Integer,
        ForeignKey("suppliers.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utcnow,
        onupdate=utcnow,
    )

    __table_args__ = (
        UniqueConstraint("restaurant_id", "sku", name="uq_kitchen_inventory_rest_sku"),
        CheckConstraint("current_stock >= 0", name="ck_kitchen_inventory_stock_nonneg"),
        CheckConstraint("reorder_point >= 0", name="ck_kitchen_inventory_reorder_nonneg"),
        CheckConstraint("unit_cost > 0", name="ck_kitchen_inventory_cost_positive"),
    )


class PurchaseOrder(Base):
    """Supplier purchase order with mandatory Partner HITL approval workflow."""

    __tablename__ = "purchase_orders"

    id: Mapped[str] = mapped_column(String(24), primary_key=True)
    restaurant_id: Mapped[str] = mapped_column(
        String(16),
        ForeignKey("restaurants.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    supplier_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("suppliers.id", ondelete="RESTRICT"),
        nullable=False,
    )
    inventory_item_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("kitchen_inventory_items.id", ondelete="RESTRICT"),
        nullable=False,
    )
    quantity: Mapped[float] = mapped_column(Float, nullable=False)
    unit_cost: Mapped[int] = mapped_column(Integer, nullable=False)
    total_cost: Mapped[int] = mapped_column(Integer, nullable=False)
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="PENDING_APPROVAL", index=True)
    created_by: Mapped[str] = mapped_column(String(24), nullable=False, default="partner")
    notes: Mapped[str] = mapped_column(Text, nullable=False, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utcnow,
        onupdate=utcnow,
    )

    __table_args__ = (
        CheckConstraint(
            "status IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'RECEIVED')",
            name="ck_purchase_orders_status",
        ),
        CheckConstraint("quantity > 0", name="ck_purchase_orders_qty_pos"),
        Index("ix_purchase_orders_rest_status", "restaurant_id", "status"),
    )


# ---------------------------------------------------------------------------
# Bonus Feature 3: Shareable Group Orders (v2.5 — Additive, Non-Destructive)
# ---------------------------------------------------------------------------


class GroupOrder(Base):
    """Shareable group ordering session hosted by an authenticated user (/group/:code)."""

    __tablename__ = "group_orders"

    code: Mapped[str] = mapped_column(String(16), primary_key=True)
    host_user_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("twiggy_users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    title: Mapped[str] = mapped_column(String(160), nullable=False, default="Group Feast")
    city: Mapped[str] = mapped_column(String(64), nullable=False, default="Bengaluru")
    restaurant_id: Mapped[Optional[str]] = mapped_column(
        String(16),
        ForeignKey("restaurants.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="OPEN", index=True)
    confirmation_id: Mapped[Optional[str]] = mapped_column(
        String(40),
        ForeignKey("order_confirmations.id", ondelete="SET NULL"),
        nullable=True,
    )
    placed_order_id: Mapped[Optional[str]] = mapped_column(
        String(24),
        ForeignKey("food_orders.id", ondelete="SET NULL"),
        nullable=True,
    )
    allow_member_checkout: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    order_request_by_user_id: Mapped[Optional[str]] = mapped_column(String(36), nullable=True)
    order_request_by_name: Mapped[Optional[str]] = mapped_column(String(160), nullable=True)
    order_request_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utcnow,
        onupdate=utcnow,
    )

    items: Mapped[list["GroupOrderItem"]] = relationship(
        back_populates="group",
        cascade="all, delete-orphan",
        order_by="GroupOrderItem.id.asc()",
    )

    __table_args__ = (
        CheckConstraint(
            "status IN ('OPEN', 'PREVIEWED', 'PLACED', 'CANCELLED')",
            name="ck_group_orders_status",
        ),
        Index("ix_group_orders_host_status", "host_user_id", "status"),
    )


class GroupOrderItem(Base):
    """Item added by an authenticated participant to a shared GroupOrder."""

    __tablename__ = "group_order_items"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    group_code: Mapped[str] = mapped_column(
        String(16),
        ForeignKey("group_orders.code", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    member_user_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("twiggy_users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    member_name: Mapped[str] = mapped_column(String(160), nullable=False)
    member_diet: Mapped[str] = mapped_column(String(24), nullable=False, default="nonveg")
    member_allergens: Mapped[list[str]] = mapped_column(
        ARRAY(String(32)),
        nullable=False,
        default=list,
    )
    dish_id: Mapped[str] = mapped_column(
        String(16),
        ForeignKey("dishes.id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )
    quantity: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)

    group: Mapped["GroupOrder"] = relationship(back_populates="items")
    dish: Mapped["Dish"] = relationship()

    __table_args__ = (
        CheckConstraint("quantity >= 1 AND quantity <= 20", name="ck_group_order_items_qty"),
    )


class TwiggyMedia(Base):
    """Optimally compressed WebP image blobs stored directly in PostgreSQL (served via /api/media/{id})."""

    __tablename__ = "twiggy_media"

    id: Mapped[str] = mapped_column(String(80), primary_key=True)
    kind: Mapped[str] = mapped_column(String(16), nullable=False, index=True)  # restaurant | dish
    label: Mapped[str] = mapped_column(String(200), nullable=False, default="")
    content_type: Mapped[str] = mapped_column(String(32), nullable=False, default="image/webp")
    data: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    width: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    height: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    size_bytes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    source_url: Mapped[str] = mapped_column(Text, nullable=False, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class PartnerPendingAction(Base):
    """Single-use, TTL-bound HITL approval record for destructive partner AI actions (e.g. DELETE_DISH)."""

    __tablename__ = "partner_pending_actions"

    id: Mapped[str] = mapped_column(String(40), primary_key=True)
    restaurant_id: Mapped[str] = mapped_column(
        String(16),
        ForeignKey("restaurants.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    user_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("twiggy_users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    action_type: Mapped[str] = mapped_column(String(32), nullable=False)  # DELETE_DISH
    target_id: Mapped[str] = mapped_column(String(32), nullable=False)
    summary: Mapped[str] = mapped_column(String(300), nullable=False, default="")
    payload: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict)
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="PENDING_APPROVAL", index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    resolved_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)

    __table_args__ = (
        CheckConstraint(
            "status IN ('PENDING_APPROVAL', 'CONFIRMED', 'CANCELLED', 'EXPIRED')",
            name="ck_partner_pending_actions_status",
        ),
    )
