# syntax=docker/dockerfile:1

# ---- build: compile server + web, then keep only production dependencies ----
FROM node:24-bookworm-slim AS build
WORKDIR /app
# Native modules (better-sqlite3, @node-rs/argon2) normally install prebuilt binaries for this platform; the
# toolchain is only the fallback when no prebuilt exists (e.g. a new Node ABI). This stage is discarded.
# hadolint ignore=DL3008
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json tsconfig.web.json vite.config.ts ./
COPY src ./src
RUN npm run build \
 && npm prune --omit=dev \
 && rm -rf node_modules/better-sqlite3/deps node_modules/better-sqlite3/src \
 && npm cache clean --force

# ---- runtime ----
FROM node:24-bookworm-slim
ENV NODE_ENV=production \
    DATA_DIR=/data \
    PORT=8888
WORKDIR /app
# package.json is needed at runtime for "type": "module". migrations/ is read from /app/migrations
# (src/server/db/migrate.ts resolves ../../../migrations relative to dist/server/db).
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY migrations ./migrations
# Beta builds pass their version (for example 0.0.1-beta.3) so the app reports it; releases already carry the
# right version in package.json. Declared this late so changing it only rebuilds this layer.
ARG APP_VERSION=""
RUN if [ -n "$APP_VERSION" ]; then \
      node -e 'const fs=require("node:fs");const v=process.argv[1];if(!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(v)){console.error("APP_VERSION is not a version: "+v);process.exit(1)}const p=JSON.parse(fs.readFileSync("package.json","utf8"));p.version=v;fs.writeFileSync("package.json",JSON.stringify(p,null,2)+"\n")' "$APP_VERSION"; \
    fi
# `pps reset-owner | list-backups | restore-backup <file>` (run with: docker exec <container> pps ...)
RUN printf '#!/bin/sh\nexec node /app/dist/server/cli.js "$@"\n' > /usr/local/bin/pps \
 && chmod 755 /usr/local/bin/pps \
 && mkdir -p /data \
 && chown node:node /data
USER node
EXPOSE 8888
# Declared after the chown so a fresh named volume inherits node ownership.
VOLUME /data
# Node one-liner instead of curl keeps the image small; uses https (self-signed allowed) when TLS_MODE is not off.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e 'const s=(process.env.TLS_MODE||"off").toLowerCase()!=="off";require(s?"node:https":"node:http").get({host:"127.0.0.1",port:process.env.PORT||8888,path:"/api/health",rejectUnauthorized:false,timeout:4000},r=>process.exit(r.statusCode===200?0:1)).on("error",()=>process.exit(1)).on("timeout",function(){this.destroy()})'
CMD ["node", "dist/server/index.js"]
