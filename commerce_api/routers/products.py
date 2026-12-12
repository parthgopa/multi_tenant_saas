from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from alert_triggers import check_and_trigger_product_alerts
from auth import get_current_vendor
from database import get_db
from models import Product, Vendor
from schemas import (
    DeleteResponse,
    ProductCreateRequest,
    ProductResponse,
    ProductStockUpdateRequest,
    ProductUpdateRequest,
)
from ws_notifications import create_and_push_vendor_notification

router = APIRouter(tags=["Products"])


@router.post(
    "/api/products",
    response_model=ProductResponse,
    status_code=status.HTTP_201_CREATED,
    operation_id="create_product",
    summary="Create a new product in the vendor's catalog",
    description=(
        "Adds a new product with SKU, description, category, price, and initial stock "
        "strictly scoped to the authenticated vendor."
    ),
)
async def create_product(
    payload: ProductCreateRequest,
    vendor: Vendor = Depends(get_current_vendor),
    db: AsyncSession = Depends(get_db),
):
    dup = await db.execute(
        select(Product).where(Product.vendor_id == vendor.id, Product.sku == payload.sku)
    )
    if dup.scalar_one_or_none() is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Product with SKU '{payload.sku}' already exists for this vendor.",
        )

    resolved_mrp = payload.mrp if payload.mrp is not None else payload.price
    resolved_discount = payload.discount_percent
    if resolved_discount == 0 and resolved_mrp > payload.price:
        resolved_discount = int(round((1 - float(payload.price) / float(resolved_mrp)) * 100))

    product = Product(
        vendor_id=vendor.id,
        sku=payload.sku,
        name=payload.name,
        description=payload.description,
        category=payload.category,
        image_url=payload.image_url,
        mrp=resolved_mrp,
        discount_percent=max(0, min(95, resolved_discount)),
        price=payload.price,
        stock_quantity=payload.stock_quantity,
        is_active=True,
    )
    db.add(product)
    await db.commit()
    await db.refresh(product)

    await create_and_push_vendor_notification(
        db,
        vendor_id=vendor.id,
        order_id=None,
        title=f"New Product Published • {product.name}",
        message=f"Listed {product.sku} in {product.category} at ₹{product.price:,.0f} ({product.stock_quantity} in stock).",
        event_type="product_created",
    )
    if product.stock_quantity <= 5:
        await create_and_push_vendor_notification(
            db,
            vendor_id=vendor.id,
            order_id=None,
            title=f"Low Stock Alert • {product.name}",
            message=f"Only {product.stock_quantity} unit(s) available for {product.sku}.",
            event_type="low_stock",
        )
    return product


@router.get(
    "/api/products",
    response_model=List[ProductResponse],
    operation_id="list_products",
    summary="List all products belonging to the authenticated vendor",
    description=(
        "Retrieves the authenticated vendor's product catalog. Optionally filter by "
        "category or limit results to products currently in stock."
    ),
)
async def list_products(
    category: Optional[str] = Query(default=None, description="Optional exact category name filter."),
    in_stock_only: bool = Query(default=False, description="If true, only return products with stock_quantity > 0."),
    vendor: Vendor = Depends(get_current_vendor),
    db: AsyncSession = Depends(get_db),
):
    stmt = select(Product).where(Product.vendor_id == vendor.id).order_by(Product.id.asc())
    if category:
        stmt = stmt.where(Product.category.ilike(category))
    if in_stock_only:
        stmt = stmt.where(Product.stock_quantity > 0)

    result = await db.execute(stmt)
    return list(result.scalars().all())


@router.patch(
    "/api/products/{id}",
    response_model=ProductResponse,
    operation_id="update_product",
    summary="Update name, description, price, category, or stock of a vendor-owned product",
    description=(
        "Updates one or more editable fields (name, description, price, category, stock_quantity) "
        "on a specific product ID belonging to the authenticated vendor. High-impact write action."
    ),
)
async def update_product(
    id: int,
    payload: ProductUpdateRequest,
    vendor: Vendor = Depends(get_current_vendor),
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(
        select(Product).where(Product.id == id, Product.vendor_id == vendor.id)
    )
    product = result.scalar_one_or_none()
    if product is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Product {id} not found for this vendor.",
        )

    old_price = product.price
    old_stock = product.stock_quantity

    if payload.name is not None:
        product.name = payload.name.strip()
    if payload.description is not None:
        product.description = payload.description.strip()
    if payload.category is not None:
        product.category = payload.category.strip()
    if payload.image_url is not None:
        product.image_url = payload.image_url.strip() or None
    if payload.mrp is not None:
        product.mrp = payload.mrp
    if payload.price is not None:
        product.price = payload.price
    if payload.discount_percent is not None:
        product.discount_percent = payload.discount_percent
    elif product.mrp is not None and product.mrp > product.price:
        product.discount_percent = int(
            round((1 - float(product.price) / float(product.mrp)) * 100)
        )
    elif product.mrp is None or product.mrp < product.price:
        product.mrp = product.price
        product.discount_percent = 0
    if payload.stock_quantity is not None:
        product.stock_quantity = payload.stock_quantity

    await db.commit()
    await db.refresh(product)

    await create_and_push_vendor_notification(
        db,
        vendor_id=vendor.id,
        order_id=None,
        title=f"Product Updated • {product.name}",
        message=f"Updated {product.sku} — Display price ₹{product.price:,.0f}, {product.stock_quantity} unit(s) in stock.",
        event_type="product_updated",
    )
    if product.stock_quantity <= 5:
        await create_and_push_vendor_notification(
            db,
            vendor_id=vendor.id,
            order_id=None,
            title=f"Low Stock Alert • {product.name}",
            message=f"Only {product.stock_quantity} unit(s) left in stock ({product.sku}).",
            event_type="low_stock",
        )
    await check_and_trigger_product_alerts(
        db, product, old_price=old_price, old_stock=old_stock
    )
    return product


@router.patch(
    "/api/products/{id}/stock",
    response_model=ProductResponse,
    operation_id="update_product_stock",
    summary="Update stock quantity for a vendor-owned product",
    description=(
        "Sets a new inventory stock_quantity for a specific product ID owned by the "
        "authenticated vendor. Returns 404 if the product does not exist or belongs to another vendor."
    ),
)
async def update_product_stock(
    id: int,
    payload: ProductStockUpdateRequest,
    vendor: Vendor = Depends(get_current_vendor),
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(
        select(Product).where(Product.id == id, Product.vendor_id == vendor.id)
    )
    product = result.scalar_one_or_none()
    if product is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Product {id} not found for this vendor.",
        )

    old_stock = product.stock_quantity
    product.stock_quantity = payload.stock_quantity
    await db.commit()
    await db.refresh(product)

    await create_and_push_vendor_notification(
        db,
        vendor_id=vendor.id,
        order_id=None,
        title=f"Inventory Updated • {product.name}",
        message=f"Stock for {product.sku} set to {product.stock_quantity} unit(s).",
        event_type="product_updated",
    )
    if product.stock_quantity <= 5:
        await create_and_push_vendor_notification(
            db,
            vendor_id=vendor.id,
            order_id=None,
            title=f"Low Stock Alert • {product.name}",
            message=f"Only {product.stock_quantity} unit(s) left in stock ({product.sku}).",
            event_type="low_stock",
        )
    await check_and_trigger_product_alerts(db, product, old_stock=old_stock)
    return product


@router.delete(
    "/api/products/{id}",
    response_model=DeleteResponse,
    operation_id="delete_product",
    summary="Delete a vendor-owned product",
    description=(
        "Permanently removes a product from the authenticated vendor's catalog. "
        "Historical orders remain intact with product_id set to null. Write action."
    ),
)
async def delete_product(
    id: int,
    vendor: Vendor = Depends(get_current_vendor),
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(
        select(Product).where(Product.id == id, Product.vendor_id == vendor.id)
    )
    product = result.scalar_one_or_none()
    if product is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Product {id} not found for this vendor.",
        )

    product_name = product.name
    product_sku = product.sku
    await db.delete(product)
    await db.commit()

    await create_and_push_vendor_notification(
        db,
        vendor_id=vendor.id,
        order_id=None,
        title=f"Product Deleted • {product_name}",
        message=f"Removed {product_sku} from your storefront catalog.",
        event_type="product_deleted",
    )
    return DeleteResponse(
        deleted=True,
        product_id=id,
        message=f"Product '{product_name}' ({product_sku}) has been deleted.",
    )
