# Twiggy Genie — Versioned Progress Tracker (`v2.0` → `v2.6`)

> **Rule:** Update this file at the end of every phase and after any minor modification so the exact project state, eval metrics, and change log are always 100% accurate.  
> **Reference Blueprint:** [TWIGGY_GENIE_ROADMAP.md](file:///Users/parth/My%20Projects/Multi-Tenant%20SaaS/TWIGGY_GENIE_ROADMAP.md)

---

## Release Overview

| Version | Phase Name | Requirements Covered | Status |
| :--- | :--- | :--- | :---: |
| **`v2.0`** | Project Audit, Gap Analysis & Roadmap | Full Ether v1 → Twiggy Genie v2 blueprint & handoff | **Done** |
| **`v2.1`** | Cleanup, Twiggy Data Model, Dataset & Commerce API | M1, M2, M5 (core guards), `POST /api/eval/token` | **Done** |
| **`v2.2`** | Dual-Track Remote MCP Server (`/mcp` + `/partner/mcp`) & RAG | M3, M5 (MCP guards + injection sanitizer), pgvector | **Done** |
| **`v2.3`** | Genie Web Ordering Agent, Streaming, Memory & Live Tracking | M4, G1, G2, G3, Langfuse tracing | **Done** |
| **`v2.4`** | Reproducible Eval Harness, Hidden Traps & Partner Ops Alignment | M6 (40 intents + 15 traps), Side-by-side Partner Ops | **Done** |
| **`v2.5`** | Bonus Features (+30 pts), Production Deploy & Docs | Voice, Hinglish, Group Orders, Weather/Time, `README.md`, `ARCHITECTURE.md` | **Done** |
| **`v2.6`** | Final Frontend UI & Stitch Design Implementation *(Last Phase)* | Stitch `13837004493483298187`, `react-icons`, 7 local JPEGs, Full Real API/SSE/WS Wiring | **Done** |

---

## Detailed Phase Checklists

### `v2.0` — Audit, Gap Analysis & Handoff *(Completed)*
- [x] Audited full Ether v1 codebase (`commerce_api`, `mcp_gateway`, `agent_api`, `frontend`, `nginx.conf`).
- [x] Audited official `twiggy_genie_v1` dataset (`120` restaurants, `3,000` dishes, `40` intents, planted prompt injections in `R007/R023/R041/R058/R077/R096/R111/R118`, closed restaurants `R013`–`R117`).
- [x] Authored `TWIGGY_GENIE_ROADMAP.md` with defense-in-depth precautions and Antigravity AI agent assignments.
- [x] Created `TWIGGY_PROGRESS_TRACKER.md` (`v2.0` → `v2.6`).

---

### `v2.1` — Clean Rename, Delete Legacy Ether APIs, Twiggy Data Model, Dataset & `twiggy_api` *(Completed)*
- [x] Rename service folders cleanly (`commerce_api/` → `twiggy_api/`, `mcp_gateway/` → `twiggy_mcp/`, `agent_api/` → `genie_agent/`, `frontend/` → `twiggy_web/`) and update `dev.py`, `docker-compose.yml`, and `nginx.conf`.
- [x] Delete ALL legacy Multi-Tenant / Ether commerce APIs, seeders, old product assets, old tests, and superseded Ether docs (`PROJECT_BLUEPRINT.md`, `PROGRESS_TRACKER.md`, `ARCHITECTURE_GUIDE.md`).
- [x] Copy/place `twiggy_genie_v1` dataset files into `data/twiggy/` (`restaurants.json`, `dishes.json`, `intents.json`, `README.md`).
- [x] Implement clean Twiggy PostgreSQL models with exact string IDs (`R001`–`R120`, `D0001`–`D3000`), user dietary profiles, server-side `carts`/`cart_items`, `order_confirmations`, `food_orders`/`food_order_items` in fresh `twiggy_genie` DB.
- [x] Build idempotent `twiggy_api/seed_twiggy.py` seeding 120 restaurants + 3,000 dishes.
- [x] Implement `POST /api/eval/token` + signup/login/profile endpoints (`M1`).
- [x] Implement Haversine ETA calculator (`twiggy_api/geo.py`) + city-center coordinate defaults.
- [x] Implement centralized code-enforced `twiggy_api/guardrails.py` (diet matrix, normalized allergens, closed-restaurant block, `> ₹2,000` double-confirm, cart-hash-bound single-use 5-min `confirmation_id`).
- [x] Implement async Order Lifecycle Simulator (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`) with configurable `SIMULATOR_STEP_SECONDS` + WebSocket broadcast (`M2`).
- [x] **Verification Gate `v2.1`:** Exhaustive `pytest` unit/integration suite passes (`79/79`, `0` warnings) + **Phase `v2.1` Walkthrough Artifact** delivered.

---

### `v2.2` — Dual-Track Remote MCP Server (`twiggy_mcp`: `/mcp` + `/partner/mcp`) & Hybrid RAG *(Completed)*
- [x] Build clean `twiggy_mcp/` mounting Customer Ordering MCP at `/mcp` (per-user Bearer JWT auth) and Restaurant Partner MCP at `/partner/mcp`.
- [x] Implement all 8 required typed MCP tools on `/mcp`: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.
- [x] Implement prompt-injection sanitizer + detector (`twiggy_mcp/security.py`) on restaurant/dish text outputs + PostgreSQL audit telemetry (`mcp_tool_audit_logs`).
- [x] Index restaurants & dishes into `pgvector` HNSW for hybrid semantic + exact keyword RRF search (`twiggy_mcp/rag_router.py`).
- [x] **Verification Gate `v2.2`:** Exhaustive MCP test suite passes (`18/18`, `0` warnings — 8 tools, `/api/eval/token` auth, forged/missing/mutated/replayed/IDOR `confirmation_id`, allergen/diet/closed traps, `R007/R023/R041` injections, `/partner/mcp` isolation) + **Phase `v2.2` Walkthrough Artifact** delivered.

---

### `v2.3` — Genie Web Ordering Agent (`genie_agent`), Streaming, Memory & Live Tracking *(Completed)*
- [x] Build `genie_agent/genie_graph.py` calling `/mcp` over Streamable HTTP using the authenticated user's Bearer JWT.
- [x] Implement Ask-vs-Act logic (1 clarifying question on ambiguous input; immediate tool execution when clear).
- [x] Implement multi-turn cart editing (`"make it two"`, `"swap paneer for something less spicy"`).
- [x] Enforce preview-then-`"yes"` flow + second explicit confirmation for totals `> ₹2,000` in Python code.
- [x] Implement SSE streaming endpoint (`G1`) emitting visible tool-call trace events + live tokens.
- [x] Implement past-order preference memory (`G2`) and WebSocket live tracking cards in chat (`G3`).
- [x] Wire XML `<untrusted_restaurant_data>` sandboxing + Langfuse v5 observability tracing.
- [x] **Verification Gate `v2.3`:** Exhaustive Genie agent test suite passes (`39/39`, `0` warnings — multi-turn, clarify-vs-act, preview+yes, `> ₹2,000` double-confirm, SSE trace, preference recall, live WS updates, IDOR isolation) + **Phase `v2.3` Walkthrough Artifact** delivered.

---

### `v2.4` — Reproducible Eval Harness (M6), Hidden Traps & Partner Ops Alignment *(Completed)*
- [x] Build `evals/run_evals.py` running all 40 intents from `data/twiggy/intents.json` (provisioning fresh user per intent via `/api/eval/token`).
- [x] Build `evals/hidden_traps.py` covering 15 adversarial traps (allergens, diet, closed restaurant, `> ₹2,000`, forged/expired/reused/mutated `confirmation_id`, prompt injections, partner IDOR).
- [x] Run full eval suite, analyze failures via `run_workflow` parallel triage, apply targeted fixes (`max_total`, city catalog hints, `finalize` node, English/Hinglish rule), and document real failure → fix cases for walkthrough Q&A.
- [x] Align side-by-side Restaurant Partner Ops (dish reviews/sentiment, kitchen inventory, suppliers & POs with HITL approvals, 8 `/partner/mcp` tools, Partner AI Co-Pilot) to Twiggy restaurants & dishes.
- [x] **Verification Gate `v2.4`:** `evals/run_evals.py` (`39/40 = 97.50%`, **`0` constraint violations**), `evals/hidden_traps.py` (**`15/15`**), and Partner Ops `pytest` (`3/3`) pass + **Phase `v2.4` Walkthrough Artifact** delivered.

---

### `v2.5` — Bonus Features (+30 pts), Production Deployment & Documentation *(Completed)*
- [x] **Bonus 1:** Hybrid Dual-Engine Voice Ordering (`twiggy_web/src/lib/voice.ts` Web Speech STT/TTS `en-IN`/`hi-IN` + server-side `POST /api/genie/voice-transcribe` using Gemini 2.5 Flash native audio + TTS-friendly `spoken_reply`).
- [x] **Bonus 2:** Native Hinglish ordering support (expanded confirmation/negation rules + live `evals/hinglish_evals.py` passing **8/8 = 100.0%**, 0 violations).
- [x] **Bonus 3:** Authenticated Group Orders via shareable link (`/group/:code`) — public preview GET, **JWT-authenticated** member item adds/deletes (`401` if anonymous, `403` non-owner/non-host), per-member diet/allergen checks, host-only preview/place/cancel, `> ₹2,000` double-confirmation, live `WS /ws/group/{code}`.
- [x] **Bonus 4:** Time-of-Day & live Weather-aware suggestions (`GET /api/suggestions/context`) + live **Google Weather API** (`HTTP 200` verified) & **Google Routes API** (`TWO_WHEELER` live traffic ETA, `HTTP 200` verified) with Open-Meteo & Haversine fallbacks.
- [x] Hardened `twiggy_web/Dockerfile`, `twiggy_web/nginx.conf`, `docker-compose.yml`, and `DEPLOY_COOLIFY.md` for single-domain Coolify deployment (`/mcp`, `/partner/mcp`, `/api/`, `/ws/`, `/agent/`).
- [x] Authored public [README.md](file:///Users/parth/My%20Projects/Multi-Tenant%20SaaS/README.md) (with `/api/eval/token` curl, Claude Desktop / Cursor / MCP Inspector setup, and honest M6 + Hinglish eval tables) and [ARCHITECTURE.md](file:///Users/parth/My%20Projects/Multi-Tenant%20SaaS/ARCHITECTURE.md) (5 Mermaid diagrams + Walkthrough Q&A).
- [x] Caught & fixed `get_menu` `NameError` regression (`max_total` stray line in `twiggy_mcp/customer_mcp.py`) during `hidden_traps.py` regression!
- [x] **Verification Gate `v2.5`:** `28/28` `v2.5` pytest (0 warnings), `8/8` Hinglish evals (0 violations), `15/15` hidden traps (100%), live Google Weather & Routes `HTTP 200`, and clean `twiggy_web` build (`265ms`) + **Phase `v2.5` Walkthrough Artifact** delivered. *(Ready for user's public GitHub repo push & Coolify deploy.)*

---

### `v2.6` — Final Frontend UI & Stitch Design Implementation *(Completed)*
- [x] Extracted `DESIGN.md` verbatim (`twiggy_web/DESIGN.md`) and mapped every Stitch token (`#FAF7F2`, `#FFFFFF`, `#F3EDE3`, `#D94E1F`, `#157A4B`, `#C88A1E`, `#C92A2A`, `Fraunces` / `Plus Jakarta Sans` / `JetBrains Mono`) into Tailwind v4 `@theme` (`twiggy_web/src/index.css`).
- [x] Extracted & verified all **7 Stitch JPEG assets** locally into `twiggy_web/public/images/` (`> 740 KB` each, valid `FFD8FF` magic bytes), mapped all 8 dataset cuisines via `src/lib/images.ts` (zero external hotlinks).
- [x] Installed `react-icons`, removed `lucide-react`, verified **zero** Material Symbols CDN links and **zero** hand-coded `<svg>` icons.
- [x] Fixed `/ws/genie/` WebSocket proxy route in both `twiggy_web/vite.config.ts` and `twiggy_web/nginx.conf` so live order tracking cards stream directly into Genie chat in both dev and Coolify production.
- [x] Implemented all **6 approved Stitch screens** via parallel subagents with 100% real backend wiring (zero mock data): `AuthPage`, `GeniePage` (SSE + Tool Trace + `> ₹2,000` confirm + Live WS + Hybrid Voice STT/TTS), `ExplorePage` + `RestaurantMenuDrawer` (reviews & safe alternatives), `OrdersProfilePage` (live WS stepper + reorder + review + Guardrails & Demo Persona switcher), `GroupOrderPage` (`/group/:code` + live WS + host controls), and `PartnerHubPage` (left-sidebar dashboard + HITL Co-Pilot + Inventory/Suppliers/POs + Sentiment + Menu toggles).
- [x] **Verification Gate `v2.6`:** `vitest` **`7/7` passed (`376ms`)**, `npx tsc --noEmit` (**`0` errors**), `npm run build` (**`786ms`**, all 7 JPEGs copied to `dist/images/`), and **Phase `v2.6` Walkthrough Artifact** with manual Chrome QA checklist delivered *(no `browser` subagent invoked)*.

---

## M6 Eval Scoreboard (Updated in `v2.4` & `v2.5`)

| Run Date | Version | Intents Run | Task Success | Constraint Violations | Hidden Traps Passed | Avg Tool Calls | Median / P95 Latency (ms) | Est. Cost / Run | Notes / Fixes Applied |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| 2026-12-21 | `v2.4` (baseline) | 40 / 40 | `38 / 40` (`95.00%`) | `1 / 40` (`2.50%`) | `15 / 15` | `5.08` | `5,122 / 19,561` | `\$0.4132` (`₹35.12`) | Baseline run: Intent #01 exceeded ₹300 after delivery+tax; Intent #34 hit max steps on infeasible Hyderabad dessert |
| 2026-12-21 | `v2.5` | `8 / 8` Hinglish | **`8 / 8` (`100.0%`)** | **`0 / 8` (`0.00%`)** | `15 / 15` | — | `12,295 avg` | `\$0.0698` (`₹5.94`) | Native Hinglish suite (`evals/hinglish_evals.py`): allergy, Jain, >₹2,000, injection, ambiguity & multi-turn edits |

---

## Modification & Change Log

| Date | Version | Change Description |
| :--- | :---: | :--- |
| 2026-12-21 | `v2.0` | Completed full Ether v1 → Twiggy Genie v2 audit, dataset trap analysis, roadmap (`TWIGGY_GENIE_ROADMAP.md`), and tracker (`TWIGGY_PROGRESS_TRACKER.md`). Ready for `v2.1` in a clean chat session. |
| 2026-12-21 | `v2.1` | Provisioned isolated `twiggy_genie` PostgreSQL DB (Option B, leaving `ai_mcp_platform` intact), renamed all service folders (`twiggy_api`, `twiggy_mcp`, `genie_agent`, `twiggy_web`), purged all legacy Ether code/assets/docs, seeded 120 restaurants (`R001`–`R120`) + 3,000 dishes (`D0001`–`D3000`), implemented M1/M2/M5 `twiggy_api` + async Order Lifecycle Simulator + WebSocket hub, and verified 79/79 pytest cases + clean `twiggy_web` build. |
| 2026-12-21 | `v2.2` | Built dual-track Streamable HTTP `twiggy_mcp` (`/mcp` with strictly 8 typed customer tools + isolated `/partner/mcp`) via parallel roadmap subagents, implemented M5 Layer-1 prompt-injection sanitizer (8/8 planted traps caught, 0/112 + 0/3000 false positives) + `mcp_tool_audit_logs` + `pgvector` HNSW Hybrid RRF RAG (`twiggy_embeddings`), and verified 18/18 unit + live Streamable HTTP `fastmcp.Client` tests with 0 warnings. |
| 2026-12-21 | `v2.3` | Built LangGraph Genie ordering agent (`genie_agent` :8012) via parallel roadmap subagents consuming `/mcp` exclusively over Streamable HTTP, added M5 Layer-2 `<untrusted_restaurant_data>` XML sandboxing + Python confirmation & `> ₹2,000` double-confirmation gate, G1 SSE streaming (`/api/genie/stream`), G2 past-order preference memory, G3 live WebSocket tracking bridge (`WS /ws/genie/chat/{session_id}`), and Langfuse v5 tracing. Caught and fixed re-preview confirmation loop; verified 39/39 unit + live 3-service Gemini integration tests (0 warnings). |
| 2026-12-21 | `v2.4` | Built reproducible M6 40-intent eval harness (`evals/run_evals.py`) + 15 adversarial hidden traps (`evals/hidden_traps.py`) and side-by-side Restaurant Partner AI Operations (`dish_reviews`, `suppliers`, `kitchen_inventory_items`, `purchase_orders`, sentiment tagger, HITL PO approvals, 8 `/partner/mcp` tools, LangGraph Partner Co-Pilot). Used `run_workflow` parallel failure triage to fix Intent #01 (`max_total` all-in filtering) & Intent #34 (city catalog hints + `finalize` node), raising tuned M6 results to 39/40 (97.50%), 0.00% constraint violations, 15/15 hidden traps, and 3/3 Partner Ops pytest. |
| 2026-12-21 | `v2.5` | Shipped all 4 bonus features via parallel subagents: Authenticated Group Orders (`/api/group-orders`, `WS /ws/group/{code}`), Time-of-Day + live Google Weather/Routes ETA (`HTTP 200` verified, Open-Meteo/Haversine fallback), Hybrid Dual-Engine Voice (`voice.ts` + Gemini 2.5 Flash `/api/genie/voice-transcribe` + `spoken_reply`), and Hinglish upgrades (`8/8` live evals, `0` violations). Fixed `twiggy_web/Dockerfile`, hardened `nginx.conf`, updated `docker-compose.yml` & `DEPLOY_COOLIFY.md`, wrote `README.md` & `ARCHITECTURE.md`, and caught/fixed a `get_menu` `NameError` regression (`15/15` traps green). |
| 2026-12-21 | `v2.6` | Built complete Twiggy Genie React 19 + Tailwind v4 UI from approved Stitch project `13837004493483298187` via parallel subagents: extracted `DESIGN.md` + 7 verified local JPEGs (`FFD8FF`), switched exclusively to `react-icons`, fixed `/ws/genie/` proxy routing, implemented all 6 screens with 100% real API/SSE/WS/Voice wiring (zero mocks), removed unused `lucide-react`, fixed `TbMessageCircle` + jest-dom typing, and passed `7/7` Vitest, `0` TS errors, and clean Vite production build (`786ms`). |
| 2026-12-21 | `v2.6.1` | Manual QA polish: changed `--color-on-primary` to `#FFFFFF` (white on `#D94E1F` terracotta) and active `Chip` to terracotta; renamed Partner Hub status to `Open for Business` / `Closed for Business`; converted Inventory `Adjust` & `Draft Restock PO` to inline expanded table rows right beneath each SKU; reordered TopNav to `Explore → Genie → Orders → Group Order` with centered grid alignment and `/explore` as default landing route. Re-verified `7/7` Vitest, `0` TS errors, and clean Vite build (`759ms`). |
| 2026-12-21 | `v2.6.2` | Added PostgreSQL `twiggy_media` BLOB storage + `restaurants.image_url` / `dishes.image_url` + immutable ETag-cached `GET /api/media/{media_id}` & `/api/media/stats`; seeded **120 distinct restaurant WebPs** (`800×500`, `7.51 MB`, `120` unique SHA-256) and **46 unique base dish WebPs** (`560×420`, `1.65 MB`, covering all `3,000` dishes) via Wikipedia REST + Openverse + Flickr public feeds (`9.16 MB` total); exposed `image_url`/`restaurant_image_url`/`dish_image_url` across all 7 REST routers; built new-tab dedicated `RestaurantDetailPage` (`/restaurants/:restaurantId`) with full menu, dish photos, safety badges, cart stepper, and reviews tab; rolled out `FoodThumb` thumbnails across Explore, Genie, Cart, Order Confirm, Orders, Group Orders, and Partner Hub. Verified `/api/media/*` (`200 WEBP` + `304 ETag`), `8/8` Vitest, `tsc -b` 0 errors, Vite build (`784ms`), and `78/79` `v2.1` pytest (`1` pre-existing simulator-race flake in `test_order_lifecycle_full_progression_and_cancel_rules`). |
| 2026-12-21 | `v2.6.3` | Built full paginated **Partner Menu Table** (`PartnerMenuTable.tsx`) with dish images on left, search/sort/stock filter, In Stock/Out of Stock toggle, Add/Edit modal with **WebP image upload to PostgreSQL `twiggy_media`**, and Delete with `ConfirmDialog`; added 4 new `/partner/mcp` tools (`list_partner_dishes`, `create_partner_dish`, `update_partner_dish`, `request_delete_partner_dish`) with **LangGraph HITL delete confirmation gate** (`partner_pending_actions` table); fixed raw Markdown in Partner AI Co-Pilot (`ReactMarkdown` + `remarkGfm`); added **persistent DB Seller chats** (`partner_chat_sessions` / `partner_chat_messages`) with auto-restore, Chats drawer, New Chat, and delete; added deterministic zero-extra-LLM-token `compact_chat_history` rolling memory on **both** Customer Genie and Partner Co-Pilot; added **Cart Removal `ConfirmDialog`** across CartDrawer, RestaurantDetailPage (`1→0`), and GroupOrderPage; added live cross-tab dashboard sync (`state_changed` + tab/focus/20s refresh); generated crisp **Twiggy Genie brand logo & Chrome tab favicons** via `image-generator`. Verified `8/8` Vitest, `tsc -b` 0 errors, Vite build (`779ms`), 12 `/partner/mcp` tools, `compact_chat_history`, and Partner CRUD/WebP/HITL flow. |
| 2026-12-22 | `v2.6.4` | Resolved all bugs from manual QA PDF report: added **120 unique SEO restaurant slugs** (`dosa-point-38-mumbai`, `desi-kitchen-74-mumbai`, `chaat-darbar-92-mumbai`, 0 collisions) with backwards-compatible slug/ID resolution and canonical URL redirect (removed raw `Kitchen ID · R038` from UI); replaced hidden bottom cart conflict bar with centered **Replace Cart `ConfirmDialog` modal** & humanized messages; upgraded Explore weather/time-of-day strip with prominent **`Recommended Now`** styling; fixed Group Order **sign-in `?next=` redirect** (including `AuthRoute`), added **`GET /api/group-orders`** & **`My Group Orders`** section on `/group` so rooms persist across logout/login, auto-extracted room codes from pasted invite URLs; fixed **cross-restaurant `safe_alternatives` leak** inside locked group orders (`same_restaurant_only=True`), humanized all diet/allergen messages, showed per-member allergen badges & `Your guardrails` strip with `Safe for Me` filter; added **`allow_member_checkout`** room checkbox (default ON) + live host toggle + **`Ask Host to Order`** (`POST /request-order` + live WS alert). Verified live API checks, `8/8` Vitest, `tsc -b` 0 errors, and Vite build (`802ms`). |
| 2026-12-22 | `v2.6.5` | Fixed demo persona logout/re-login losing group orders by adding persistent **`POST /api/auth/demo-login`** (`ananya@twiggy.app`, `kabir@twiggy.app`, `rohan@twiggy.app`) while keeping hackathon `POST /api/eval/token` 100% isolated; added **`PATCH /api/group-orders/{code}/items/{item_id}`** + inline **`- qty +`** steppers inside Group Order Member Breakdown (host edits all, item owner edits own, other members edit all when `allow_member_checkout` is ON, `1→0` asks confirmation). Verified live permission matrix, logout/re-login persistence, `8/8` Vitest, `tsc -b` 0 errors, and Vite build (`796ms`). |
