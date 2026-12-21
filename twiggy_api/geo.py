"""Geospatial Haversine distance, city defaults, ETA estimation, and deterministic order pricing."""

from __future__ import annotations

import math
import os
import time
from typing import Optional

import httpx

EARTH_RADIUS_KM = 6371.0
MINUTES_PER_KM = 3.5
MIN_TRAVEL_MINUTES = 5

CITY_CENTERS: dict[str, tuple[float, float]] = {
    "Bengaluru": (12.9716, 77.5946),
    "Mumbai": (19.0760, 72.8777),
    "Delhi": (28.6139, 77.2090),
    "Hyderabad": (17.3850, 78.4867),
    "Chennai": (13.0827, 80.2707),
    "Pune": (18.5204, 73.8567),
}

CITY_DEFAULT_ADDRESSES: dict[str, str] = {
    "Bengaluru": "100 Feet Road, Indiranagar, Bengaluru 560038",
    "Mumbai": "Linking Road, Bandra West, Mumbai 400050",
    "Delhi": "Connaught Place, Inner Circle, New Delhi 110001",
    "Hyderabad": "Road No. 12, Banjara Hills, Hyderabad 500034",
    "Chennai": "Khader Nawaz Khan Road, Nungambakkam, Chennai 600006",
    "Pune": "Lane 7, Koregaon Park, Pune 411001",
}

_CITY_ALIASES: dict[str, str] = {
    "bengaluru": "Bengaluru",
    "bangalore": "Bengaluru",
    "blr": "Bengaluru",
    "mumbai": "Mumbai",
    "bombay": "Mumbai",
    "bom": "Mumbai",
    "delhi": "Delhi",
    "new delhi": "Delhi",
    "ncr": "Delhi",
    "del": "Delhi",
    "hyderabad": "Hyderabad",
    "hyd": "Hyderabad",
    "chennai": "Chennai",
    "madras": "Chennai",
    "maa": "Chennai",
    "pune": "Pune",
    "poona": "Pune",
    "pnq": "Pune",
}


def normalize_city(city: Optional[str], default: str = "Bengaluru") -> str:
    """Canonicalize Indian city names and common aliases."""
    if not city or not city.strip():
        return default
    cleaned = " ".join(city.strip().split())
    lowered = cleaned.lower()
    if lowered in _CITY_ALIASES:
        return _CITY_ALIASES[lowered]
    # Preserve unknown city capitalized rather than crashing on future cities
    return cleaned.title()


def default_coords_for_city(city: str) -> tuple[float, float]:
    """Return realistic city-center (lat, lng) coordinates for a city."""
    canonical = normalize_city(city)
    return CITY_CENTERS.get(canonical, CITY_CENTERS["Bengaluru"])


def default_address_for_city(city: str) -> str:
    """Return a clean default delivery address for a city."""
    canonical = normalize_city(city)
    return CITY_DEFAULT_ADDRESSES.get(canonical, f"City Center, {canonical}")


def haversine_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Exact great-circle Haversine distance in kilometers — O(1)."""
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    d_phi = math.radians(lat2 - lat1)
    d_lambda = math.radians(lng2 - lng1)

    sin_half_phi = math.sin(d_phi / 2.0)
    sin_half_lambda = math.sin(d_lambda / 2.0)
    a = sin_half_phi * sin_half_phi + math.cos(phi1) * math.cos(phi2) * sin_half_lambda * sin_half_lambda
    c = 2.0 * math.asin(min(1.0, math.sqrt(max(0.0, a))))
    return round(EARTH_RADIUS_KM * c, 2)


def estimate_travel_minutes(distance_km: float) -> int:
    """Deterministic urban delivery travel time from Haversine distance."""
    if distance_km < 0:
        distance_km = 0.0
    return max(MIN_TRAVEL_MINUTES, int(round(distance_km * MINUTES_PER_KM)))


def estimate_eta(
    *,
    prep_minutes: int,
    rest_lat: float,
    rest_lng: float,
    user_lat: float,
    user_lng: float,
) -> tuple[float, int, int]:
    """Return (distance_km, travel_minutes, total_eta_minutes)."""
    dist_km = haversine_km(rest_lat, rest_lng, user_lat, user_lng)
    travel_min = estimate_travel_minutes(dist_km)
    total_eta = int(prep_minutes) + travel_min
    return dist_km, travel_min, total_eta


def calculate_order_totals(subtotal: int) -> tuple[int, int, int]:
    """Deterministic INR billing: (delivery_fee, taxes_5pct, total_amount)."""
    if subtotal <= 0:
        return 0, 0, 0
    delivery_fee = 29 if subtotal >= 499 else 39
    taxes = int(round(subtotal * 0.05))
    total = subtotal + delivery_fee + taxes
    return delivery_fee, taxes, total


# ---------------------------------------------------------------------------
# Bonus Feature 4: Optional Live Road Traffic ETA (Google Routes API v2)
# ---------------------------------------------------------------------------

ROUTES_CACHE_TTL_SECONDS = 300.0  # 5 minutes
_ROUTES_CACHE: dict[tuple[float, float, float, float], tuple[float, float, int]] = {}


def get_google_maps_api_key() -> str:
    """Return configured GOOGLE_MAPS_API_KEY (never log or expose this value)."""
    return os.getenv("GOOGLE_MAPS_API_KEY", "").strip()


def _parse_google_duration_minutes(duration_str: str) -> Optional[int]:
    if not isinstance(duration_str, str):
        return None
    cleaned = duration_str.strip()
    if not cleaned.endswith("s"):
        return None
    try:
        seconds = float(cleaned[:-1])
    except ValueError:
        return None
    if seconds < 0:
        return None
    return max(1, int(math.ceil(seconds / 60.0)))


async def _call_google_routes(
    client: httpx.AsyncClient,
    *,
    api_key: str,
    rest_lat: float,
    rest_lng: float,
    user_lat: float,
    user_lng: float,
    travel_mode: str,
) -> Optional[tuple[float, int]]:
    body = {
        "origin": {"location": {"latLng": {"latitude": rest_lat, "longitude": rest_lng}}},
        "destination": {"location": {"latLng": {"latitude": user_lat, "longitude": user_lng}}},
        "travelMode": travel_mode,
        "routingPreference": "TRAFFIC_AWARE",
    }
    resp = await client.post(
        "https://routes.googleapis.com/directions/v2:computeRoutes",
        headers={
            "X-Goog-Api-Key": api_key,
            "X-Goog-FieldMask": "routes.duration,routes.distanceMeters",
            "Content-Type": "application/json",
        },
        json=body,
    )
    if resp.status_code != 200:
        return None
    routes = (resp.json() or {}).get("routes")
    if not isinstance(routes, list) or not routes:
        return None
    first = routes[0]
    if not isinstance(first, dict):
        return None
    dist_meters = first.get("distanceMeters")
    duration_raw = first.get("duration")
    travel_min = _parse_google_duration_minutes(str(duration_raw or ""))
    if not isinstance(dist_meters, (int, float)) or travel_min is None:
        return None
    dist_km = round(float(dist_meters) / 1000.0, 2)
    return dist_km, travel_min


async def estimate_road_eta(
    *,
    prep_minutes: int,
    rest_lat: float,
    rest_lng: float,
    user_lat: float,
    user_lng: float,
) -> tuple[float, int, int, str]:
    """Return (distance_km, travel_minutes, total_eta_minutes, eta_source).

    Uses Google Cloud Routes API (TWO_WHEELER with DRIVE fallback) when
    GOOGLE_MAPS_API_KEY is configured and TWIGGY_DISABLE_LIVE_MAPS != "1".
    Gracefully falls back to deterministic Haversine ETA on any error/timeout.
    """
    api_key = get_google_maps_api_key()
    if api_key and os.getenv("TWIGGY_DISABLE_LIVE_MAPS") != "1":
        cache_key = (
            round(rest_lat, 4),
            round(rest_lng, 4),
            round(user_lat, 4),
            round(user_lng, 4),
        )
        now_mono = time.monotonic()
        cached = _ROUTES_CACHE.get(cache_key)
        if cached is not None and cached[0] > now_mono:
            dist_km, travel_min = cached[1], cached[2]
            return dist_km, travel_min, int(prep_minutes) + travel_min, "google_routes"

        try:
            async with httpx.AsyncClient(timeout=3.0) as client:
                parsed = await _call_google_routes(
                    client,
                    api_key=api_key,
                    rest_lat=rest_lat,
                    rest_lng=rest_lng,
                    user_lat=user_lat,
                    user_lng=user_lng,
                    travel_mode="TWO_WHEELER",
                )
                if parsed is None:
                    parsed = await _call_google_routes(
                        client,
                        api_key=api_key,
                        rest_lat=rest_lat,
                        rest_lng=rest_lng,
                        user_lat=user_lat,
                        user_lng=user_lng,
                        travel_mode="DRIVE",
                    )
            if parsed is not None:
                dist_km, travel_min = parsed
                _ROUTES_CACHE[cache_key] = (
                    now_mono + ROUTES_CACHE_TTL_SECONDS,
                    dist_km,
                    travel_min,
                )
                return dist_km, travel_min, int(prep_minutes) + travel_min, "google_routes"
        except Exception:
            pass

    dist_km, travel_min, total_eta = estimate_eta(
        prep_minutes=prep_minutes,
        rest_lat=rest_lat,
        rest_lng=rest_lng,
        user_lat=user_lat,
        user_lng=user_lng,
    )
    return dist_km, travel_min, total_eta, "haversine"
