FROM node:26.14.0-alpine3.24 AS workspace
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

FROM postgres:18.7-alpine3.24 AS postgres
ENV GOSU_VERSION=1.20
COPY --from=gosu-build --chmod=0755 /out/gosu /usr/local/bin/gosu
RUN set -eu; \
    version=$(gosu --version); \
    printf '%s\n' "$version" | grep -q '^1\.20 (go1\.27\.4 '; \
    postgres_uid=$(id -u postgres); \
    test "$postgres_uid" -ne 0; \
    test "$(gosu postgres id -u)" = "$postgres_uid"; \
    test "$(gosu postgres id -g)" = "$(id -g postgres)"
# CI candidate using the official Alpine 3.24 package archive.
RUN apk add --no-cache --upgrade \
      'libxml2>=2.13.9-r5' \
      'busybox>=1.37.0-r32' 'busybox-binsh>=1.37.0-r32' 'ssl_client>=1.37.0-r32' \
      'libcrypto3>=3.5.10-r0' 'libssl3>=3.5.10-r0'

FROM alpine:3.24 AS ffmpeg-build
WORKDIR /build
RUN apk add --no-cache ca-certificates curl gcc gnupg libdav1d dav1d-dev \
      make musl-dev nasm pkgconf x264-dev xz zlib-dev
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

FROM node:26.14.0-alpine3.24 AS ffmpeg-runtime
RUN apk add --no-cache --upgrade libdav1d x264-libs zlib 'zstd-libs>=1.6.0-r1' \
      'busybox>=1.37.0-r32' 'busybox-binsh>=1.37.0-r32' 'ssl_client>=1.37.0-r32' \
      'libcrypto3>=3.5.10-r0' 'libssl3>=3.5.10-r0' \
    && rm -rf /usr/local/lib/node_modules/npm \
    && rm -f /usr/local/bin/npm /usr/local/bin/npx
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
RUN --network=none cd apps/server && node --input-type=module -e '\
  import sharp from "sharp"; \
  const pixel = { create: { width: 1, height: 1, channels: 3, background: "white" } }; \
  const jpeg = await sharp(pixel).jpeg().toBuffer(); \
  if ((await sharp(jpeg).metadata()).format !== "jpeg") process.exit(1);'
CMD ["node", "apps/server/dist/main.js"]

# CI candidate until the dependency fixes in Caddy #8368 reach a stable tag.
FROM golang:1.27.4-trixie AS caddy-build
ENV CGO_ENABLED=0 GOTOOLCHAIN=local
WORKDIR /build/caddy
RUN set -eu; \
    source='https://github.com/caddyserver/caddy.git'; \
    release='0d98caea58f794f88e709b1bef2880996a471bca'; \
    patch='31f9f0cb99491fdd1a27f82793b78d216c5b2a76'; \
    git init -q; \
    git fetch --no-tags --depth=1 "$source" refs/tags/v2.11.9:refs/tags/v2.11.9; \
    test "$(git rev-parse 'refs/tags/v2.11.9^{commit}')" = "$release"; \
    git checkout -q --detach "$release"; \
    git fetch --no-tags --depth=2 "$source" "$patch"; \
    test "$(git rev-parse FETCH_HEAD)" = "$patch"; \
    git diff "$patch^" "$patch" -- go.mod go.sum > /tmp/caddy-upstream.diff; \
    sed '/^ [[:blank:]]*github\.com\/quic-go\/webtransport-go v0\.13\.0$/d' \
      /tmp/caddy-upstream.diff > /tmp/caddy-stable.diff; \
    git apply --recount --index /tmp/caddy-stable.diff; \
    printf '%s\n' \
      '306ac4222c04587da0595118b2e8703ffae1b3952e7cd171b8be624768b26b16  go.mod' \
      '6163e6551397a4e890b0c9dcd4cbde34e8a4e67faed6501c12c6e70cc20d524b  go.sum' | sha256sum --check; \
    test "$(git diff --cached --name-only | xargs)" = 'go.mod go.sum'; \
    go mod download all
RUN --network=none set -eu; \
    go mod verify; \
    git diff --exit-code -- go.mod; \
    printf '%s\n' '8c4feb49ce438ec6d1ac1cc3681b4b68160c5a390051a0b4cc7b4c353f7d2163  go.sum' | sha256sum --check; \
    mkdir -p /out; \
    go build -mod=readonly -trimpath -buildvcs=true -o /out/caddy ./cmd/caddy; \
    go version -m /out/caddy > /tmp/caddy-modules; \
    grep -Eq 'mod[[:space:]]+github\.com/caddyserver/caddy/v2[[:space:]]+v2\.11\.9(\+dirty)?([[:space:]]|$)' /tmp/caddy-modules; \
    grep -Eq 'dep[[:space:]]+golang.org/x/net[[:space:]]+v0\.62\.0[[:space:]]' /tmp/caddy-modules; \
    grep -Eq 'dep[[:space:]]+github.com/go-jose/go-jose/v4[[:space:]]+v4\.1\.9[[:space:]]' /tmp/caddy-modules; \
    if grep -Fq 'github.com/go-jose/go-jose/v3' /tmp/caddy-modules; then exit 1; fi

FROM caddy:2.11.9-alpine AS web
# Fixed package floors for the image's Alpine 3.24 repository.
RUN apk add --no-cache --upgrade \
      'busybox>=1.37.0-r32' 'busybox-binsh>=1.37.0-r32' 'ssl_client>=1.37.0-r32' \
      'libcrypto3>=3.5.10-r0' 'libssl3>=3.5.10-r0'
COPY --from=caddy-build --chmod=0755 /out/caddy /usr/bin/caddy
COPY infrastructure/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/apps/miniapp/dist /srv
