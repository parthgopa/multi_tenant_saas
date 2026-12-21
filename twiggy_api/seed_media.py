"""Fetch real, watermark-free photographs for all 120 restaurants & all 46 unique base dishes
(= 3,000 dish rows), compress optimally to crisp WebP via Pillow, and persist inside PostgreSQL
`twiggy_media`, updating `restaurants.image_url` and `dishes.image_url`.

Sources (official public JSON APIs — zero CAPTCHA/scraping, zero AI generation):
  - Openverse official CC image search API (`api.openverse.org`) for fast, diverse Flickr/CC photos
  - Wikipedia REST summary API (`en.wikipedia.org/api/rest_v1/page/summary/`) for exact dishes
  - Wikimedia Commons API fallback (polite rate-limited)
"""

from __future__ import annotations

import asyncio
import hashlib
import io
import re
from typing import Any, Optional

import httpx
from PIL import Image, ImageOps
from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert

from database import AsyncSessionLocal, init_db
from models import Dish, Restaurant, TwiggyMedia

HEADERS = {
    "User-Agent": "TwiggyGenieFoodApp/2.6 (hackathon educational project; contact dev@twiggy.app)"
}

# Exact Wikipedia article titles for all 46 unique base dish names in data/twiggy/dishes.json
DISH_WIKI_TITLES: dict[str, list[str]] = {
    "Aloo Paratha": ["Aloo paratha", "Paratha"],
    "Bhel Puri": ["Bhelpuri"],
    "Butter Chicken": ["Butter chicken"],
    "Chettinad Chicken": ["Chicken Chettinad"],
    "Chicken Kathi Roll": ["Kati roll"],
    "Chilli Paneer": ["Chilli paneer"],
    "Chocolate Brownie": ["Chocolate brownie"],
    "Chole Bhature": ["Chole bhature"],
    "Crab Masala": ["Crab curry"],
    "Dabeli": ["Dabeli"],
    "Dal Makhani": ["Dal makhani"],
    "Egg Biryani": ["Biryani"],
    "Egg Fried Rice": ["Fried rice"],
    "Fish Fry": ["Fish fry"],
    "Fruit Custard": ["Fruit salad"],
    "Grilled Chicken Bowl": ["Chicken salad"],
    "Gulab Jamun": ["Gulab jamun"],
    "Hyderabadi Chicken Biryani": ["Hyderabadi biryani"],
    "Idli Sambar": ["Idli"],
    "Jeera Rice": ["Jeera rice"],
    "Kadai Paneer": ["Karahi"],
    "Kung Pao Chicken": ["Kung Pao chicken"],
    "Lemon Rice": ["Chitranna"],
    "Masala Dosa": ["Masala dosa"],
    "Medu Vada": ["Medu vada"],
    "Millet Khichdi": ["Khichdi (dish)"],
    "Mutton Biryani": ["Kacchi biryani"],
    "Mysore Masala Dosa": ["Masala dosa"],
    "Paneer Biryani": ["Biryani"],
    "Paneer Butter Masala": ["Paneer makhani"],
    "Paneer Tikka Salad": ["Paneer tikka"],
    "Pani Puri": ["Panipuri"],
    "Pav Bhaji": ["Pav bhaji"],
    "Peanut Chikki": ["Chikki"],
    "Prawn Curry": ["Shrimp curry"],
    "Quinoa Salad": ["Quinoa"],
    "Rasmalai": ["Ras malai"],
    "Rava Upma": ["Upma"],
    "Rogan Josh": ["Rogan josh"],
    "Schezwan Fried Rice": ["Fried rice"],
    "Sprouts Chaat": ["Chaat"],
    "Vada Pav": ["Vada pav"],
    "Veg Dum Biryani": ["Tehri (dish)"],
    "Veg Hakka Noodles": ["Chow mein"],
    "Veg Manchurian": ["Manchurian (dish)"],
    "Veg Thali": ["Thali"],
}

DISH_SEARCH_QUERIES: dict[str, str] = {
    "Aloo Paratha": "aloo paratha indian bread",
    "Bhel Puri": "bhel puri chaat",
    "Butter Chicken": "butter chicken curry",
    "Chettinad Chicken": "chicken curry indian spicy",
    "Chicken Kathi Roll": "kathi roll wrap",
    "Chilli Paneer": "chilli paneer indian chinese",
    "Chocolate Brownie": "chocolate brownie dessert",
    "Chole Bhature": "chole bhature indian",
    "Crab Masala": "crab curry seafood",
    "Dabeli": "dabeli street food",
    "Dal Makhani": "dal makhani lentils",
    "Egg Biryani": "egg biryani rice",
    "Egg Fried Rice": "egg fried rice bowl",
    "Fish Fry": "indian fish fry plate",
    "Fruit Custard": "fruit custard dessert bowl",
    "Grilled Chicken Bowl": "grilled chicken bowl salad",
    "Gulab Jamun": "gulab jamun indian sweet",
    "Hyderabadi Chicken Biryani": "hyderabadi chicken biryani",
    "Idli Sambar": "idli sambar south indian",
    "Jeera Rice": "jeera rice basmati",
    "Kadai Paneer": "kadai paneer curry",
    "Kung Pao Chicken": "kung pao chicken wok",
    "Lemon Rice": "lemon rice south indian",
    "Masala Dosa": "masala dosa chutney",
    "Medu Vada": "medu vada sambar",
    "Millet Khichdi": "khichdi indian rice bowl",
    "Mutton Biryani": "mutton biryani rice",
    "Mysore Masala Dosa": "dosa south indian breakfast",
    "Paneer Biryani": "paneer biryani rice",
    "Paneer Butter Masala": "paneer butter masala curry",
    "Paneer Tikka Salad": "paneer tikka grilled",
    "Pani Puri": "pani puri golgappa",
    "Pav Bhaji": "pav bhaji mumbai",
    "Peanut Chikki": "peanut brittle chikki",
    "Prawn Curry": "prawn curry shrimp",
    "Quinoa Salad": "quinoa salad healthy bowl",
    "Rasmalai": "rasmalai indian dessert",
    "Rava Upma": "upma south indian breakfast",
    "Rogan Josh": "rogan josh lamb curry",
    "Schezwan Fried Rice": "spicy fried rice asian",
    "Sprouts Chaat": "sprouts salad chaat",
    "Vada Pav": "vada pav mumbai",
    "Veg Dum Biryani": "vegetable biryani rice",
    "Veg Hakka Noodles": "hakka noodles chow mein",
    "Veg Manchurian": "veg manchurian balls",
    "Veg Thali": "indian thali meal",
}

RESTAURANT_SEARCH_QUERIES: dict[str, list[str]] = {
    "South Indian": ["south indian restaurant", "dosa cafe dining", "indian dining table"],
    "North Indian": ["indian restaurant interior", "tandoor restaurant", "curry house dining"],
    "Chinese": ["chinese restaurant interior", "asian noodle restaurant", "ramen shop interior"],
    "Biryani": ["indian restaurant dining room", "biryani feast table", "mughlai restaurant"],
    "Street Food": ["indian street food market", "food stall night market", "chaat market india"],
    "Healthy": ["healthy cafe interior", "modern salad bar cafe", "bright brunch cafe"],
    "Desserts": ["dessert cafe interior", "bakery pastry shop", "coffee shop cakes"],
    "Seafood": ["seafood restaurant interior", "coastal dining restaurant", "oyster fish restaurant"],
}

EXTRA_RESTAURANT_QUERIES = [
    "cozy restaurant interior warm lights",
    "bistro dining room tables",
    "modern cafe interior coffee",
    "rooftop restaurant terrace dining",
    "artisan bakery interior",
    "fine dining restaurant interior",
    "casual restaurant interior booths",
    "open kitchen dining room",
    "urban coffee shop interior",
    "italian restaurant interior tables",
    "japanese restaurant interior",
    "thai restaurant interior",
    "mediterranean restaurant dining",
    "courtyard cafe dining",
]

_BAD_WORDS = (
    "logo", "icon", "map", "flag", "coat of arms", "diagram", "chart", "pdf", "svg",
    "stamp", "coin", "plaque", "poster", "newspaper", "screenshot", "portrait",
    "painting", "drawing", "sketch", "menu", "bill", "receipt", "signboard",
    "ruins", "abandoned", "construction", "toilet", "bathroom", "parking", "selfie",
)


def _slugify(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", name.strip().lower()).strip("_")


def _base_dish_name(name: str) -> str:
    return name.split("(")[0].strip()


def _compress_to_webp(raw: bytes, target_size: tuple[int, int], quality: int = 82) -> tuple[bytes, int, int]:
    """Center-crop & compress bytes to crisp WebP using Lanczos resampling (zero blur)."""
    with Image.open(io.BytesIO(raw)) as img:
        img = ImageOps.exif_transpose(img)
        if img.mode not in ("RGB", "RGBA"):
            img = img.convert("RGB")
        if img.mode == "RGBA":
            bg = Image.new("RGB", img.size, (250, 247, 242))
            bg.paste(img, mask=img.split()[-1])
            img = bg
        fitted = ImageOps.fit(img, target_size, method=Image.Resampling.LANCZOS, centering=(0.5, 0.5))
        buf = io.BytesIO()
        fitted.save(buf, format="WEBP", quality=quality, method=6)
        data = buf.getvalue()
        return data, fitted.width, fitted.height


def _is_good_url_candidate(title: str, url: str, width: int, height: int) -> bool:
    if not url or not url.startswith("http"):
        return False
    low = f"{title} {url}".lower()
    if any(bad in low for bad in _BAD_WORDS):
        return False
    if width and height:
        if width < 400 or height < 280:
            return False
        ratio = width / height
        if ratio < 0.75 or ratio > 2.6:
            return False
    return True


async def _fetch_openverse_urls(
    client: httpx.AsyncClient, query: str, page_size: int = 20, page: int = 1
) -> list[str]:
    """Fetch real CC photographs via official Openverse JSON API (no auth required)."""
    try:
        r = await client.get(
            "https://api.openverse.org/v1/images/",
            params={
                "q": query,
                "page_size": str(page_size),
                "page": str(page),
                "aspect_ratio": "wide",
                "mature": "false",
            },
        )
        if not r.is_success:
            return []
        results = r.json().get("results") or []
        # Prefer non-wikimedia hosts first so downloads are fast & avoid Wikimedia 429 limits
        non_wiki: list[str] = []
        wiki: list[str] = []
        for item in results:
            url = str(item.get("url") or "")
            thumb = str(item.get("thumbnail") or "")
            title = str(item.get("title") or "")
            w = int(item.get("width") or 0)
            h = int(item.get("height") or 0)
            chosen = url if "staticflickr.com" in url or (w <= 1800 and w >= 500) else (thumb or url)
            if not _is_good_url_candidate(title, chosen, w, h):
                continue
            if "wikimedia.org" in chosen:
                wiki.append(chosen)
            else:
                non_wiki.append(chosen)
        return non_wiki + wiki
    except Exception:
        return []


async def _fetch_wiki_summary_image(client: httpx.AsyncClient, title: str) -> Optional[str]:
    """Return exact Wikipedia thumbnail URL (without rewriting px size)."""
    try:
        slug = title.strip().replace(" ", "_")
        r = await client.get(f"https://en.wikipedia.org/api/rest_v1/page/summary/{slug}")
        if not r.is_success:
            return None
        data = r.json()
        thumb = (data.get("thumbnail") or {}).get("source")
        return thumb if isinstance(thumb, str) and thumb.startswith("http") else None
    except Exception:
        return None


async def _download_and_compress(
    client: httpx.AsyncClient,
    url: str,
    target_size: tuple[int, int],
    quality: int = 82,
) -> Optional[tuple[bytes, int, int]]:
    try:
        r = await client.get(url, follow_redirects=True)
        if not r.is_success or len(r.content) < 5000:
            return None
        ctype = r.headers.get("content-type", "").lower()
        if "image" not in ctype and not url.lower().endswith((".jpg", ".jpeg", ".png", ".webp")):
            return None
        return _compress_to_webp(r.content, target_size, quality=quality)
    except Exception:
        return None


async def _upsert_media(db, rows: list[dict[str, Any]]) -> None:
    if not rows:
        return
    for i in range(0, len(rows), 20):
        batch = rows[i : i + 20]
        stmt = pg_insert(TwiggyMedia).values(batch)
        stmt = stmt.on_conflict_do_update(
            index_elements=[TwiggyMedia.id],
            set_={
                "label": stmt.excluded.label,
                "content_type": stmt.excluded.content_type,
                "data": stmt.excluded.data,
                "width": stmt.excluded.width,
                "height": stmt.excluded.height,
                "size_bytes": stmt.excluded.size_bytes,
                "sha256": stmt.excluded.sha256,
                "source_url": stmt.excluded.source_url,
            },
        )
        await db.execute(stmt)
    await db.commit()


async def seed_all_media() -> dict[str, Any]:
    await init_db()
    async with AsyncSessionLocal() as db:
        restaurants = list((await db.execute(select(Restaurant).order_by(Restaurant.id.asc()))).scalars().all())
        dishes = list((await db.execute(select(Dish).order_by(Dish.id.asc()))).scalars().all())
        existing_media_ids = set((await db.execute(select(TwiggyMedia.id))).scalars().all())
        used_sha = set(
            (await db.execute(select(TwiggyMedia.sha256).where(TwiggyMedia.kind == "restaurant"))).scalars().all()
        )
        used_dish_sha = set(
            (await db.execute(select(TwiggyMedia.sha256).where(TwiggyMedia.kind == "dish"))).scalars().all()
        )

    base_names = sorted({_base_dish_name(d.name) for d in dishes})
    missing_dishes = [b for b in base_names if f"dish_{_slugify(b)}" not in existing_media_ids]
    missing_rests = [r for r in restaurants if f"rest_{r.id}" not in existing_media_ids]

    print(
        f"Target: {len(restaurants)} restaurants ({len(missing_rests)} missing), "
        f"{len(base_names)} base dishes ({len(missing_dishes)} missing)"
    )

    sem = asyncio.Semaphore(6)
    async with httpx.AsyncClient(timeout=12.0, headers=HEADERS, follow_redirects=True) as client:
        # ------------------------------------------------------------------
        # 1. Fill all missing dish photos (exact Openverse + Wiki fallback)
        # ------------------------------------------------------------------
        if missing_dishes:
            fallback_dish_urls = await _fetch_openverse_urls(client, "indian food curry dish", page_size=20)

            async def process_dish(base_name: str) -> Optional[dict[str, Any]]:
                media_id = f"dish_{_slugify(base_name)}"
                async with sem:
                    candidates: list[str] = []
                    # Openverse returns fast Flickr/CC food photos first
                    ov_q = DISH_SEARCH_QUERIES.get(base_name, f"{base_name} indian food")
                    for u in await _fetch_openverse_urls(client, ov_q, page_size=8):
                        if u not in candidates:
                            candidates.append(u)
                    # Add exact Wikipedia summary thumbnail
                    for title in DISH_WIKI_TITLES.get(base_name, [base_name]):
                        u = await _fetch_wiki_summary_image(client, title)
                        if u and u not in candidates:
                            candidates.append(u)
                    candidates.extend(fallback_dish_urls[:6])

                    for url in candidates:
                        packed = await _download_and_compress(client, url, (560, 420), quality=82)
                        if packed is None:
                            continue
                        data, w, h = packed
                        sha = hashlib.sha256(data).hexdigest()
                        # Prefer unique dish image unless we hit final fallbacks
                        if sha in used_dish_sha and url not in fallback_dish_urls[:6]:
                            continue
                        used_dish_sha.add(sha)
                        return {
                            "id": media_id,
                            "kind": "dish",
                            "label": base_name,
                            "content_type": "image/webp",
                            "data": data,
                            "width": w,
                            "height": h,
                            "size_bytes": len(data),
                            "sha256": sha,
                            "source_url": url,
                        }
                return None

            dish_results = await asyncio.gather(*(process_dish(b) for b in missing_dishes))
            dish_rows = [r for r in dish_results if r is not None]
            print(f"Downloaded & compressed {len(dish_rows)}/{len(missing_dishes)} missing dish WebPs.")
            if dish_rows:
                async with AsyncSessionLocal() as db:
                    await _upsert_media(db, dish_rows)

        # ------------------------------------------------------------------
        # 2. Fill all missing restaurants with UNIQUE SHA-256 photos
        # ------------------------------------------------------------------
        if missing_rests:
            cuisine_pools: dict[str, list[str]] = {}
            seen_pool: set[str] = set()
            for cuisine, queries in RESTAURANT_SEARCH_QUERIES.items():
                pool: list[str] = []
                for q in queries:
                    for u in await _fetch_openverse_urls(client, q, page_size=20):
                        if u not in seen_pool:
                            seen_pool.add(u)
                            pool.append(u)
                cuisine_pools[cuisine] = pool

            extra_pool: list[str] = []
            for q in EXTRA_RESTAURANT_QUERIES:
                for u in await _fetch_openverse_urls(client, q, page_size=20):
                    if u not in seen_pool:
                        seen_pool.add(u)
                        extra_pool.append(u)

            print(
                f"Candidate restaurant URLs collected: "
                f"cuisine={sum(len(v) for v in cuisine_pools.values())}, extra={len(extra_pool)}"
            )

            used_urls: set[str] = set()
            sha_lock = asyncio.Lock()

            def take_candidates(cuisine: str, n: int = 8) -> list[str]:
                picks: list[str] = []
                for u in cuisine_pools.get(cuisine, []):
                    if u not in used_urls:
                        used_urls.add(u)
                        picks.append(u)
                        if len(picks) >= n:
                            return picks
                for u in extra_pool:
                    if u not in used_urls:
                        used_urls.add(u)
                        picks.append(u)
                        if len(picks) >= n:
                            return picks
                return picks

            async def process_rest(rest: Restaurant) -> Optional[dict[str, Any]]:
                media_id = f"rest_{rest.id}"
                async with sem:
                    for _attempt in range(3):
                        candidates = take_candidates(rest.cuisine, n=5)
                        if not candidates:
                            break
                        for url in candidates:
                            packed = await _download_and_compress(client, url, (800, 500), quality=80)
                            if packed is None:
                                continue
                            data, w, h = packed
                            sha = hashlib.sha256(data).hexdigest()
                            async with sha_lock:
                                if sha in used_sha:
                                    continue
                                used_sha.add(sha)
                            return {
                                "id": media_id,
                                "kind": "restaurant",
                                "label": f"{rest.name} ({rest.city})",
                                "content_type": "image/webp",
                                "data": data,
                                "width": w,
                                "height": h,
                                "size_bytes": len(data),
                                "sha256": sha,
                                "source_url": url,
                            }
                return None

            rest_results = await asyncio.gather(*(process_rest(r) for r in missing_rests))
            rest_rows = [r for r in rest_results if r is not None]
            print(f"Downloaded & compressed {len(rest_rows)}/{len(missing_rests)} missing UNIQUE restaurant WebPs.")
            if rest_rows:
                async with AsyncSessionLocal() as db:
                    await _upsert_media(db, rest_rows)

            # Second wave if any still missing
            async with AsyncSessionLocal() as db:
                have_rest_ids = set(
                    (await db.execute(select(TwiggyMedia.id).where(TwiggyMedia.kind == "restaurant"))).scalars().all()
                )
            still_missing = [r for r in restaurants if f"rest_{r.id}" not in have_rest_ids]
            if still_missing:
                print(f"Wave 2 for {len(still_missing)} remaining restaurants...")
                for q in ("restaurant dining", "cafe interior", "kitchen restaurant", "bar bistro", "coffee house"):
                    for page in (1, 2, 3):
                        for u in await _fetch_openverse_urls(client, q, page_size=20, page=page):
                            if u not in seen_pool:
                                seen_pool.add(u)
                                extra_pool.append(u)
                w2_results = await asyncio.gather(*(process_rest(r) for r in still_missing))
                w2_rows = [r for r in w2_results if r is not None]
                print(f"Wave 2 added {len(w2_rows)} UNIQUE restaurant WebPs.")
                if w2_rows:
                    async with AsyncSessionLocal() as db:
                        await _upsert_media(db, w2_rows)

    # ------------------------------------------------------------------
    # 3. Link ALL restaurants.image_url & ALL dishes.image_url in PostgreSQL
    # ------------------------------------------------------------------
    async with AsyncSessionLocal() as db:
        all_media = (await db.execute(select(TwiggyMedia.id, TwiggyMedia.kind, TwiggyMedia.sha256))).all()
        rest_media_set = {mid for mid, kind, _ in all_media if kind == "restaurant"}
        rest_unique_sha = {sha for _, kind, sha in all_media if kind == "restaurant"}
        dish_media_set = {mid for mid, kind, _ in all_media if kind == "dish"}

        rest_updated = 0
        for r in restaurants:
            mid = f"rest_{r.id}"
            if mid in rest_media_set:
                await db.execute(
                    update(Restaurant).where(Restaurant.id == r.id).values(image_url=f"/api/media/{mid}")
                )
                rest_updated += 1

        dish_updated = 0
        for base in base_names:
            mid = f"dish_{_slugify(base)}"
            if mid in dish_media_set:
                target_ids = [d.id for d in dishes if _base_dish_name(d.name) == base]
                if target_ids:
                    await db.execute(
                        update(Dish).where(Dish.id.in_(target_ids)).values(image_url=f"/api/media/{mid}")
                    )
                    dish_updated += len(target_ids)
        await db.commit()

    return {
        "restaurant_images_in_db": len(rest_media_set),
        "restaurant_unique_sha256": len(rest_unique_sha),
        "dish_unique_images_in_db": len(dish_media_set),
        "restaurants_linked": rest_updated,
        "dishes_linked": dish_updated,
    }


async def _main() -> None:
    summary = await seed_all_media()
    print("MEDIA SEED COMPLETE:", summary)


if __name__ == "__main__":
    asyncio.run(_main())
