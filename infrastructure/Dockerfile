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

FROM golang:1.27.4-trixie AS gosu-build
WORKDIR /build/gosu
ENV CGO_ENABLED=0 GOTOOLCHAIN=local GOPROXY=https://proxy.golang.org GOSUMDB=sum.golang.org
RUN set -eu; \
    test "$(go env GOVERSION)" = go1.27.4; \
    git init --quiet; \
    git fetch --quiet --depth 1 https://github.com/tianon/gosu.git refs/tags/1.20; \
    test "$(git rev-parse 'FETCH_HEAD^{commit}')" = 29b939aa5bd4dc588af765b8248f6e39150d2565; \
    git checkout --quiet --detach FETCH_HEAD; \
    go mod download all; \
    git diff --exit-code -- go.mod go.sum
RUN --network=none set -eu; \
    go mod verify; \
    git diff --exit-code -- go.mod go.sum; \
    mkdir -p /out; \
    go build -mod=readonly -trimpath -buildvcs=true -o /out/gosu .; \
    test "$(go version /out/gosu)" = '/out/gosu: go1.27.4'; \
    go version -m /out/gosu | grep -Fq 'vcs.revision=29b939aa5bd4dc588af765b8248f6e39150d2565'

FROM postgres:18.7-trixie AS postgres
ENV GOSU_VERSION=1.20
COPY --from=gosu-build --chmod=0755 /out/gosu /usr/local/bin/gosu
RUN set -eu; \
    version=$(gosu --version); \
    printf '%s\n' "$version" | grep -q '^1\.20 (go1\.27\.4 '; \
    postgres_uid=$(id -u postgres); \
    test "$postgres_uid" -ne 0; \
    test "$(gosu postgres id -u)" = "$postgres_uid"; \
    test "$(gosu postgres id -g)" = "$(id -g postgres)"
# Debian DSA-6657-1 (Zstandard) and DSA-6682-1 (OpenSSL).
RUN set -eu; \
    apt-get update; \
    apt-get install -y --no-install-recommends --only-upgrade \
      libzstd1 zstd libssl3t64 openssl openssl-provider-legacy; \
    for package in libzstd1 zstd; do \
      dpkg --compare-versions "$(dpkg-query -W -f='${Version}' "$package")" ge '1.5.7+dfsg-1+deb13u1'; \
    done; \
    for package in libssl3t64 openssl openssl-provider-legacy; do \
      dpkg --compare-versions "$(dpkg-query -W -f='${Version}' "$package")" ge '3.5.10-1~deb13u1'; \
    done; \
    rm -rf /var/lib/apt/lists/*

FROM debian:trixie-slim AS ffmpeg-build
WORKDIR /build
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl gcc gnupg libc6-dev libdav1d-dev libx264-dev make nasm pkg-config xz-utils zlib1g-dev \
    && rm -rf /var/lib/apt/lists/*
RUN set -eu; \
    curl --fail --silent --show-error --location --proto '=https' \
      https://ffmpeg.org/ffmpeg-devel.asc --output release-key.asc; \
    curl --fail --silent --show-error --location --proto '=https' \
      https://ffmpeg.org/releases/ffmpeg-9.1.tar.xz --output ffmpeg-9.1.tar.xz; \
    curl --fail --silent --show-error --location --proto '=https' \
      https://ffmpeg.org/releases/ffmpeg-9.1.tar.xz.asc --output ffmpeg-9.1.tar.xz.asc; \
    export GNUPGHOME="$(mktemp -d)"; \
    gpg --batch --import release-key.asc; \
    gpg --batch --status-fd 1 --verify ffmpeg-9.1.tar.xz.asc ffmpeg-9.1.tar.xz > signature-status; \
    grep -q '^\[GNUPG:\] VALIDSIG FCF986EA15E6E293A5644F10B4322F04D67658D8 ' signature-status; \
    mkdir -p /out/source; \
    sha256sum ffmpeg-9.1.tar.xz > /out/source/SHA256SUM; \
    tar -xJf ffmpeg-9.1.tar.xz; \
    cd ffmpeg-9.1; \
    test "$(cat RELEASE)" = '9.1'; \
    ./configure --disable-autodetect --disable-debug --disable-doc --disable-network \
      --disable-ffplay --disable-ffprobe --disable-filter=deband --disable-libwebp \
      --enable-gpl --enable-libx264 --enable-libdav1d --enable-zlib; \
    make -j"$(nproc)" ffmpeg; \
    install -m 0755 ffmpeg /out/ffmpeg; \
    install -m 0644 COPYING.GPLv2 /out/source/COPYING.GPLv2

FROM node:26.13.1-trixie-slim AS ffmpeg-runtime
RUN set -eu; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
      libdav1d7 libx264-164 libzstd1 zlib1g libssl3t64 openssl-provider-legacy; \
    dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libzstd1)" ge '1.5.7+dfsg-1+deb13u1'; \
    for package in libssl3t64 openssl-provider-legacy; do \
      dpkg --compare-versions "$(dpkg-query -W -f='${Version}' "$package")" ge '3.5.10-1~deb13u1'; \
    done; \
    rm -rf /usr/local/lib/node_modules/npm /var/lib/apt/lists/*; \
    rm -f /usr/local/bin/npm /usr/local/bin/npx
COPY --from=ffmpeg-build /out/ffmpeg /usr/local/bin/ffmpeg
COPY --from=ffmpeg-build /out/source/ /usr/local/share/doc/rayl-ffmpeg/
RUN set -eu; \
    version=$(ffmpeg -version); \
    encoders=$(ffmpeg -hide_banner -encoders); \
    filters=$(ffmpeg -hide_banner -filters); \
    printf '%s\n' "$version" | grep -q '^ffmpeg version 9\.1 '; \
    printf '%s\n' "$encoders" | grep -qw libx264; \
    if printf '%s\n' "$encoders" | grep -qwE 'libwebp(_anim)?' || \
       printf '%s\n' "$filters" | grep -qw deband; then \
      printf 'FFmpeg contains a disabled encoder or filter.\n' >&2; \
      exit 1; \
    fi

FROM ffmpeg-runtime AS server
WORKDIR /app
COPY --from=production-deps /app/ ./
COPY --from=build /app/apps/server/dist apps/server/dist
COPY --from=build /app/packages/shared/dist packages/shared/dist
COPY --from=build /app/database/dist database/dist
COPY --from=build /app/database/migrations database/migrations
USER node
CMD ["node", "apps/server/dist/main.js"]

FROM caddy:2.11.9-alpine AS web
# Fixed package floors for the image's Alpine 3.24 repository.
RUN apk add --no-cache --upgrade \
      'busybox>=1.37.0-r32' 'busybox-binsh>=1.37.0-r32' 'ssl_client>=1.37.0-r32' \
      'libcrypto3>=3.5.10-r0' 'libssl3>=3.5.10-r0'
COPY infrastructure/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/apps/miniapp/dist /srv
