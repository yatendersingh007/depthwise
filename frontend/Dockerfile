# syntax=docker/dockerfile:1
# Build from the repository root:
#   docker build -f frontend/Dockerfile --build-arg NEXT_PUBLIC_API_URL=https://api.example.com -t depthwise-web .
ARG NODE_VERSION=26

# ---- Dependencies (workspace-aware, frontend only) ----
FROM node:${NODE_VERSION}-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json backend/
COPY frontend/package.json frontend/
RUN npm ci --workspace frontend --include-workspace-root=false

# ---- Build (NEXT_PUBLIC_* values are inlined into the client bundle here) ----
FROM deps AS build
ARG NEXT_PUBLIC_API_URL=http://localhost:4000
ARG NEXT_PUBLIC_WS_URL=
# Public site address (canonical URLs, sitemap, structured data) and the optional search-console verification
# tokens (these end up in a meta tag, so they are public by nature). REQUIRE_SITE_URL=1 makes the build fail
# when the site address is missing, so a release can never ship with localhost canonicals.
ARG NEXT_PUBLIC_SITE_URL=
ARG NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION=
ARG NEXT_PUBLIC_BING_SITE_VERIFICATION=
# Analytics ids (Microsoft Clarity project id, GA4 measurement id). Public values, loaded only after consent.
ARG NEXT_PUBLIC_CLARITY_ID=
ARG NEXT_PUBLIC_GA4_ID=
ARG REQUIRE_SITE_URL=
ENV NEXT_TELEMETRY_DISABLED=1 \
    NEXT_OUTPUT=standalone \
    NEXT_PUBLIC_API_URL=${NEXT_PUBLIC_API_URL}
COPY frontend frontend
# An empty optional value must be unset, not "", so the app falls back to its default (the WebSocket address is
# derived from the API URL).
RUN for v in NEXT_PUBLIC_WS_URL NEXT_PUBLIC_SITE_URL NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION NEXT_PUBLIC_BING_SITE_VERIFICATION NEXT_PUBLIC_CLARITY_ID NEXT_PUBLIC_GA4_ID REQUIRE_SITE_URL; do \
      eval "val=\${$v}"; [ -n "$val" ] || unset "$v"; \
    done; npm run build --workspace frontend
# Source maps, test files and notes must never ship in the image (server maps sit under .next/server).
RUN find /app/frontend/.next -type f \( -name '*.map' -o -name '*.test.*' -o -name '*.md' \) -not -path '*/node_modules/*' -delete

# ---- Runtime: Next's standalone server, no node_modules install ----
FROM node:${NODE_VERSION}-alpine AS runtime
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build --chown=node:node /app/frontend/.next/standalone ./
COPY --from=build --chown=node:node /app/frontend/.next/static ./frontend/.next/static
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "frontend/server.js"]
