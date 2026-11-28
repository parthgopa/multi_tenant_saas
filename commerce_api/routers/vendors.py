from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from auth import create_access_token, get_current_vendor, hash_password, verify_password
from database import get_db
from models import User, Vendor
from schemas import AuthTokenResponse, LoginRequest, VendorRegisterRequest, VendorResponse

router = APIRouter(tags=["Vendors & Auth"])


@router.post(
    "/api/vendors/register",
    response_model=AuthTokenResponse,
    status_code=status.HTTP_201_CREATED,
    operation_id="register_vendor",
    summary="Register a new vendor tenant and admin user",
    description=(
        "Creates a new isolated vendor tenant along with its initial admin user account "
        "and returns a signed Bearer JWT scoped to the newly created vendor_id."
    ),
)
async def register_vendor(
    payload: VendorRegisterRequest,
    db: AsyncSession = Depends(get_db),
):
    existing_vendor = await db.execute(
        select(Vendor).where(
            (Vendor.slug == payload.slug)
            | (Vendor.name == payload.vendor_name)
            | (Vendor.contact_email == payload.contact_email)
        )
    )
    if existing_vendor.scalar_one_or_none() is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A vendor with that name, slug, or contact email already exists.",
        )

    existing_user = await db.execute(select(User).where(User.email == payload.contact_email))
    if existing_user.scalar_one_or_none() is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A user with that email already exists.",
        )

    vendor = Vendor(
        name=payload.vendor_name,
        slug=payload.slug,
        contact_email=payload.contact_email,
        balance=Decimal("0.00"),
    )
    db.add(vendor)
    await db.flush()

    user = User(
        vendor_id=vendor.id,
        email=payload.contact_email,
        hashed_password=hash_password(payload.password),
        full_name=payload.admin_name,
        role="admin",
    )
    db.add(user)
    await db.commit()
    await db.refresh(vendor)
    await db.refresh(user)

    token = create_access_token(vendor_id=vendor.id, user_id=user.id, email=user.email)
    return AuthTokenResponse(
        access_token=token,
        vendor_id=vendor.id,
        vendor_name=vendor.name,
    )


@router.post(
    "/api/auth/login",
    response_model=AuthTokenResponse,
    operation_id="login_vendor_user",
    summary="Authenticate a vendor user and obtain a JWT",
    description=(
        "Validates a vendor user's email and password and returns a signed Bearer JWT "
        "bound to that user's vendor_id for authenticated API access."
    ),
)
async def login_vendor_user(
    payload: LoginRequest,
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(
        select(User).options(selectinload(User.vendor)).where(User.email == payload.email)
    )
    user = result.scalar_one_or_none()
    if user is None or not verify_password(payload.password, user.hashed_password):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password.",
        )

    token = create_access_token(vendor_id=user.vendor_id, user_id=user.id, email=user.email)
    return AuthTokenResponse(
        access_token=token,
        vendor_id=user.vendor_id,
        vendor_name=user.vendor.name,
    )


@router.get(
    "/api/vendors/me",
    response_model=VendorResponse,
    operation_id="get_current_vendor_profile",
    summary="Get authenticated vendor profile and balance",
    description=(
        "Returns the profile, slug, contact email, and current net revenue balance "
        "for the authenticated vendor tenant."
    ),
)
async def get_current_vendor_profile(
    vendor: Vendor = Depends(get_current_vendor),
):
    return vendor
