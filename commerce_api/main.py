from contextlib import asynccontextmanager

import uvicorn
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from routers import images, inventory, orders, policies, products, reviews, storefront, vendors
from seed import seed_database


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Initializes pgvector + tables and seeds the 2 demo vendors once (idempotent)
    await seed_database()
    yield


app = FastAPI(
    title="Multi-Vendor Commerce API",
    description=(
        "Multi-tenant e-commerce backend exposing 14 tenant-isolated REST endpoints. "
        "Every tenant-scoped endpoint requires either a Bearer JWT or X-Vendor-ID header "
        "and enforces strict row-level isolation by vendor_id."
    ),
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Register modular routers
app.include_router(vendors.router)
app.include_router(products.router)
app.include_router(inventory.router)
app.include_router(orders.router)
app.include_router(policies.router)
app.include_router(reviews.router)
app.include_router(storefront.router)
app.include_router(storefront.ws_router)
app.include_router(images.router)


@app.get("/health", include_in_schema=False)
async def health_check():
    return {"status": "ok", "service": "commerce_api"}


if __name__ == "__main__":
    uvicorn.run("main:app", host="0.0.0.0", port=8010, reload=True)
