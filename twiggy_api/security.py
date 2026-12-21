"""Password hashing, JWT issuance/verification, and FastAPI auth dependencies."""

from __future__ import annotations

import hashlib
import hmac
import os
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

import jwt
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from database import get_db
from models import TwiggyUser

JWT_SECRET = os.getenv("JWT_SECRET", "dev-insecure-jwt-secret-change-in-env")
JWT_ALGORITHM = "HS256"
JWT_EXPIRY_HOURS = 24

bearer_scheme = HTTPBearer(auto_error=False)


def hash_password(password: str) -> str:
    """Hash a plaintext password using PBKDF2-HMAC-SHA256 with a 128-bit random salt."""
    salt = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 100_000)
    return f"{salt}${dk.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    """Constant-time verification against a stored salt$hex_digest string."""
    try:
        salt, expected_hex = stored_hash.split("$", 1)
    except ValueError:
        return False
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 100_000)
    return hmac.compare_digest(dk.hex(), expected_hex)


def create_access_token(
    user: TwiggyUser,
    *,
    expires_delta: Optional[timedelta] = None,
) -> str:
    """Issue a signed JWT for any Twiggy user (customer, eval, or restaurant partner)."""
    now = datetime.now(timezone.utc)
    payload: dict[str, Any] = {
        "sub": user.id,
        "role": user.role,
        "email": user.email,
        "full_name": user.full_name,
        "city": user.city,
        "diet": user.diet,
        "iat": now,
        "exp": now + (expires_delta or timedelta(hours=JWT_EXPIRY_HOURS)),
    }
    if user.partner_restaurant_id:
        payload["partner_restaurant_id"] = user.partner_restaurant_id
    return jwt.encode(payload, JWT_SECRET, algorithm=JWT_ALGORITHM)


def decode_access_token(token: str) -> dict[str, Any]:
    """Decode and validate a signed Bearer JWT."""
    try:
        return jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGORITHM])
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


async def resolve_user_from_token(token: str, db: AsyncSession) -> TwiggyUser:
    """Resolve an authenticated TwiggyUser from a raw JWT string."""
    payload = decode_access_token(token)
    user_id = payload.get("sub")
    if not isinstance(user_id, str) or not user_id:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token missing valid subject claim.",
        )
    result = await db.execute(select(TwiggyUser).where(TwiggyUser.id == user_id))
    user = result.scalar_one_or_none()
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authenticated user account not found.",
        )
    return user


async def get_current_user(
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
    db: AsyncSession = Depends(get_db),
) -> TwiggyUser:
    """Require a valid Bearer JWT and return the corresponding TwiggyUser."""
    if credentials is None or not credentials.credentials:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required: provide Authorization: Bearer <token>.",
        )
    return await resolve_user_from_token(credentials.credentials, db)


async def get_optional_user(
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
    db: AsyncSession = Depends(get_db),
) -> Optional[TwiggyUser]:
    """Optionally authenticate a user when Authorization header is present."""
    if credentials is None or not credentials.credentials:
        return None
    return await resolve_user_from_token(credentials.credentials, db)


async def get_current_partner(
    user: TwiggyUser = Depends(get_current_user),
) -> TwiggyUser:
    """Require an authenticated restaurant partner account bound to a restaurant_id."""
    if user.role != "partner" or not user.partner_restaurant_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Restaurant partner account required.",
        )
    return user
