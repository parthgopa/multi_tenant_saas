"""Authentication, M1 User Dietary Profile CRUD, and Hackathon POST /api/eval/token endpoint."""

from __future__ import annotations

import re
import secrets
import uuid

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from database import get_db
from geo import default_address_for_city, default_coords_for_city, normalize_city
from guardrails import normalize_allergens, normalize_diet
from models import Restaurant, TwiggyUser
from schemas import (
    AuthTokenResponse,
    EvalTokenRequest,
    EvalTokenResponse,
    LoginRequest,
    PartnerSignupRequest,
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


_CUISINE_DEFAULT_MEDIA: dict[str, str] = {
    "south indian": "/api/media/rest_R002",
    "north indian": "/api/media/rest_R003",
    "gujarati": "/api/media/rest_R015",
    "chinese": "/api/media/rest_R004",
    "biryani": "/api/media/rest_R005",
    "street food": "/api/media/rest_R001",
    "healthy": "/api/media/rest_R008",
    "desserts": "/api/media/rest_R006",
    "seafood": "/api/media/rest_R009",
}


def _kebab_slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.strip().lower()).strip("-")


@router.post("/auth/partner/signup", response_model=AuthTokenResponse, status_code=status.HTTP_201_CREATED)
async def partner_signup(
    req: PartnerSignupRequest,
    db: AsyncSession = Depends(get_db),
) -> AuthTokenResponse:
    """Self-service Restaurant Partner onboarding: creates a new restaurant, starter suppliers/inventory, and partner login."""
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
    rest_name = req.restaurant_name.strip()
    cuisine = req.cuisine.strip()

    # Determine next unique R### ID safely
    existing_ids = list((await db.execute(select(Restaurant.id))).scalars().all())
    max_num = 120
    existing_set = set(existing_ids)
    for eid in existing_ids:
        m = re.fullmatch(r"R(\d+)", str(eid).strip())
        if m:
            max_num = max(max_num, int(m.group(1)))
    next_num = max_num + 1
    while f"R{next_num:03d}" in existing_set:
        next_num += 1
    rid = f"R{next_num:03d}"

    # Build unique SEO slug
    base_slug = f"{_kebab_slug(rest_name)}-{_kebab_slug(city)}" or rid.lower()
    slug = base_slug[:170]
    slug_taken = (
        await db.execute(select(Restaurant.id).where(Restaurant.slug == slug))
    ).scalar_one_or_none()
    if slug_taken is not None:
        slug = f"{base_slug[:160]}-{rid.lower()}"

    image_url = _CUISINE_DEFAULT_MEDIA.get(cuisine.lower(), "/api/media/rest_R003")
    description = (
        req.description.strip()
        or f"{rest_name} serves fresh {cuisine} dishes in {city}, managed via Twiggy Genie Partner Hub."
    )

    restaurant = Restaurant(
        id=rid,
        slug=slug,
        name=rest_name,
        city=city,
        cuisine=cuisine,
        description=description,
        lat=default_lat,
        lng=default_lng,
        rating=4.5,
        open_hours=req.open_hours.strip() or "10:00-23:00",
        is_open=True,
        price_band=req.price_band,
        image_url=image_url,
    )
    db.add(restaurant)
    await db.flush()

    partner = TwiggyUser(
        id=str(uuid.uuid4()),
        email=email_norm,
        password_hash=hash_password(req.password),
        full_name=req.full_name.strip(),
        role="partner",
        partner_restaurant_id=rid,
        diet="nonveg",
        allergens=[],
        city=city,
        address=(req.address.strip() if req.address and req.address.strip() else default_address_for_city(city)),
        lat=default_lat,
        lng=default_lng,
    )
    db.add(partner)
    await db.commit()
    await db.refresh(partner)

    token = create_access_token(partner)
    return AuthTokenResponse(token=token, user=UserProfileResponse.model_validate(partner))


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
