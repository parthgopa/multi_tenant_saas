"""Per-user Bearer JWT authentication & injectable HTTP client helper for Twiggy MCP."""

from __future__ import annotations

import os
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

import httpx
import jwt
from dotenv import load_dotenv
from fastmcp.server.dependencies import get_http_headers

load_dotenv(Path(__file__).resolve().parent.parent / ".env", override=False)

JWT_SECRET = os.getenv("JWT_SECRET", "dev-insecure-jwt-secret-change-in-env")
JWT_ALGORITHM = "HS256"

_http_transport_override: Optional[httpx.AsyncBaseTransport] = None


@dataclass(frozen=True)
class AuthContext:
    """Verified identity extracted from the caller's Bearer JWT."""

    token: str
    user_id: str
    role: str
    email: str
    city: str
    diet: str
    partner_restaurant_id: Optional[str] = None


class McpAuthError(Exception):
    """Structured authentication or authorization failure raised inside MCP tools."""

    def __init__(self, error_code: str, message: str) -> None:
        self.error_code = error_code
        self.message = message
        super().__init__(f"{error_code}: {message}")


def decode_bearer_token(token: str) -> AuthContext:
    """Verify HS256 JWT signature & expiry and return an immutable AuthContext."""
    raw = token.strip()
    if not raw:
        raise McpAuthError("TOKEN_INVALID", "Access token is empty.")

    try:
        payload = jwt.decode(raw, JWT_SECRET, algorithms=[JWT_ALGORITHM])
    except jwt.ExpiredSignatureError as exc:
        raise McpAuthError("TOKEN_EXPIRED", "Access token has expired.") from exc
    except jwt.InvalidTokenError as exc:
        raise McpAuthError("TOKEN_INVALID", "Invalid access token.") from exc

    user_id = payload.get("sub")
    if not isinstance(user_id, str) or not user_id.strip():
        raise McpAuthError("TOKEN_INVALID", "Access token is missing a valid subject (sub) claim.")

    partner_rid = payload.get("partner_restaurant_id")
    if partner_rid is not None and not isinstance(partner_rid, str):
        partner_rid = str(partner_rid)

    return AuthContext(
        token=raw,
        user_id=user_id.strip(),
        role=str(payload.get("role") or "customer"),
        email=str(payload.get("email") or ""),
        city=str(payload.get("city") or "Bengaluru"),
        diet=str(payload.get("diet") or "nonveg"),
        partner_restaurant_id=partner_rid.strip() if isinstance(partner_rid, str) and partner_rid.strip() else None,
    )


def extract_bearer_token_from_headers(headers: Mapping[str, str]) -> str:
    """Case-insensitive extraction and validation of `Authorization: Bearer <token>`."""
    auth_header: Optional[str] = None
    for key, value in headers.items():
        if key.lower() == "authorization":
            auth_header = value
            break

    if not auth_header or not isinstance(auth_header, str):
        raise McpAuthError(
            "AUTH_REQUIRED",
            "Authentication required: provide Authorization: Bearer <token>.",
        )

    parts = auth_header.strip().split(None, 1)
    if len(parts) != 2 or parts[0].lower() != "bearer" or not parts[1].strip():
        raise McpAuthError(
            "AUTH_REQUIRED",
            "Malformed Authorization header: expected 'Bearer <token>'.",
        )
    return parts[1].strip()


def require_customer_auth() -> AuthContext:
    """Extract and verify the caller's Bearer JWT from the active MCP HTTP request."""
    try:
        headers = get_http_headers(include_all=True)
    except TypeError:
        # Supports lightweight zero-arg test stubs monkeypatching get_http_headers.
        headers = get_http_headers()
    token = extract_bearer_token_from_headers(headers)
    return decode_bearer_token(token)


def require_partner_auth() -> AuthContext:
    """Verify the caller holds a restaurant partner JWT bound to a restaurant_id."""
    ctx = require_customer_auth()
    if ctx.role != "partner" or not ctx.partner_restaurant_id:
        raise McpAuthError(
            "PARTNER_AUTH_REQUIRED",
            "Restaurant partner account with an assigned restaurant_id is required.",
        )
    return ctx


def get_twiggy_api_url() -> str:
    """Return the normalized base URL for the downstream Twiggy Commerce API."""
    return os.getenv("TWIGGY_API_URL", "http://127.0.0.1:8010").rstrip("/")


def set_http_transport_override(transport: Optional[httpx.AsyncBaseTransport]) -> None:
    """Inject a custom httpx AsyncBaseTransport (e.g., ASGITransport) for in-process tests."""
    global _http_transport_override
    _http_transport_override = transport


def create_api_client(auth_ctx: AuthContext) -> httpx.AsyncClient:
    """Create a per-request httpx.AsyncClient forwarding the user's Bearer JWT."""
    return httpx.AsyncClient(
        base_url=get_twiggy_api_url(),
        headers={"Authorization": f"Bearer {auth_ctx.token}"},
        timeout=20.0,
        transport=_http_transport_override,
    )
