from datetime import datetime
from decimal import Decimal
from typing import List, Literal, Optional

from pydantic import BaseModel, ConfigDict, EmailStr, Field


# --- Vendors & Auth ---


class VendorRegisterRequest(BaseModel):
    vendor_name: str = Field(..., min_length=2, max_length=120, description="Display name of the vendor store.")
    slug: str = Field(..., min_length=2, max_length=80, pattern=r"^[a-z0-9-]+$", description="URL-safe unique vendor identifier (lowercase letters, digits, hyphens).")
    contact_email: EmailStr = Field(..., description="Primary contact and admin login email for the vendor.")
    admin_name: str = Field(..., min_length=2, max_length=120, description="Full name of the initial vendor administrator.")
    password: str = Field(..., min_length=6, max_length=128, description="Password for the vendor admin account.")


class LoginRequest(BaseModel):
    email: EmailStr = Field(..., description="Registered vendor user email address.")
    password: str = Field(..., description="Account password.")


class VendorResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int = Field(..., description="Unique vendor tenant ID.")
    name: str = Field(..., description="Vendor store name.")
    slug: str = Field(..., description="Unique vendor slug.")
    contact_email: str = Field(..., description="Vendor contact email.")
    balance: Decimal = Field(..., description="Current net revenue balance in USD.")
    created_at: datetime = Field(..., description="Timestamp when the vendor was created.")


class AuthTokenResponse(BaseModel):
    access_token: str = Field(..., description="Signed JWT access token scoped to the vendor tenant.")
    token_type: str = Field(default="bearer", description="OAuth2 token type.")
    vendor_id: int = Field(..., description="Authenticated vendor tenant ID.")
    vendor_name: str = Field(..., description="Authenticated vendor store name.")


# --- Products ---


class ProductCreateRequest(BaseModel):
    sku: str = Field(..., min_length=2, max_length=64, description="Unique Stock Keeping Unit code within this vendor.")
    name: str = Field(..., min_length=2, max_length=200, description="Product display name.")
    description: str = Field(..., min_length=5, description="Detailed product description and specifications.")
    category: str = Field(..., min_length=2, max_length=100, description="Product category (e.g., Cookware, Small Appliances).")
    image_url: Optional[str] = Field(default=None, max_length=500, description="Product image URL or local static path.")
    mrp: Optional[Decimal] = Field(default=None, gt=0, description="Maximum Retail Price (MRP) in INR.")
    discount_percent: int = Field(default=0, ge=0, le=95, description="Discount percentage (0-95).")
    price: Decimal = Field(..., gt=0, description="Final display selling price in INR.")
    stock_quantity: int = Field(..., ge=0, description="Initial available inventory count.")


class ProductStockUpdateRequest(BaseModel):
    stock_quantity: int = Field(..., ge=0, description="New exact stock quantity for the product.")


class ProductUpdateRequest(BaseModel):
    name: Optional[str] = Field(default=None, min_length=2, max_length=200, description="Updated product display name.")
    description: Optional[str] = Field(default=None, min_length=5, description="Updated product description and specifications.")
    category: Optional[str] = Field(default=None, min_length=2, max_length=100, description="Updated product category.")
    image_url: Optional[str] = Field(default=None, max_length=500, description="Updated product image URL.")
    mrp: Optional[Decimal] = Field(default=None, gt=0, description="Updated MRP in INR.")
    discount_percent: Optional[int] = Field(default=None, ge=0, le=95, description="Updated discount percentage (0-95).")
    price: Optional[Decimal] = Field(default=None, gt=0, description="Updated display selling price in INR.")
    stock_quantity: Optional[int] = Field(default=None, ge=0, description="Updated inventory stock quantity.")


class ProductResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int = Field(..., description="Unique product ID.")
    public_id: str = Field(..., description="Auto-generated unique public URL identifier for the product.")
    vendor_id: int = Field(..., description="Owning vendor tenant ID.")
    sku: str = Field(..., description="Product SKU code.")
    name: str = Field(..., description="Product name.")
    description: str = Field(..., description="Product description.")
    category: str = Field(..., description="Product category.")
    image_url: Optional[str] = Field(default=None, description="Product image URL.")
    mrp: Optional[Decimal] = Field(default=None, description="Maximum Retail Price (MRP) in INR.")
    discount_percent: int = Field(default=0, description="Discount percentage.")
    price: Decimal = Field(..., description="Display selling price in INR.")
    stock_quantity: int = Field(..., description="Current inventory count.")
    reorder_point: int = Field(default=10, description="Low-stock reorder threshold.")
    cost_price: Optional[Decimal] = Field(default=None, description="Wholesale unit cost price in INR.")
    preferred_supplier_id: Optional[int] = Field(default=None, description="Preferred wholesale supplier ID.")
    is_active: bool = Field(..., description="Whether the product is active in the catalog.")
    created_at: datetime = Field(..., description="Creation timestamp.")


class DeleteResponse(BaseModel):
    deleted: bool = Field(..., description="Confirmation flag indicating deletion succeeded.")
    product_id: int = Field(..., description="ID of the deleted product.")
    message: str = Field(..., description="Human-readable deletion summary.")


# --- Orders & Payments ---


class OrderCreateRequest(BaseModel):
    product_id: int = Field(..., description="ID of the vendor-owned product being ordered.")
    customer_name: str = Field(..., min_length=2, max_length=120, description="Full name of the customer.")
    customer_email: EmailStr = Field(..., description="Customer email address.")
    quantity: int = Field(..., ge=1, description="Number of units ordered.")
    notes: Optional[str] = Field(default=None, description="Optional customer delivery or order note.")


class OrderStatusUpdateRequest(BaseModel):
    status: Literal["paid", "shipped", "delivered"] = Field(
        ...,
        description="Updated order fulfillment status: 'paid' (Confirmed), 'shipped' (In Transit), or 'delivered'.",
    )


class PaymentChargeRequest(BaseModel):
    order_id: int = Field(..., description="ID of the pending vendor-owned order to charge.")
    payment_method: str = Field(default="card_dummy", max_length=50, description="Dummy payment method label (e.g., card_dummy, ach_dummy).")


class PaymentResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int = Field(..., description="Unique payment record ID.")
    vendor_id: int = Field(..., description="Owning vendor tenant ID.")
    order_id: int = Field(..., description="Associated order ID.")
    transaction_id: str = Field(..., description="Generated dummy processor transaction ID (e.g., txn_...).")
    amount: Decimal = Field(..., description="Charged amount in USD.")
    currency: str = Field(..., description="Currency code (USD).")
    payment_method: str = Field(..., description="Payment method used.")
    status: str = Field(..., description="Payment status: succeeded, refunded, or failed.")
    created_at: datetime = Field(..., description="Payment creation timestamp.")


class OrderLineItemResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int = Field(..., description="Unique order line item ID.")
    product_id: Optional[int] = Field(None, description="Product ID.")
    product_name: str = Field(..., description="Product name at purchase time.")
    product_sku: str = Field(..., description="Product SKU at purchase time.")
    unit_price: Decimal = Field(..., description="Unit price in USD.")
    quantity: int = Field(..., description="Quantity ordered for this line item.")
    line_total: Decimal = Field(..., description="Line subtotal in USD.")


class OrderResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int = Field(..., description="Unique order ID.")
    vendor_id: int = Field(..., description="Owning vendor tenant ID.")
    product_id: Optional[int] = Field(None, description="Primary ordered product ID (null if product was later deleted).")
    customer_name: str = Field(..., description="Customer full name.")
    customer_email: str = Field(..., description="Customer email.")
    quantity: int = Field(..., description="Total units across all line items in this order.")
    total_amount: Decimal = Field(..., description="Total order amount in USD.")
    status: str = Field(..., description="Order status: pending, paid, shipped, delivered, refunded, or cancelled.")
    notes: Optional[str] = Field(None, description="Optional customer order note.")
    created_at: datetime = Field(..., description="Order creation timestamp.")
    items: List[OrderLineItemResponse] = Field(default_factory=list, description="All product line items included in this order.")


class OrderDetailResponse(OrderResponse):
    payments: List[PaymentResponse] = Field(default_factory=list, description="Payment transactions associated with this order.")


class RefundResponse(BaseModel):
    order_id: int = Field(..., description="Refunded order ID.")
    status: str = Field(..., description="Updated order status ('refunded').")
    refunded_amount: Decimal = Field(..., description="Amount refunded in USD.")
    updated_vendor_balance: Decimal = Field(..., description="Vendor balance after deducting the refund.")
    message: str = Field(..., description="Human-readable refund confirmation.")


# --- Policies & Analytics ---


class PolicyResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int = Field(..., description="Unique policy ID.")
    vendor_id: int = Field(..., description="Owning vendor tenant ID.")
    policy_type: str = Field(..., description="Policy category (return, shipping, refund, warranty).")
    title: str = Field(..., description="Policy headline.")
    content: str = Field(..., description="Full policy rules text.")
    updated_at: datetime = Field(..., description="Last updated timestamp.")


class AnalyticsSummaryResponse(BaseModel):
    vendor_id: int = Field(..., description="Vendor tenant ID.")
    vendor_name: str = Field(..., description="Vendor store name.")
    current_balance: Decimal = Field(..., description="Current net balance in USD.")
    gross_paid_revenue: Decimal = Field(..., description="Sum of paid (non-refunded) order amounts in USD.")
    total_refunded_amount: Decimal = Field(..., description="Sum of refunded order amounts in USD.")
    total_orders: int = Field(..., description="Total number of orders for this vendor.")
    paid_orders: int = Field(..., description="Number of currently paid orders.")
    pending_orders: int = Field(..., description="Number of pending unpaid orders.")
    refunded_orders: int = Field(..., description="Number of refunded orders.")
    total_products: int = Field(..., description="Number of products in this vendor's catalog.")
    low_stock_products: int = Field(..., description="Number of products with stock_quantity <= 5.")


# --- Product Reviews & Sentiment ---


class ReviewReplyRequest(BaseModel):
    reply: str = Field(..., min_length=3, max_length=1500, description="Official seller response text to publish under the review.")


class ReviewVisibilityRequest(BaseModel):
    is_visible: bool = Field(..., description="Set false to hide a spam/abusive review from the public storefront, or true to restore.")


class VendorReviewResponse(BaseModel):
    id: int = Field(..., description="Unique review ID.")
    vendor_id: int = Field(..., description="Owning vendor tenant ID.")
    product_id: int = Field(..., description="Reviewed product ID.")
    product_name: str = Field(..., description="Reviewed product display name.")
    product_sku: str = Field(..., description="Reviewed product SKU.")
    product_image_url: Optional[str] = Field(default=None, description="Reviewed product thumbnail URL.")
    customer_name: str = Field(..., description="Reviewer full name.")
    customer_email: str = Field(..., description="Reviewer email address.")
    rating: int = Field(..., description="Star rating from 1 to 5.")
    title: str = Field(..., description="Short review headline.")
    comment: str = Field(..., description="Full customer review text.")
    sentiment: str = Field(..., description="Detected sentiment: positive, neutral, or negative.")
    sentiment_score: Decimal = Field(..., description="Sentiment polarity score from -1.00 to +1.00.")
    sentiment_tags: List[str] = Field(default_factory=list, description="Extracted commerce aspect tags.")
    verified_purchase: bool = Field(..., description="True if shopper has a real purchase record for this product.")
    is_visible: bool = Field(..., description="Whether the review is visible on the storefront.")
    vendor_reply: Optional[str] = Field(default=None, description="Official seller response if published.")
    vendor_replied_at: Optional[datetime] = Field(default=None, description="Timestamp of seller reply.")
    created_at: datetime = Field(..., description="Review submission timestamp.")


class ProductRatingBreakdown(BaseModel):
    product_id: int
    product_name: str
    product_sku: str
    avg_rating: float
    review_count: int
    negative_count: int


class ReviewSentimentSummaryResponse(BaseModel):
    vendor_id: int = Field(..., description="Vendor tenant ID.")
    total_reviews: int = Field(..., description="Total reviews across all vendor products.")
    avg_rating: float = Field(..., description="Average star rating (1.0 to 5.0).")
    positive_count: int = Field(..., description="Count of positive reviews.")
    neutral_count: int = Field(..., description="Count of neutral reviews.")
    negative_count: int = Field(..., description="Count of negative reviews.")
    positive_percent: float = Field(..., description="Percentage of positive reviews.")
    negative_percent: float = Field(..., description="Percentage of negative reviews.")
    unanswered_count: int = Field(..., description="Reviews without an official seller reply yet.")
    unanswered_negative_count: int = Field(..., description="Negative reviews still awaiting a seller reply.")
    star_distribution: dict[str, int] = Field(default_factory=dict, description="Count per star rating ('5' through '1').")
    top_aspect_tags: List[dict] = Field(default_factory=list, description="Most frequently mentioned review topics.")
    lowest_rated_products: List[ProductRatingBreakdown] = Field(default_factory=list, description="Products with lowest average rating needing attention.")
    top_rated_products: List[ProductRatingBreakdown] = Field(default_factory=list, description="Highest-rated products in this store.")


class ReviewDeleteResponse(BaseModel):
    deleted: bool = Field(..., description="True when review deletion succeeded.")
    review_id: int = Field(..., description="Deleted review ID.")
    message: str = Field(..., description="Human-readable confirmation.")


# --- Smart Inventory, Suppliers & Purchase Orders ---


class SupplierCreateRequest(BaseModel):
    name: str = Field(..., min_length=2, max_length=160, description="Wholesale supplier company name.")
    contact_name: str = Field(..., min_length=2, max_length=120, description="Primary supplier account manager.")
    email: EmailStr = Field(..., description="Supplier order desk email address.")
    phone: str = Field(default="", max_length=40, description="Supplier phone number.")
    city: str = Field(default="India", max_length=100, description="Supplier warehouse city/hub.")
    lead_time_days: int = Field(default=5, ge=1, le=60, description="Typical delivery lead time in calendar days.")
    min_order_qty: int = Field(default=10, ge=1, le=1000, description="Minimum wholesale order quantity (MOQ).")
    payment_terms: str = Field(default="Net 15", max_length=60, description="Wholesale payment terms (e.g., Net 15, Net 30, Prepaid).")
    notes: Optional[str] = Field(default=None, max_length=500, description="Specialties or notes about this supplier.")


class SupplierResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    vendor_id: int
    name: str
    contact_name: str
    email: str
    phone: str
    city: str
    lead_time_days: int
    min_order_qty: int
    payment_terms: str
    notes: Optional[str] = None
    is_active: bool
    linked_product_count: int = 0
    created_at: datetime


class InventorySettingsUpdateRequest(BaseModel):
    reorder_point: Optional[int] = Field(default=None, ge=0, le=10000, description="Minimum stock threshold that triggers reorder alerts.")
    cost_price: Optional[Decimal] = Field(default=None, gt=0, description="Wholesale unit purchase cost in INR.")
    preferred_supplier_id: Optional[int] = Field(default=None, description="Preferred supplier ID for restocking this product.")


class InventoryHealthItem(BaseModel):
    product_id: int
    sku: str
    name: str
    category: str
    image_url: Optional[str] = None
    price: Decimal
    cost_price: Decimal
    gross_margin_percent: float
    stock_quantity: int
    reorder_point: int
    incoming_po_qty: int
    effective_stock: int
    units_sold_30d: int
    daily_velocity: float
    days_of_cover: Optional[float] = None
    stock_status: Literal["out_of_stock", "critical", "low", "healthy"]
    suggested_reorder_qty: int
    estimated_restock_cost: Decimal
    preferred_supplier_id: Optional[int] = None
    preferred_supplier_name: Optional[str] = None
    lead_time_days: int = 5
    min_order_qty: int = 10


class InventoryHealthSummaryResponse(BaseModel):
    vendor_id: int
    total_skus: int
    out_of_stock_count: int
    critical_count: int
    low_count: int
    healthy_count: int
    open_po_count: int
    open_po_units: int
    open_po_value: Decimal
    total_inventory_cost_value: Decimal
    total_inventory_retail_value: Decimal
    total_received_po_spend: Decimal
    estimated_restock_budget: Decimal
    items: List[InventoryHealthItem]


class PurchaseOrderCreateRequest(BaseModel):
    product_id: int = Field(..., description="ID of the vendor-owned product to restock.")
    quantity: int = Field(..., ge=1, le=5000, description="Number of wholesale units to order.")
    supplier_id: Optional[int] = Field(
        default=None,
        description="Supplier ID (optional — automatically uses the product's preferred supplier if omitted).",
    )
    unit_cost: Optional[Decimal] = Field(
        default=None,
        gt=0,
        description="Wholesale unit cost in INR (optional — automatically uses the product's cost_price if omitted).",
    )
    notes: Optional[str] = Field(default=None, max_length=500, description="Optional restock note or priority instruction.")


class PurchaseOrderResponse(BaseModel):
    id: int
    po_number: str
    vendor_id: int
    supplier_id: Optional[int] = None
    supplier_name: str
    product_id: Optional[int] = None
    product_name: str
    product_sku: str
    product_image_url: Optional[str] = None
    current_product_stock: Optional[int] = None
    quantity: int
    unit_cost: Decimal
    total_cost: Decimal
    status: str
    expected_delivery_date: Optional[datetime] = None
    notes: Optional[str] = None
    received_at: Optional[datetime] = None
    created_at: datetime
