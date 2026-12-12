# Project Progress & Change Tracker

Living tracker for **Multi-Tenant SaaS-to-Agent MCP Gateway & AI Ops Co-Pilot**.
Updated at the end of every phase and after any minor modification or architectural decision.

---

## Service Ports & Environment Summary

| Service | Directory | Port | Status |
| --- | --- | --- | --- |
| Multi-Vendor Commerce API | `/commerce_api` | `8010` | Done & Verified |
| Multi-Tenant MCP Gateway | `/mcp_gateway` | `8011` | Done & Verified |
| LangGraph AI Agent Orchestrator | `/agent_api` | `8012` | Done & Verified |
| React Control Plane (UI) | `/frontend` | `5173` | Hackathon AI Showcase + INR Home & Kitchen Ready |
| Hosted PostgreSQL + `pgvector` | External VPS (`<your-vps-ip>`) | `5432` | Connected (`ai_mcp_platform`, PG 17.11, `pgvector 0.8.6`) |

---

## Phase-by-Phase Roadmap & Status

### Phase 1: Multi-Vendor Target Backend & Hosted PostgreSQL (`pgvector`) — **DONE**
- **Goal:** Build a 14-endpoint multi-tenant FastAPI commerce backend with strict `vendor_id` row isolation, clean OpenAPI schemas (`/openapi.json`), and hosted VPS PostgreSQL (`pgvector`) seeding.
- **Deliverables:**
  - [x] `.env.example`, `.env` (connected to VPS `ai_mcp_platform`), `.gitignore`
  - [x] `commerce_api/database.py`, `models.py`, `auth.py`, `schemas.py`, `seed.py`
  - [x] Modular `commerce_api/routers/` (`vendors.py`, `products.py`, `orders.py`, `policies.py`) mounted in `main.py`
  - [x] 14 documented OpenAPI endpoints + idempotent auto-seeding of *Apex Electronics* (`ID=1`) & *Urban Threads* (`ID=2`)
  - [x] Verified end-to-end against VPS PostgreSQL (`pgvector 0.8.6`) and strict tenant isolation

### Phase 2: Dynamic OpenAPI-to-MCP Gateway (Streamable HTTP + Tenant RBAC) — **DONE**
- **Goal:** Translate `/commerce_api/openapi.json` dynamically into MCP Tools over Streamable HTTP (`/mcp`) using `fastmcp`, enforce per-vendor MCP API keys (`read_only` vs `read_write`), inject tenant auth downstream, and log every tool call to `mcp_audit_logs`.
- **Deliverables:**
  - [x] `/mcp_gateway/main.py` (FastMCP 4.2.6 Streamable HTTP at `/mcp` + Admin REST routes)
  - [x] `/mcp_gateway/openapi_loader.py` (dynamic OpenAPI → 12 operational MCP tools with `read`/`write` metadata)
  - [x] `/mcp_gateway/auth_rbac.py` (vendor MCP API keys `mcp_live_apex_001` & `mcp_live_urban_002` + protocol-level RBAC)
  - [x] `/mcp_gateway/database.py` (`mcp_api_keys` & `mcp_audit_logs` PostgreSQL tables)
  - [x] `/mcp_gateway/routers/admin.py` (`/admin/tools`, `/admin/keys`, `/admin/keys/{id}/permission`, `/admin/audit-logs`)
  - [x] `/mcp_gateway/test_mcp_client.py` (verified Streamable HTTP, tenant isolation, RBAC blocking & audit logs)

### Phase 3: Hybrid RAG Knowledge & Dynamic Tool Router (`pgvector`) — **DONE**
- **Goal:** Combine `pgvector` cosine similarity (`gemini-embedding-001`, 768 dims) with PostgreSQL `tsvector` full-text keyword search for exact SKU/policy retrieval and dynamic top-K tool routing.
- **Deliverables:**
  - [x] `embeddings` table (`vector(768)` + HNSW cosine index + `tsvector` GIN index) in VPS PostgreSQL
  - [x] Idempotent per-vendor indexing of policies (6), products (10), and OpenAPI/MCP tool schemas (14)
  - [x] MCP tools: `search_vendor_knowledge(query, top_k)` and `discover_relevant_tools(intent, top_k)`
  - [x] Admin endpoints: `GET /admin/rag/stats` and `POST /admin/rag/reindex`
  - [x] Verified via `mcp_gateway/test_rag_client.py` (semantic policy lookup, exact SKU match, dynamic tool routing & tenant isolation)

### Phase 4: LangGraph Stateful Agent + Human-in-the-Loop (HITL) & Guardrails — **DONE**
- **Goal:** Build a stateful LangGraph agent (`gemini-2.5-flash`) connected as an MCP client to `/mcp_gateway`, with `AsyncPostgresSaver` thread memory, `interrupt_before` HITL approval gates on write tools, and prompt-injection guardrails.
- **Deliverables:**
  - [x] `/agent_api/main.py` & `/agent_api/routers/chat.py` (`POST /api/chat`, `POST /api/chat/{thread_id}/approve`, `GET /api/chat/{thread_id}/state`)
  - [x] `/agent_api/graph.py` (3-node cyclic LangGraph: `agent` ↔ `read_tools` / `write_tools` with `AsyncPostgresSaver` & `interrupt_before=["write_tools"]`)
  - [x] `/agent_api/mcp_client.py` (Streamable HTTP MCP client connecting to `http://localhost:8011/mcp`)
  - [x] `/agent_api/guardrails.py` (`<untrusted_data>` XML delimiters, input prompt-injection screening, output PII redaction)
  - [x] Verified end-to-end via `/agent_api/test_agent_hitl.py` (auto-RAG read, HITL pause on refund, reject, approve, and input guardrail block)

### Phase 5: React Control Plane UI (Tailwind CSS), Pytest Evals & VPS Deployment — **DONE**
- **Goal:** Build a responsive, production-grade React + TypeScript + Tailwind CSS UI, prove AI reliability with 12 automated `pytest` evals, and package everything with Dockerfiles + `docker-compose.yml` for Coolify VPS deployment.
- **Phase 5A — Frontend Setup (Tailwind CSS v4 Production), Landing Page & Vendor Authentication — DONE:**
  - [x] Scaffold `/frontend` (React 19 + TS + Vite 6 + official `@tailwindcss/vite` v4)
  - [x] Auto-provision MCP API keys for newly registered vendors (`POST /admin/keys/ensure` on `mcp_gateway`)
  - [x] Responsive Landing Page with live 3-service health status & architecture overview
  - [x] Full Vendor Authentication (`POST /api/auth/login`, `POST /api/vendors/register`, JWT persistence, Demo Vendor quick-fill, route guards, authenticated dashboard shell)
- **Phase 5B — Vendor Dashboard & 3-Tab Control Plane — DONE:**
  - [x] Tab 1 (`GatewayTab.tsx`): Vendor Analytics KPIs, Live MCP RBAC Toggle (`Read-Only` vs `Read-Write`), Auto-Discovered OpenAPI + RAG Tools Table, Product & Order/Dummy Payment Sandbox
  - [x] Tab 2 (`CopilotTab.tsx`): Persistent LangGraph Thread Chat (`AsyncPostgresSaver` hydration on reload), Tool Trace badges, Prominent HITL Approval Card (`[Approve & Execute]` / `[Reject]`)
  - [x] Tab 3 (`AuditLogsTab.tsx`): Live Filterable MCP Audit Logs (auto-refresh 5s) + `pgvector` RAG Stats & Re-index trigger
  - [x] Live 1-click Demo Vendor Switcher (`Apex #1` ↔ `Urban #2`) with keyed tenant state isolation (`key={vendor.id}`)
- **Phase 5C — 12 Automated Pytest Evals, 1-Command Dev Launcher & Production Docker/Coolify Packaging — DONE:**
  - [x] `dev.py` (1-command local runner booting all 4 services in dependency order with `Ctrl+C` clean shutdown)
  - [x] `/agent_api/evals/test_agent_evals.py` (12 automated pytest evals: 4 Tool Selection, 3 Multi-Tenant Isolation, 3 HITL Interrupt, 2 Direct & Indirect Prompt-Injection Defense)
  - [x] Production `Dockerfile`s (`commerce_api`, `mcp_gateway`, `agent_api`, multi-stage Nginx `frontend`), `frontend/nginx.conf`, `.dockerignore`, `docker-compose.yml`, and `DEPLOY_COOLIFY.md`

---

## Change Log (Modifications & Decisions)

| Date | Phase | Change / Decision | Reason |
| --- | --- | --- | --- |
| 2026-11-28 | Phase 1 | Fixed unclosed code fence & missing Section 2/3 headings in `PROJECT_BLUEPRINT.md` | Restored clean Markdown rendering |
| 2026-11-28 | Phase 1 | Switched planned embedding model from `text-embedding-004` to `gemini-embedding-001` (`768` dims) | `text-embedding-004` was retired by Google |
| 2026-11-28 | Phase 1 | Removed `.venv`; installed simplified `requirements.txt` into Mac system Python (`--break-system-packages`) | User preference for Mac system Python setup |
| 2026-11-28 | Phase 1 | Refactored `commerce_api/main.py` into 4 modular routers under `commerce_api/routers/` | Keep `main.py` short, clean, and easy to read |
| 2026-11-28 | Phase 1 | Changed `commerce_api` port from `8001` → `8010` | Port `8010` is already free on user's VPS |
| 2026-11-28 | Phase 1 | Wired idempotent `seed_database()` into `main.py` `lifespan` startup | Auto-seeds once on first startup without duplicating rows on restart |
| 2026-11-28 | Phase 1 | Created dedicated `ai_mcp_platform` DB on VPS PostgreSQL (`pgvector:pg17`) and cleaned stray line 1 in `.env` | Keep existing VPS databases (`postgres`, `photo_platform`, `multi_studio_db`) untouched |
| 2026-11-28 | Phase 2 | Excluded auth-bootstrap routes (`register_vendor`, `login_vendor_user`) from MCP tools (12 operational tools exposed) | Prevents AI agents from attempting to register new tenants or log in; gateway injects `X-Vendor-ID` |
| 2026-11-28 | Phase 2 | Added Admin REST router (`/admin/tools`, `/admin/keys`, `/admin/audit-logs`) alongside `/mcp` on port `8011` | Enables live RBAC toggling & audit inspection now and powers Phase 5 React Control Plane Tabs 1 & 3 |
| 2026-11-28 | Phase 2 | Changed `mcp_gateway` port from `8002` → `8011` and created `ARCHITECTURE_GUIDE.md` | Aligns with VPS free ports and documents MCP architecture, file map, startup flow & hosting |
| 2026-11-28 | Phase 3 | Built `mcp_gateway/rag_router.py` using `gemini-embedding-001` (768 dims), `pgvector` HNSW + `tsvector` GIN + Reciprocal Rank Fusion (RRF) | Solves both conceptual policy retrieval and exact SKU matching with zero cross-tenant leakage; idempotent caching avoids re-embedding unchanged docs on restart |
| 2026-11-28 | Phase 4 | Built `/agent_api` on port `8012` with separate `read_tools` and `write_tools` LangGraph nodes + `interrupt_before=["write_tools"]` | Enables READ tools (orders/RAG) to run automatically while every WRITE tool pauses cleanly in PostgreSQL (`AsyncPostgresSaver`) for human approval; port `8012` aligns with VPS free ports |
| 2026-11-28 | Phase 5A | Split Phase 5 into 5A (Landing + Auth + Tailwind CSS v4), 5B (3-Tab Dashboard), 5C (12 Pytest Evals + Docker/Coolify); added `POST /admin/keys/ensure` on `mcp_gateway` | Ensures clean responsive UI quality and closes the newly-registered-vendor MCP key loophole |
| 2026-11-28 | Phase 5B | Built complete 3-Tab Control Plane (`GatewayTab`, `CopilotTab`, `AuditLogsTab`) with Postgres thread hydration, HITL Approval Queue, auto-RAG reindex on product create, and keyed tenant switching | Delivers full end-to-end visual control over RBAC, HITL approvals, and audit trails with zero cross-tenant state bleed |
| 2026-11-28 | Phase 5B+ | Upgraded to production **NovaMarket** E-Commerce UX: Customer Storefront + Cart + Dummy Checkout + 3-Stage Order Tracking (`paid` → `shipped` → `delivered`) + Customer AI Support Chatbot (`/api/chat/customer`), Left-Sidebar Seller Hub, and removed all internal dev/tech copy from UI | Delivers a realistic end-to-end multi-vendor e-commerce product for both shoppers and sellers while keeping MCP/RAG/LangGraph/HITL powering everything underneath |
| 2026-11-28 | Phase 5B++ | Added `OrderItem` multi-item single orders + entire-order refund, real-time Customer WebSocket Notifications (`/ws/notifications` + top bell + live toasts), editable Product name/description/price (`PATCH /api/products/{id}` manually & via AI with approval), top status-filter shifting cards on Vendor Orders, and compact scalable My Orders + floating bottom-right Support Assistant popup | Completes production UX polish across both shopper and vendor workflows |
| 2026-11-28 | Phase 5C | Created `dev.py` (1-command local launcher), 12-test `pytest` AI eval suite, production `Dockerfile`s, Nginx single-origin reverse proxy (HTTP + WSS + Streamable `/mcp`), `docker-compose.yml`, and `DEPLOY_COOLIFY.md` | Solves 1-command local dev and packages the full 4-service stack for zero-CORS, zero-port-conflict Coolify VPS deployment |
| 2026-11-30 | Observability | Integrated self-hosted Langfuse (`https://langfuse.merishiksha.com`) via `agent_api/observability.py`, LangGraph `CallbackHandler`, MCP/customer tool spans, session/user/tag metadata, shutdown `flush()`, and `docker-compose.yml` env vars | Gives full production visibility into LangGraph node waterfalls, Gemini token/cost metrics, HITL pause/resume sessions, and MCP tool latency with safe degradation when keys are absent |
| 2026-12-11 | Hackathon Upgrade | Shifted platform 100% to INR (`₹`), cleaned VPS DB (removed Urban Threads, dummy vendor #3, all orders, and Apex products while preserving Apex credentials/policies), seeded `HomeCraft Kitchen` (`vendoraccount1@gmail.com`) with 10 studio-photographed Home & Kitchen products (`image_url`, `mrp`, `discount_percent`) + 3 INR policies, built Amazon-style Storefront + `/product/:id` new-tab detail page + dedicated `Add New Product` modal + `/ai-architecture` Judge Showcase (live Hybrid RAG tester + MCP tools) + inline `AiTraceBadge` telemetry & restored MCP/RAG/Langfuse Governance in Seller Hub | Positions AI Systems Engineering (MCP, Hybrid RAG, LangGraph HITL, Guardrails, Langfuse) as the hero of the hackathon demo wrapped inside a polished Indian Home & Kitchen e-commerce experience |
| 2026-12-11 | UX & DB Polish | Migrated all product photos to PostgreSQL `stored_images` (`POST /api/images/upload`, `GET /api/images/{id}`, excluded from OpenAPI/MCP), replaced product URL input with real image upload in `ProductFormModal`, removed internal `#id` prefix from products, redesigned Seller Orders into an Amazon/Meesho-style table with thumbnails & `NM-0001` codes, rebuilt Store AI Co-Pilot into a Gemini-style layout (left chat history sidebar, inline rich visual HITL approval cards with product photos/diffs, slide-over right Technical Inspector), and elevated MCP Gateway & AI Governance with 4-KPI strip, grouped Read/Write tools, and 5s live audit log | Makes every demo surface production-grade, persistent across deployments, and unmistakably clear to hackathon judges |
| 2026-12-11 | UX Polish v2 | Added sticky Seller Hub sidebar + live Seller In-App Alerts WebSocket bell (`new_order`, `low_stock`, `product_created`, `product_updated`), widened both shopper & seller notification popovers and replaced raw `#18` with product names + `NM-0018`, added Markdown rendering (`react-markdown` + `remark-gfm`) & model-agnostic AI prompts with status icons (zero raw `#order` IDs), added delete-chat confirmation modal, removed Storefront hero banner, added Small/Big resize toggle on Customer Support popup, and rebuilt `My Orders` like Amazon/Flipkart with a right slide-over vertical train-track delivery timeline | Delivers seamless consumer + seller e-commerce UX ready for hackathon live demo |
| 2026-12-11 | Rebrand: Ether | Rebranded the entire platform from NovaMarket to **Ether** (`ET-` order codes, custom geometric Ether app icon & favicon in `frontend/public/ether-icon.jpg`, Navbar, Seller Hub, Auth, Customer/Vendor AI prompts, Langfuse tags, `dev.py`, and `DEPLOY_COOLIFY.md`) | Crisp, memorable startup identity for hackathon presentation |
| 2026-12-11 | DB Chat Sync | Added PostgreSQL `chat_sessions` table + `GET /api/chat/sessions` & `DELETE /api/chat/sessions/{thread_id}` in `agent_api` with automatic recovery of existing LangGraph `checkpoints` threads; synced `VendorAssistantView` sidebar to PostgreSQL | Ensures Seller AI Operations chat history persists across `localhost`, hosted `https://ether.merishiksha.com`, and any device/browser |
| 2026-12-11 | Auth Split UI | Upgraded Login & Create Account (`AuthPage.tsx`) to a 2-column split-screen layout with Ether brand header, show/hide password toggle, quick-access pills (`HomeCraft Kitchen` & `HarshCreation`), and a custom editorial Home & Kitchen hero photo (`frontend/public/ether-auth-hero.jpg`) with glassmorphic overlay on the right | Gives first-impression sign-in/sign-up screens luxury e-commerce + modern AI SaaS polish |
| 2026-12-11 | Shopper HITL Gate | Added code-enforced server-side refund confirmation gate in `agent_api/routers/customer_chat.py` (`awaiting_confirmation` + `POST /api/chat/customer/confirm-refund`) and inline **Confirm Full Order Refund** card in `CustomerSupportPopup.tsx` | Prevents accidental or LLM-triggered shopper refunds without explicit user confirmation |
| 2026-12-11 | Delete Product + Bulk HITL + Alerts | Added Delete Product UI & confirmation modal in `VendorProductsView.tsx`; added parallel bulk write batching in `agent_api/guardrails.py` & `VendorAssistantView.tsx`; added `product_deleted` seller alerts, exact SQL unread count, and `50+` badge cap in `SellerNotificationBell.tsx` & `NotificationBell.tsx` | Full catalog lifecycle management, single-card bulk HITL approvals, and scalable notification badges |
| 2026-12-11 | Product Reviews, Ratings & Sentiment | Added `ProductReview` ORM model, `<1ms` domain sentiment & aspect analyzer (`commerce_api/sentiment.py`), 7 new REST APIs (5 vendor routes auto-discovered as MCP tools → 21 total tools + 2 storefront routes), seeded 480 diverse reviews (30 per product across all 16 products), added tenant-isolated `pgvector` review sentiment digests (`doc_type="review"`), added `get_product_reviews` to Customer Support AI, added Amazon/Flipkart-style `ProductReviewsSection.tsx`, live ratings on storefront cards, and full Seller Hub `Reviews & Sentiment` dashboard (`VendorReviewsView.tsx`) with one-click AI Co-Pilot HITL reply batching | Scales Ether to 21 MCP tools, 61 pgvector RAG documents, real buyer ratings/reviews, and end-to-end AI sentiment governance |
| 2026-12-11 | Smart Inventory, Suppliers & Purchase Orders | Added `Supplier` & `PurchaseOrder` models, idempotent `Product` inventory columns (`reorder_point`, `cost_price`, `preferred_supplier_id`), 8 tenant-isolated REST APIs in `commerce_api/routers/inventory.py` (auto-discovered by FastMCP → **29 live MCP tools**), seeded 5 Indian wholesale suppliers & 4 sample POs, added tenant-isolated `pgvector` supplier docs (**74 RAG documents**), added Rule #6 smart parallel HITL restock planning in `agent_api/guardrails.py`, and built Seller Hub **Inventory & Restock** sidebar tab (`VendorInventoryView.tsx`) with rich PO HITL previews in `VendorAssistantView.tsx` & live WebSocket alerts | Full supply-chain restock loop where the AI Co-Pilot detects stockout risks, skips SKUs with open POs, batches wholesale POs for HITL approval, and boosts live inventory on receipt |
| 2026-12-12 | Storefront Grid + Customer AI Shopping Concierge & Live Alerts | Updated `StorefrontPage.tsx` to responsive 4-per-row laptop grid (`1/2/3/4/5` across mobile → ultra-wide); added `ProductAlert` model, `commerce_api/alert_triggers.py` (real-time `price_drop` & `back_in_stock` WebSocket triggers wired to product edits, stock edits & Purchase Order receipts), storefront search filters & `/api/store/alerts` CRUD; expanded Customer AI to **11 tools** (`search_products`, `compare_products`, `view_my_cart`, `add_to_cart`, `remove_from_cart`, `set_product_alert`, `list_my_alerts` + existing 4) with multi-language auto-detect & switcher (`Auto / EN / हिंदी / Hinglish / ગુજરાતી / मराठी`); upgraded `CustomerSupportPopup.tsx` with interactive product cards, live `CartContext` execution, and 5 capability quick chips + `ProductDetailPage.tsx` alert toggles | Transforms Customer AI into a full multi-lingual Shopping Concierge wired end-to-end with Seller Hub price updates and Purchase Order restocks |
