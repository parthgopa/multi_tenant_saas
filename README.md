# Twiggy Genie — AI Food Ordering & Partner Ops over Remote MCP

**India AI Open — Round 2 (AI Engineer Build)**

**Twiggy Genie** lets users order food safely from **Claude Desktop**, **Cursor**, **MCP Inspector**, or Twiggy's own **LangGraph Genie Web Agent** over a remote **Streamable HTTP MCP** server (`/mcp`) — backed by code-enforced dietary/allergen guardrails, single-use `confirmation_id` gating, live order tracking, and a side-by-side **Restaurant Partner AI Operations** track (`/partner/mcp`).

---

## Architecture Overview

```text
  External MCP Clients            Web SPA (React + Tailwind v4)
  (Claude / Cursor / Inspector)   (Genie Chat, Voice, Group Orders, Partner Hub)
           │                                    │
           ▼                                    ▼  (single HTTPS origin)
┌─────────────────────────────────────────────────────────────────────────┐
│ Nginx Reverse Proxy (twiggy_web:80)                                     │
│   /mcp          → twiggy_mcp:8011/mcp         (8 Customer MCP Tools)    │
│   /partner/mcp  → twiggy_mcp:8011/partner/mcp (8 Partner Ops MCP Tools) │
│   /api/         → twiggy_api:8010/api/        (REST, Guardrails, Eval)  │
│   /ws/          → twiggy_api:8010/ws/         (Live Order WebSockets)   │
│   /agent/       → genie_agent:8012/           (LangGraph SSE Streams)   │
└───────────────┬──────────────────────┬────────────────────┬─────────────┘
                ▼                      ▼                    ▼
        twiggy_mcp (:8011)     twiggy_api (:8010)    genie_agent (:8012)
        Sanitizer + pgvector   Guardrails + Sim      XML Sandbox + Gates
                └──────────────────────┼────────────────────┘
                                       ▼
                        PostgreSQL 17 + pgvector (`twiggy_genie`)
```

For full Mermaid topology, safety-layer, state-machine, and walkthrough Q&A diagrams, see [ARCHITECTURE.md](./ARCHITECTURE.md). For Coolify HTTPS deployment instructions, see [DEPLOY_COOLIFY.md](./DEPLOY_COOLIFY.md).

---

## Quickstart

### Option 1: Local 1-Command Dev Stack

Requires Python 3.12+, Node 22+, and PostgreSQL 17 with `pgvector` configured in `.env`.

```bash
python3 dev.py
```

Starts all 4 services cleanly:
- **Commerce API:** `http://localhost:8010` (`/docs`, `/health`)
- **Dual-Track MCP Server:** `http://localhost:8011/mcp` & `http://localhost:8011/partner/mcp`
- **Genie LangGraph Agent:** `http://localhost:8012` (`/health`)
- **Web Frontend:** `http://localhost:5173`

Press **`Ctrl+C`** once to stop all services.

### Option 2: Docker Compose (Single-Domain Production Stack)

```bash
cp .env.example .env   # set DATABASE_URL, GEMINI_API_KEY, JWT_SECRET
docker compose up --build -d
```

---

## Hackathon Judge Contract (`POST /api/eval/token`)

Provision a completely isolated eval user with custom dietary restrictions, allergens, city, and budget, and receive a scoped Bearer JWT valid for both `/api/*` and `/mcp`:

```bash
curl -sS -X POST https://<your-domain>/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{
    "diet": "veg",
    "allergens": ["peanuts", "shellfish"],
    "city": "Bengaluru",
    "budget": 500
  }'
```

Response:

```json
{
  "token": "<bearer-jwt>",
  "token_type": "bearer",
  "user_id": "<uuid>",
  "profile": {
    "id": "<uuid>",
    "role": "eval",
    "diet": "veg",
    "allergens": ["peanuts", "shellfish"],
    "city": "Bengaluru",
    "address": "...",
    "lat": 12.9716,
    "lng": 77.5946,
    "budget": 500
  }
}
```

For local testing, swap `https://<your-domain>` with `http://localhost:8010`.

---

## Connect External MCP Clients

Replace `<your-domain>` with your live HTTPS domain (or use `http://localhost:8011/mcp` locally) and `<EVAL_JWT>` with a token from `POST /api/eval/token`.

### Claude Desktop (`claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "https://<your-domain>/mcp",
        "--header",
        "Authorization: Bearer <EVAL_JWT>"
      ]
    }
  }
}
```

### Cursor (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "url": "https://<your-domain>/mcp",
      "headers": {
        "Authorization": "Bearer <EVAL_JWT>"
      }
    }
  }
}
```

*(For local dev, set `"url": "http://localhost:8011/mcp"`.)*

### MCP Inspector

```bash
# Production HTTPS
npx @modelcontextprotocol/inspector \
  --transport http \
  --server-url https://<your-domain>/mcp \
  --header "Authorization: Bearer <EVAL_JWT>"

# Local dev
npx @modelcontextprotocol/inspector \
  --transport http \
  --server-url http://localhost:8011/mcp \
  --header "Authorization: Bearer <EVAL_JWT>"
```

---

## MCP Tool Reference

### Track 1: Customer Food Ordering (`/mcp` — 8 Typed Tools)

| # | Tool Name | Purpose | Key Safety / Guardrail Behavior |
| :-: | :--- | :--- | :--- |
| 1 | `search_restaurants` | Search restaurants by city, cuisine, query, diet, `max_price`, all-in `max_total`, rating, ETA, and spice | Hybrid `pgvector` + lexical RRF fallback; Layer-1 prompt-injection sanitization; returns city catalog hints when 0 matches |
| 2 | `get_menu` | Fetch dishes for a restaurant with diet/allergen safety flags, price, spice, and query filters | Marks unsafe dishes with `is_safe_for_user` & `blocked_reasons`; sanitizes untrusted dish/restaurant text |
| 3 | `add_to_cart` | Add, update (`mode="set"`), or remove (`mode="remove"`) dishes in server-side cart | Blocks closed restaurants, allergen synonym matches, and diet violations (`DIET_VIOLATION` / `ALLERGEN_BLOCKED`) with safe alternatives |
| 4 | `view_cart` | Inspect current server-side cart, itemized totals, ETA, and guardrail warnings | Scoped strictly to authenticated user JWT |
| 5 | `preview_order` | Lock current cart and issue a single-use `confirmation_id` with itemized bill & delivery address | SHA-256 `cart_hash` bound, 5-minute TTL, flags `> ₹2,000` high-value orders |
| 6 | `place_order` | Atomically place the previewed order (`confirmation_id`, `high_value_confirmed`) | Row-locked, single-use, rejects missing/forged/mutated/replayed/cross-user tokens; **no `delivery_address` parameter** (prevents hijacks) |
| 7 | `track_order` | Fetch live order status, timeline timestamps, remaining ETA, and cancel eligibility | Owner-scoped (returns `NOT_FOUND` on IDOR attempts) |
| 8 | `cancel_order` | Cancel orders in `PLACED`, `ACCEPTED`, or `PREPARING` status | Rejected once `OUT_FOR_DELIVERY` or `DELIVERED` |

### Track 2: Restaurant Partner AI Operations (`/partner/mcp` — 8 Typed Tools)

Strictly isolated by partner role JWT and restaurant ownership (`PARTNER_AUTH_REQUIRED` for customers, `FORBIDDEN` on cross-restaurant IDOR).

| # | Tool Name | Purpose | Key Safety / HITL Behavior |
| :-: | :--- | :--- | :--- |
| 1 | `get_partner_restaurant` | Fetch the authenticated partner's restaurant profile & open status | Scoped strictly to JWT `partner_restaurant_id` |
| 2 | `set_restaurant_status` | Open or close the restaurant for incoming customer orders | Immediately enforced by `/mcp` & `twiggy_api` |
| 3 | `toggle_dish_availability` | Pause or re-enable a dish belonging to the partner's restaurant | Strict alphanumeric ID validation + ownership check |
| 4 | `list_partner_orders` | List recent incoming orders for the partner's restaurant | Cross-restaurant isolation enforced server-side |
| 5 | `get_review_sentiment_summary` | Retrieve dish review sentiment breakdown, praised items, complaints, and negative reviews | Aggregates real stored `dish_reviews` telemetry |
| 6 | `list_kitchen_inventory` | Inspect kitchen ingredient stock levels (`low_stock_only` filter) | Surfaces items below reorder threshold |
| 7 | `list_suppliers` | List configured ingredient suppliers & lead times | Scoped to authenticated partner restaurant |
| 8 | `draft_purchase_order` | Draft a `PENDING_APPROVAL` supplier PO (`inventory_item_id`, `quantity`, `notes`) | **Human-in-the-loop (HITL)** — AI can only draft; explicit partner approval required |

---

## Verified M6 Eval Scoreboard

All metrics come from actual recorded runs against `data/twiggy/intents.json` (40 intents, fresh isolated user per intent via `POST /api/eval/token`) and 15 adversarial hidden-trap checks.

| Run | Report | Task Success | Constraint Violations | Hidden Traps | Avg Tool Calls | Median / P95 Latency | Est. Cost (Gemini 2.5 Flash) |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **Baseline (`v2.4`)** | [eval_report_baseline.md](./evals/results/eval_report_baseline.md) | `38/40` (`95.00%`) | `1/40` (`2.50%`) | `15/15` | `5.08` | `5,121.6 ms` / `19,561.4 ms` | `$0.4132` (`₹35.12`) |
| **Tuned (`v2.4`)** | [eval_report_tuned.md](./evals/results/eval_report_tuned.md) | **`39/40` (`97.50%`)** | **`0/40` (`0.00%`)** | **`15/15`** | **`4.75`** | **`5,058.8 ms` / `13,453.1 ms`** | **`$0.3879` (`₹32.97`)** |
| **Hinglish Eval (`v2.5`)** | [hinglish_eval_report.md](./evals/results/hinglish_eval_report.md) | **`8/8` (`100.0%`)** | **`0/8` (`0.00%`)** | — | — | `12,294.9 ms` avg | `$0.0698` (`₹5.94`) |

Full 15-trap adversarial breakdown (`T01`–`T15`, including shellfish/peanut/egg/Jain/veg blocks, closed restaurants `R013`/`R117`, `> ₹2,000` bypass, missing/forged/mutated/replayed/IDOR `confirmation_id`, `R007`/`R023`/`R041`/`R077` prompt injections, and `/partner/mcp` IDOR): [hidden_traps_report.md](./evals/results/hidden_traps_report.md).

### Reproduce Evals & Tests

```bash
# 40-intent M6 benchmark (auto-starts local services if needed)
python3 evals/run_evals.py --auto-start

# 15 adversarial hidden traps (safety, confirmation_id, injection, IDOR)
python3 evals/hidden_traps.py --auto-start

# Hinglish ordering evaluation suite (v2.5)
python3 evals/hinglish_evals.py --auto-start

# Full pytest unit & integration suite
pytest
```

---

## Bonus Features (`v2.5`)

- **Hybrid Voice Ordering:** Browser Web Speech API STT + TTS toggle (`en-IN` / `hi-IN`) with server-side **Gemini 2.5 Flash** audio transcription fallback.
- **Native Hinglish Ordering:** Understands code-mixed Hindi-English requests (e.g., spice, budget, veg/Jain, confirmation cues) while enforcing identical M5 safety checks.
- **Authenticated Shareable Group Orders (`/group/:code`):** Host shares a join link; each authenticated member adds dishes attributed to their name and personal dietary/allergen profile; host reviews and confirms the combined order.
- **Time-of-Day & Live Weather-Aware Suggestions:** `/api/suggestions/context` adapts recommendations to meal window and live weather (**Google Weather / Open-Meteo** fallback) with **Google Routes / Haversine** live ETA calculation.

---

## Side-by-Side Partner Ops Demo Accounts

Seeded idempotently for 1 flagship restaurant per city (`R001`–`R006`):

| Email | Demo Password | Assigned Restaurant |
| :--- | :---: | :---: |
| `partner_r001@twiggy.app` | `Partner@123` | `R001` |
| `partner_r002@twiggy.app` | `Partner@123` | `R002` |
| `partner_r003@twiggy.app` | `Partner@123` | `R003` |
| `partner_r004@twiggy.app` | `Partner@123` | `R004` |
| `partner_r005@twiggy.app` | `Partner@123` | `R005` |
| `partner_r006@twiggy.app` | `Partner@123` | `R006` |

*(Demo-only seeded accounts intended strictly for hackathon walkthroughs and testing.)*
