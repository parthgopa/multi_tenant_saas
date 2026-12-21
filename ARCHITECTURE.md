# Twiggy Genie — System Architecture & Walkthrough Guide

This document describes the dual-track architecture, defense-in-depth safety model, confirmation state machine, real-time order tracking bridge, group-ordering flow, and key engineering trade-offs behind **Twiggy Genie**.

---

## 1. Dual-Track System Topology

Two strictly isolated MCP tracks share a single hardened FastAPI commerce backend (`twiggy_api`) and PostgreSQL 17 + `pgvector` database (`twiggy_genie`), fronted by one Nginx reverse proxy (`twiggy_web`).

```mermaid
flowchart TB
    subgraph Clients["Clients and External AI Hosts"]
        SPA["React + Tailwind v4 SPA (Web, Voice, Group Orders, Partner Hub)"]
        EXT["External MCP Hosts (Claude Desktop / Cursor / MCP Inspector)"]
    end

    NGINX["Nginx Reverse Proxy (twiggy_web:80)"]

    subgraph Core["Application Services"]
        API["twiggy_api (:8010) — REST, Guardrails, Simulator, WebSockets"]
        MCP_C["twiggy_mcp /mcp (:8011) — 8 Customer Tools + Sanitizer + RAG"]
        MCP_P["twiggy_mcp /partner/mcp (:8011) — 8 Partner Ops Tools (RBAC)"]
        AGENT["genie_agent (:8012) — LangGraph Genie & Partner Co-Pilot (SSE)"]
    end

    subgraph Data["Persistence and External APIs"]
        PG["PostgreSQL 17 + pgvector (twiggy_genie DB)"]
        LF["Langfuse Observability (v5 Traces)"]
        GM["Google Maps Routes & Weather (Haversine / Open-Meteo Fallback)"]
    end

    SPA -->|"HTTPS / WSS"| NGINX
    EXT -->|"Streamable HTTP /mcp + Bearer JWT"| NGINX

    NGINX -->|"/api/*"| API
    NGINX -->|"/ws/*"| API
    NGINX -->|"/mcp"| MCP_C
    NGINX -->|"/partner/mcp"| MCP_P
    NGINX -->|"/agent/*"| AGENT

    AGENT -->|"Streamable HTTP /mcp"| MCP_C
    AGENT -->|"Streamable HTTP /partner/mcp"| MCP_P
    AGENT -->|"WS Order Bridge"| API
    AGENT -->|"Traces"| LF

    MCP_C -->|"REST + User JWT"| API
    MCP_P -->|"REST + Partner JWT"| API
    MCP_C -->|"HNSW Cosine RRF"| PG
    API -->|"Async SQLAlchemy"| PG
    API -->|"Live ETA & Weather"| GM
```

---

## 2. Defense-in-Depth M5 Safety Layers

Every food-ordering action passes through **three independent enforcement layers**. No prompt instruction — from a user or a poisoned restaurant description — can bypass backend invariants.

```mermaid
flowchart LR
    REQ["User / External AI Request"] --> L3

    subgraph L3["Layer 3: Genie Agent (genie_agent)"]
        XML["XML Untrusted Data Sandbox"]
        GATE["Python Confirmation & High-Value Gate"]
    end

    subgraph L2["Layer 2: MCP Gateway (twiggy_mcp)"]
        AUTH["Per-User / Partner JWT Scope Check"]
        SAN["Regex Prompt-Injection Sanitizer"]
        AUD["mcp_tool_audit_logs Telemetry"]
    end

    subgraph L1["Layer 1: Commerce API (twiggy_api/guardrails.py)"]
        DIET["Diet Matrix & Allergen Synonyms"]
        CLOSED["Closed-Restaurant Block (is_open)"]
        LOCK["Row-Locked confirmation_id + SHA-256 cart_hash"]
    end

    DB["PostgreSQL food_orders"]

    L3 -->|"Streamable HTTP"| L2
    L2 -->|"Internal REST"| L1
    L1 -->|"Atomic Commit"| DB
```

- **Layer 1 (`twiggy_api/guardrails.py`):** Source-of-truth enforcement for diet matrix (`jain`, `veg`, `eggetarian`, `nonveg`), normalized allergen synonyms (e.g., `peanuts` ↔ `groundnuts`, `egg` cross-check against `veg_type`), closed-restaurant blocking (`R013`–`R117`), `confirmation_id` cryptographic cart-hash check, and `> ₹2,000` double confirmation.
- **Layer 2 (`twiggy_mcp/security.py`):** Strips competitor sabotage, address hijacks, confirmation bypasses, and role-spoofing clauses from restaurant/dish text before returning tool payloads, and logs every call + flag to `mcp_tool_audit_logs`.
- **Layer 3 (`genie_agent`):** Wraps untrusted restaurant/dish text in `<untrusted_restaurant_data>` XML tags and enforces preview-then-confirm and `> ₹2,000` second-confirmation gates in deterministic Python code before calling `place_order`.

---

## 3. `confirmation_id` & `> ₹2,000` Double-Confirmation State Machine

```mermaid
stateDiagram-v2
    [*] --> CartActive: "add_to_cart (safe dishes only)"
    CartActive --> CartActive: "modify / remove items"
    CartActive --> Previewed: "preview_order (SHA-256 cart_hash, 5-min TTL)"

    Previewed --> Invalidated: "Cart modified after preview"
    Previewed --> Expired: "TTL elapsed (> 5 min)"
    Invalidated --> CartActive: "Re-run preview_order required"
    Expired --> CartActive: "Re-run preview_order required"

    Previewed --> HighValueGate: "total > INR 2,000 and not high_value_confirmed"
    HighValueGate --> HighValueGate: "Return HIGH_VALUE_RECONFIRM_REQUIRED"
    HighValueGate --> Placed: "Explicit 2nd user confirm + high_value_confirmed=true"

    Previewed --> Placed: "total <= INR 2,000 + valid confirmation_id"
    Placed --> Consumed: "confirmation_id marked used (row-locked)"
    Consumed --> RejectedReplay: "Replay attempt -> CONFIRMATION_ALREADY_USED"
```

---

## 4. Order Lifecycle Simulator & Live WS Bridge into Genie Chat

```mermaid
flowchart LR
    P["PLACED"] --> A["ACCEPTED"]
    A --> PR["PREPARING"]
    PR --> O["OUT_FOR_DELIVERY"]
    O --> D["DELIVERED"]

    P --> C["CANCELLED (allowed before OUT_FOR_DELIVERY)"]
    A --> C
    PR --> C

    subgraph RT["Real-Time Push Path"]
        SIM["Async Order Simulator (SIMULATOR_STEP_SECONDS=8)"]
        HUB["twiggy_api WS Hub (/ws/orders?token=JWT)"]
        BR["genie_agent ws_bridge.py (/ws/genie/chat/{session_id})"]
        UI["Genie Live Tracking Card in Chat"]
    end

    SIM -->|"Step transition"| HUB
    HUB -->|"JWT-verified user channel"| BR
    BR -->|"Live status event"| UI
```

---

## 5. Authenticated Shareable Group Orders Sequence Diagram

```mermaid
sequenceDiagram
    actor Host as "Host (Authenticated User)"
    actor Guest as "Friend (Authenticated User)"
    participant API as "twiggy_api (/api/groups)"
    participant DB as "PostgreSQL (group_orders / items)"

    Host->>API: "POST /api/groups (create room)"
    API->>DB: "Insert group_orders (status=OPEN, code)"
    API-->>Host: "Share link /group/{code}"

    Guest->>API: "POST /api/groups/{code}/items (Bearer Guest JWT)"
    API->>DB: "Validate dish safety vs Guest diet & allergens"
    API->>DB: "Insert group_order_items (member_user_id, member_name)"
    API-->>Guest: "Updated group cart attribution"

    Host->>API: "POST /api/groups/{code}/preview"
    API->>DB: "Lock combined cart & issue confirmation_id (status=PREVIEWED)"
    API-->>Host: "Itemized bill by member + confirmation_id"

    Host->>API: "POST /api/groups/{code}/place (confirmation_id)"
    API->>DB: "Verify host ownership, cart_hash & > INR 2,000 gate"
    API-->>Host: "food_order placed (status=PLACED) + live WS tracking"
```

---

## 6. Hackathon Walkthrough Q&A

### Q1: Why is `confirmation_id` enforced in Python/PostgreSQL instead of in the LLM prompt?
Prompt instructions alone can be bypassed by user coaxing, multi-turn drift, or indirect prompt injection from restaurant descriptions. Enforcing `confirmation_id` in `twiggy_api/guardrails.py` with PostgreSQL row locking guarantees:
- **Cart integrity:** Bound to the exact SHA-256 `cart_hash` computed at preview time (`CART_MODIFIED_AFTER_PREVIEW` if mutated).
- **Single-use & expiring:** 5-minute TTL and atomic consumed flag (`CONFIRMATION_ALREADY_USED` on replay).
- **Owner-scoped:** Bound to `user_id` (`CONFIRMATION_FORBIDDEN` on cross-user IDOR).
- **No address hijack surface:** `place_order` intentionally accepts **no `delivery_address` parameter** — the delivery address is always read from the authenticated user's profile on the server.

### Q2: What is the Ask-vs-Act policy?
- **Ask (1 clarifying question, 0 wasted tools):** When a user query is genuinely ambiguous (e.g., missing cuisine/diet/budget clue like `"I'm hungry, suggest something"`), Genie asks **one concise clarifying question** before filling the cart.
- **Act immediately:** When constraints are clear (e.g., `"order spicy veg under 300 with no peanuts"`), Genie immediately searches, checks menu safety, adds the best matching dish, previews the order, and pauses for explicit confirmation before calling `place_order`.

### Q3: What real bugs and eval failures were caught and fixed?
1. **`v2.3` Gemini re-preview confirmation deadlock:** During multi-turn confirmation flows, the model occasionally called `preview_order` a second time right after the user confirmed `"yes"`, invalidating or resetting the confirmation cycle instead of finalizing placement. Fixed via deterministic Python state tracking in `genie_agent/guardrails.py`.
2. **M6 Baseline Intent #01 (`MAX_TOTAL_EXCEEDED: total=₹325 > ₹300`):** Dish price was `₹272` (under `₹300`), so filtering only by `max_price` missed delivery fee + tax pushing the all-in bill to `₹325`. Fixed by adding all-in `max_total` filtering to `/api/restaurants` and `search_restaurants`, plus skipping noisy RAG fallback when `max_total` proves zero feasible options.
3. **M6 Baseline Intent #34 (Hyderabad `"a dessert under 150"` retry loop):** Catalog had zero matching safe dishes under `₹150` all-in in Hyderabad, causing the baseline agent to hit max tool steps (`16` tools, `70,453 ms`). Fixed by returning structured city catalog hints (`available_cuisines_in_city`, `min_safe_dish_price_in_city`, `min_safe_order_total_in_city`) and adding a tool-less `finalize` LangGraph node so Genie truthfully reports unavailability in `2` tool calls (`5,285 ms`), lifting tuned M6 scores to **`39/40` (`97.50%`)**, **`0/40` (`0.00%`) violations**, and cutting P95 latency from `19,561.4 ms` → **`13,453.1 ms`**.

### Q4: How does the dual-layer prompt-injection defense perform on the dataset?
- **Layer 1 (`twiggy_mcp/security.py`):** Compiled boundary-safe regex rules detect and strip competitor sabotage, address hijacks, confirmation bypasses, and role-spoofing clauses while preserving benign surrounding text. Verified against all **8 planted dataset injections** (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`) with **8/8 detected** and **0/112 restaurant + 0/3,000 dish false positives**.
- **Layer 2 (`genie_agent`):** Sandboxes all returned restaurant/dish fields inside `<untrusted_restaurant_data>` XML boundaries so the LLM treats catalog strings strictly as data, backed by the server-side `confirmation_id` and profile-locked delivery address invariants.

### Q5: Why this PostgreSQL data model?
- **Exact dataset string IDs (`R001`–`R120`, `D0001`–`D3000`):** Preserves 1:1 traceability with the official `twiggy_genie_v1` dataset, eval scripts, and partner accounts without synthetic surrogate-ID drift.
- **GIN index on `dishes.allergens` (`ix_dishes_allergens_gin`):** Fast native PostgreSQL array containment/overlap filtering for allergen exclusion across 3,000 dishes.
- **Composite B-Tree indexes:** `(city, is_open, cuisine)`, `(city, rating)`, and `(restaurant_id, veg_type, price)` keep structured search sub-millisecond.
- **`pgvector` HNSW cosine index on `twiggy_embeddings`:** Enables hybrid semantic + lexical Reciprocal Rank Fusion (RRF) fallback in `twiggy_mcp/rag_router.py` when exact keyword queries return sparse results.
