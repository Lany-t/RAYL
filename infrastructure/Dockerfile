FROM node:26.13.1-trixie-slim AS workspace
WORKDIR /app
RUN npm install --prefix /opt/tooling --no-audit --no-fund pnpm@12.21.0
ENV PATH="/opt/tooling/node_modules/.bin:${PATH}"
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/
COPY apps/miniapp/package.json apps/miniapp/
COPY database/package.json database/
COPY packages/shared/package.json packages/shared/

FROM workspace AS build
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm -r build

FROM workspace AS production-deps
RUN pnpm --filter @rayl/server... install --prod --frozen-lockfile

FROM postgres:18.7-trixie AS postgres
# Debian DSA-6657-1 covers both binaries built from the libzstd source package.
RUN apt-get update && apt-get install -y --no-install-recommends --only-upgrade libzstd1 zstd \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libzstd1)" ge '1.5.7+dfsg-1+deb13u1' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' zstd)" ge '1.5.7+dfsg-1+deb13u1' \
    && rm -rf /var/lib/apt/lists/*

FROM node:26.13.1-trixie-slim AS server
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg libzstd1 \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libzstd1)" ge '1.5.7+dfsg-1+deb13u1' \
    && ffmpeg -hide_banner -encoders 2>/dev/null | grep -qw libx264 \
    && rm -rf /usr/local/lib/node_modules/npm \
    && rm -f /usr/local/bin/npm /usr/local/bin/npx \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=production-deps /app/ ./
COPY --from=build /app/apps/server/dist apps/server/dist
COPY --from=build /app/packages/shared/dist packages/shared/dist
COPY --from=build /app/database/dist database/dist
COPY --from=build /app/database/migrations database/migrations
USER node
CMD ["node", "apps/server/dist/main.js"]

FROM caddy:2.11.9-alpine AS web
COPY infrastructure/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/apps/miniapp/dist /srv
