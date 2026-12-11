import asyncio
from decimal import Decimal

from sqlalchemy import select

from auth import hash_password
from database import AsyncSessionLocal, init_db
from models import Customer, Policy, Product, User, Vendor

HOME_KITCHEN_VENDOR_EMAIL = "vendoraccount1@gmail.com"

HOME_KITCHEN_PRODUCTS = [
    {
        "sku": "HK-CKW-001",
        "name": "Pre-Seasoned Cast Iron Skillet (12-Inch)",
        "description": (
            "Heavy-duty 12-inch pre-seasoned cast iron frying pan with dual pour spouts and "
            "ergonomic stay-cool assist handle. Compatible with gas, induction, oven, and open flame."
        ),
        "category": "Cookware",
        "image_url": "/products/cast-iron-skillet.jpg",
        "mrp": Decimal("2999.00"),
        "discount_percent": 25,
        "price": Decimal("2249.00"),
        "stock_quantity": 24,
    },
    {
        "sku": "HK-APP-002",
        "name": "Digital Air Fryer Pro (5.8L Stainless)",
        "description": (
            "1700W stainless-steel digital air fryer with 8 one-touch cooking presets, rapid 360-degree "
            "hot-air circulation, and dishwasher-safe nonstick crisper basket using up to 85% less oil."
        ),
        "category": "Small Appliances",
        "image_url": "/products/digital-air-fryer.jpg",
        "mrp": Decimal("8999.00"),
        "discount_percent": 20,
        "price": Decimal("7199.00"),
        "stock_quantity": 16,
    },
    {
        "sku": "HK-COF-003",
        "name": "Precision Gooseneck Pour-Over Kettle",
        "description": (
            "Matte-black 1L electric gooseneck kettle with variable 1-degree temperature control, "
            "60-minute keep-warm mode, built-in brew stopwatch, and precision slow-pour spout."
        ),
        "category": "Coffee & Tea",
        "image_url": "/products/gooseneck-kettle.jpg",
        "mrp": Decimal("4499.00"),
        "discount_percent": 15,
        "price": Decimal("3824.00"),
        "stock_quantity": 19,
    },
    {
        "sku": "HK-CKW-004",
        "name": "Japanese Damascus 8-Inch Chef Knife",
        "description": (
            "67-layer forged Damascus VG-10 high-carbon stainless steel chef knife with hand-honed "
            "15-degree razor edge and full-tang stabilized walnut handle for effortless slicing."
        ),
        "category": "Cutlery & Prep",
        "image_url": "/products/damascus-chef-knife.jpg",
        "mrp": Decimal("5999.00"),
        "discount_percent": 30,
        "price": Decimal("4199.00"),
        "stock_quantity": 12,
    },
    {
        "sku": "HK-DIN-005",
        "name": "Matte Stoneware 16-Piece Dinnerware Set",
        "description": (
            "Service for 4 in scratch-resistant kiln-fired stoneware (4 dinner plates, 4 salad plates, "
            "4 soup bowls, 4 mugs). Microwave, oven, and dishwasher safe with organic matte glaze."
        ),
        "category": "Dining & Serveware",
        "image_url": "/products/stoneware-dinnerware.jpg",
        "mrp": Decimal("6499.00"),
        "discount_percent": 25,
        "price": Decimal("4874.00"),
        "stock_quantity": 14,
    },
    {
        "sku": "HK-STR-006",
        "name": "Borosilicate Glass Airtight Containers (10-Pack)",
        "description": (
            "BPA-free thermal-shock-resistant borosilicate glass meal prep and pantry containers "
            "with leakproof silicone-sealed bamboo locking lids. Freezer, oven, and microwave safe."
        ),
        "category": "Storage & Org",
        "image_url": "/products/glass-containers.jpg",
        "mrp": Decimal("2499.00"),
        "discount_percent": 20,
        "price": Decimal("1999.00"),
        "stock_quantity": 35,
    },
    {
        "sku": "HK-APP-007",
        "name": "High-Speed Countertop Blender (1200W)",
        "description": (
            "Commercial-grade 1200W motor with 6-blade titanium assembly, 1.8L shatterproof Tritan "
            "pitcher, pulse control, and dedicated smoothie, chutney, and ice-crush programs."
        ),
        "category": "Small Appliances",
        "image_url": "/products/countertop-blender.jpg",
        "mrp": Decimal("7499.00"),
        "discount_percent": 22,
        "price": Decimal("5849.00"),
        "stock_quantity": 11,
    },
    {
        "sku": "HK-CKW-008",
        "name": "Enameled Cast Iron Dutch Oven (5.5L)",
        "description": (
            "Heirloom-quality 5.5L terracotta enameled cast iron Dutch oven with self-basting lid "
            "and solid brass knob. Ideal for slow-cooked curries, biryanis, sourdough, and stews."
        ),
        "category": "Cookware",
        "image_url": "/products/dutch-oven.jpg",
        "mrp": Decimal("7999.00"),
        "discount_percent": 25,
        "price": Decimal("5999.00"),
        "stock_quantity": 9,
    },
    {
        "sku": "HK-BAK-009",
        "name": "Heavy-Duty Nonstick 6-Piece Bakeware Set",
        "description": (
            "Warp-resistant aluminized steel 6-piece champagne-gold bakeware set (baking sheet, "
            "12-cup muffin pan, 2 round cake pans, loaf pan, roasting tray) with PFOA-free release coating."
        ),
        "category": "Bakeware",
        "image_url": "/products/bakeware-set.jpg",
        "mrp": Decimal("3499.00"),
        "discount_percent": 20,
        "price": Decimal("2799.00"),
        "stock_quantity": 21,
    },
    {
        "sku": "HK-COF-010",
        "name": "Double-Wall French Press Coffee Maker (1L)",
        "description": (
            "Vacuum-insulated 304 stainless steel 1L French press with dual-stage micro-mesh "
            "filtration that keeps brewed coffee hot for 2 hours with zero grit."
        ),
        "category": "Coffee & Tea",
        "image_url": "/products/french-press.jpg",
        "mrp": Decimal("2199.00"),
        "discount_percent": 20,
        "price": Decimal("1759.00"),
        "stock_quantity": 28,
    },
]

HOME_KITCHEN_POLICIES = [
    {
        "policy_type": "return",
        "title": "HomeCraft Kitchen 30-Day Easy Return & Replacement Policy",
        "content": (
            "All Home & Kitchen products may be returned or replaced within 30 calendar days of delivery "
            "in unused condition with original packaging. Zero restocking fee for defective or transit-damaged "
            "items. Opened small appliances (such as HK-APP-002 Air Fryer or HK-APP-007 Blender) returned "
            "without defect incur a 5% inspection fee."
        ),
    },
    {
        "policy_type": "shipping",
        "title": "HomeCraft Pan-India Express Shipping Policy",
        "content": (
            "Free insured express delivery across India (2-4 business days) on all orders of ₹999 or more. "
            "Orders below ₹999 ship for a flat ₹79 fee. Heavy cast iron cookware ships in reinforced double-walled cartons."
        ),
    },
    {
        "policy_type": "warranty",
        "title": "HomeCraft 2-Year Kitchen Appliance & Cookware Warranty",
        "content": (
            "Small electrical appliances (Air Fryer HK-APP-002, Blender HK-APP-007, Kettle HK-COF-003) carry "
            "a 2-year doorstep replacement warranty. Cast iron and enameled cookware (HK-CKW-001, HK-CKW-008) "
            "carry a 5-year structural warranty against cracking or enamel peeling."
        ),
    },
]

APEX_POLICIES = [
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
            "All Apex Electronics hardware carries a 1-year limited warranty covering manufacturing defects. "
            "Accidental liquid or drop damage is excluded."
        ),
    },
    {
        "policy_type": "shipping",
        "title": "Apex Insured Express Shipping Policy",
        "content": (
            "Orders over ₹5,000 ship free via Insured 2-Day Express with signature required upon delivery. "
            "Orders under ₹5,000 incur a flat ₹199 insured shipping fee."
        ),
    },
]


async def seed_database() -> None:
    """Idempotent startup seeder:
    - Retains Apex Electronics credentials & policies (no products/orders)
    - Populates 10 Home & Kitchen products + 3 policies for vendoraccount1@gmail.com
    - Ensures demo shopper alex.shopper@example.com exists
    """
    await init_db()

    async with AsyncSessionLocal() as db:
        # 1. Ensure Apex Electronics account & policies exist (credentials retained, zero seeded products)
        apex_res = await db.execute(select(Vendor).where(Vendor.slug == "apex-electronics"))
        apex = apex_res.scalar_one_or_none()
        if apex is None:
            apex = Vendor(
                name="Apex Electronics",
                slug="apex-electronics",
                contact_email="admin@apexelectronics.example",
                balance=Decimal("0.00"),
            )
            db.add(apex)
            await db.flush()
            db.add(
                User(
                    vendor_id=apex.id,
                    email="admin@apexelectronics.example",
                    hashed_password=hash_password("password123"),
                    full_name="Elena Vance",
                    role="admin",
                )
            )
            for pol in APEX_POLICIES:
                db.add(Policy(vendor_id=apex.id, **pol))
            await db.commit()
            print(f"[SEEDED] Vendor 'Apex Electronics' (ID={apex.id}, policies only)")
        else:
            existing_apex_pols = (
                await db.execute(select(Policy).where(Policy.vendor_id == apex.id))
            ).scalars().all()
            if not existing_apex_pols:
                for pol in APEX_POLICIES:
                    db.add(Policy(vendor_id=apex.id, **pol))
                await db.commit()

        # 2. Populate Home & Kitchen catalog + policies for vendoraccount1@gmail.com
        hk_res = await db.execute(
            select(Vendor).where(Vendor.contact_email == HOME_KITCHEN_VENDOR_EMAIL)
        )
        hk_vendor = hk_res.scalar_one_or_none()
        if hk_vendor is not None:
            existing_skus = set(
                (
                    await db.execute(
                        select(Product.sku).where(Product.vendor_id == hk_vendor.id)
                    )
                ).scalars().all()
            )
            added_products = 0
            for pdata in HOME_KITCHEN_PRODUCTS:
                if pdata["sku"] not in existing_skus:
                    db.add(Product(vendor_id=hk_vendor.id, **pdata))
                    added_products += 1

            existing_pols = (
                await db.execute(select(Policy).where(Policy.vendor_id == hk_vendor.id))
            ).scalars().all()
            added_pols = 0
            if not existing_pols:
                for pol in HOME_KITCHEN_POLICIES:
                    db.add(Policy(vendor_id=hk_vendor.id, **pol))
                    added_pols += 1

            if added_products or added_pols:
                await db.commit()
                print(
                    f"[SEEDED] Vendor '{hk_vendor.name}' (ID={hk_vendor.id}): "
                    f"+{added_products} Home & Kitchen products, +{added_pols} policies."
                )

        # 3. Ensure default shopper account exists (idempotent)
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

    print("Database startup check complete (pgvector extension verified).")


if __name__ == "__main__":
    asyncio.run(seed_database())
