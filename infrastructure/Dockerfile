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
# Debian DSA-6657-1 covers both binaries built from the libzstd source package.
RUN apt-get update && apt-get install -y --no-install-recommends --only-upgrade libzstd1 zstd \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libzstd1)" ge '1.5.7+dfsg-1+deb13u1' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' zstd)" ge '1.5.7+dfsg-1+deb13u1' \
    && rm -rf /var/lib/apt/lists/*

FROM ubuntu:24.04 AS libxml2-patch
WORKDIR /build/ubuntu
RUN set -eu; \
    apt-get update; \
    apt-get install -y --no-install-recommends ca-certificates xz-utils; \
    printf '%s\n' \
      'Types: deb-src' 'URIs: http://security.ubuntu.com/ubuntu' \
      'Suites: noble-security' 'Components: main' \
      'Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg' \
      'Snapshot: 20260624T000000Z' > /etc/apt/sources.list.d/libxml2.sources; \
    set -- -o Dir::Etc::sourcelist=/etc/apt/sources.list.d/libxml2.sources -o Dir::Etc::sourceparts=-; \
    apt-get "$@" update; \
    chown _apt .; \
    apt-get "$@" source --download-only --only-source 'libxml2=2.9.14+dfsg-1.3ubuntu3.8'; \
    mkdir -p /out; \
    tar -xJOf libxml2_2.9.14+dfsg-1.3ubuntu3.8.debian.tar.xz \
      debian/patches/CVE-2026-6653.patch > /out/CVE-2026-6653.patch; \
    test -s /out/CVE-2026-6653.patch

FROM debian:trixie-slim AS libxml2-build
WORKDIR /build/debian
ENV LIBXML2_DEBIAN_VERSION=2.12.7+dfsg+really2.9.14-2.1+deb13u3
RUN set -eu; \
    sed -i 's/^Types: deb$/Types: deb deb-src/' /etc/apt/sources.list.d/debian.sources; \
    apt-get update; \
    apt-get install -y --no-install-recommends build-essential dpkg-dev patchutils; \
    apt-get build-dep -y --no-install-recommends "libxml2=$LIBXML2_DEBIAN_VERSION"; \
    chown _apt .; \
    apt-get source --download-only --only-source "libxml2=$LIBXML2_DEBIAN_VERSION"; \
    dpkg-source -x "libxml2_$LIBXML2_DEBIAN_VERSION.dsc" /build/libxml2; \
    rm -rf /var/lib/apt/lists/*
WORKDIR /build/libxml2
RUN --network=none --mount=from=libxml2-patch,source=/out,target=/patch,ro set -eu; \
    filterdiff -p1 -i 'parser.c' -i 'parserInternals.c' -i 'SAX2.c' -i 'entities.c' \
      -i 'include/libxml/entities.h' -i 'include/libxml/parser.h' \
      /patch/CVE-2026-6653.patch > debian/patches/rayl-CVE-2026-6653.patch; \
    printf '%s\n' SAX2.c entities.c include/libxml/entities.h include/libxml/parser.h \
      parser.c parserInternals.c | LC_ALL=C sort > /tmp/expected-patch-files; \
    lsdiff --strip=1 debian/patches/rayl-CVE-2026-6653.patch > /tmp/patch-files; \
    LC_ALL=C sort -u -o /tmp/patch-files /tmp/patch-files; \
    diff -u /tmp/expected-patch-files /tmp/patch-files; \
    patch --dry-run --batch --forward --fuzz=0 -p1 < debian/patches/rayl-CVE-2026-6653.patch; \
    printf '\n%s\n' rayl-CVE-2026-6653.patch >> debian/patches/series; \
    { printf 'libxml2 (%s+rayl1) trixie; urgency=medium\n\n' "$LIBXML2_DEBIAN_VERSION"; \
      printf '  * Apply the Canonical fix for CVE-2026-6653 to the Debian source.\n\n'; \
      printf ' -- RAYL Security <security@rayl.invalid>  Sat, 28 Nov 2026 00:00:00 +0000\n\n'; \
      cat debian/changelog; \
    } > debian/changelog.rayl; \
    mv debian/changelog.rayl debian/changelog; \
    dpkg-buildpackage -B -us -uc -jauto; \
    mkdir -p /out; \
    cp "../libxml2_${LIBXML2_DEBIAN_VERSION}+rayl1_$(dpkg --print-architecture).deb" /out/libxml2.deb

# CI candidate for RAYL-020. Compose builds the postgres target above.
FROM postgres AS postgres-libxml2-preview
RUN --network=none --mount=from=libxml2-build,source=/out,target=/pkg,ro set -eu; \
    installed=$(dpkg-query -W -f='${Version}' libxml2); \
    test "$(dpkg-deb -f /pkg/libxml2.deb Version)" = "$installed+rayl1"; \
    dpkg -i /pkg/libxml2.deb; \
    test "$(dpkg-query -W -f='${Version}' libxml2)" = "$installed+rayl1"; \
    ldd "$(command -v postgres)" > /tmp/rayl-postgres-libraries; \
    grep -Eq 'libxml2\.so\.2 => /' /tmp/rayl-postgres-libraries; \
    rm /tmp/rayl-postgres-libraries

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
RUN apt-get update && apt-get install -y --no-install-recommends libdav1d7 libx264-164 libzstd1 zlib1g \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libzstd1)" ge '1.5.7+dfsg-1+deb13u1' \
    && rm -rf /usr/local/lib/node_modules/npm \
    && rm -f /usr/local/bin/npm /usr/local/bin/npx \
    && rm -rf /var/lib/apt/lists/*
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
COPY infrastructure/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/apps/miniapp/dist /srv
