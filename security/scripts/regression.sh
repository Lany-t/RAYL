#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(git rev-parse --show-toplevel)"

unset DATABASE_URL PGPASSWORD TELEGRAM_BOT_TOKEN RAYL_TEST_DATABASE_URL RAYL_LIVE_DATABASE_URL
unset RAYL_LIVE_FIXTURE_DATABASE_URL RAYL_LIVE_CADDY RAYL_LIVE_RESTORE_MANIFEST
unset RAYL_LIVE_DUMP_FILE RAYL_TRUSTED_PROXY RAYL_TELEGRAM_APP DOCKER_HOST
export DOCKER_CONTEXT=default
export RAYL_BUYER_NOTIFICATIONS=0
mkdir -p "${RUNNER_TEMP:-"$PWD/.tmp"}"
fixture_dir=$(mktemp -d "${RUNNER_TEMP:-"$PWD/.tmp"}/rayl-regression.XXXXXXXX")
tag=$(basename "$fixture_dir")
postgres_image="rayl-security-postgres:$tag"
ffmpeg_image="rayl-security-ffmpeg:$tag"
web_image="rayl-security-web:$tag"
db=
ffmpeg_container=
web_container=
cleanup() {
  if [[ -n "$db" ]]; then docker rm -f -v "$db" >/dev/null || true; fi
  if [[ -n "$ffmpeg_container" ]]; then docker rm -f "$ffmpeg_container" >/dev/null || true; fi
  if [[ -n "$web_container" ]]; then docker rm -v "$web_container" >/dev/null || true; fi
  docker image rm "$postgres_image" "$ffmpeg_image" "$web_image" >/dev/null 2>&1 || true
  rm -f -- "$fixture_dir/key.pem" "$fixture_dir/cert.pem"
}
trap cleanup EXIT

docker build --file infrastructure/Dockerfile --target ffmpeg-runtime -t "$ffmpeg_image" . \
  > "$fixture_dir/build-ffmpeg.log" 2>&1 || {
  printf 'FFmpeg image build failed. Review diagnostics privately.\n' >&2
  exit 1
}

export TMPDIR="$fixture_dir/media"
mkdir "$TMPDIR"
ffmpeg_container=$(docker run -d --network none --user "$(id -u):$(id -g)" \
  --mount "type=bind,source=$TMPDIR,target=$TMPDIR" --entrypoint sleep "$ffmpeg_image" infinity)
export RAYL_TEST_FFMPEG_CONTAINER="$ffmpeg_container"
export RAYL_FFMPEG_PATH="$fixture_dir/ffmpeg"
cat > "$RAYL_FFMPEG_PATH" <<'FFMPEG'
#!/usr/bin/env bash
exec docker exec -i "$RAYL_TEST_FFMPEG_CONTAINER" /usr/local/bin/ffmpeg "$@"
FFMPEG
chmod 700 "$RAYL_FFMPEG_PATH"
"$RAYL_FFMPEG_PATH" -version > "$fixture_dir/ffmpeg-version.log" 2>&1
printf 'FFmpeg 9.1 is ready for regression.\n'

docker build --file infrastructure/Dockerfile --target postgres -t "$postgres_image" . \
  > "$fixture_dir/build-postgres.log" 2>&1 || {
  printf 'PostgreSQL image build failed. Review diagnostics privately.\n' >&2
  exit 1
}

export POSTGRES_PASSWORD RAYL_DB_PASSWORD
POSTGRES_PASSWORD=$(openssl rand -hex 24)
RAYL_DB_PASSWORD=$(openssl rand -hex 24)
db=$(docker run -d -e POSTGRES_PASSWORD -e RAYL_DB_PASSWORD -e POSTGRES_DB=rayl \
  --mount "type=bind,source=$PWD/infrastructure/init-db.sql,target=/docker-entrypoint-initdb.d/10-rayl.sql,readonly" \
  -p 127.0.0.1::5432 "$postgres_image")
port=$(docker port "$db" 5432/tcp)
[[ "$port" =~ ^127\.0\.0\.1:([0-9]+)$ ]]
qa_port=${BASH_REMATCH[1]}
for ((attempt=0; attempt<45; attempt++)); do
  if docker exec "$db" pg_isready -h 127.0.0.1 -U postgres -d rayl >/dev/null; then break; fi
  sleep 1
done
docker exec "$db" pg_isready -h 127.0.0.1 -U postgres -d rayl >/dev/null
postgres_uid=$(docker exec "$db" id -u postgres)
process_uid=$(docker exec "$db" awk '$1 == "Uid:" { print $3; exit }' /proc/1/status)
if [[ ! "$postgres_uid" =~ ^[1-9][0-9]*$ || "$process_uid" != "$postgres_uid" ]]; then
  printf 'PostgreSQL started with an unexpected effective user.\n' >&2
  exit 1
fi
printf 'PostgreSQL is running as the postgres user.\n'
export RAYL_TEST_DATABASE_URL="postgresql://rayl:$RAYL_DB_PASSWORD@127.0.0.1:$qa_port/rayl"
unset POSTGRES_PASSWORD RAYL_DB_PASSWORD
run_test() {
  local label=$1
  shift
  if "$@" > "$fixture_dir/$label.log" 2>&1; then
    printf '%s passed.\n' "$label"
  else
    printf '%s failed. Review test output privately.\n' "$label" >&2
    return 1
  fi
}

run_playwright() {
  local label=$1
  shift
  local report="$fixture_dir/$label.json" status=0
  PLAYWRIGHT_JSON_OUTPUT_FILE="$report" run_test "$label" "$@" --reporter=list,json || status=$?
  if (( status != 0 )); then
    node security/scripts/report.mjs playwright "$report" "$label" ||
      printf 'Unable to write the browser test summary.\n'
  fi
  return "$status"
}

DATABASE_URL="$RAYL_TEST_DATABASE_URL" run_test migrations pnpm db:migrate
status=0
RAYL_SECURITY_VITEST_REPORT="$fixture_dir/vitest-server.json" run_test typecheck-and-vitest pnpm check || status=$?
if (( status != 0 )); then
  node security/scripts/report.mjs vitest "$fixture_dir/vitest-server.json" server-tests ||
    printf 'Unable to write the server test summary.\n'
  exit "$status"
fi
run_test build pnpm build
run_playwright browser-regression pnpm test:e2e

openssl req -x509 -newkey rsa:2048 -noenc -days 1 -subj '/CN=localhost' \
  -addext 'subjectAltName=DNS:localhost,IP:127.0.0.1' -keyout "$fixture_dir/key.pem" -out "$fixture_dir/cert.pem" \
  >/dev/null 2>&1
export RAYL_RUNTIME_DB_PASSWORD RAYL_BACKUP_DB_PASSWORD
RAYL_RUNTIME_DB_PASSWORD=$(openssl rand -hex 24)
RAYL_BACKUP_DB_PASSWORD=$(openssl rand -hex 24)
run_test live-database-roles docker exec -i -e RAYL_RUNTIME_DB_PASSWORD -e RAYL_BACKUP_DB_PASSWORD \
  "$db" psql -X --no-password -U postgres -d rayl -v ON_ERROR_STOP=1 < infrastructure/postgres-roles.sql
export RAYL_LIVE_DATABASE_URL="postgresql://rayl_runtime:$RAYL_RUNTIME_DB_PASSWORD@127.0.0.1:$qa_port/rayl"
export RAYL_LIVE_FIXTURE_DATABASE_URL="$RAYL_TEST_DATABASE_URL"
unset RAYL_RUNTIME_DB_PASSWORD RAYL_BACKUP_DB_PASSWORD RAYL_TEST_DATABASE_URL
export RAYL_LIVE_TLS_KEY="$fixture_dir/key.pem" RAYL_LIVE_TLS_CERT="$fixture_dir/cert.pem"
run_test build-web docker build --file infrastructure/Dockerfile --target web -t "$web_image" .
web_container=$(docker create --network none "$web_image")
run_test extract-caddy docker cp "$web_container:/usr/bin/caddy" "$fixture_dir/caddy"
run_test caddy-version "$fixture_dir/caddy" version
PATH="$fixture_dir:$PATH" RAYL_LIVE_CADDY=1 run_playwright live-https-regression pnpm test:e2e:live
