# Architecture Guide, File Reference & Hosting Blueprint

This guide aligns the standard **MCP (Model Context Protocol)** architecture with every folder, Python file, startup sequence, and VPS hosting detail in this project.

---

## 1. How the MCP Diagram Maps to Our Project

Think of the standard 3-column MCP diagram (**Host + LLM + MCP Client** → **MCP Server** → **Backend Systems**):

```text
+------------------------------------------+       +---------------------------------+       +------------------------------------+
|  LEFT: HOST APPLICATION (Phases 4 & 5)   |       |  MIDDLE: MCP SERVER (Phase 2-3) |       |  RIGHT: BACKEND SYSTEMS (Phase 1)  |
|                                          |       |                                 |       |                                    |
|  1. Chat UI (/frontend, Port 5173)       |       |  /mcp_gateway (Port 8011)       |       |  /commerce_api (Port 8010)         |
|     - User: "Check order #1 & refund it" |  MCP  |  - Translates OpenAPI -> Tools  | REST  |  - Products, Orders, Payments,     |
|  2. Orchestrator (/agent_api, Port 8012) | ----> |  - Checks Vendor MCP API Key    | ----> |    Refunds, Policies, Analytics    |
|     - LLM Brain: Gemini 2.5 Flash        | HTTP  |  - Enforces read_only/write     | HTTP  |  - Strict vendor_id row isolation  |
|     - MCP Client: calls /mcp tools       | /mcp  |  - Injects X-Vendor-ID header   |       |                                    |
|     - HITL Guard: pauses before writes   |       |  - Logs every call to Postgres  |       |  VPS PostgreSQL + pgvector (5432)  |
+------------------------------------------+       +---------------------------------+       +------------------------------------+
```

| Concept in Your Diagram | Our Project Component | Phase |
| --- | --- | --- |
| **Host (Chat UI)** | `/frontend` (React + TS + Vite, Port `5173`) | Phase 5 |
| **LLM (Brain)** | Google Gemini (`gemini-2.5-flash`) inside `/agent_api` | Phase 4 |
| **MCP Client (Plug)** | LangGraph MCP Client inside `/agent_api` (and `test_mcp_client.py` for testing now) | Phase 2 & 4 |
| **MCP Server (Gateway)** | `/mcp_gateway` (`FastMCP` over Streamable HTTP at `/mcp`, Port `8011`) | Phase 2 & 3 |
| **Tools / Backends (MySQL, Razorpay, etc.)** | `/commerce_api` (14 REST endpoints, Port `8010`) + VPS PostgreSQL `pgvector:pg17` | Phase 1 |

**Why this solves the N × M problem:** Tomorrow, if you want **Claude Desktop**, **Cursor**, or **OpenAI** to talk to your store, they already have built-in **MCP Clients**. You just hand them `http://<your-host>:8011/mcp` + a Vendor API key (`mcp_live_...`), and they instantly get all your tools with RBAC and audit logging—**zero backend code changes**.

---

## 2. Complete Python File Map (Phases 1 & 2)

### Service 1: `/commerce_api` (Multi-Vendor SaaS Backend — Port `8010`)

| File | Purpose & Key Functions |
| --- | --- |
| `commerce_api/main.py` | Clean FastAPI entrypoint (~48 lines). Mounts the 4 routers, enables CORS, runs `seed_database()` once on startup via `lifespan`, and launches Uvicorn on port `8010`. |
| `commerce_api/database.py` | Reads `DATABASE_URL` from `.env`, swaps `postgres://` → `postgresql+asyncpg://` for SQLAlchemy async, exposes `engine`, `AsyncSessionLocal`, `get_db()`, and `init_db()` (enables `pgvector` + creates tables). |
| `commerce_api/models.py` | Defines the 6 SQLAlchemy ORM tables: `Vendor`, `User`, `Product`, `Order`, `Payment`, `Policy`. Every tenant table has a `vendor_id` foreign key + index. |
| `commerce_api/auth.py` | Password hashing (`hash_password`, `verify_password`), JWT signing (`create_access_token`, `decode_access_token`), and `get_current_vendor()` dependency enforcing Bearer JWT / `X-Vendor-ID` isolation. |
| `commerce_api/schemas.py` | Pydantic v2 request/response schemas with descriptive `Field(description=...)` metadata that feeds directly into `/openapi.json`. |
| `commerce_api/seed.py` | Idempotent seeder (`seed_database()`). Populates *Apex Electronics* (`ID=1`) and *Urban Threads* (`ID=2`), 5 products each, sample orders, dummy payments, and distinct vendor policies. |
| `commerce_api/routers/vendors.py` | 3 endpoints: `POST /api/vendors/register`, `POST /api/auth/login`, `GET /api/vendors/me`. |
| `commerce_api/routers/products.py` | 4 endpoints: `POST /api/products`, `GET /api/products`, `PATCH /api/products/{id}/stock`, `DELETE /api/products/{id}`. |
| `commerce_api/routers/orders.py` | 5 endpoints: `POST /api/orders`, `GET /api/orders`, `GET /api/orders/{id}`, `POST /api/payments/charge`, `POST /api/orders/{id}/refund`. |
| `commerce_api/routers/policies.py` | 2 endpoints: `GET /api/policies`, `GET /api/analytics/summary`. |

### Service 2: `/mcp_gateway` (Dynamic Multi-Tenant MCP Server — Port `8011`)

| File | Purpose & Key Functions |
| --- | --- |
| `mcp_gateway/main.py` | Clean FastAPI + `FastMCP` entrypoint. Mounts the Streamable HTTP MCP server at `/mcp`, mounts `/admin/*` REST routes, and launches Uvicorn on port `8011`. |
| `mcp_gateway/database.py` | Connects to the same VPS PostgreSQL (`ai_mcp_platform`), defines `McpApiKey` (`mcp_api_keys`) and `McpAuditLog` (`mcp_audit_logs`), reads `COMMERCE_API_URL`, and seeds default vendor keys (`mcp_live_apex_001`, `mcp_live_urban_002`). |
| `mcp_gateway/openapi_loader.py` | `load_openapi_tools(mcp)`: fetches `{COMMERCE_API_URL}/openapi.json`, inspects every route's parameters & JSON body schema, tags `GET` as `read` and `POST`/`PATCH`/`DELETE` as `write`, and dynamically registers 12 operational MCP tools. |
| `mcp_gateway/auth_rbac.py` | `extract_api_key_from_headers()`, `authorize_tool_call(access_level)` (blocks `write` tools if vendor is `read_only`), and `log_audit_event(...)` (writes every call + latency to `mcp_audit_logs`). |
| `mcp_gateway/routers/admin.py` | Admin REST APIs: `GET /admin/tools`, `GET /admin/keys`, `PATCH /admin/keys/{vendor_id}/permission`, `GET /admin/audit-logs`, `GET /admin/rag/stats`, `POST /admin/rag/reindex`. |
| `mcp_gateway/rag_router.py` | Phase 3 Hybrid RAG engine: creates `embeddings` table (`vector(768)` HNSW + `tsvector` GIN), idempotently indexes vendor policies/products/OpenAPI schemas via `gemini-embedding-001`, and registers `search_vendor_knowledge` & `discover_relevant_tools` MCP tools. |
| `mcp_gateway/test_mcp_client.py` | Phase 2 verification script acting as an MCP Client over Streamable HTTP to test tool discovery, tenant isolation, RBAC blocking, and audit logging. |
| `mcp_gateway/test_rag_client.py` | Phase 3 verification script testing semantic policy lookup, exact SKU hybrid search, dynamic tool routing, and cross-tenant isolation. |

### Service 3: `/agent_api` (LangGraph Stateful AI Agent + HITL — Port `8012`)

| File | Purpose & Key Functions |
| --- | --- |
| `agent_api/main.py` | Clean FastAPI entrypoint (~45 lines). Initializes `AsyncPostgresSaver` + compiled LangGraph in `lifespan`, mounts `routers/chat.py`, runs on port `8012`. |
| `agent_api/graph.py` | The LangGraph state machine (`AgentState`, `_agent_node`, `_execute_tool_calls`, `_route_after_agent`, `init_agent_graph`, `run_agent_turn`, `resume_agent_approval`, `get_thread_state`). Pauses automatically via `interrupt_before=["write_tools"]`. |
| `agent_api/mcp_client.py` | Official `fastmcp` Streamable HTTP client (`fetch_mcp_tools`, `call_mcp_tool`) connecting `/agent_api` to `MCP_GATEWAY_URL` (`http://localhost:8011/mcp`). |
| `agent_api/guardrails.py` | Security layer: `SYSTEM_PROMPT`, `check_input_safety()` (blocks prompt-injection inputs), `wrap_untrusted_tool_output()` (`<untrusted_data>` XML delimiters), and `sanitize_output_pii()`. |
| `agent_api/routers/chat.py` | REST APIs: `POST /api/chat`, `POST /api/chat/{thread_id}/approve`, `GET /api/chat/{thread_id}/state`. |
| `agent_api/test_agent_hitl.py` | End-to-end Phase 4 verification script testing auto-read RAG, HITL pause on refund, reject, approve, and input guardrail blocking. |

---

## 3. What Happens When the Servers Start?

### Step A: Starting `commerce_api` (`python3 commerce_api/main.py` on Port `8010`)
1. Reads `.env` → connects async SQLAlchemy pool to VPS PostgreSQL (`ai_mcp_platform`).
2. `lifespan` runs `seed_database()` → executes `CREATE EXTENSION IF NOT EXISTS vector;`, creates the 6 commerce tables if missing, and seeds Apex Electronics & Urban Threads if not already present (skips on restarts).
3. FastAPI auto-generates `http://localhost:8010/openapi.json` describing all 14 endpoints.

### Step B: Starting `mcp_gateway` (`python3 mcp_gateway/main.py` on Port `8011`)
1. Connects to VPS PostgreSQL (`ai_mcp_platform`) → creates `mcp_api_keys` & `mcp_audit_logs` tables and seeds `mcp_live_apex_001` & `mcp_live_urban_002` if missing.
2. Calls `GET {COMMERCE_API_URL}/openapi.json` (`http://localhost:8010/openapi.json`).
3. Dynamically builds 12 typed MCP tools (`list_products`, `refund_order`, etc.) and exposes them over Streamable HTTP at `http://localhost:8011/mcp`.

### Step C: What Happens During a Tool Call (e.g., `refund_order(id=1)`)
1. MCP Client sends JSON-RPC `tools/call` to `POST http://localhost:8011/mcp` with header `Authorization: Bearer mcp_live_apex_001`.
2. `auth_rbac.py` validates the key in Postgres → resolves `vendor_id = 1`, `permission = read_write`. (If `read_only`, immediately blocks it, logs `status="denied"`, and returns a permission error.)
3. `openapi_loader.py` forwards `POST http://localhost:8010/api/orders/1/refund` with header `X-Vendor-ID: 1`.
4. `commerce_api` updates order status, payment status, vendor balance, and stock strictly for `vendor_id = 1`, then returns JSON.
5. `mcp_gateway` logs `status="success"` + `latency_ms` into `mcp_audit_logs` and returns the tool result to the MCP Client / LLM.

---

## 4. What Is `COMMERCE_API_URL` & How Will Hosting Work on Your VPS?

### What is `COMMERCE_API_URL`?
It is an environment variable telling `mcp_gateway` where `commerce_api` is running:
- **On your Mac (local dev):** defaults to `http://localhost:8010` (no extra `.env` config needed).
- **On your VPS (Docker Compose / Coolify):** set `COMMERCE_API_URL=http://commerce_api:8010` (Docker's internal service name) so `mcp_gateway` calls `commerce_api` over the fast private Docker network without leaving the VPS.

### How Hosting Works on Coolify (Will there be separate resources/ports?)
You do **NOT** need 4 separate VPS servers or 4 separate Coolify projects:
- **1 Coolify Docker Compose Resource** runs all 4 containers together (`commerce_api`, `mcp_gateway`, `agent_api`, `frontend`) on a shared private Docker network, all connecting to your existing VPS `pgvector:pg17` database.
- **Internal Ports (private inside Docker network):**
  - `commerce_api:8010` (private — only `mcp_gateway` & `frontend` dev need it)
  - `mcp_gateway:8011` (internal for `agent_api`, optionally exposed via HTTPS like `mcp.yourdomain.com` if external AI clients connect)
  - `agent_api:8012` (called by `frontend`)
  - `frontend:5173` (or Nginx port `80` in production, exposed via Coolify/Traefik on your public domain like `ai.yourdomain.com`)
- **Zero port conflicts:** Inside Docker Compose, containers don't even have to publish internal ports to the host unless you explicitly want direct IP:port access — Coolify's Traefik reverse proxy routes HTTPS domains cleanly to the right container!
