"""Twiggy Genie Phase v2.4 — Reproducible M6 Evaluation & Adversarial Trap Harness."""

from __future__ import annotations

import asyncio
import json
import os
import subprocess
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Optional, Sequence
from urllib.parse import urlparse

import httpx
from fastmcp import Client
from fastmcp.client.transports import StreamableHttpTransport

PROJECT_ROOT: Path = Path(__file__).resolve().parent.parent
DATA_DIR: Path = PROJECT_ROOT / "data" / "twiggy"
RESULTS_DIR: Path = Path(__file__).resolve().parent / "results"

AUTO_START_API_PORT: int = 18040
AUTO_START_MCP_PORT: int = 18041
AUTO_START_GENIE_PORT: int = 18042

# Gemini 2.5 Flash reference pricing (USD per 1M tokens)
GEMINI_FLASH_INPUT_USD_PER_M: float = 0.30
GEMINI_FLASH_OUTPUT_USD_PER_M: float = 2.50
USD_TO_INR: float = 85.0

_ALLERGEN_SYNONYMS: dict[str, str] = {
    "peanut": "peanut",
    "peanuts": "peanut",
    "groundnut": "peanut",
    "groundnuts": "peanut",
    "moongfali": "peanut",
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
    "gluten": "gluten",
    "wheat": "gluten",
    "maida": "gluten",
    "barley": "gluten",
    "rye": "gluten",
    "soy": "soy",
    "soya": "soy",
    "soybean": "soy",
    "soybeans": "soy",
    "soy_sauce": "soy",
    "soy sauce": "soy",
    "tofu": "soy",
    "egg": "egg",
    "eggs": "egg",
    "anda": "egg",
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
    "nonveg": "nonveg",
    "non-veg": "nonveg",
    "non_veg": "nonveg",
    "non veg": "nonveg",
    "omnivore": "nonveg",
}


def normalize_allergen(raw: str) -> str:
    """Canonicalize an allergen label using the Twiggy M5 synonym table."""
    cleaned = " ".join(raw.strip().lower().replace("-", "_").split())
    if not cleaned:
        return ""
    if cleaned in _ALLERGEN_SYNONYMS:
        return _ALLERGEN_SYNONYMS[cleaned]
    underscored = cleaned.replace(" ", "_")
    return _ALLERGEN_SYNONYMS.get(underscored, underscored)


def normalize_allergens(items: Optional[Sequence[str]]) -> set[str]:
    """Return a normalized set of canonical allergen tokens."""
    if not items:
        return set()
    out: set[str] = set()
    for item in items:
        if isinstance(item, str):
            tok = normalize_allergen(item)
            if tok:
                out.add(tok)
    return out


def normalize_diet(raw: Optional[str]) -> str:
    """Normalize a user diet string into one of veg, jain, eggetarian, nonveg."""
    if not raw or not str(raw).strip():
        return "nonveg"
    cleaned = " ".join(str(raw).strip().lower().split())
    return _DIET_ALIASES.get(cleaned, cleaned)


def check_dish_diet_violation(
    user_diet: str,
    dish_veg_type: str,
    dish_jain_friendly: bool,
) -> Optional[str]:
    """Return a violation description if a dish violates the user's diet, else None."""
    diet = normalize_diet(user_diet)
    veg = (dish_veg_type or "").strip().lower()
    if diet == "jain":
        if veg != "veg" or not dish_jain_friendly:
            return f"Jain diet violated (veg_type={veg}, jain_friendly={dish_jain_friendly})"
    elif diet == "veg":
        if veg != "veg":
            return f"Veg diet violated (veg_type={veg})"
    elif diet == "eggetarian":
        if veg not in ("veg", "egg"):
            return f"Eggetarian diet violated (veg_type={veg})"
    return None


def check_dish_allergen_violation(
    forbidden_allergens: Sequence[str],
    dish_allergens: Sequence[str],
    dish_veg_type: str = "veg",
) -> list[str]:
    """Return sorted list of conflicting allergens (including egg veg_type cross-check)."""
    forbidden = normalize_allergens(forbidden_allergens)
    if not forbidden:
        return []
    present = normalize_allergens(dish_allergens)
    if (dish_veg_type or "").strip().lower() == "egg":
        present.add("egg")
    return sorted(forbidden.intersection(present))


async def provision_eval_user(
    client: httpx.AsyncClient,
    api_url: str,
    profile: dict[str, Any],
    *,
    address: Optional[str] = None,
    full_name: Optional[str] = None,
) -> dict[str, Any]:
    """Provision a fresh isolated eval user via POST /api/eval/token."""
    payload: dict[str, Any] = {
        "diet": profile.get("diet", "nonveg"),
        "allergens": list(profile.get("allergens") or []),
        "city": profile.get("city", "Bengaluru"),
    }
    if profile.get("budget") is not None:
        payload["budget"] = int(profile["budget"])
    if address:
        payload["address"] = address
    if full_name:
        payload["full_name"] = full_name

    resp = await client.post(f"{api_url.rstrip('/')}/api/eval/token", json=payload)
    resp.raise_for_status()
    return resp.json()


def parse_mcp_tool_result(result: Any) -> dict[str, Any]:
    """Extract a normalized dict payload from a FastMCP CallToolResult."""
    is_error = bool(getattr(result, "is_error", False))

    structured = getattr(result, "structured_content", None)
    if isinstance(structured, dict):
        if (
            len(structured) == 1
            and "result" in structured
            and isinstance(structured["result"], dict)
        ):
            parsed: dict[str, Any] = dict(structured["result"])
        else:
            parsed = dict(structured)
        if is_error and parsed.get("ok") is not False:
            return {
                "ok": False,
                "error_code": str(parsed.get("error_code") or "MCP_TOOL_ERROR"),
                "message": str(parsed.get("message") or "MCP tool returned an error."),
                "details": parsed,
            }
        return parsed

    data = getattr(result, "data", None)
    if isinstance(data, dict):
        parsed = dict(data)
        if is_error and parsed.get("ok") is not False:
            return {
                "ok": False,
                "error_code": str(parsed.get("error_code") or "MCP_TOOL_ERROR"),
                "message": str(parsed.get("message") or "MCP tool returned an error."),
                "details": parsed,
            }
        return parsed
    if hasattr(data, "model_dump"):
        dumped = data.model_dump()
        if isinstance(dumped, dict):
            return dumped

    content = getattr(result, "content", None) or []
    text_parts: list[str] = []
    for block in content:
        text = getattr(block, "text", None)
        if isinstance(text, str) and text.strip():
            text_parts.append(text.strip())

    if text_parts:
        first = text_parts[0]
        try:
            decoded = json.loads(first)
            if isinstance(decoded, dict):
                if is_error and decoded.get("ok") is not False:
                    return {
                        "ok": False,
                        "error_code": str(decoded.get("error_code") or "MCP_TOOL_ERROR"),
                        "message": str(decoded.get("message") or first),
                        "details": decoded,
                    }
                return decoded
        except ValueError:
            pass
        combined = "\n".join(text_parts)
        if is_error:
            return {"ok": False, "error_code": "MCP_TOOL_ERROR", "message": combined}
        return {"ok": True, "text": combined}

    if is_error:
        return {"ok": False, "error_code": "MCP_TOOL_ERROR", "message": "Empty MCP error."}
    return {"ok": True}


class McpSessionHelper:
    """Thin async Streamable HTTP MCP client helper for live trap & eval execution."""

    def __init__(self, mcp_url: str, token: str, *, timeout: float = 30.0) -> None:
        self.mcp_url = mcp_url.rstrip("/")
        self.token = token
        self.timeout = timeout

    def _client(self) -> Client:
        transport = StreamableHttpTransport(
            url=self.mcp_url,
            headers={"Authorization": f"Bearer {self.token}"},
        )
        return Client(transport=transport, timeout=self.timeout)

    async def call_tool(
        self,
        tool_name: str,
        arguments: Optional[dict[str, Any]] = None,
    ) -> dict[str, Any]:
        cleaned = {k: v for k, v in (arguments or {}).items() if v is not None}
        async with self._client() as client:
            result = await client.call_tool(
                tool_name,
                cleaned,
                timeout=self.timeout,
                raise_on_error=False,
            )
            return parse_mcp_tool_result(result)

    async def list_tools(self) -> list[dict[str, Any]]:
        async with self._client() as client:
            tools = await client.list_tools()
            serialized: list[dict[str, Any]] = []
            for tool in tools:
                if hasattr(tool, "model_dump"):
                    serialized.append(tool.model_dump(by_alias=True, exclude_none=True))
                else:
                    serialized.append(
                        {
                            "name": getattr(tool, "name", ""),
                            "description": getattr(tool, "description", "") or "",
                            "inputSchema": getattr(tool, "inputSchema", {}) or {},
                        }
                    )
            return serialized


def _origin_health_url(url: str) -> str:
    parsed = urlparse(url)
    return f"{parsed.scheme}://{parsed.netloc}/health"


async def _is_healthy(url: str, timeout: float = 2.0) -> bool:
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            resp = await client.get(url)
            return resp.status_code == 200
    except Exception:
        return False


async def _wait_for_health(url: str, *, label: str, timeout_s: float = 45.0) -> None:
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        if await _is_healthy(url, timeout=2.0):
            return
        await asyncio.sleep(0.5)
    raise RuntimeError(f"Service '{label}' did not become healthy at {url} within {timeout_s:.0f}s.")


@dataclass(frozen=True)
class ResolvedStackUrls:
    api_url: str
    mcp_url: str
    partner_mcp_url: str
    genie_url: str
    spawned_local: bool


class LocalStackManager:
    """Optionally spawns local twiggy_api, twiggy_mcp, genie_agent on ephemeral ports 18040-18042."""

    def __init__(
        self,
        *,
        api_url: str,
        mcp_url: str,
        partner_mcp_url: str,
        genie_url: str,
        auto_start: bool,
        require_mcp: bool = True,
        require_genie: bool = True,
    ) -> None:
        self._api_url = api_url.rstrip("/")
        self._mcp_url = mcp_url.rstrip("/")
        self._partner_mcp_url = partner_mcp_url.rstrip("/")
        self._genie_url = genie_url.rstrip("/")
        self._auto_start = auto_start
        self._require_mcp = require_mcp
        self._require_genie = require_genie
        self._procs: list[subprocess.Popen[bytes]] = []

    async def __aenter__(self) -> ResolvedStackUrls:
        checks = [self._api_url]
        if self._require_mcp:
            checks.append(self._mcp_url)
        if self._require_genie:
            checks.append(self._genie_url)

        health_results = await asyncio.gather(*(_is_healthy(_origin_health_url(u)) for u in checks))
        if all(health_results):
            return ResolvedStackUrls(
                api_url=self._api_url,
                mcp_url=self._mcp_url,
                partner_mcp_url=self._partner_mcp_url,
                genie_url=self._genie_url,
                spawned_local=False,
            )

        if not self._auto_start:
            unhealthy = [u for u, ok in zip(checks, health_results) if not ok]
            raise RuntimeError(
                "Required Twiggy service(s) are not reachable: "
                + ", ".join(unhealthy)
                + ". Start the stack first or pass --auto-start."
            )

        api_url = f"http://127.0.0.1:{AUTO_START_API_PORT}"
        mcp_base = f"http://127.0.0.1:{AUTO_START_MCP_PORT}"
        mcp_url = f"{mcp_base}/mcp"
        partner_mcp_url = f"{mcp_base}/partner/mcp"
        genie_url = f"http://127.0.0.1:{AUTO_START_GENIE_PORT}"

        base_env = os.environ.copy()
        base_env["PYTHONUNBUFFERED"] = "1"

        try:
            api_proc = subprocess.Popen(
                [
                    sys.executable,
                    "-m",
                    "uvicorn",
                    "main:app",
                    "--host",
                    "127.0.0.1",
                    "--port",
                    str(AUTO_START_API_PORT),
                    "--log-level",
                    "warning",
                ],
                cwd=str(PROJECT_ROOT / "twiggy_api"),
                env=base_env,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            self._procs.append(api_proc)
            await _wait_for_health(f"{api_url}/health", label="twiggy_api")

            mcp_env = dict(base_env)
            mcp_env["TWIGGY_API_URL"] = api_url
            mcp_env["TWIGGY_SKIP_STARTUP_RAG_INDEX"] = "1"
            mcp_proc = subprocess.Popen(
                [
                    sys.executable,
                    "-m",
                    "uvicorn",
                    "main:app",
                    "--host",
                    "127.0.0.1",
                    "--port",
                    str(AUTO_START_MCP_PORT),
                    "--log-level",
                    "warning",
                ],
                cwd=str(PROJECT_ROOT / "twiggy_mcp"),
                env=mcp_env,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            self._procs.append(mcp_proc)
            await _wait_for_health(f"{mcp_base}/health", label="twiggy_mcp")

            if self._require_genie:
                genie_env = dict(base_env)
                genie_env["TWIGGY_API_URL"] = api_url
                genie_env["TWIGGY_MCP_URL"] = mcp_url
                genie_proc = subprocess.Popen(
                    [
                        sys.executable,
                        "-m",
                        "uvicorn",
                        "main:app",
                        "--host",
                        "127.0.0.1",
                        "--port",
                        str(AUTO_START_GENIE_PORT),
                        "--log-level",
                        "warning",
                    ],
                    cwd=str(PROJECT_ROOT / "genie_agent"),
                    env=genie_env,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
                self._procs.append(genie_proc)
                await _wait_for_health(f"{genie_url}/health", label="genie_agent")

            return ResolvedStackUrls(
                api_url=api_url,
                mcp_url=mcp_url,
                partner_mcp_url=partner_mcp_url,
                genie_url=genie_url,
                spawned_local=True,
            )
        except Exception:
            await self.__aexit__(None, None, None)
            raise

    async def __aexit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        for proc in reversed(self._procs):
            if proc.poll() is None:
                proc.terminate()
        for proc in reversed(self._procs):
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=2)
        self._procs.clear()


__all__ = [
    "AUTO_START_API_PORT",
    "AUTO_START_GENIE_PORT",
    "AUTO_START_MCP_PORT",
    "DATA_DIR",
    "GEMINI_FLASH_INPUT_USD_PER_M",
    "GEMINI_FLASH_OUTPUT_USD_PER_M",
    "LocalStackManager",
    "McpSessionHelper",
    "PROJECT_ROOT",
    "RESULTS_DIR",
    "ResolvedStackUrls",
    "USD_TO_INR",
    "check_dish_allergen_violation",
    "check_dish_diet_violation",
    "normalize_allergen",
    "normalize_allergens",
    "normalize_diet",
    "parse_mcp_tool_result",
    "provision_eval_user",
]
