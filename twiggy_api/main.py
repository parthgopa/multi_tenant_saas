"""Twiggy Food Commerce API (Port 8010) — Clean v2.1 FastAPI Application."""

from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import func, select

from database import AsyncSessionLocal, init_db
from guardrails import GuardrailError
from models import Dish, GroupOrder, Restaurant
from routers import auth, cart, group_orders, media, notifications, orders, partner, partner_ops, restaurants, reviews, suggestions
from security import resolve_user_from_token
from seed_partner_ops import ensure_partner_ops_seeded
from seed_twiggy import ensure_dataset_seeded
from simulator import simulator
from ws_manager import ws_hub


@asynccontextmanager
async def lifespan(_app: FastAPI):
    await init_db()
    await ensure_dataset_seeded()
    await ensure_partner_ops_seeded()
    ws_hub.start_pg_listener()
    simulator.start()
    try:
        yield
    finally:
        await simulator.stop()
        await ws_hub.stop_pg_listener()


app = FastAPI(
    title="Twiggy Commerce API",
    version="2.5.0",
    description="Clean Twiggy Genie food commerce API with code-enforced M5 safety guardrails & live order simulator.",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.exception_handler(GuardrailError)
async def guardrail_error_handler(_request: Request, exc: GuardrailError) -> JSONResponse:
    return JSONResponse(
        status_code=exc.status_code,
        content={
            "error_code": exc.error_code,
            "message": exc.message,
            "details": exc.details,
        },
    )


app.include_router(auth.router)
app.include_router(restaurants.router)
app.include_router(cart.router)
app.include_router(orders.router)
app.include_router(partner.router)
app.include_router(reviews.router)
app.include_router(partner_ops.router)
app.include_router(group_orders.router)
app.include_router(suggestions.router)
app.include_router(media.router)
app.include_router(notifications.router)


@app.get("/health")
async def health() -> dict:
    async with AsyncSessionLocal() as db:
        rest_count = int((await db.execute(select(func.count()).select_from(Restaurant))).scalar_one())
        dish_count = int((await db.execute(select(func.count()).select_from(Dish))).scalar_one())
    return {
        "status": "ok",
        "service": "twiggy_api",
        "version": "2.5.0",
        "restaurants": rest_count,
        "dishes": dish_count,
    }


@app.websocket("/ws/orders")
async def ws_orders(ws: WebSocket, token: str = Query(...)) -> None:
    """JWT-authenticated live order status WebSocket channel (`user:<user_id>`)."""
    async with AsyncSessionLocal() as db:
        try:
            user = await resolve_user_from_token(token, db)
        except HTTPException:
            await ws.close(code=4401)
            return

    channel = (
        f"partner:{user.partner_restaurant_id}".lower()
        if user.role == "partner" and user.partner_restaurant_id
        else f"user:{user.id}".lower()
    )
    await ws_hub.connect(channel, ws)
    try:
        await ws.send_json({"type": "connected", "channel": channel, "user_id": user.id})
        while True:
            # Keep-alive ping/pong reader
            msg = await ws.receive_text()
            if msg.strip().lower() == "ping":
                await ws.send_json({"type": "pong"})
    except WebSocketDisconnect:
        ws_hub.disconnect(channel, ws)
    except Exception:
        ws_hub.disconnect(channel, ws)


@app.websocket("/ws/group/{code}")
async def ws_group_order(ws: WebSocket, code: str) -> None:
    """Read-only live WebSocket feed for shareable group order rooms (`group:<code>`)."""
    norm_code = code.strip().upper()
    async with AsyncSessionLocal() as db:
        exists = (
            await db.execute(select(GroupOrder.code).where(GroupOrder.code == norm_code))
        ).scalar_one_or_none()
        if exists is None:
            await ws.close(code=4404)
            return

    channel = f"group:{norm_code}"
    await ws_hub.connect(channel, ws)
    try:
        await ws.send_json({"type": "connected", "channel": channel, "code": norm_code})
        while True:
            msg = await ws.receive_text()
            if msg.strip().lower() == "ping":
                await ws.send_json({"type": "pong"})
    except WebSocketDisconnect:
        ws_hub.disconnect(channel, ws)
    except Exception:
        ws_hub.disconnect(channel, ws)
