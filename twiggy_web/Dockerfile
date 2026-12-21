# Stage 1: Build optimized React + Tailwind CSS v4 bundle
FROM node:22-alpine AS builder
WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY . .

# Single-origin reverse-proxy paths served by Nginx (zero CORS/HTTPS mixed-content issues)
ARG VITE_TWIGGY_API_URL=/api
ARG VITE_TWIGGY_MCP_URL=/mcp
ARG VITE_GENIE_AGENT_URL=/agent

ENV VITE_TWIGGY_API_URL=$VITE_TWIGGY_API_URL \
    VITE_TWIGGY_MCP_URL=$VITE_TWIGGY_MCP_URL \
    VITE_GENIE_AGENT_URL=$VITE_GENIE_AGENT_URL

RUN npm run build

# Stage 2: Lightweight Nginx serving SPA + proxying APIs & WebSockets
FROM nginx:1.27-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/dist /usr/share/nginx/html

EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
