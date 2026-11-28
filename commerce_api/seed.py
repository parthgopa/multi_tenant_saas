import asyncio
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import selectinload

from auth import hash_password
from database import AsyncSessionLocal, init_db
from models import Customer, Order, OrderItem, Payment, Policy, Product, User, Vendor


SEED_VENDORS = [
    {
        "name": "Apex Electronics",
        "slug": "apex-electronics",
        "contact_email": "admin@apexelectronics.example",
        "admin_name": "Elena Vance",
        "password": "password123",
        "products": [
            {
                "sku": "APX-LAP-001",
                "name": "Apex ProBook 14 Laptop",
                "description": "14-inch OLED ultrabook with 32GB RAM, 1TB NVMe SSD, and aluminum unibody chassis.",
                "category": "Laptops",
                "price": Decimal("1499.00"),
                "stock_quantity": 18,
            },
            {
                "sku": "APX-MON-002",
                "name": "Apex UltraWide 34 Monitor",
                "description": "34-inch 144Hz curved WQHD IPS display with USB-C 90W power delivery.",
                "category": "Monitors",
                "price": Decimal("649.50"),
                "stock_quantity": 12,
            },
            {
                "sku": "APX-KEY-003",
                "name": "Apex Tactile Mechanical Keyboard",
                "description": "Hot-swappable 75% wireless mechanical keyboard with PBT keycaps and RGB backlight.",
                "category": "Peripherals",
                "price": Decimal("159.00"),
                "stock_quantity": 40,
            },
            {
                "sku": "APX-HUB-004",
                "name": "Apex Thunderbolt 4 Dock",
                "description": "12-in-1 Thunderbolt 4 docking station supporting dual 4K60Hz displays and 2.5GbE.",
                "category": "Accessories",
                "price": Decimal("229.00"),
                "stock_quantity": 4,
            },
            {
                "sku": "APX-SSD-005",
                "name": "Apex Shield 2TB Portable SSD",
                "description": "IP65 rugged USB 3.2 Gen 2x2 external SSD with 2000MB/s read speed and hardware AES-256 encryption.",
                "category": "Storage",
                "price": Decimal("189.99"),
                "stock_quantity": 25,
            },
        ],
        "policies": [
            {
                "policy_type": "return",
                "title": "Apex Electronics 15-Day Return & Restocking Policy",
                "content": (
                    "Customers may return electronics within 15 calendar days of delivery. "
                    "Unopened factory-sealed items receive a 100% refund. Opened electronics are subject "
                    "to a 10% restocking fee unless the unit is confirmed defective (DOA)."
                ),
            },
            {
                "policy_type": "warranty",
                "title": "Apex 1-Year Limited Hardware Warranty",
                "content": (
                    "All Apex Electronics hardware (including APX-LAP-001 and APX-MON-002) carries a "
                    "1-year limited warranty covering manufacturing defects. Accidental liquid or drop damage is excluded."
                ),
            },
            {
                "policy_type": "shipping",
                "title": "Apex Insured Express Shipping Policy",
                "content": (
                    "Orders over $500 ship free via Insured 2-Day Express with signature required upon delivery. "
                    "Orders under $500 incur a flat $14.99 insured shipping fee."
                ),
            },
        ],
        "orders": [
            {
                "product_sku": "APX-LAP-001",
                "customer_name": "Marcus Chen",
                "customer_email": "marcus.chen@example.com",
                "quantity": 1,
                "status": "paid",
                "txn_id": "txn_apx_seed_0001",
                "notes": "Please require signature at front desk.",
            },
            {
                "product_sku": "APX-MON-002",
                "customer_name": "Priya Nair",
                "customer_email": "priya.nair@example.com",
                "quantity": 2,
                "status": "paid",
                "txn_id": "txn_apx_seed_0002",
                "notes": "Deliver to studio B.",
            },
            {
                "product_sku": "APX-KEY-003",
                "customer_name": "Daniel Brooks",
                "customer_email": "daniel.brooks@example.com",
                "quantity": 1,
                "status": "pending",
                "txn_id": None,
                "notes": "Awaiting corporate card approval.",
            },
        ],
    },
    {
        "name": "Urban Threads",
        "slug": "urban-threads",
        "contact_email": "admin@urbanthreads.example",
        "admin_name": "Sofia Morales",
        "password": "password123",
        "products": [
            {
                "sku": "URB-JKT-001",
                "name": "Urban Weatherproof Field Jacket",
                "description": "Breathable 3-layer recycled nylon field jacket with taped seams and storm hood.",
                "category": "Outerwear",
                "price": Decimal("185.00"),
                "stock_quantity": 22,
            },
            {
                "sku": "URB-TEE-002",
                "name": "Urban Heavyweight Organic Tee",
                "description": "280gsm 100% GOTS-certified organic cotton boxy crewneck t-shirt.",
                "category": "Tops",
                "price": Decimal("42.00"),
                "stock_quantity": 65,
            },
            {
                "sku": "URB-DNM-003",
                "name": "Urban Selvedge Tapered Denim",
                "description": "14oz Japanese indigo selvedge denim with relaxed thigh and clean ankle taper.",
                "category": "Bottoms",
                "price": Decimal("148.00"),
                "stock_quantity": 14,
            },
            {
                "sku": "URB-HDY-004",
                "name": "Urban French Terry Zip Hoodie",
                "description": "420gsm brushed French terry full-zip hoodie with antique brass hardware.",
                "category": "Tops",
                "price": Decimal("98.00"),
                "stock_quantity": 3,
            },
            {
                "sku": "URB-SNK-005",
                "name": "Urban Low-Top Suede Sneaker",
                "description": "Italian suede minimalist sneaker with vulcanized natural rubber cupsole.",
                "category": "Footwear",
                "price": Decimal("135.00"),
                "stock_quantity": 19,
            },
        ],
        "policies": [
            {
                "policy_type": "return",
                "title": "Urban Threads 45-Day Free Return Policy",
                "content": (
                    "Enjoy hassle-free returns and size exchanges within 45 days of delivery using our "
                    "prepaid return label. Zero restocking fees. Items must be unworn, unwashed, with original tags attached."
                ),
            },
            {
                "policy_type": "shipping",
                "title": "Urban Threads Standard & Express Shipping",
                "content": (
                    "Free carbon-neutral standard shipping (4-6 business days) on all orders of $75 or more. "
                    "Orders below $75 ship for $6.95. Overnight express is available for $19.95."
                ),
            },
            {
                "policy_type": "refund",
                "title": "Urban Threads Instant Store Credit & Refund Timeline",
                "content": (
                    "Refunds to the original payment method are processed within 3 business days after the "
                    "return parcel is scanned by the carrier. Final-sale clearance items are eligible for store credit only."
                ),
            },
        ],
        "orders": [
            {
                "product_sku": "URB-JKT-001",
                "customer_name": "Liam O'Connor",
                "customer_email": "liam.oconnor@example.com",
                "quantity": 1,
                "status": "paid",
                "txn_id": "txn_urb_seed_0001",
                "notes": "Gift wrap requested.",
            },
            {
                "product_sku": "URB-DNM-003",
                "customer_name": "Aisha Patel",
                "customer_email": "aisha.patel@example.com",
                "quantity": 2,
                "status": "paid",
                "txn_id": "txn_urb_seed_0002",
                "notes": "Size 30x30 and 32x30.",
            },
            {
                "product_sku": "URB-SNK-005",
                "customer_name": "Noah Kim",
                "customer_email": "noah.kim@example.com",
                "quantity": 1,
                "status": "pending",
                "txn_id": None,
                "notes": "Hold shipment until Friday.",
            },
        ],
    },
]


async def seed_database() -> None:
    await init_db()

    async with AsyncSessionLocal() as db:
        for vdata in SEED_VENDORS:
            existing = await db.execute(select(Vendor).where(Vendor.slug == vdata["slug"]))
            vendor = existing.scalar_one_or_none()
            if vendor is not None:
                print(f"[SKIP] Vendor '{vendor.name}' (ID={vendor.id}) already seeded.")
                continue

            vendor = Vendor(
                name=vdata["name"],
                slug=vdata["slug"],
                contact_email=vdata["contact_email"],
                balance=Decimal("0.00"),
            )
            db.add(vendor)
            await db.flush()

            admin_user = User(
                vendor_id=vendor.id,
                email=vdata["contact_email"],
                hashed_password=hash_password(vdata["password"]),
                full_name=vdata["admin_name"],
                role="admin",
            )
            db.add(admin_user)

            sku_to_product: dict[str, Product] = {}
            for pdata in vdata["products"]:
                product = Product(vendor_id=vendor.id, **pdata)
                db.add(product)
                await db.flush()
                sku_to_product[product.sku] = product

            for pol in vdata["policies"]:
                db.add(Policy(vendor_id=vendor.id, **pol))

            running_balance = Decimal("0.00")
            for odata in vdata["orders"]:
                prod = sku_to_product[odata["product_sku"]]
                total = (prod.price * odata["quantity"]).quantize(Decimal("0.01"))
                order = Order(
                    vendor_id=vendor.id,
                    product_id=prod.id,
                    customer_name=odata["customer_name"],
                    customer_email=odata["customer_email"],
                    quantity=odata["quantity"],
                    total_amount=total,
                    status=odata["status"],
                    notes=odata["notes"],
                )
                db.add(order)
                await db.flush()

                db.add(
                    OrderItem(
                        order_id=order.id,
                        vendor_id=vendor.id,
                        product_id=prod.id,
                        product_name=prod.name,
                        product_sku=prod.sku,
                        unit_price=prod.price,
                        quantity=odata["quantity"],
                        line_total=total,
                    )
                )

                if odata["status"] == "paid" and odata["txn_id"]:
                    payment = Payment(
                        vendor_id=vendor.id,
                        order_id=order.id,
                        transaction_id=odata["txn_id"],
                        amount=total,
                        currency="USD",
                        payment_method="card_dummy",
                        status="succeeded",
                    )
                    db.add(payment)
                    running_balance += total

            vendor.balance = running_balance
            await db.commit()
            print(
                f"[SEEDED] Vendor '{vendor.name}' (ID={vendor.id}, email={vdata['contact_email']}, "
                f"password={vdata['password']}, balance=${vendor.balance})"
            )

        # Seed default shopper account (idempotent)
        demo_shopper_email = "alex.shopper@example.com"
        existing_customer = await db.execute(
            select(Customer).where(Customer.email == demo_shopper_email)
        )
        if existing_customer.scalar_one_or_none() is None:
            db.add(
                Customer(
                    full_name="Alex Morgan",
                    email=demo_shopper_email,
                    hashed_password=hash_password("password123"),
                )
            )
            await db.commit()
            print(f"[SEEDED] Demo Shopper '{demo_shopper_email}' (password=password123)")

        # Backfill OrderItem rows for any legacy orders created before multi-item support
        legacy_orders = (
            await db.execute(select(Order).options(selectinload(Order.items)))
        ).scalars().all()
        backfilled = 0
        for lo in legacy_orders:
            if not lo.items and lo.product_id is not None:
                prod_res = await db.execute(select(Product).where(Product.id == lo.product_id))
                prod = prod_res.scalar_one_or_none()
                unit_p = (lo.total_amount / lo.quantity).quantize(Decimal("0.01")) if lo.quantity else lo.total_amount
                db.add(
                    OrderItem(
                        order_id=lo.id,
                        vendor_id=lo.vendor_id,
                        product_id=lo.product_id,
                        product_name=prod.name if prod else "Product",
                        product_sku=prod.sku if prod else "ITEM",
                        unit_price=prod.price if prod else unit_p,
                        quantity=lo.quantity,
                        line_total=lo.total_amount,
                    )
                )
                backfilled += 1
        if backfilled:
            await db.commit()
            print(f"[MIGRATED] Backfilled line items for {backfilled} existing order(s).")

    print("\nDatabase seed complete (pgvector extension verified).")


if __name__ == "__main__":
    asyncio.run(seed_database())
