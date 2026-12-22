"""Seed 3 Mumbai Gujarati testing restaurants (R121–R123) with 20 distinct Gujarati dishes each (D3001–D3060).

Uses existing compressed WebP photographs stored inside PostgreSQL `twiggy_media`.
Safe and idempotent: safe to re-run without duplicating rows or overwriting unrelated data.
"""

from __future__ import annotations

import asyncio
import uuid
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert

from database import AsyncSessionLocal, init_db
from geo import default_address_for_city, default_coords_for_city
from models import Dish, KitchenInventoryItem, Restaurant, Supplier, TwiggyUser
from security import hash_password

RESTAURANTS: list[dict[str, Any]] = [
    {
        "id": "R121",
        "slug": "parth-testing-restaurant-1-mumbai",
        "name": "Parth Testing Restaurant 1",
        "city": "Mumbai",
        "cuisine": "Gujarati",
        "description": "Authentic Kathiyawadi & Surti Gujarati kitchen in Bandra West with Jain-friendly thalis, farsan, and homemade sweets.",
        "lat": 19.0600,
        "lng": 72.8362,
        "rating": 4.8,
        "open_hours": "09:00-23:00",
        "is_open": True,
        "price_band": 2,
        "image_url": "/api/media/rest_R015",
    },
    {
        "id": "R122",
        "slug": "parth-testing-restaurant-2-mumbai",
        "name": "Parth Testing Restaurant 2",
        "city": "Mumbai",
        "cuisine": "Gujarati",
        "description": "Modern Gujarati farsan & comfort-meal house in Andheri West featuring steamed dhoklas, handvo, and homestyle dal-bhat.",
        "lat": 19.1197,
        "lng": 72.8464,
        "rating": 4.7,
        "open_hours": "10:00-23:30",
        "is_open": True,
        "price_band": 2,
        "image_url": "/api/media/rest_R027",
    },
    {
        "id": "R123",
        "slug": "parth-testing-restaurant-3-mumbai",
        "name": "Parth Testing Restaurant 3",
        "city": "Mumbai",
        "cuisine": "Gujarati",
        "description": "Traditional Amdavadi thali & street-farsan parlor in Dadar serving festive undhiyu, khichdi-kadhi, and classic Gujarati mithai.",
        "lat": 19.0178,
        "lng": 72.8478,
        "rating": 4.6,
        "open_hours": "09:30-23:00",
        "is_open": True,
        "price_band": 2,
        "image_url": "/api/media/rest_R045",
    },
]

# Tuple format: (name, jain_friendly, spice_level, allergens, price, prep_minutes, rating, media_id)
MENUS: dict[str, list[tuple[str, bool, int, list[str], int, int, float, str]]] = {
    "R121": [
        ("Khaman Dhokla", True, 1, [], 140, 12, 4.8, "dish_idli_sambar"),
        ("Nylon Dhokla", True, 1, [], 150, 12, 4.7, "dish_idli_sambar"),
        ("Surti Sev Khamani", False, 3, ["peanut"], 180, 15, 4.8, "dish_bhel_puri"),
        ("Methi Thepla (4 pcs)", True, 2, ["gluten"], 160, 14, 4.7, "dish_aloo_paratha"),
        ("Gujarati Dal Dhokli", False, 2, ["gluten", "peanut"], 220, 20, 4.6, "dish_dal_makhani"),
        ("Jain Undhiyu", True, 2, [], 290, 25, 4.9, "dish_kadai_paneer"),
        ("Kathiyawadi Sev Tameta", False, 4, [], 210, 18, 4.6, "dish_paneer_butter_masala"),
        ("Ringan No Olo", False, 3, ["dairy"], 230, 20, 4.5, "dish_pav_bhaji"),
        ("Vaghareli Khichdi", True, 2, ["dairy"], 200, 18, 4.7, "dish_millet_khichdi"),
        ("Gujarati Sweet Kadhi", True, 1, ["dairy"], 160, 14, 4.6, "dish_dal_makhani"),
        ("Handvo (Baked Lentil Cake)", False, 2, ["peanut"], 190, 22, 4.8, "dish_rava_upma"),
        ("Khandvi Rolls", True, 1, ["dairy"], 170, 15, 4.8, "dish_medu_vada"),
        ("Fafda Jalebi Combo", True, 1, ["gluten"], 210, 12, 4.9, "dish_gulab_jamun"),
        ("Kutchi Dabeli", False, 3, ["gluten", "peanut"], 110, 10, 4.6, "dish_dabeli"),
        ("Bajra Rotlo with Gud-Ghee", True, 1, ["dairy"], 150, 15, 4.5, "dish_aloo_paratha"),
        ("Moong Dal Chilla", True, 2, [], 165, 14, 4.6, "dish_masala_dosa"),
        ("Gujarati Mini Thali", True, 2, ["gluten", "dairy"], 320, 22, 4.8, "dish_veg_thali"),
        ("Kesar Shrikhand", True, 0, ["dairy", "tree_nut"], 180, 8, 4.9, "dish_rasmalai"),
        ("Basundi Bowl", True, 0, ["dairy", "tree_nut"], 195, 10, 4.7, "dish_fruit_custard"),
        ("Masala Chaas (Buttermilk)", True, 1, ["dairy"], 75, 5, 4.8, "dish_fruit_custard"),
    ],
    "R122": [
        ("White Rava Idada", True, 2, [], 145, 12, 4.7, "dish_idli_sambar"),
        ("Patra (Alu Vadi)", True, 2, [], 175, 16, 4.8, "dish_medu_vada"),
        ("Jain Methi Gota", True, 3, [], 160, 14, 4.6, "dish_medu_vada"),
        ("Lilva Kachori", True, 3, ["gluten"], 185, 15, 4.7, "dish_chole_bhature"),
        ("Tuvar Lilva Khichdi", True, 2, [], 220, 20, 4.8, "dish_millet_khichdi"),
        ("Bharela Bhinda (Stuffed Okra)", False, 3, ["peanut"], 230, 18, 4.6, "dish_kadai_paneer"),
        ("Lasaniya Batata", False, 4, [], 210, 18, 4.7, "dish_chilli_paneer"),
        ("Dahi Tikhari", False, 3, ["dairy"], 190, 15, 4.6, "dish_paneer_butter_masala"),
        ("Bhatiya Masala Khichdi", True, 3, [], 215, 18, 4.7, "dish_lemon_rice"),
        ("Gujarati Pudla (Besan Crepe)", True, 2, [], 155, 12, 4.6, "dish_masala_dosa"),
        ("Khatta Dhokla", True, 2, [], 140, 12, 4.5, "dish_rava_upma"),
        ("Pankhi (Banana Leaf Pancake)", True, 1, [], 170, 14, 4.7, "dish_mysore_masala_dosa"),
        ("Muthiya (Steamed Dudhi)", True, 2, ["gluten"], 165, 15, 4.6, "dish_sprouts_chaat"),
        ("Chana Dal Tadka Gujarati", True, 2, [], 195, 16, 4.5, "dish_dal_makhani"),
        ("Vagharela Bhaat", True, 2, ["peanut"], 185, 15, 4.6, "dish_jeera_rice"),
        ("Jain Gujarati Deluxe Thali", True, 2, ["gluten"], 380, 24, 4.9, "dish_veg_thali"),
        ("Mohanthal Fudge", True, 0, ["dairy", "tree_nut"], 190, 8, 4.8, "dish_chocolate_brownie"),
        ("Sukhdi (Gud Papdi)", True, 0, ["gluten", "dairy"], 150, 8, 4.7, "dish_peanut_chikki"),
        ("Kansar Sweet Wheat", True, 0, ["gluten", "dairy"], 175, 12, 4.6, "dish_rava_upma"),
        ("Aamras Puri Combo", True, 0, ["gluten"], 260, 16, 4.9, "dish_chole_bhature"),
    ],
    "R123": [
        ("Amdavadi Special Thali", False, 2, ["gluten", "dairy", "peanut"], 390, 25, 4.8, "dish_veg_thali"),
        ("Jain Farali Sabudana Khichdi", True, 2, ["peanut"], 195, 15, 4.7, "dish_millet_khichdi"),
        ("Sabudana Vada (4 pcs)", True, 2, ["peanut"], 175, 14, 4.8, "dish_vada_pav"),
        ("Rajgira Puri with Aloo Subzi", False, 2, [], 220, 18, 4.6, "dish_chole_bhature"),
        ("Sev Usal (Vadodara Style)", False, 4, [], 180, 15, 4.7, "dish_pav_bhaji"),
        ("Khaman Chaat Bowl", True, 3, [], 165, 12, 4.7, "dish_bhel_puri"),
        ("Gathiya with Papaya Sambharo", True, 2, [], 145, 10, 4.8, "dish_sprouts_chaat"),
        ("Locho (Surti Cheese)", False, 3, ["dairy"], 190, 14, 4.7, "dish_rava_upma"),
        ("Bhakri with Pickle & Chhundo", True, 1, ["gluten"], 140, 12, 4.5, "dish_aloo_paratha"),
        ("Kaju Gathiya Curry", False, 3, ["tree_nut", "dairy"], 275, 20, 4.8, "dish_paneer_butter_masala"),
        ("Turiya Patra Nu Shaak", True, 2, [], 210, 18, 4.6, "dish_kadai_paneer"),
        ("Mag Nu Shaak (Moong Curry)", True, 2, [], 195, 16, 4.7, "dish_dal_makhani"),
        ("Val Ni Dal (Field Beans)", True, 2, [], 205, 18, 4.6, "dish_dal_makhani"),
        ("Rasawala Batata", False, 3, [], 185, 16, 4.6, "dish_paneer_butter_masala"),
        ("Jain Banana Chips Chaat", True, 2, [], 135, 8, 4.5, "dish_pani_puri"),
        ("Khichu (Steamed Rice Dough)", True, 2, [], 130, 10, 4.8, "dish_idli_sambar"),
        ("Ghooghra (Sweet Pastry)", True, 0, ["gluten", "dairy", "tree_nut"], 180, 12, 4.7, "dish_gulab_jamun"),
        ("Dudhpak (Kesar Rice Pudding)", True, 0, ["dairy", "tree_nut"], 195, 10, 4.8, "dish_rasmalai"),
        ("Magaj Ladoo (2 pcs)", True, 0, ["dairy", "tree_nut"], 160, 6, 4.7, "dish_peanut_chikki"),
        ("Puran Poli with Ghee", True, 0, ["gluten", "dairy"], 210, 15, 4.8, "dish_aloo_paratha"),
    ],
}


async def seed_parth_restaurants() -> None:
    await init_db()
    async with AsyncSessionLocal() as db:
        for r in RESTAURANTS:
            stmt = pg_insert(Restaurant).values(**r)
            stmt = stmt.on_conflict_do_update(
                index_elements=[Restaurant.id],
                set_={
                    "slug": stmt.excluded.slug,
                    "name": stmt.excluded.name,
                    "city": stmt.excluded.city,
                    "cuisine": stmt.excluded.cuisine,
                    "description": stmt.excluded.description,
                    "lat": stmt.excluded.lat,
                    "lng": stmt.excluded.lng,
                    "rating": stmt.excluded.rating,
                    "open_hours": stmt.excluded.open_hours,
                    "is_open": stmt.excluded.is_open,
                    "price_band": stmt.excluded.price_band,
                    "image_url": stmt.excluded.image_url,
                },
            )
            await db.execute(stmt)

        next_dish_num = 3001
        inserted_dishes = 0
        for rid, items in MENUS.items():
            assert len(items) == 20, f"{rid} must have 20 dishes"
            for name, jain, spice, allergens, price, prep, rating, media_id in items:
                dish_id = f"D{next_dish_num:04d}"
                next_dish_num += 1
                stmt = pg_insert(Dish).values(
                    id=dish_id,
                    restaurant_id=rid,
                    name=name,
                    veg_type="veg",
                    jain_friendly=jain,
                    spice_level=spice,
                    allergens=allergens,
                    price=price,
                    prep_minutes=prep,
                    rating=rating,
                    is_available=True,
                    image_url=f"/api/media/{media_id}",
                )
                stmt = stmt.on_conflict_do_update(
                    index_elements=[Dish.id],
                    set_={
                        "restaurant_id": stmt.excluded.restaurant_id,
                        "name": stmt.excluded.name,
                        "veg_type": stmt.excluded.veg_type,
                        "jain_friendly": stmt.excluded.jain_friendly,
                        "spice_level": stmt.excluded.spice_level,
                        "allergens": stmt.excluded.allergens,
                        "price": stmt.excluded.price,
                        "prep_minutes": stmt.excluded.prep_minutes,
                        "rating": stmt.excluded.rating,
                        "is_available": stmt.excluded.is_available,
                        "image_url": stmt.excluded.image_url,
                    },
                )
                await db.execute(stmt)
                inserted_dishes += 1

        # Seed/sync partner login accounts (parthrest1/2/3@gmail.com / password), suppliers & starter inventory for R121–R123
        partners_seeded = 0
        lat, lng = default_coords_for_city("Mumbai")
        partner_creds = {
            "R121": ("parthrest1@gmail.com", "password"),
            "R122": ("parthrest2@gmail.com", "password"),
            "R123": ("parthrest3@gmail.com", "password"),
        }
        for r in RESTAURANTS:
            rid = r["id"]
            p_email, p_password = partner_creds[rid]
            existing_user = (
                await db.execute(
                    select(TwiggyUser).where(
                        (TwiggyUser.email == p_email)
                        | (TwiggyUser.partner_restaurant_id == rid)
                    )
                )
            ).scalars().first()
            if existing_user is None:
                db.add(
                    TwiggyUser(
                        id=str(uuid.uuid4()),
                        email=p_email,
                        password_hash=hash_password(p_password),
                        full_name=f"{r['name']} Owner",
                        role="partner",
                        partner_restaurant_id=rid,
                        diet="veg",
                        allergens=[],
                        city="Mumbai",
                        address=f"{r['name']}, Mumbai",
                        lat=lat,
                        lng=lng,
                    )
                )
                partners_seeded += 1
            else:
                existing_user.email = p_email
                existing_user.password_hash = hash_password(p_password)

            existing_sups = list(
                (await db.execute(select(Supplier).where(Supplier.restaurant_id == rid))).scalars().all()
            )
            if not existing_sups:
                sup1 = Supplier(
                    restaurant_id=rid,
                    name="FreshFarm Produce & Spices",
                    contact_email="orders@freshfarm.in",
                    phone="+91-98001-11223",
                    lead_time_days=1,
                    categories=["spices", "produce", "grains"],
                )
                sup2 = Supplier(
                    restaurant_id=rid,
                    name="Deccan Dairy & Pantry Co.",
                    contact_email="supply@deccandairy.in",
                    phone="+91-98002-44556",
                    lead_time_days=2,
                    categories=["dairy", "oil", "packaging"],
                )
                db.add_all([sup1, sup2])
                await db.flush()
                existing_sups = [sup1, sup2]

            inv_count = int(
                (
                    await db.execute(
                        select(func.count())
                        .select_from(KitchenInventoryItem)
                        .where(KitchenInventoryItem.restaurant_id == rid)
                    )
                ).scalar_one()
            )
            if inv_count == 0:
                db.add_all([
                    KitchenInventoryItem(
                        restaurant_id=rid,
                        ingredient_name="Besan (Gram Flour)",
                        sku="ING-BESAN-01",
                        unit="kg",
                        current_stock=4.0,
                        reorder_point=10.0,
                        unit_cost=110,
                        supplier_id=existing_sups[0].id,
                    ),
                    KitchenInventoryItem(
                        restaurant_id=rid,
                        ingredient_name="Pure Cow Ghee",
                        sku="ING-GHEE-02",
                        unit="L",
                        current_stock=3.0,
                        reorder_point=6.0,
                        unit_cost=620,
                        supplier_id=existing_sups[1].id,
                    ),
                    KitchenInventoryItem(
                        restaurant_id=rid,
                        ingredient_name="Green Chilli & Ginger Paste",
                        sku="ING-SPICE-03",
                        unit="kg",
                        current_stock=7.0,
                        reorder_point=4.0,
                        unit_cost=180,
                        supplier_id=existing_sups[0].id,
                    ),
                    KitchenInventoryItem(
                        restaurant_id=rid,
                        ingredient_name="Tamper-Proof Kraft Containers",
                        sku="ING-PACK-04",
                        unit="packs",
                        current_stock=16.0,
                        reorder_point=25.0,
                        unit_cost=160,
                        supplier_id=existing_sups[1].id,
                    ),
                ])

        await db.commit()
        print(
            f"Seeded {len(RESTAURANTS)} restaurants (R121–R123), {inserted_dishes} Gujarati dishes "
            f"(D3001–D3060), and {partners_seeded} new partner logins."
        )


if __name__ == "__main__":
    asyncio.run(seed_parth_restaurants())
