# Deploying NovaMarket to Your Ubuntu VPS via Coolify

This project is packaged as a **single Docker Compose stack** where Nginx serves the React + Tailwind CSS v4 frontend and reverse-proxies all 3 backend services + WebSockets under **one single domain** (zero CORS errors, zero HTTPS mixed-content issues, and no extra firewall ports needed).

```text
Internet (HTTPS / WSS)
   │
   ▼  Coolify Traefik → frontend container (port 80)
┌─────────────────────────────────────────────────────────────────┐
│ Nginx Reverse Proxy (frontend)                                  │
│   /           → React + Tailwind CSS v4 SPA                     │
│   /commerce/* → http://commerce_api:8010/*  (+ WebSockets!)     │
│   /gateway/*  → http://mcp_gateway:8011/*   (Streamable /mcp)   │
│   /agent/*    → http://agent_api:8012/*     (LangGraph AI)      │
└───────────────────────────────┬─────────────────────────────────┘
                                │ Internal Docker Network
                                ▼
             VPS PostgreSQL 17 + pgvector (ai_mcp_platform)
```

---

## Step 1: Push Your Repo to GitHub

```bash
cd "/Users/parth/My Projects/Multi-Tenant SaaS"
git init
git add .
git commit -m "Complete NovaMarket Multi-Tenant SaaS MCP Gateway & AI Ops Co-Pilot"
# Add your GitHub remote and push (ensure .env is NOT committed — .gitignore already excludes it!)
git remote add origin https://github.com/<your-username>/<your-repo>.git
git branch -M main
git push -u origin main
```

---

## Step 2: Create 1 Docker Compose Resource in Coolify

1. Open your Coolify dashboard → **Projects** → select your project → **+ Add New Resource**.
2. Choose **Git Repository (Public or Private)** and select your GitHub repository (`main` branch).
3. Under **Build Pack**, select **Docker Compose** (Coolify automatically detects `/docker-compose.yml`).
4. In **Environment Variables**, add these 3 secrets (mark `GEMINI_API_KEY` and `JWT_SECRET` as secret):
   - `DATABASE_URL` = `postgres://postgres:<your-password>@<your-vps-ip>:5432/ai_mcp_platform`
     *(Tip: if your PostgreSQL container is on the same Coolify Docker network, you can also use its Coolify internal hostname instead of the public IP!)*
   - `GEMINI_API_KEY` = `<your-gemini-api-key>`
   - `JWT_SECRET` = `<a-strong-random-32-char-secret>`
   - *(Optional — Langfuse Observability)*:
     - `LANGFUSE_PUBLIC_KEY` = `<your-pk-lf-key>`
     - `LANGFUSE_SECRET_KEY` = `<your-sk-lf-key>`
     - `LANGFUSE_HOST` = `https://langfuse.merishiksha.com`
5. Under **Services → `frontend` → Domains**:
   - Assign your domain (e.g., `https://market.yourdomain.com`) — Coolify routes HTTPS traffic to `frontend:80` automatically.
   - *(Note: If you use a Coolify domain, you can remove or ignore the `ports: "8080:80"` mapping, or leave `APP_PORT=8080` if you also want direct IP access at `http://<your-vps-ip>:8080`.)*
6. Click **Deploy**!

---

## Step 3: Verify Production Deployment

Once Coolify shows all 4 containers **Healthy**:
- **App & Storefront:** `https://market.yourdomain.com/`
- **Commerce API Docs:** `https://market.yourdomain.com/commerce/docs`
- **MCP Gateway (for external AI clients like Claude / Cursor):** `https://market.yourdomain.com/gateway/mcp`
- **Live WebSocket Notifications:** Automatically connects via `wss://market.yourdomain.com/commerce/ws/notifications`!

---

## Local 1-Command Development (No Docker Needed)

Whenever you want to develop locally on your Mac without opening 4 terminals:
```bash
python3 dev.py
```
Press **`Ctrl+C`** once to stop all 4 services cleanly.
