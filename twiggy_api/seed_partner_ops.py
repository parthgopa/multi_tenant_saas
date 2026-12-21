"""Idempotent demo seeder for side-by-side Restaurant Partner AI Operations (v2.4)."""

from __future__ import annotations

import asyncio
import uuid

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from database import AsyncSessionLocal, init_db
from geo import default_address_for_city, default_coords_for_city
from models import (
    Dish,
    DishReview,
    KitchenInventoryItem,
    PurchaseOrder,
    Restaurant,
    Supplier,
    TwiggyUser,
)
from security import hash_password
from sentiment import analyze_dish_review

# 6 flagship demo partner restaurants — 1 per Twiggy city (R001..R006)
FLAGSHIP_PARTNER_RESTAURANTS = ("R001", "R002", "R003", "R004", "R005", "R006")

_DEMO_REVIEWS = [
    (5, "Aarav M.", "Super crispy and authentic masala flavor, arrived piping hot and well packed!"),
    (4, "Priya S.", "Great taste and generous portion size, good value for money."),
    (2, "Rohan K.", "Container leaked in transit and food arrived soggy and cold. Packaging needs improvement."),
    (5, "Meera N.", "Perfect spice balance and fresh ingredients, fast delivery too."),
    (2, "Kabir D.", "Delivery was late and portion felt small for the price."),
    (4, "Ananya R.", "Delicious dish with rich authentic masala, loved it!"),
]

_DEMO_SUPPLIERS = [
    ("FreshFarm Produce & Spices", "orders@freshfarm.in", "+91-98001-11223", 1, ["spices", "produce", "grains"]),
    ("Deccan Dairy & Pantry Co.", "supply@deccandairy.in", "+91-98002-44556", 2, ["dairy", "oil", "packaging"]),
]

_DEMO_INVENTORY = [
    ("Dosa / Rice Batter Mix", "ING-BATTER-01", "kg", 3.5, 10.0, 95, 0),    # LOW STOCK!
    ("Cold-Pressed Groundnut Oil", "ING-OIL-02", "L", 4.0, 8.0, 210, 1),    # LOW STOCK!
    ("Fresh Farm Paneer", "ING-PANEER-03", "kg", 2.0, 6.0, 380, 1),         # LOW STOCK!
    ("Guntur Red Chilli Spice Blend", "ING-SPICE-04", "kg", 14.0, 5.0, 420, 0),
    ("Tamper-Proof Kraft Containers", "ING-PACK-05", "packs", 18.0, 25.0, 160, 1),  # LOW STOCK!
]


async def seed_partner_ops_data(db: AsyncSession) -> dict[str, int]:
    """Idempotently seed demo partner accounts, reviews, suppliers, inventory, and sample POs."""
    partners_created = 0
    reviews_created = 0
    suppliers_created = 0
    inventory_created = 0
    pos_created = 0

    for rid in FLAGSHIP_PARTNER_RESTAURANTS:
        rest = (await db.execute(select(Restaurant).where(Restaurant.id == rid))).scalar_one_or_none()
        if rest is None:
            continue

        # 1. Partner account (partner_r001@twiggy.app / Partner@123)
        email = f"partner_{rid.lower()}@twiggy.app"
        partner = (await db.execute(select(TwiggyUser).where(TwiggyUser.email == email))).scalar_one_or_none()
        if partner is None:
            lat, lng = default_coords_for_city(rest.city)
            partner = TwiggyUser(
                id=str(uuid.uuid4()),
                email=email,
                password_hash=hash_password("Partner@123"),
                full_name=f"{rest.name} Owner",
                role="partner",
                partner_restaurant_id=rid,
                diet="nonveg",
                allergens=[],
                city=rest.city,
                address=default_address_for_city(rest.city),
                lat=lat,
                lng=lng,
            )
            db.add(partner)
            partners_created += 1

        # 2. Suppliers
        existing_sups = list(
            (await db.execute(select(Supplier).where(Supplier.restaurant_id == rid).order_by(Supplier.id))).scalars().all()
        )
        if not existing_sups:
            for s_name, s_email, s_phone, lead_days, cats in _DEMO_SUPPLIERS:
                sup = Supplier(
                    restaurant_id=rid,
                    name=s_name,
                    contact_email=s_email,
                    phone=s_phone,
                    lead_time_days=lead_days,
                    categories=cats,
                )
                db.add(sup)
                existing_sups.append(sup)
                suppliers_created += 1
            await db.flush()

        # 3. Kitchen inventory
        existing_inv_count = int(
            (
                await db.execute(
                    select(func.count()).select_from(KitchenInventoryItem).where(KitchenInventoryItem.restaurant_id == rid)
                )
            ).scalar_one()
        )
        first_low_item: KitchenInventoryItem | None = None
        if existing_inv_count == 0:
            for ing_name, sku, unit, stock, reorder_pt, cost, sup_idx in _DEMO_INVENTORY:
                item = KitchenInventoryItem(
                    restaurant_id=rid,
                    ingredient_name=ing_name,
                    sku=sku,
                    unit=unit,
                    current_stock=stock,
                    reorder_point=reorder_pt,
                    unit_cost=cost,
                    supplier_id=existing_sups[sup_idx % len(existing_sups)].id if existing_sups else None,
                )
                db.add(item)
                if first_low_item is None and stock < reorder_pt:
                    first_low_item = item
                inventory_created += 1
            await db.flush()

        # 4. Sample Pending PO for first low-stock item
        existing_po_count = int(
            (
                await db.execute(
                    select(func.count()).select_from(PurchaseOrder).where(PurchaseOrder.restaurant_id == rid)
                )
            ).scalar_one()
        )
        if existing_po_count == 0 and first_low_item is not None and first_low_item.supplier_id is not None:
            qty = 20.0
            po = PurchaseOrder(
                id=f"PO-{rid}-001",
                restaurant_id=rid,
                supplier_id=first_low_item.supplier_id,
                inventory_item_id=first_low_item.id,
                quantity=qty,
                unit_cost=first_low_item.unit_cost,
                total_cost=int(round(qty * first_low_item.unit_cost)),
                status="PENDING_APPROVAL",
                created_by="ai_copilot",
                notes="Auto-drafted restock PO for low-stock ingredient.",
            )
            db.add(po)
            pos_created += 1

        # 5. Dish reviews with computed sentiment & topics
        existing_rev_count = int(
            (
                await db.execute(
                    select(func.count()).select_from(DishReview).where(DishReview.restaurant_id == rid)
                )
            ).scalar_one()
        )
        if existing_rev_count == 0:
            dishes = list(
                (await db.execute(select(Dish).where(Dish.restaurant_id == rid).order_by(Dish.id).limit(6))).scalars().all()
            )
            for idx, (rating, author, comment) in enumerate(_DEMO_REVIEWS):
                if idx >= len(dishes):
                    break
                analysis = analyze_dish_review(rating=rating, comment=comment)
                db.add(
                    DishReview(
                        restaurant_id=rid,
                        dish_id=dishes[idx].id,
                        author_name=author,
                        rating=rating,
                        comment=comment,
                        sentiment=analysis.sentiment,
                        sentiment_score=analysis.score,
                        topics=analysis.topics,
                    )
                )
                reviews_created += 1

    await db.commit()
    return {
        "partners_created": partners_created,
        "suppliers_created": suppliers_created,
        "inventory_created": inventory_created,
        "pos_created": pos_created,
        "reviews_created": reviews_created,
    }


async def ensure_partner_ops_seeded() -> dict[str, int]:
    async with AsyncSessionLocal() as db:
        return await seed_partner_ops_data(db)


async def _main() -> None:
    await init_db()
    counts = await ensure_partner_ops_seeded()
    print(f"Partner Ops seeded cleanly: {counts}")


if __name__ == "__main__":
    asyncio.run(_main())
