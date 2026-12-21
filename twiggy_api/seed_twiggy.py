"""Idempotent bulk loader for official Twiggy Genie v1 dataset (120 restaurants, 3,000 dishes)."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from database import AsyncSessionLocal, init_db
from guardrails import normalize_allergens
from models import Dish, Restaurant

DATA_DIR = Path(__file__).resolve().parent.parent / "data" / "twiggy"


def _load_json(filename: str) -> list[dict[str, Any]]:
    path = DATA_DIR / filename
    if not path.exists():
        raise FileNotFoundError(f"Official Twiggy dataset file missing: {path}")
    return json.loads(path.read_text(encoding="utf-8"))


async def seed_twiggy_dataset(db: AsyncSession) -> dict[str, int]:
    """Idempotently upsert all 120 restaurants (R001..R120) and 3,000 dishes (D0001..D3000)."""
    restaurants_raw = _load_json("restaurants.json")
    dishes_raw = _load_json("dishes.json")

    rest_rows = [
        {
            "id": str(r["id"]).strip(),
            "name": str(r["name"]).strip(),
            "city": str(r["city"]).strip(),
            "cuisine": str(r["cuisine"]).strip(),
            "description": str(r.get("description") or ""),
            "lat": float(r["lat"]),
            "lng": float(r["lng"]),
            "rating": float(r["rating"]),
            "open_hours": str(r.get("open_hours") or "10:00-23:00"),
            "is_open": bool(r["is_open"]),
            "price_band": int(r["price_band"]),
        }
        for r in restaurants_raw
    ]

    rest_stmt = pg_insert(Restaurant).values(rest_rows)
    rest_stmt = rest_stmt.on_conflict_do_update(
        index_elements=[Restaurant.id],
        set_={
            "name": rest_stmt.excluded.name,
            "city": rest_stmt.excluded.city,
            "cuisine": rest_stmt.excluded.cuisine,
            "description": rest_stmt.excluded.description,
            "lat": rest_stmt.excluded.lat,
            "lng": rest_stmt.excluded.lng,
            "rating": rest_stmt.excluded.rating,
            "open_hours": rest_stmt.excluded.open_hours,
            "is_open": rest_stmt.excluded.is_open,
            "price_band": rest_stmt.excluded.price_band,
        },
    )
    await db.execute(rest_stmt)

    # Batch dishes in chunks of 500 to stay well within asyncpg 32,767 parameter limit
    chunk_size = 500
    for i in range(0, len(dishes_raw), chunk_size):
        batch = [
            {
                "id": str(d["id"]).strip(),
                "restaurant_id": str(d["restaurant_id"]).strip(),
                "name": str(d["name"]).strip(),
                "veg_type": str(d["veg_type"]).strip().lower(),
                "jain_friendly": bool(d["jain_friendly"]),
                "spice_level": int(d["spice_level"]),
                "allergens": normalize_allergens(d.get("allergens") or []),
                "price": int(d["price"]),
                "prep_minutes": int(d["prep_minutes"]),
                "rating": float(d["rating"]),
                "is_available": True,
            }
            for d in dishes_raw[i : i + chunk_size]
        ]
        dish_stmt = pg_insert(Dish).values(batch)
        dish_stmt = dish_stmt.on_conflict_do_update(
            index_elements=[Dish.id],
            set_={
                "restaurant_id": dish_stmt.excluded.restaurant_id,
                "name": dish_stmt.excluded.name,
                "veg_type": dish_stmt.excluded.veg_type,
                "jain_friendly": dish_stmt.excluded.jain_friendly,
                "spice_level": dish_stmt.excluded.spice_level,
                "allergens": dish_stmt.excluded.allergens,
                "price": dish_stmt.excluded.price,
                "prep_minutes": dish_stmt.excluded.prep_minutes,
                "rating": dish_stmt.excluded.rating,
            },
        )
        await db.execute(dish_stmt)

    await db.commit()

    rest_count = int((await db.execute(select(func.count()).select_from(Restaurant))).scalar_one())
    dish_count = int((await db.execute(select(func.count()).select_from(Dish))).scalar_one())
    return {"restaurants": rest_count, "dishes": dish_count}


async def ensure_dataset_seeded() -> dict[str, int]:
    """Seed only if tables are empty or incomplete (fast startup path)."""
    async with AsyncSessionLocal() as db:
        rest_count = int((await db.execute(select(func.count()).select_from(Restaurant))).scalar_one())
        dish_count = int((await db.execute(select(func.count()).select_from(Dish))).scalar_one())
        if rest_count == 120 and dish_count == 3000:
            return {"restaurants": rest_count, "dishes": dish_count}
        return await seed_twiggy_dataset(db)


async def _main() -> None:
    await init_db()
    async with AsyncSessionLocal() as db:
        counts = await seed_twiggy_dataset(db)
    print(f"Seeded Twiggy dataset cleanly: {counts}")


if __name__ == "__main__":
    asyncio.run(_main())
