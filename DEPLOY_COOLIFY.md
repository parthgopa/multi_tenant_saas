# Deploying Twiggy Genie to Production via Coolify

Twiggy Genie runs as a **single Docker Compose stack** where Nginx serves the React + Tailwind CSS v4 frontend and reverse-proxies all backend REST APIs, WebSockets, unbuffered Streamable HTTP MCP endpoints, and Genie SSE streams under **one HTTPS domain** (zero CORS errors, zero mixed-content issues, and no extra exposed firewall ports).

```text
Internet (HTTPS / WSS)
   │
   ▼  Coolify Traefik → twiggy_web container (port 80)
┌─────────────────────────────────────────────────────────────────────────┐
│ Nginx Reverse Proxy (twiggy_web)                                        │
│   /             → React + Tailwind CSS v4 SPA                           │
│   /mcp          → http://twiggy_mcp:8011/mcp         (Customer MCP)     │
│   /partner/mcp  → http://twiggy_mcp:8011/partner/mcp (Partner Ops MCP)  │
│   /api/         → http://twiggy_api:8010/api/        (REST & Eval Auth) │
│   /ws/          → http://twiggy_api:8010/ws/         (Live WebSockets)  │
│   /agent/       → http://genie_agent:8012/           (Genie SSE Stream) │
└─────────────────────────────────┬───────────────────────────────────────┘
                                  │ Internal Docker Network
                                  ▼
         PostgreSQL 17 + pgvector (`twiggy_genie` database)
```

> **Note on Streaming:** `/mcp`, `/partner/mcp`, and `/agent/` are hardened with `proxy_set_header Connection "";`, `proxy_buffering off;`, `proxy_cache off;`, and `X-Accel-Buffering: no` so Streamable HTTP MCP and Server-Sent Events (SSE) flow through Coolify Traefik without buffering or premature stalls.

---

## Step 1: Push Your Repository to GitHub

Use `<your-repo-url>` as your public GitHub repository placeholder:

```bash
git add .
git commit -m "Deploy Twiggy Genie v2.5 production stack"
git remote add origin <your-repo-url>
git branch -M main
git push -u origin main
```

> Ensure `.env` is never committed — `.gitignore` excludes local environment files.

---

## Step 2: Create a Docker Compose Resource in Coolify

1. Open your Coolify dashboard → **Projects** → select your project → **+ Add New Resource**.
2. Choose **Git Repository** and connect `<your-repo-url>` on the `main` branch.
3. Under **Build Pack**, select **Docker Compose** (Coolify automatically reads `docker-compose.yml`).
4. Under **Services → `twiggy_web` → Domains**, assign `https://<your-domain>` (Coolify Traefik terminates TLS and forwards HTTP traffic to `twiggy_web:80`).
5. Configure the Environment Variables below and click **Deploy**.

---

## Coolify Environment Variables Checklist

> **Database Upgrade Note (Old Ether → Twiggy Genie):**  
> Change the database name in `DATABASE_URL` from the legacy `ai_mcp_platform` database to the isolated **`twiggy_genie`** PostgreSQL database (with `pgvector` enabled). Leave `ai_mcp_platform` untouched if still in use.

| Variable | Required | Default / Example | Change from Legacy Setup? | Notes |
| :--- | :---: | :--- | :---: | :--- |
| `DATABASE_URL` | **Yes** | `postgresql+asyncpg://postgres:<db-password>@<your-vps-host>:5432/twiggy_genie` | **Yes** (`ai_mcp_platform` → `twiggy_genie`) | Use Coolify internal Postgres hostname if on the same Docker network |
| `GEMINI_API_KEY` | **Yes** | `<your-gemini-api-key>` | No (keep) | Mark **Secret**. Powers Genie LangGraph agent, embeddings, and Gemini audio voice STT |
| `JWT_SECRET` | **Yes** | `<strong-random-32-char-secret>` | No (keep) | Mark **Secret**. Signs customer, partner, and `/api/eval/token` Bearer JWTs |
| `LANGFUSE_PUBLIC_KEY` | Optional | `<your-langfuse-public-key>` | No (keep) | Observability trace ingestion |
| `LANGFUSE_SECRET_KEY` | Optional | `<your-langfuse-secret-key>` | No (keep) | Mark **Secret**. Observability trace ingestion |
| `LANGFUSE_HOST` | Optional | `https://langfuse.merishiksha.com` | No (keep) | Langfuse server URL |
| `LANGFUSE_BASE_URL` | Optional | `https://langfuse.merishiksha.com` | No (keep) | Mirror host used by Langfuse SDK v5 |
| `GOOGLE_MAPS_API_KEY` | Optional | `<your-google-maps-api-key>` | **New (optional)** | Enables Google Routes ETA & Weather; automatically falls back to Haversine + Open-Meteo if unset |
| `SIMULATOR_STEP_SECONDS` | Optional | `8` | **New (optional)** | Seconds per order lifecycle transition (`PLACED` → `DELIVERED`) |
| `GENIE_MODEL` | Optional | `gemini-2.5-flash` | **New (optional)** | Overrides Gemini model name used by `genie_agent` |

*(Frontend build args `VITE_TWIGGY_API_URL=/api`, `VITE_TWIGGY_MCP_URL=/mcp`, and `VITE_GENIE_AGENT_URL=/agent` are baked into `twiggy_web` automatically by `docker-compose.yml`.)*

---

## Step 3: Production Verification Commands

Replace `<your-domain>` with your live Coolify domain.

### 1. Health Check (SPA / API / MCP / Agent)

```bash
curl -fsS https://<your-domain>/api/health || curl -fsS https://<your-domain>/health
```

*(Note: Nginx routes `/api/*` to `twiggy_api:8010/api/*`; inside the Docker network, `curl -sf http://127.0.0.1:8010/health`, `http://twiggy_mcp:8011/health`, and `http://genie_agent:8012/health` verify each container directly via Coolify healthchecks.)*

### 2. Hackathon Judge Token Provisioning (`POST /api/eval/token`)

```bash
EVAL_TOKEN=$(curl -fsS -X POST https://<your-domain>/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{
    "diet": "veg",
    "allergens": ["peanuts"],
    "city": "Bengaluru",
    "budget": 500
  }' | python3 -c "import sys, json; print(json.load(sys.stdin)['token'])")

echo "Token issued: ${EVAL_TOKEN:0:24}..."
```

### 3. Contextual Time-of-Day & Weather Suggestions (`/api/suggestions/context`)

```bash
curl -fsS "https://<your-domain>/api/suggestions/context?city=Bengaluru" \
  -H "Authorization: Bearer ${EVAL_TOKEN}" | python3 -m json.tool
```

### 4. Remote Customer MCP Endpoint Check (`https://<your-domain>/mcp`)

Verify unauthorized access is rejected and then inspect live Streamable HTTP tools with **MCP Inspector**:

```bash
# Expect HTTP 401/403 without Bearer token
curl -i -sS -X POST https://<your-domain>/mcp \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}' | head -n 10

# Launch MCP Inspector against the live HTTPS endpoint
npx @modelcontextprotocol/inspector \
  --transport http \
  --server-url https://<your-domain>/mcp \
  --header "Authorization: Bearer ${EVAL_TOKEN}"
```

### 5. Local 1-Command Development (Optional)

```bash
python3 dev.py
```

Press **`Ctrl+C`** once to stop all 4 services cleanly.
