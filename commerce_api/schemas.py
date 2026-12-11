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
