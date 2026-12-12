import uuid
from collections import defaultdict
from datetime import datetime
from decimal import Decimal
from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, WebSocket, WebSocketDisconnect, status
from pydantic import BaseModel, ConfigDict, EmailStr, Field
from sqlalchemy import desc, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from auth import (
    create_customer_token,
    decode_access_token,
    get_current_customer,
    get_current_vendor,
    hash_password,
    verify_password,
)
from database import get_db
from models import (
    Customer,
    Notification,
    Order,
    OrderItem,
    Payment,
    Policy,
    Product,
    ProductAlert,
    ProductReview,
    Vendor,
)
from sentiment import analyze_review_sentiment
from ws_notifications import (
    create_and_push_notification,
    create_and_push_vendor_notification,
    format_order_code,
    notification_hub,
    summarize_product_names,
)

router = APIRouter(prefix="/api/store", tags=["Storefront"])
ws_router = APIRouter(tags=["Notifications WebSocket"])


# --- Schemas ---


class CustomerRegisterRequest(BaseModel):
    full_name: str = Field(..., min_length=2, max_length=120)
    email: EmailStr
    password: str = Field(..., min_length=6, max_length=128)


class CustomerLoginRequest(BaseModel):
    email: EmailStr
    password: str


class CustomerProfileResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    full_name: str
    email: str
    created_at: datetime


class CustomerAuthResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    customer: CustomerProfileResponse


class StoreVendorItem(BaseModel):
    id: int
    name: str
    slug: str


class StoreProductItem(BaseModel):
    id: int
    public_id: str
    vendor_id: int
    vendor_name: str
    sku: str
    name: str
    description: str
    category: str
    image_url: Optional[str] = None
    mrp: Optional[Decimal] = None
    discount_percent: int = 0
    price: Decimal
    stock_quantity: int
    avg_rating: float = 0.0
    review_count: int = 0


class StoreProductDetailResponse(StoreProductItem):
    policies: List["StorePolicyItem"] = Field(default_factory=list)


class StoreReviewCreateRequest(BaseModel):
    rating: int = Field(..., ge=1, le=5)
    title: str = Field(..., min_length=2, max_length=180)
    comment: str = Field(..., min_length=5, max_length=2000)


class StoreReviewItem(BaseModel):
    id: int
    product_id: int
    customer_name: str
    rating: int
    title: str
    comment: str
    sentiment: str
    sentiment_score: Decimal
    sentiment_tags: List[str] = Field(default_factory=list)
    verified_purchase: bool
    vendor_reply: Optional[str] = None
    vendor_replied_at: Optional[datetime] = None
    created_at: datetime


class StoreProductReviewsResponse(BaseModel):
    product_id: int
    product_public_id: str
    product_name: str
    avg_rating: float
    total_reviews: int
    star_distribution: dict[str, int]
    sentiment_breakdown: dict[str, int]
    top_tags: List[dict]
    reviews: List[StoreReviewItem]


class CartCheckoutItem(BaseModel):
    product_id: int
    quantity: int = Field(..., ge=1)


class StoreCheckoutRequest(BaseModel):
    items: List[CartCheckoutItem] = Field(..., min_length=1)
    payment_method: str = Field(default="card_dummy", max_length=50)
    notes: Optional[str] = Field(default=None, max_length=500)


class CustomerOrderLineItem(BaseModel):
    id: int
    product_id: Optional[int]
    product_name: str
    product_sku: str
    unit_price: Decimal
    quantity: int
    line_total: Decimal


class CustomerOrderItem(BaseModel):
    id: int
    vendor_id: int
    vendor_name: str
    quantity: int
    total_amount: Decimal
    status: str
    transaction_id: Optional[str]
    notes: Optional[str]
    created_at: datetime
    items: List[CustomerOrderLineItem] = Field(default_factory=list)


class CheckoutResponse(BaseModel):
    orders: List[CustomerOrderItem]
    total_charged: Decimal
    message: str


class CustomerRefundResponse(BaseModel):
    order_id: int
    status: str
    refunded_amount: Decimal
    message: str


class StorePolicyItem(BaseModel):
    id: int
    vendor_id: int
    vendor_name: str
    policy_type: str
    title: str
    content: str


class NotificationItem(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    order_id: Optional[int]
    title: str
    message: str
    event_type: str
    is_read: bool
    created_at: datetime


class NotificationListResponse(BaseModel):
    unread_count: int
    notifications: List[NotificationItem]


# --- Customer Auth ---


@router.post("/auth/register", response_model=CustomerAuthResponse, status_code=status.HTTP_201_CREATED)
async def register_customer(
    payload: CustomerRegisterRequest,
    db: AsyncSession = Depends(get_db),
):
    existing = await db.execute(select(Customer).where(Customer.email == payload.email.lower()))
    if existing.scalar_one_or_none() is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="An account with this email already exists.",
        )

    customer = Customer(
        full_name=payload.full_name.strip(),
        email=payload.email.lower(),
        hashed_password=hash_password(payload.password),
    )
    db.add(customer)
    await db.commit()
    await db.refresh(customer)

    token = create_customer_token(customer.id, customer.email, customer.full_name)
    return CustomerAuthResponse(
        access_token=token,
        customer=CustomerProfileResponse.model_validate(customer),
    )


@router.post("/auth/login", response_model=CustomerAuthResponse)
async def login_customer(
    payload: CustomerLoginRequest,
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(select(Customer).where(Customer.email == payload.email.lower()))
    customer = result.scalar_one_or_none()
    if customer is None or not verify_password(payload.password, customer.hashed_password):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password.",
        )

    token = create_customer_token(customer.id, customer.email, customer.full_name)
    return CustomerAuthResponse(
        access_token=token,
        customer=CustomerProfileResponse.model_validate(customer),
    )


@router.get("/auth/me", response_model=CustomerProfileResponse)
async def get_customer_profile(customer: Customer = Depends(get_current_customer)):
    return customer


# --- Public Storefront Browsing ---


@router.get("/vendors", response_model=List[StoreVendorItem])
async def list_public_vendors(db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(Vendor).order_by(Vendor.id.asc()))
    vendors = result.scalars().all()
    return [StoreVendorItem(id=v.id, name=v.name, slug=v.slug) for v in vendors]


@router.get("/products", response_model=List[StoreProductItem])
async def list_storefront_products(
    vendor_id: Optional[int] = Query(default=None),
    category: Optional[str] = Query(default=None),
    q: Optional[str] = Query(default=None),
    min_price: Optional[Decimal] = Query(default=None, ge=0),
    max_price: Optional[Decimal] = Query(default=None, ge=0),
    min_rating: Optional[float] = Query(default=None, ge=0, le=5),
    in_stock_only: bool = Query(default=False),
    sort_by: Optional[str] = Query(default=None),
    limit: Optional[int] = Query(default=None, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
):
    stmt = (
        select(Product)
        .options(selectinload(Product.vendor))
        .where(Product.is_active.is_(True))
        .order_by(Product.id.asc())
    )
    if vendor_id is not None:
        stmt = stmt.where(Product.vendor_id == vendor_id)
    if category:
        stmt = stmt.where(Product.category.ilike(f"%{category.strip()}%"))
    if min_price is not None:
        stmt = stmt.where(Product.price >= min_price)
    if max_price is not None:
        stmt = stmt.where(Product.price <= max_price)
    if in_stock_only:
        stmt = stmt.where(Product.stock_quantity > 0)
    if q:
        terms = [t.strip() for t in q.strip().split() if t.strip()]
        for term in terms[:5]:
            like_q = f"%{term}%"
            stmt = stmt.where(
                Product.name.ilike(like_q)
                | Product.description.ilike(like_q)
                | Product.sku.ilike(like_q)
                | Product.category.ilike(like_q)
            )

    result = await db.execute(stmt)
    products = result.scalars().all()

    # Single aggregate query for live avg_rating & review_count across all products
    rating_rows = (
        await db.execute(
            select(
                ProductReview.product_id,
                func.avg(ProductReview.rating),
                func.count(ProductReview.id),
            )
            .where(ProductReview.is_visible.is_(True))
            .group_by(ProductReview.product_id)
        )
    ).all()
    rating_map = {
        int(pid): (round(float(avg_val), 1), int(cnt))
        for pid, avg_val, cnt in rating_rows
    }

    items = [
        StoreProductItem(
            id=p.id,
            public_id=p.public_id,
            vendor_id=p.vendor_id,
            vendor_name=p.vendor.name,
            sku=p.sku,
            name=p.name,
            description=p.description,
            category=p.category,
            image_url=p.image_url,
            mrp=p.mrp or p.price,
            discount_percent=p.discount_percent or 0,
            price=p.price,
            stock_quantity=p.stock_quantity,
            avg_rating=rating_map.get(p.id, (0.0, 0))[0],
            review_count=rating_map.get(p.id, (0.0, 0))[1],
        )
        for p in products
    ]

    if min_rating is not None:
        items = [i for i in items if i.avg_rating >= min_rating]

    if sort_by == "price_asc":
        items.sort(key=lambda i: Decimal(i.price))
    elif sort_by == "price_desc":
        items.sort(key=lambda i: Decimal(i.price), reverse=True)
    elif sort_by == "rating_desc":
        items.sort(key=lambda i: (i.avg_rating, i.review_count), reverse=True)
    elif sort_by == "discount_desc":
        items.sort(key=lambda i: i.discount_percent, reverse=True)

    if limit is not None:
        items = items[:limit]

    return items


@router.get("/products/{identifier}", response_model=StoreProductDetailResponse)
async def get_storefront_product_detail(
    identifier: str,
    db: AsyncSession = Depends(get_db),
):
    stmt = (
        select(Product)
        .options(selectinload(Product.vendor))
        .where(Product.is_active.is_(True))
    )
    if identifier.isdigit():
        stmt = stmt.where(
            (Product.public_id == identifier) | (Product.id == int(identifier))
        )
    else:
        stmt = stmt.where(Product.public_id == identifier)

    res = await db.execute(stmt)
    p = res.scalar_one_or_none()
    if p is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Product not found.",
        )

    pol_res = await db.execute(
        select(Policy)
        .options(selectinload(Policy.vendor))
        .where(Policy.vendor_id == p.vendor_id)
        .order_by(Policy.id.asc())
    )
    policies = [
        StorePolicyItem(
            id=pol.id,
            vendor_id=pol.vendor_id,
            vendor_name=pol.vendor.name,
            policy_type=pol.policy_type,
            title=pol.title,
            content=pol.content,
        )
        for pol in pol_res.scalars().all()
    ]

    agg = (
        await db.execute(
            select(func.avg(ProductReview.rating), func.count(ProductReview.id)).where(
                ProductReview.product_id == p.id,
                ProductReview.is_visible.is_(True),
            )
        )
    ).one()
    avg_rating = round(float(agg[0]), 1) if agg[0] is not None else 0.0
    review_count = int(agg[1] or 0)

    return StoreProductDetailResponse(
        id=p.id,
        public_id=p.public_id,
        vendor_id=p.vendor_id,
        vendor_name=p.vendor.name,
        sku=p.sku,
        name=p.name,
        description=p.description,
        category=p.category,
        image_url=p.image_url,
        mrp=p.mrp or p.price,
        discount_percent=p.discount_percent or 0,
        price=p.price,
        stock_quantity=p.stock_quantity,
        avg_rating=avg_rating,
        review_count=review_count,
        policies=policies,
    )


async def _resolve_public_product(db: AsyncSession, identifier: str) -> Product:
    stmt = (
        select(Product)
        .options(selectinload(Product.vendor))
        .where(Product.is_active.is_(True))
    )
    if identifier.isdigit():
        stmt = stmt.where(
            (Product.public_id == identifier) | (Product.id == int(identifier))
        )
    else:
        stmt = stmt.where(Product.public_id == identifier)
    p = (await db.execute(stmt)).scalar_one_or_none()
    if p is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Product not found.",
        )
    return p


@router.get(
    "/products/{identifier}/reviews",
    response_model=StoreProductReviewsResponse,
)
async def list_public_product_reviews(
    identifier: str,
    rating: Optional[int] = Query(default=None, ge=1, le=5),
    sentiment: Optional[str] = Query(default=None),
    limit: int = Query(default=30, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    db: AsyncSession = Depends(get_db),
):
    from collections import Counter

    product = await _resolve_public_product(db, identifier)

    # Full summary across all visible reviews for this product
    all_rows = (
        await db.execute(
            select(ProductReview)
            .where(
                ProductReview.product_id == product.id,
                ProductReview.is_visible.is_(True),
            )
            .order_by(desc(ProductReview.created_at), desc(ProductReview.id))
        )
    ).scalars().all()

    total = len(all_rows)
    star_dist = {str(s): 0 for s in range(5, 0, -1)}
    sent_dist = {"positive": 0, "neutral": 0, "negative": 0}
    tag_counter: Counter[str] = Counter()

    for r in all_rows:
        star_dist[str(max(1, min(5, r.rating)))] += 1
        sent_dist[r.sentiment] = sent_dist.get(r.sentiment, 0) + 1
        for t in (r.sentiment_tags or "").split(","):
            clean = t.strip()
            if clean:
                tag_counter[clean] += 1

    avg_rating = round(sum(r.rating for r in all_rows) / total, 1) if total > 0 else 0.0

    filtered = all_rows
    if rating is not None:
        filtered = [r for r in filtered if r.rating == rating]
    if sentiment:
        s_clean = sentiment.lower().strip()
        filtered = [r for r in filtered if r.sentiment == s_clean]

    page = filtered[offset : offset + limit]
    serialized = [
        StoreReviewItem(
            id=r.id,
            product_id=r.product_id,
            customer_name=r.customer_name,
            rating=r.rating,
            title=r.title,
            comment=r.comment,
            sentiment=r.sentiment,
            sentiment_score=r.sentiment_score,
            sentiment_tags=[t.strip() for t in (r.sentiment_tags or "").split(",") if t.strip()],
            verified_purchase=r.verified_purchase,
            vendor_reply=r.vendor_reply,
            vendor_replied_at=r.vendor_replied_at,
            created_at=r.created_at,
        )
        for r in page
    ]

    return StoreProductReviewsResponse(
        product_id=product.id,
        product_public_id=product.public_id,
        product_name=product.name,
        avg_rating=avg_rating,
        total_reviews=total,
        star_distribution=star_dist,
        sentiment_breakdown=sent_dist,
        top_tags=[{"tag": t, "count": c} for t, c in tag_counter.most_common(5)],
        reviews=serialized,
    )


@router.post(
    "/products/{identifier}/reviews",
    response_model=StoreReviewItem,
    status_code=status.HTTP_201_CREATED,
)
async def create_storefront_review(
    identifier: str,
    payload: StoreReviewCreateRequest,
    customer: Customer = Depends(get_current_customer),
    db: AsyncSession = Depends(get_db),
):
    product = await _resolve_public_product(db, identifier)

    # Automatically check if shopper actually purchased this product for Verified Purchase badge
    vp_res = await db.execute(
        select(OrderItem.id)
        .join(Order, OrderItem.order_id == Order.id)
        .where(
            Order.customer_email == customer.email,
            OrderItem.product_id == product.id,
            Order.status.in_(["paid", "shipped", "delivered"]),
        )
        .limit(1)
    )
    verified = vp_res.scalar_one_or_none() is not None

    sentiment_label, sentiment_score, sentiment_tags = analyze_review_sentiment(
        payload.rating, payload.title, payload.comment
    )

    review = ProductReview(
        vendor_id=product.vendor_id,
        product_id=product.id,
        customer_name=customer.full_name,
        customer_email=customer.email,
        rating=payload.rating,
        title=payload.title.strip(),
        comment=payload.comment.strip(),
        sentiment=sentiment_label,
        sentiment_score=sentiment_score,
        sentiment_tags=sentiment_tags,
        verified_purchase=verified,
        is_visible=True,
    )
    db.add(review)
    await db.commit()
    await db.refresh(review)

    # Notify seller in real time (highlight negative <=2★ reviews as urgent alerts)
    is_neg = review.rating <= 2 or review.sentiment == "negative"
    await create_and_push_vendor_notification(
        db,
        vendor_id=product.vendor_id,
        order_id=None,
        title=(
            f"Low Rating Alert ({review.rating}★) • {product.name}"
            if is_neg
            else f"New {review.rating}★ Review • {product.name}"
        ),
        message=f"{customer.full_name}: \"{review.title}\" ({review.sentiment.capitalize()} sentiment)",
        event_type="negative_review" if is_neg else "new_review",
    )

    return StoreReviewItem(
        id=review.id,
        product_id=review.product_id,
        customer_name=review.customer_name,
        rating=review.rating,
        title=review.title,
        comment=review.comment,
        sentiment=review.sentiment,
        sentiment_score=review.sentiment_score,
        sentiment_tags=[t.strip() for t in (review.sentiment_tags or "").split(",") if t.strip()],
        verified_purchase=review.verified_purchase,
        vendor_reply=review.vendor_reply,
        vendor_replied_at=review.vendor_replied_at,
        created_at=review.created_at,
    )


@router.get("/policies", response_model=List[StorePolicyItem])
async def list_storefront_policies(
    vendor_id: Optional[int] = Query(default=None),
    db: AsyncSession = Depends(get_db),
):
    stmt = (
        select(Policy)
        .options(selectinload(Policy.vendor))
        .order_by(Policy.vendor_id.asc(), Policy.id.asc())
    )
    if vendor_id is not None:
        stmt = stmt.where(Policy.vendor_id == vendor_id)
    result = await db.execute(stmt)
    rows = result.scalars().all()
    return [
        StorePolicyItem(
            id=pol.id,
            vendor_id=pol.vendor_id,
            vendor_name=pol.vendor.name,
            policy_type=pol.policy_type,
            title=pol.title,
            content=pol.content,
        )
        for pol in rows
    ]


# --- Authenticated Multi-Item Cart Checkout, Order Tracking & Entire-Order Refund ---


@router.post("/checkout", response_model=CheckoutResponse, status_code=status.HTTP_201_CREATED)
async def checkout_cart(
    payload: StoreCheckoutRequest,
    customer: Customer = Depends(get_current_customer),
    db: AsyncSession = Depends(get_db),
):
    """Create a single multi-item Order per store (preserving strict vendor isolation),
    with all cart items from that store stored as OrderItem line items.
    """
    # Merge duplicate product_ids if sent in cart
    qty_by_product: dict[int, int] = defaultdict(int)
    for item in payload.items:
        qty_by_product[item.product_id] += item.quantity

    # Validate stock & group items by vendor_id
    items_by_vendor: dict[int, list[tuple[Product, int]]] = defaultdict(list)
    for prod_id, qty in qty_by_product.items():
        res = await db.execute(
            select(Product)
            .options(selectinload(Product.vendor))
            .where(Product.id == prod_id, Product.is_active.is_(True))
        )
        product = res.scalar_one_or_none()
        if product is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Product #{prod_id} is no longer available.",
            )
        if product.stock_quantity < qty:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Only {product.stock_quantity} unit(s) left in stock for '{product.name}'.",
            )
        items_by_vendor[product.vendor_id].append((product, qty))

    created_orders: List[CustomerOrderItem] = []
    grand_total = Decimal("0.00")
    notif_queue: list[tuple[int, str, Decimal, int]] = []

    for vendor_id, vendor_items in items_by_vendor.items():
        vendor = vendor_items[0][0].vendor
        order_total = Decimal("0.00")
        total_units = 0

        for prod, qty in vendor_items:
            prod.stock_quantity -= qty
            order_total += (prod.price * qty).quantize(Decimal("0.01"))
            total_units += qty

        order = Order(
            vendor_id=vendor_id,
            product_id=vendor_items[0][0].id,
            customer_name=customer.full_name,
            customer_email=customer.email,
            quantity=total_units,
            total_amount=order_total,
            status="paid",
            notes=payload.notes,
        )
        db.add(order)
        await db.flush()

        line_responses: List[CustomerOrderLineItem] = []
        for prod, qty in vendor_items:
            line_total = (prod.price * qty).quantize(Decimal("0.01"))
            oi = OrderItem(
                order_id=order.id,
                vendor_id=vendor_id,
                product_id=prod.id,
                product_name=prod.name,
                product_sku=prod.sku,
                unit_price=prod.price,
                quantity=qty,
                line_total=line_total,
            )
            db.add(oi)
            await db.flush()
            line_responses.append(
                CustomerOrderLineItem(
                    id=oi.id,
                    product_id=oi.product_id,
                    product_name=oi.product_name,
                    product_sku=oi.product_sku,
                    unit_price=oi.unit_price,
                    quantity=oi.quantity,
                    line_total=oi.line_total,
                )
            )

        txn_id = f"txn_{uuid.uuid4().hex[:14]}"
        db.add(
            Payment(
                vendor_id=vendor_id,
                order_id=order.id,
                transaction_id=txn_id,
                amount=order_total,
                currency="INR",
                payment_method=payload.payment_method,
                status="succeeded",
            )
        )

        vendor.balance = (vendor.balance + order_total).quantize(Decimal("0.01"))
        grand_total += order_total
        item_names = [li.product_name for li in line_responses]
        low_stock_hits = [
            (prod.name, prod.sku, prod.stock_quantity)
            for prod, _ in vendor_items
            if prod.stock_quantity <= 5
        ]
        notif_queue.append(
            (order.id, vendor_id, vendor.name, order_total, total_units, item_names, low_stock_hits)
        )

        created_orders.append(
            CustomerOrderItem(
                id=order.id,
                vendor_id=vendor_id,
                vendor_name=vendor.name,
                quantity=total_units,
                total_amount=order_total,
                status=order.status,
                transaction_id=txn_id,
                notes=order.notes,
                created_at=order.created_at or datetime.now(),
                items=line_responses,
            )
        )

    await db.commit()

    # Persist & push WebSocket notifications for shopper + seller (including low-stock alerts)
    for oid, vid, vname, amt, units, item_names, low_stock_hits in notif_queue:
        code = format_order_code(oid)
        item_summary = summarize_product_names(item_names)
        await create_and_push_notification(
            db,
            customer_email=customer.email,
            order_id=oid,
            title=f"Order Confirmed • {item_summary}",
            message=f"{code} from {vname} confirmed ({units} unit(s) • ₹{amt:,.0f}).",
            event_type="order_placed",
        )
        await create_and_push_vendor_notification(
            db,
            vendor_id=vid,
            order_id=oid,
            title=f"New Order • {item_summary}",
            message=f"{customer.full_name} placed {code} ({units} unit(s) • ₹{amt:,.0f}).",
            event_type="new_order",
        )
        for pname, psku, qty_left in low_stock_hits:
            await create_and_push_vendor_notification(
                db,
                vendor_id=vid,
                order_id=None,
                title=f"Low Stock Alert • {pname}",
                message=f"Only {qty_left} unit(s) remaining after {code} ({psku}).",
                event_type="low_stock",
            )

    order_word = "order" if len(created_orders) == 1 else "orders"
    return CheckoutResponse(
        orders=created_orders,
        total_charged=grand_total,
        message=f"Payment confirmed! Placed {len(created_orders)} {order_word} totaling ₹{grand_total:,.2f}.",
    )


@router.get("/orders", response_model=List[CustomerOrderItem])
async def list_my_customer_orders(
    customer: Customer = Depends(get_current_customer),
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(
        select(Order)
        .options(
            selectinload(Order.vendor),
            selectinload(Order.payments),
            selectinload(Order.items),
        )
        .where(Order.customer_email == customer.email)
        .order_by(Order.id.desc())
    )
    orders = result.scalars().all()

    items: List[CustomerOrderItem] = []
    for o in orders:
        txn_id = o.payments[0].transaction_id if o.payments else None
        line_items = [
            CustomerOrderLineItem(
                id=li.id,
                product_id=li.product_id,
                product_name=li.product_name,
                product_sku=li.product_sku,
                unit_price=li.unit_price,
                quantity=li.quantity,
                line_total=li.line_total,
            )
            for li in o.items
        ]
        items.append(
            CustomerOrderItem(
                id=o.id,
                vendor_id=o.vendor_id,
                vendor_name=o.vendor.name if o.vendor else "Store",
                quantity=o.quantity,
                total_amount=o.total_amount,
                status=o.status,
                transaction_id=txn_id,
                notes=o.notes,
                created_at=o.created_at,
                items=line_items,
            )
        )
    return items


@router.post("/orders/{id}/refund", response_model=CustomerRefundResponse)
async def customer_refund_my_order(
    id: int,
    customer: Customer = Depends(get_current_customer),
    db: AsyncSession = Depends(get_db),
):
    """Refund an ENTIRE eligible order belonging strictly to the signed-in shopper."""
    result = await db.execute(
        select(Order)
        .options(
            selectinload(Order.vendor),
            selectinload(Order.payments),
            selectinload(Order.items),
        )
        .where(Order.id == id, Order.customer_email == customer.email)
    )
    order = result.scalar_one_or_none()
    if order is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Order #{id} was not found in your account.",
        )
    if order.status == "refunded":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Order #{id} has already been refunded.",
        )
    if order.status not in ("paid", "shipped", "delivered"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Order #{id} cannot be refunded in status '{order.status}'.",
        )

    order.status = "refunded"
    for pmt in order.payments:
        if pmt.status == "succeeded":
            pmt.status = "refunded"

    if order.vendor is not None:
        order.vendor.balance = (order.vendor.balance - order.total_amount).quantize(Decimal("0.01"))

    # Restore stock for EVERY line item in the order
    if order.items:
        for li in order.items:
            if li.product_id is not None:
                prod_res = await db.execute(select(Product).where(Product.id == li.product_id))
                prod = prod_res.scalar_one_or_none()
                if prod is not None:
                    prod.stock_quantity += li.quantity
    elif order.product_id is not None:
        prod_res = await db.execute(select(Product).where(Product.id == order.product_id))
        prod = prod_res.scalar_one_or_none()
        if prod is not None:
            prod.stock_quantity += order.quantity

    await db.commit()

    code = format_order_code(order.id)
    item_summary = summarize_product_names([li.product_name for li in order.items])
    await create_and_push_notification(
        db,
        customer_email=customer.email,
        order_id=order.id,
        title=f"Refund Issued • {item_summary}",
        message=f"Full refund of ₹{order.total_amount:,.0f} for {item_summary} ({code}) has been processed.",
        event_type="order_refunded",
    )

    return CustomerRefundResponse(
        order_id=order.id,
        status="refunded",
        refunded_amount=order.total_amount,
        message=f"Full refund of ₹{order.total_amount:,.0f} for {item_summary} ({code}) has been processed.",
    )


# --- Customer Notifications REST + Live WebSocket ---


@router.get("/notifications", response_model=NotificationListResponse)
async def list_customer_notifications(
    customer: Customer = Depends(get_current_customer),
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(
        select(Notification)
        .where(Notification.customer_email == customer.email)
        .order_by(desc(Notification.id))
        .limit(30)
    )
    rows = list(result.scalars().all())
    unread_res = await db.execute(
        select(func.count())
        .select_from(Notification)
        .where(
            Notification.customer_email == customer.email,
            Notification.is_read.is_(False),
        )
    )
    unread = int(unread_res.scalar() or 0)
    return NotificationListResponse(
        unread_count=unread,
        notifications=[NotificationItem.model_validate(r) for r in rows],
    )


@router.post("/notifications/read-all")
async def mark_all_notifications_read(
    customer: Customer = Depends(get_current_customer),
    db: AsyncSession = Depends(get_db),
):
    await db.execute(
        update(Notification)
        .where(
            Notification.customer_email == customer.email,
            Notification.is_read.is_(False),
        )
        .values(is_read=True)
    )
    await db.commit()
    return {"ok": True}


@ws_router.websocket("/ws/notifications")
async def customer_notifications_ws(websocket: WebSocket, token: str = Query(...)):
    """Real-time WebSocket stream for authenticated shopper order & status notifications."""
    try:
        payload = decode_access_token(token)
        if payload.get("role") != "customer" or not payload.get("email"):
            await websocket.close(code=4401)
            return
        email = str(payload["email"]).lower()
    except Exception:
        await websocket.close(code=4401)
        return

    await notification_hub.connect(email, websocket)
    try:
        while True:
            # Keep-alive listener (handles client ping/text cleanly)
            await websocket.receive_text()
    except WebSocketDisconnect:
        notification_hub.disconnect(email, websocket)
    except Exception:
        notification_hub.disconnect(email, websocket)


# --- Seller Notifications REST + Live WebSocket ---


@router.get(
    "/vendor-notifications",
    response_model=NotificationListResponse,
    include_in_schema=False,
)
async def list_vendor_notifications(
    vendor: Vendor = Depends(get_current_vendor),
    db: AsyncSession = Depends(get_db),
):
    channel = f"vendor:{vendor.id}"
    result = await db.execute(
        select(Notification)
        .where(Notification.customer_email == channel)
        .order_by(desc(Notification.id))
        .limit(35)
    )
    rows = list(result.scalars().all())
    unread_res = await db.execute(
        select(func.count())
        .select_from(Notification)
        .where(
            Notification.customer_email == channel,
            Notification.is_read.is_(False),
        )
    )
    unread = int(unread_res.scalar() or 0)
    return NotificationListResponse(
        unread_count=unread,
        notifications=[NotificationItem.model_validate(r) for r in rows],
    )


@router.post("/vendor-notifications/read-all", include_in_schema=False)
async def mark_all_vendor_notifications_read(
    vendor: Vendor = Depends(get_current_vendor),
    db: AsyncSession = Depends(get_db),
):
    channel = f"vendor:{vendor.id}"
    await db.execute(
        update(Notification)
        .where(
            Notification.customer_email == channel,
            Notification.is_read.is_(False),
        )
        .values(is_read=True)
    )
    await db.commit()
    return {"ok": True}


@ws_router.websocket("/ws/vendor-notifications")
async def vendor_notifications_ws(websocket: WebSocket, token: str = Query(...)):
    """Real-time WebSocket stream for authenticated seller alerts (new orders, low stock, product events)."""
    try:
        payload = decode_access_token(token)
        vendor_id = payload.get("vendor_id")
        if not vendor_id:
            await websocket.close(code=4401)
            return
        channel = f"vendor:{int(vendor_id)}"
    except Exception:
        await websocket.close(code=4401)
        return

    await notification_hub.connect(channel, websocket)
    try:
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        notification_hub.disconnect(channel, websocket)
    except Exception:
        notification_hub.disconnect(channel, websocket)


# --- Customer Stock & Price-Drop Alerts ---


class ProductAlertCreateRequest(BaseModel):
    product_id: int = Field(..., ge=1)
    alert_type: Literal["price_drop", "back_in_stock"] = Field(...)
    target_price: Optional[Decimal] = Field(default=None, gt=0)


class ProductAlertItem(BaseModel):
    id: int
    product_id: int
    product_public_id: str
    product_name: str
    product_sku: str
    current_price: Decimal
    current_stock: int
    alert_type: str
    target_price: Optional[Decimal] = None
    baseline_price: Decimal
    is_active: bool
    triggered_at: Optional[datetime] = None
    created_at: datetime


def _serialize_alert(a: ProductAlert) -> ProductAlertItem:
    return ProductAlertItem(
        id=a.id,
        product_id=a.product_id,
        product_public_id=a.product.public_id if a.product else "",
        product_name=a.product.name if a.product else "Product",
        product_sku=a.product.sku if a.product else "",
        current_price=a.product.price if a.product else a.baseline_price,
        current_stock=a.product.stock_quantity if a.product else 0,
        alert_type=a.alert_type,
        target_price=a.target_price,
        baseline_price=a.baseline_price,
        is_active=a.is_active,
        triggered_at=a.triggered_at,
        created_at=a.created_at,
    )


@router.get("/alerts", response_model=List[ProductAlertItem])
async def list_customer_alerts(
    customer: Customer = Depends(get_current_customer),
    db: AsyncSession = Depends(get_db),
):
    res = await db.execute(
        select(ProductAlert)
        .options(selectinload(ProductAlert.product))
        .where(ProductAlert.customer_email == customer.email.lower())
        .order_by(desc(ProductAlert.is_active), desc(ProductAlert.created_at))
    )
    return [_serialize_alert(a) for a in res.scalars().all()]


@router.post("/alerts", response_model=ProductAlertItem, status_code=status.HTTP_201_CREATED)
async def create_customer_alert(
    payload: ProductAlertCreateRequest,
    customer: Customer = Depends(get_current_customer),
    db: AsyncSession = Depends(get_db),
):
    prod = (
        await db.execute(
            select(Product).where(Product.id == payload.product_id, Product.is_active.is_(True))
        )
    ).scalar_one_or_none()
    if prod is None:
        raise HTTPException(status_code=404, detail="Product not found.")

    if payload.alert_type == "back_in_stock" and prod.stock_quantity > 0:
        raise HTTPException(
            status_code=400,
            detail=f"{prod.name} is currently in stock ({prod.stock_quantity} units available) — no restock alert needed!",
        )

    email = customer.email.lower()
    existing = (
        await db.execute(
            select(ProductAlert)
            .options(selectinload(ProductAlert.product))
            .where(
                ProductAlert.customer_email == email,
                ProductAlert.product_id == prod.id,
                ProductAlert.alert_type == payload.alert_type,
                ProductAlert.is_active.is_(True),
            )
        )
    ).scalar_one_or_none()

    if existing is not None:
        existing.target_price = payload.target_price if payload.alert_type == "price_drop" else None
        existing.baseline_price = prod.price
        await db.commit()
        await db.refresh(existing)
        return _serialize_alert(existing)

    alert = ProductAlert(
        customer_email=email,
        product_id=prod.id,
        alert_type=payload.alert_type,
        target_price=payload.target_price if payload.alert_type == "price_drop" else None,
        baseline_price=prod.price,
        is_active=True,
    )
    db.add(alert)
    await db.commit()

    loaded = (
        await db.execute(
            select(ProductAlert)
            .options(selectinload(ProductAlert.product))
            .where(ProductAlert.id == alert.id)
        )
    ).scalar_one()
    return _serialize_alert(loaded)


@router.delete("/alerts/{alert_id}")
async def delete_customer_alert(
    alert_id: int,
    customer: Customer = Depends(get_current_customer),
    db: AsyncSession = Depends(get_db),
):
    alert = (
        await db.execute(
            select(ProductAlert).where(
                ProductAlert.id == alert_id,
                ProductAlert.customer_email == customer.email.lower(),
            )
        )
    ).scalar_one_or_none()
    if alert is None:
        raise HTTPException(status_code=404, detail="Alert not found.")
    await db.delete(alert)
    await db.commit()
    return {"deleted": True, "alert_id": alert_id}
