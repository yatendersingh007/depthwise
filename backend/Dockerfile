# syntax=docker/dockerfile:1
# Build from the repository root:  docker build -f backend/Dockerfile -t tradeview-api .
ARG NODE_VERSION=26

# ---- Dependencies (workspace-aware, backend only) ----
FROM node:${NODE_VERSION}-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json backend/
COPY frontend/package.json frontend/
RUN npm ci --workspace backend --include-workspace-root=false

# ---- Compile TypeScript ----
FROM deps AS build
COPY backend backend
RUN npm run build --workspace backend

# ---- Production dependencies only ----
FROM node:${NODE_VERSION}-alpine AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json backend/
COPY frontend/package.json frontend/
RUN npm ci --workspace backend --include-workspace-root=false --omit=dev && npm cache clean --force

# ---- Runtime ----
FROM node:${NODE_VERSION}-alpine AS runtime
ENV NODE_ENV=production \
    PORT=4000 \
    DATA_DIR=/data
WORKDIR /app
COPY --from=prod-deps --chown=node:node /app ./
COPY --from=build --chown=node:node /app/backend/dist ./backend/dist
# SQLite file and (outside production) the generated JWT secret live on this volume.
RUN mkdir -p /data && chown node:node /data
VOLUME ["/data"]
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4000)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
# exec form so SIGTERM reaches node and the graceful shutdown in src/index.ts runs.
CMD ["node", "backend/dist/index.js"]
