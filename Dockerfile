# syntax=docker/dockerfile:1.7
#
# Targets:
#   dev   -> hot-reload development image (used by docker-compose.dev.yml)
#   prod  -> small production image: Express serves the API, WebSockets and the built client

ARG NODE_VERSION=22

FROM node:${NODE_VERSION}-alpine AS base
WORKDIR /app
ENV NPM_CONFIG_UPDATE_NOTIFIER=false \
    NPM_CONFIG_FUND=false

# --- deps: all workspaces including dev dependencies ---
# Only manifests are copied here so this layer stays cached until dependencies change.
FROM base AS deps
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/server/package.json packages/server/
COPY packages/client/package.json packages/client/
RUN --mount=type=cache,target=/root/.npm npm ci

# --- dev ---
FROM deps AS dev
ENV NODE_ENV=development
COPY . .
# 3000 API, 5173 Vite, 9229 Node inspector
EXPOSE 3000 5173 9229
CMD ["npm", "run", "dev"]

# --- build: compile server bundle + client assets ---
FROM deps AS build
COPY . .
RUN npm run build

# --- prod-deps: runtime dependencies of the server only ---
FROM base AS prod-deps
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/server/package.json packages/server/
COPY packages/client/package.json packages/client/
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev -w @chat/server

# --- prod ---
FROM base AS prod
ENV NODE_ENV=production \
    PORT=3000 \
    CLIENT_DIST=/app/client-dist
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/packages/server/dist ./dist
COPY --from=build /app/packages/client/dist ./client-dist
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "--enable-source-maps", "dist/index.js"]
