#!/usr/bin/env bash
set -euo pipefail
umask 077

cd "$(git rev-parse --show-toplevel)"
unset DOCKER_HOST COMPOSE_FILE COMPOSE_ENV_FILES COMPOSE_PROJECT_NAME COMPOSE_PROFILES
export DOCKER_CONTEXT=default COMPOSE_DISABLE_ENV_FILE=1
export RAYL_DOMAIN=rayl-qa.invalid RAYL_BUYER_NOTIFICATIONS=0 RAYL_TELEGRAM_APP=
export TELEGRAM_BOT_TOKEN=0:synthetic-compose-bot
export POSTGRES_PASSWORD RAYL_DB_PASSWORD RAYL_RUNTIME_DB_PASSWORD RAYL_BACKUP_DB_PASSWORD
POSTGRES_PASSWORD=$(openssl rand -hex 24)
RAYL_DB_PASSWORD=$(openssl rand -hex 24)
RAYL_RUNTIME_DB_PASSWORD=$(openssl rand -hex 24)
RAYL_BACKUP_DB_PASSWORD=$(openssl rand -hex 24)
export RAYL_PROXY_PREFIX="172.28.$((16#$(openssl rand -hex 1)))"

project="rayl-runtime-qa-$(openssl rand -hex 8)"
fixture=$(mktemp -d)
export RAYL_QA_API_IMAGE="$project-api:qa"
cat > "$fixture/images.yaml" <<'YAML'
services:
  api:
    image: ${RAYL_QA_API_IMAGE:?}
  migrate:
    image: ${RAYL_QA_API_IMAGE:?}
YAML

compose() {
  docker compose --project-name "$project" -f compose.yaml -f compose.postgres-roles.yaml \
    -f "$fixture/images.yaml" "$@"
}

cleanup() {
  compose down --volumes --rmi local --timeout 5 >/dev/null 2>&1 || true
  docker image rm "$RAYL_QA_API_IMAGE" >/dev/null 2>&1 || true
}
trap cleanup EXIT

check() {
  local label=$1
  shift
  if "$@" > "$fixture/$label.log" 2>&1; then
    printf '%s passed.\n' "$label"
  else
    printf '%s failed. Diagnostics: %s/%s.log\n' "$label" "$fixture" "$label" >&2
    return 1
  fi
}

check configuration compose config --quiet
check build compose build db api
check start-postgres compose up -d --no-build --wait --wait-timeout 90 db
check run-migrations compose run -T --rm --no-deps migrate
db=$(compose ps -q db)
[[ "$db" =~ ^[a-f0-9]{12,64}$ ]]
check provision-roles docker exec -i -e RAYL_RUNTIME_DB_PASSWORD -e RAYL_BACKUP_DB_PASSWORD \
  "$db" psql -X --no-password -U postgres -d rayl -v ON_ERROR_STOP=1 \
  < infrastructure/postgres-roles.sql

if ! check start-api compose up -d --no-build --no-deps --wait --wait-timeout 90 api; then
  compose logs --no-color api 2>/dev/null |
    grep -E 'Invalid server environment: [A-Z_]+(, [A-Z_]+)*$|RAYL API failed to start$' >&2 || true
  exit 1
fi
check runtime-identity compose exec -T api node --input-type=module <<'JS'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(new URL('./database/dist/index.js', import.meta.url))
const { Client } = require('pg')
assert.equal(process.env.RAYL_DB_PASSWORD, undefined)
assert.equal(process.env.RAYL_BACKUP_DB_PASSWORD, undefined)
assert.equal(process.env.POSTGRES_PASSWORD, undefined)
const client = new Client({
  connectionString: process.env.DATABASE_URL,
  connectionTimeoutMillis: 5000,
})
try {
  await client.connect()
  const { rows } = await client.query(
    "SELECT current_user AS role, pg_has_role(current_user, 'rayl', 'MEMBER') AS owner_member, " +
    "has_schema_privilege(current_user, 'public', 'CREATE') AS can_create"
  )
  assert.deepEqual(rows, [{ role: 'rayl_runtime', owner_member: false, can_create: false }])
} finally {
  await client.end()
}

for (const path of ['/api/health', '/api/listings']) {
  const response = await fetch('http://127.0.0.1:3000' + path, { signal: AbortSignal.timeout(5000) })
  assert.equal(response.status, 200)
}
JS
