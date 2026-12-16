ARG NODE_IMAGE=node:24-alpine

# Stage 1: Build backend & frontend
FROM ${NODE_IMAGE} AS builder
ARG NPM_REGISTRY=
WORKDIR /build

COPY package.json ./
COPY server/package.json server/package-lock.json* ./server/
COPY web/package.json web/package-lock.json* ./web/

RUN if [ -n "$NPM_REGISTRY" ]; then npm config set registry "$NPM_REGISTRY"; fi && \
    npm --prefix server ci --no-audit --no-fund --ignore-scripts && \
    npm --prefix web ci --no-audit --no-fund --ignore-scripts

COPY server ./server
COPY web ./web

RUN npm --prefix server run build && \
    npm --prefix web run build && \
    npm --prefix server prune --omit=dev && \
    find server/node_modules -type f \( -name '*.md' -o -name '*.map' -o -name '*.d.ts' -o -name '*.d.mts' -o -name 'LICENSE*' \) -delete

# Stage 2: Minimal non-root runtime image
FROM ${NODE_IMAGE} AS runtime
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=9487
ENV DATA_DIR=/app/data
ENV WEB_DIST_DIR=/app/web/dist

COPY --from=builder /build/server/package.json ./server/package.json
COPY --from=builder /build/server/node_modules ./server/node_modules
COPY --from=builder /build/server/dist ./server/dist
COPY --from=builder /build/web/dist ./web/dist

RUN mkdir -p /app/data && chown node:node /app/data

USER node

EXPOSE 9487

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD sh -c 'if [ -n "$TLS_CERT_FILE" ] && [ -n "$TLS_KEY_FILE" ]; then wget --no-check-certificate -qO- https://127.0.0.1:${PORT}/healthz; else wget -qO- http://127.0.0.1:${PORT}/healthz; fi' || exit 1

CMD ["node", "server/dist/src/index.js"]
