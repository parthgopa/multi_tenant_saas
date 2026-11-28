import hashlib
import hmac
import os
import secrets
from datetime import datetime, timedelta, timezone
from typing import Optional

import jwt
from fastapi import Depends, Header, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from database import get_db
from models import Customer, Vendor

JWT_SECRET = os.getenv("JWT_SECRET", "dev-insecure-jwt-secret-change-in-env")
JWT_ALGORITHM = "HS256"
JWT_EXPIRY_HOURS = 24

bearer_scheme = HTTPBearer(auto_error=False)


def hash_password(password: str) -> str:
    """Hash a plaintext password using PBKDF2-HMAC-SHA256 with a random salt."""
    salt = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 100_000)
    return f"{salt}${dk.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    """Verify a plaintext password against a stored salt$digest hash."""
    try:
        salt, expected_hex = stored_hash.split("$", 1)
    except ValueError:
        return False
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 100_000)
    return hmac.compare_digest(dk.hex(), expected_hex)


def create_access_token(vendor_id: int, user_id: int, email: str) -> str:
    """Issue a signed JWT containing the tenant's vendor_id and user identity."""
    now = datetime.now(timezone.utc)
    payload = {
        "sub": str(user_id),
        "role": "vendor",
        "vendor_id": vendor_id,
        "email": email,
        "iat": now,
        "exp": now + timedelta(hours=JWT_EXPIRY_HOURS),
    }
    return jwt.encode(payload, JWT_SECRET, algorithm=JWT_ALGORITHM)


def create_customer_token(customer_id: int, email: str, full_name: str) -> str:
    """Issue a signed JWT for an authenticated storefront shopper."""
    now = datetime.now(timezone.utc)
    payload = {
        "sub": str(customer_id),
        "role": "customer",
        "email": email,
        "full_name": full_name,
        "iat": now,
        "exp": now + timedelta(hours=JWT_EXPIRY_HOURS),
    }
    return jwt.encode(payload, JWT_SECRET, algorithm=JWT_ALGORITHM)


async def get_current_customer(
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
    db: AsyncSession = Depends(get_db),
) -> Customer:
    """Authenticate a storefront customer strictly from a signed customer Bearer JWT."""
    if credentials is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Please sign in with your shopper account.",
        )
    payload = decode_access_token(credentials.credentials)
    if payload.get("role") != "customer":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Shopper account token required.",
        )
    customer_id = int(payload["sub"])
    result = await db.execute(select(Customer).where(Customer.id == customer_id))
    customer = result.scalar_one_or_none()
    if customer is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Shopper account not found.",
        )
    return customer


def decode_access_token(token: str) -> dict:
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


async def get_current_vendor(
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
    x_vendor_id: Optional[str] = Header(
        default=None,
        alias="X-Vendor-ID",
        description="Tenant Vendor ID header for internal gateway or direct multi-tenant scoping.",
    ),
    db: AsyncSession = Depends(get_db),
) -> Vendor:
    """Resolve and strictly isolate the active vendor tenant from Bearer JWT or X-Vendor-ID.

    Security rule:
    - If a Bearer JWT is supplied, vendor_id is taken from the signed token.
      If X-Vendor-ID is also supplied and disagrees with the JWT, reject with 403.
    - If no Bearer JWT is supplied, fall back to X-Vendor-ID (used by the MCP Gateway).
    - If neither is supplied or the vendor does not exist, reject with 401.
    """
    resolved_vendor_id: Optional[int] = None

    if credentials is not None:
        payload = decode_access_token(credentials.credentials)
        jwt_vendor_id = payload.get("vendor_id")
        if not isinstance(jwt_vendor_id, int):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Token missing valid vendor_id claim.",
            )
        if x_vendor_id is not None:
            try:
                header_vid = int(x_vendor_id)
            except ValueError as exc:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="X-Vendor-ID header must be an integer.",
                ) from exc
            if header_vid != jwt_vendor_id:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="X-Vendor-ID does not match authenticated JWT tenant.",
                )
        resolved_vendor_id = jwt_vendor_id
    elif x_vendor_id is not None:
        try:
            resolved_vendor_id = int(x_vendor_id)
        except ValueError as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="X-Vendor-ID header must be an integer.",
            ) from exc
    else:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required: provide Authorization Bearer JWT or X-Vendor-ID header.",
        )

    result = await db.execute(select(Vendor).where(Vendor.id == resolved_vendor_id))
    vendor = result.scalar_one_or_none()
    if vendor is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=f"Vendor tenant {resolved_vendor_id} not found.",
        )
    return vendor
