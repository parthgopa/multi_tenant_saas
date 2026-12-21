"""JWT authentication and downstream URL helpers for Genie Agent API."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

import jwt
from dotenv import load_dotenv
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

load_dotenv(Path(__file__).resolve().parent.parent / ".env", override=False)

JWT_SECRET = os.getenv("JWT_SECRET", "dev-insecure-jwt-secret-change-in-env")
JWT_ALGORITHM = "HS256"

bearer_scheme = HTTPBearer(auto_error=False)


@dataclass(frozen=True)
class AuthUser:
    token: str
    user_id: str
    role: str
    email: str
    city: str
    diet: str
    partner_restaurant_id: Optional[str] = None


def decode_bearer_token(token: str) -> AuthUser:
    try:
        payload = jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGORITHM])
    except jwt.ExpiredSignatureError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Access token has expired.",
        ) from exc
    except jwt.InvalidTokenError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid access token.",
        ) from exc

    uid = payload.get("sub")
    if not isinstance(uid, str) or not uid.strip():
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token missing valid subject claim.",
        )

    return AuthUser(
        token=token,
        user_id=uid,
        role=str(payload.get("role") or "customer"),
        email=str(payload.get("email") or ""),
        city=str(payload.get("city") or "Bengaluru"),
        diet=str(payload.get("diet") or "nonveg"),
        partner_restaurant_id=payload.get("partner_restaurant_id"),
    )


async def get_current_user(
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
) -> AuthUser:
    if credentials is None or not credentials.credentials:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required: provide Authorization: Bearer <token>.",
        )
    return decode_bearer_token(credentials.credentials)


def get_twiggy_api_url() -> str:
    return os.getenv("TWIGGY_API_URL", "http://127.0.0.1:8010").rstrip("/")


def get_twiggy_mcp_url() -> str:
    return os.getenv("TWIGGY_MCP_URL", "http://127.0.0.1:8011/mcp").rstrip("/")


def get_twiggy_ws_url() -> str:
    api_url = get_twiggy_api_url()
    if api_url.startswith("https://"):
        return "wss://" + api_url[len("https://") :]
    if api_url.startswith("http://"):
        return "ws://" + api_url[len("http://") :]
    return api_url
