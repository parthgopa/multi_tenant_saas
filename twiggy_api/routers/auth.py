"""Authentication, M1 User Dietary Profile CRUD, and Hackathon POST /api/eval/token endpoint."""

from __future__ import annotations

import secrets
import uuid

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from database import get_db
from geo import default_address_for_city, default_coords_for_city, normalize_city
from guardrails import normalize_allergens, normalize_diet
from models import TwiggyUser
from schemas import (
    AuthTokenResponse,
    EvalTokenRequest,
    EvalTokenResponse,
    LoginRequest,
    ProfileUpdateRequest,
    SignupRequest,
    UserProfileResponse,
)
from security import create_access_token, get_current_user, hash_password, verify_password

router = APIRouter(prefix="/api", tags=["Auth & Profile"])


@router.post("/auth/signup", response_model=AuthTokenResponse, status_code=status.HTTP_201_CREATED)
async def signup(req: SignupRequest, db: AsyncSession = Depends(get_db)) -> AuthTokenResponse:
    email_norm = req.email.strip().lower()
    existing = (
        await db.execute(select(TwiggyUser).where(TwiggyUser.email == email_norm))
    ).scalar_one_or_none()
    if existing is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="An account with this email already exists.",
        )

    city = normalize_city(req.city)
    default_lat, default_lng = default_coords_for_city(city)
    diet = normalize_diet(req.diet)
    allergens = normalize_allergens(req.allergens)

    user = TwiggyUser(
        id=str(uuid.uuid4()),
        email=email_norm,
        password_hash=hash_password(req.password),
        full_name=req.full_name.strip(),
        role="customer",
        diet=diet,
        allergens=allergens,
        city=city,
        address=(req.address.strip() if req.address and req.address.strip() else default_address_for_city(city)),
        lat=req.lat if req.lat is not None else default_lat,
        lng=req.lng if req.lng is not None else default_lng,
        budget=req.budget,
    )
    db.add(user)
    await db.commit()
    await db.refresh(user)

    token = create_access_token(user)
    return AuthTokenResponse(token=token, user=UserProfileResponse.model_validate(user))


@router.post("/auth/login", response_model=AuthTokenResponse)
async def login(req: LoginRequest, db: AsyncSession = Depends(get_db)) -> AuthTokenResponse:
    email_norm = req.email.strip().lower()
    user = (
        await db.execute(select(TwiggyUser).where(TwiggyUser.email == email_norm))
    ).scalar_one_or_none()
    if user is None or not verify_password(req.password, user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password.",
        )
    token = create_access_token(user)
    return AuthTokenResponse(token=token, user=UserProfileResponse.model_validate(user))


@router.get("/auth/me", response_model=UserProfileResponse)
async def get_me(user: TwiggyUser = Depends(get_current_user)) -> UserProfileResponse:
    return UserProfileResponse.model_validate(user)


@router.patch("/auth/me", response_model=UserProfileResponse)
async def update_me(
    req: ProfileUpdateRequest,
    user: TwiggyUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> UserProfileResponse:
    if req.full_name is not None:
        user.full_name = req.full_name.strip()
    if req.diet is not None:
        user.diet = normalize_diet(req.diet)
    if req.allergens is not None:
        user.allergens = normalize_allergens(req.allergens)

    if req.city is not None:
        new_city = normalize_city(req.city)
        city_changed = new_city != user.city
        old_default_addr = default_address_for_city(user.city)
        user.city = new_city
        if city_changed and req.lat is None and req.lng is None:
            user.lat, user.lng = default_coords_for_city(new_city)
        if city_changed and req.address is None and (not user.address or user.address == old_default_addr):
            user.address = default_address_for_city(new_city)

    if req.address is not None and req.address.strip():
        user.address = req.address.strip()
    if req.lat is not None:
        user.lat = req.lat
    if req.lng is not None:
        user.lng = req.lng
    if req.budget is not None:
        user.budget = req.budget

    await db.commit()
    await db.refresh(user)
    return UserProfileResponse.model_validate(user)


class DemoLoginRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    persona: str = Field(min_length=1, max_length=32)


_DEMO_PERSONA_SPECS: dict[str, dict] = {
    "ananya": {
        "email": "ananya@twiggy.app",
        "full_name": "Ananya Rao",
        "diet": "veg",
        "allergens": ["peanut"],
        "city": "Bengaluru",
        "budget": 500,
        "address": "100 Feet Road, Indiranagar, Bengaluru 560038",
    },
    "kabir": {
        "email": "kabir@twiggy.app",
        "full_name": "Kabir Mehta",
        "diet": "jain",
        "allergens": ["dairy"],
        "city": "Mumbai",
        "budget": 400,
        "address": "Linking Road, Bandra West, Mumbai 400050",
    },
    "rohan": {
        "email": "rohan@twiggy.app",
        "full_name": "Rohan Reddy",
        "diet": "nonveg",
        "allergens": ["shellfish"],
        "city": "Hyderabad",
        "budget": 750,
        "address": "Road No. 12, Banjara Hills, Hyderabad 500034",
    },
}


@router.post("/auth/demo-login", response_model=AuthTokenResponse)
async def demo_login(req: DemoLoginRequest, db: AsyncSession = Depends(get_db)) -> AuthTokenResponse:
    """Sign into a stable, persistent demo persona account so orders, chats & group rooms persist across logout/login."""
    key = req.persona.strip().lower()
    spec = _DEMO_PERSONA_SPECS.get(key)
    if spec is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Unknown demo persona '{key}'. Expected one of: {', '.join(sorted(_DEMO_PERSONA_SPECS))}.",
        )

    user = (
        await db.execute(select(TwiggyUser).where(TwiggyUser.email == spec["email"]))
    ).scalar_one_or_none()
    if user is None:
        city = normalize_city(spec["city"])
        lat, lng = default_coords_for_city(city)
        user = TwiggyUser(
            id=str(uuid.uuid4()),
            email=spec["email"],
            password_hash=hash_password("DemoUser@123"),
            full_name=spec["full_name"],
            role="customer",
            diet=normalize_diet(spec["diet"]),
            allergens=normalize_allergens(spec["allergens"]),
            city=city,
            address=spec["address"],
            lat=lat,
            lng=lng,
            budget=spec["budget"],
        )
        db.add(user)
        await db.commit()
        await db.refresh(user)

    token = create_access_token(user)
    return AuthTokenResponse(token=token, user=UserProfileResponse.model_validate(user))


@router.post("/eval/token", response_model=EvalTokenResponse, status_code=status.HTTP_200_OK)
async def issue_eval_token(
    req: EvalTokenRequest,
    db: AsyncSession = Depends(get_db),
) -> EvalTokenResponse:
    """Hackathon Judge Contract: provision an isolated user with dietary profile & return Bearer JWT."""
    city = normalize_city(req.city)
    default_lat, default_lng = default_coords_for_city(city)
    diet = normalize_diet(req.diet)
    allergens = normalize_allergens(req.allergens)
    uid = str(uuid.uuid4())
    tag = secrets.token_hex(6)

    user = TwiggyUser(
        id=uid,
        email=f"eval_{tag}@twiggy.eval",
        password_hash=hash_password(secrets.token_urlsafe(24)),
        full_name=(req.full_name.strip() if req.full_name and req.full_name.strip() else f"Eval User ({city})"),
        role="eval",
        diet=diet,
        allergens=allergens,
        city=city,
        address=(req.address.strip() if req.address and req.address.strip() else default_address_for_city(city)),
        lat=req.lat if req.lat is not None else default_lat,
        lng=req.lng if req.lng is not None else default_lng,
        budget=req.budget,
    )
    db.add(user)
    await db.commit()
    await db.refresh(user)

    token = create_access_token(user)
    return EvalTokenResponse(
        token=token,
        user_id=user.id,
        profile=UserProfileResponse.model_validate(user),
    )
