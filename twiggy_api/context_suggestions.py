"""Time-of-day IST meal classification, live weather lookup, and contextual headlines (v2.5)."""

from __future__ import annotations

import os
import time
from typing import Optional

import httpx

from geo import get_google_maps_api_key
from schemas import WeatherSummary

WEATHER_CACHE_TTL_SECONDS = 600.0  # 10 minutes
_WEATHER_CACHE: dict[tuple[float, float], tuple[float, WeatherSummary]] = {}

_RAIN_WMO_CODES: frozenset[int] = frozenset(
    {51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99}
)

_GOOGLE_RAIN_TOKENS: tuple[str, ...] = (
    "RAIN",
    "DRIZZLE",
    "SHOWER",
    "THUNDERSTORM",
    "STORM",
    "HAIL",
)


def classify_meal_slot(hour_ist: int, minute_ist: int = 0) -> tuple[str, list[str]]:
    """Classify IST wall-clock time into a meal slot and preferred Twiggy cuisines."""
    safe_hour = int(hour_ist) % 24
    safe_minute = max(0, min(59, int(minute_ist)))
    total_minutes = safe_hour * 60 + safe_minute

    if 300 <= total_minutes <= 659:  # 05:00 - 10:59
        return "breakfast", ["South Indian", "Healthy"]
    if 660 <= total_minutes <= 959:  # 11:00 - 15:59
        return "lunch", ["Biryani", "North Indian", "South Indian", "Healthy"]
    if 960 <= total_minutes <= 1139:  # 16:00 - 18:59
        return "snacks", ["Street Food", "Desserts"]
    if 1140 <= total_minutes <= 1349:  # 19:00 - 22:29
        return "dinner", ["North Indian", "Chinese", "Biryani", "Seafood"]
    return "late_night", ["Biryani", "Street Food", "Chinese", "North Indian"]


def map_wmo_code(code: int, temp_c: float, precipitation: float = 0.0) -> tuple[str, str, bool]:
    """Map an Open-Meteo WMO weather code into (condition, description, is_rainy)."""
    is_rainy = code in _RAIN_WMO_CODES or precipitation >= 0.2
    if is_rainy:
        if code in {95, 96, 99}:
            return "rainy", "Thunderstorms & rain", True
        if code in {51, 53, 55, 56, 57}:
            return "rainy", "Light drizzle", True
        return "rainy", "Rain showers", True
    if temp_c >= 33.0:
        return "hot", "Hot & sunny", False
    if temp_c <= 18.0:
        return "cool", "Cool & crisp", False
    if code == 0:
        return "clear", "Clear sky", False
    if code in {1, 2, 3}:
        return "cloudy", "Partly cloudy", False
    if code in {45, 48}:
        return "hazy", "Misty / hazy", False
    return "pleasant", "Pleasant weather", False


def map_google_weather_type(
    wtype: str,
    temp_c: float,
    precip_prob: float = 0.0,
) -> tuple[str, str, bool]:
    """Map Google Weather API `weatherCondition.type` to (condition, description, is_rainy)."""
    upper = (wtype or "").strip().upper()
    is_rainy = any(token in upper for token in _GOOGLE_RAIN_TOKENS) or precip_prob >= 60.0
    if is_rainy:
        if "THUNDER" in upper or "STORM" in upper:
            return "rainy", "Thunderstorms & rain", True
        if "DRIZZLE" in upper:
            return "rainy", "Light drizzle", True
        return "rainy", "Rain showers", True
    if temp_c >= 33.0:
        return "hot", "Hot & sunny", False
    if temp_c <= 18.0:
        return "cool", "Cool & crisp", False
    if "CLEAR" in upper or "SUNNY" in upper:
        return "clear", "Clear sky", False
    if "CLOUD" in upper or "OVERCAST" in upper:
        return "cloudy", "Partly cloudy", False
    if "FOG" in upper or "MIST" in upper or "HAZE" in upper or "SMOKE" in upper:
        return "hazy", "Misty / hazy", False
    return "pleasant", "Pleasant weather", False


def _fallback_weather() -> WeatherSummary:
    return WeatherSummary(
        condition="pleasant",
        description="Pleasant weather",
        temperature_c=27.0,
        feels_like_c=27.0,
        humidity_pct=60,
        is_rainy=False,
        source="fallback",
    )


def _extract_float(value: object, default: float) -> float:
    if isinstance(value, (int, float)):
        return float(value)
    return default


def _extract_optional_float(value: object) -> Optional[float]:
    if isinstance(value, (int, float)):
        return round(float(value), 1)
    return None


def _extract_optional_int(value: object) -> Optional[int]:
    if isinstance(value, (int, float)):
        return int(round(float(value)))
    return None


async def fetch_city_weather(city: str, lat: float, lng: float) -> WeatherSummary:
    """Fetch live weather with 10-min TTL cache: Google Weather -> Open-Meteo -> fallback."""
    _ = city
    if os.getenv("TWIGGY_DISABLE_LIVE_WEATHER") == "1":
        return _fallback_weather()

    cache_key = (round(lat, 2), round(lng, 2))
    now_mono = time.monotonic()
    cached = _WEATHER_CACHE.get(cache_key)
    if cached is not None and cached[0] > now_mono:
        return cached[1]

    api_key = get_google_maps_api_key()
    # Primary: Google Weather API (when GOOGLE_MAPS_API_KEY is configured)
    if api_key:
        try:
            async with httpx.AsyncClient(timeout=3.0) as client:
                resp = await client.get(
                    "https://weather.googleapis.com/v1/currentConditions:lookup",
                    params={
                        "key": api_key,
                        "location.latitude": lat,
                        "location.longitude": lng,
                    },
                )
            if resp.status_code == 200:
                data = resp.json()
                temp_obj = data.get("temperature") or {}
                feels_obj = data.get("feelsLikeTemperature") or {}
                cond_obj = data.get("weatherCondition") or {}
                precip_obj = data.get("precipitation") or {}
                prob_obj = precip_obj.get("probability") or {}

                temp_c = round(_extract_float(temp_obj.get("degrees"), 27.0), 1)
                feels_c = _extract_optional_float(feels_obj.get("degrees"))
                humidity = _extract_optional_int(data.get("relativeHumidity"))
                precip_prob = _extract_float(prob_obj.get("percent"), 0.0)
                wtype = str(cond_obj.get("type") or "")

                condition, description, is_rainy = map_google_weather_type(
                    wtype, temp_c, precip_prob
                )
                desc_text = (
                    ((cond_obj.get("description") or {}).get("text"))
                    if isinstance(cond_obj.get("description"), dict)
                    else None
                )
                summary = WeatherSummary(
                    condition=condition,
                    description=str(desc_text).strip() if desc_text else description,
                    temperature_c=temp_c,
                    feels_like_c=feels_c if feels_c is not None else temp_c,
                    humidity_pct=humidity,
                    is_rainy=is_rainy,
                    source="google_weather",
                )
                _WEATHER_CACHE[cache_key] = (now_mono + WEATHER_CACHE_TTL_SECONDS, summary)
                return summary
        except Exception:
            pass

    # Fallback 1: Open-Meteo (free, no API key required)
    try:
        async with httpx.AsyncClient(timeout=3.0) as client:
            resp = await client.get(
                "https://api.open-meteo.com/v1/forecast",
                params={
                    "latitude": lat,
                    "longitude": lng,
                    "current": (
                        "temperature_2m,apparent_temperature,"
                        "relative_humidity_2m,precipitation,weather_code"
                    ),
                },
            )
        if resp.status_code == 200:
            current = (resp.json() or {}).get("current") or {}
            temp_c = round(_extract_float(current.get("temperature_2m"), 27.0), 1)
            feels_c = _extract_optional_float(current.get("apparent_temperature"))
            humidity = _extract_optional_int(current.get("relative_humidity_2m"))
            precip = _extract_float(current.get("precipitation"), 0.0)
            code = int(current.get("weather_code", 0) or 0)
            condition, description, is_rainy = map_wmo_code(code, temp_c, precip)
            summary = WeatherSummary(
                condition=condition,
                description=description,
                temperature_c=temp_c,
                feels_like_c=feels_c if feels_c is not None else temp_c,
                humidity_pct=humidity,
                is_rainy=is_rainy,
                source="open_meteo",
            )
            _WEATHER_CACHE[cache_key] = (now_mono + WEATHER_CACHE_TTL_SECONDS, summary)
            return summary
    except Exception:
        pass

    # Fallback 2: Deterministic pleasant weather (never raises)
    return _fallback_weather()


def build_context_headline(city: str, meal_slot: str, weather: WeatherSummary) -> str:
    """Build a crisp, appetizing headline tailored to city, meal slot, and weather."""
    temp_str = f"{int(round(weather.temperature_c))}°C"
    if weather.is_rainy:
        rain_leads = {
            "breakfast": f"Rainy morning ({temp_str}) in {city} — hot South Indian breakfast hits the spot",
            "lunch": f"Rainy afternoon ({temp_str}) in {city} — warm comfort lunch delivered fast",
            "snacks": f"Chai & street-food weather ({temp_str}) in {city} — crisp, spicy snacks",
            "dinner": f"Cozy rainy dinner ({temp_str}) in {city} — rich curries & steaming biryani",
            "late_night": f"Late-night rain ({temp_str}) in {city} — hot bites still open near you",
        }
        return rain_leads.get(meal_slot, f"Rainy {temp_str} in {city} — warm comfort food picks")

    if weather.condition == "hot" or weather.temperature_c >= 33.0:
        hot_leads = {
            "breakfast": f"Warm morning ({temp_str}) in {city} — fresh, light breakfast picks",
            "lunch": f"Sunny {temp_str} in {city} — cool, light lunches that won't slow you down",
            "snacks": f"Hot afternoon ({temp_str}) in {city} — refreshing bites & sweet treats",
            "dinner": f"Warm evening ({temp_str}) in {city} — light & flavorful dinner picks",
            "late_night": f"Balmy {temp_str} night in {city} — late-night favorites open now",
        }
        return hot_leads.get(meal_slot, f"Sunny {temp_str} in {city} — fresh, light picks")

    slot_leads = {
        "breakfast": f"Good morning {city} ({temp_str}) — crisp breakfast picks ready to roll",
        "lunch": f"Lunchtime in {city} ({temp_str}) — hearty bowls, biryani & healthy thalis",
        "snacks": f"Evening cravings in {city} ({temp_str}) — street food & desserts",
        "dinner": f"Dinner picks for {city} ({temp_str}) — crowd favorites near you",
        "late_night": f"Late-night bites in {city} ({temp_str}) — open late near you",
    }
    return slot_leads.get(meal_slot, f"Top picks in {city} ({temp_str})")
