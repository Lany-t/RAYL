#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(git rev-parse --show-toplevel)"

unset DATABASE_URL PGPASSWORD TELEGRAM_BOT_TOKEN DOCKER_HOST COMPOSE_ENV_FILES COMPOSE_PROFILES
export DOCKER_CONTEXT=default COMPOSE_DISABLE_ENV_FILE=1
mkdir -p "${RUNNER_TEMP:-"$PWD/.tmp"}"
fixture_dir=$(mktemp -d "${RUNNER_TEMP:-"$PWD/.tmp"}/rayl-db-roles.XXXXXXXX")
export COMPOSE_FILE="$fixture_dir/compose.yaml"
export COMPOSE_PROJECT_NAME="rayl-db-qa-$(openssl rand -hex 8)"
export RAYL_QA_DB_IMAGE="rayl-db-roles:$COMPOSE_PROJECT_NAME"
export RAYL_QA_DB_INIT="$PWD/infrastructure/init-db.sql"
export POSTGRES_PASSWORD RAYL_DB_PASSWORD RAYL_RUNTIME_DB_PASSWORD RAYL_BACKUP_DB_PASSWORD
POSTGRES_PASSWORD=$(openssl rand -hex 24)
RAYL_DB_PASSWORD=$(openssl rand -hex 24)
RAYL_RUNTIME_DB_PASSWORD=$(openssl rand -hex 24)
RAYL_BACKUP_DB_PASSWORD=$(openssl rand -hex 24)

cat > "$COMPOSE_FILE" <<'YAML'
services:
  db:
    image: ${RAYL_QA_DB_IMAGE:?}
    environment:
      POSTGRES_DB: rayl
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?}
      RAYL_DB_PASSWORD: ${RAYL_DB_PASSWORD:?}
      RAYL_RUNTIME_DB_PASSWORD: ${RAYL_RUNTIME_DB_PASSWORD:?}
      RAYL_BACKUP_DB_PASSWORD: ${RAYL_BACKUP_DB_PASSWORD:?}
    ports:
      - target: 5432
        host_ip: 127.0.0.1
    volumes:
      - type: bind
        source: ${RAYL_QA_DB_INIT:?}
        target: /docker-entrypoint-initdb.d/10-rayl.sql
        read_only: true
    healthcheck:
      test: [CMD, pg_isready, -h, 127.0.0.1, -U, postgres, -d, rayl]
      interval: 1s
      timeout: 3s
      retries: 30
YAML

cleanup() {
  docker compose down --volumes --timeout 5 >/dev/null 2>&1 || true
  docker image rm "$RAYL_QA_DB_IMAGE" >/dev/null 2>&1 || true
  rm -f -- "$fixture_dir/backup-test-key.txt" "$fixture_dir/decrypted.dump"
}
trap cleanup EXIT

run_check() {
  local label=$1
  shift
  if "$@" > "$fixture_dir/$label.log" 2>&1; then
    printf '%s passed.\n' "$label"
  else
    printf '%s failed. Review diagnostics privately.\n' "$label" >&2
    return 1
  fi
}

run_check postgres-build docker build --file infrastructure/Dockerfile --target postgres -t "$RAYL_QA_DB_IMAGE" .
run_check postgres-start docker compose up -d --wait --wait-timeout 60
address=$(docker compose port db 5432)
[[ "$address" =~ ^127\.0\.0\.1:([0-9]+)$ ]]
port=${BASH_REMATCH[1]}
DATABASE_URL="postgresql://rayl:$RAYL_DB_PASSWORD@127.0.0.1:$port/rayl" run_check migrations pnpm db:migrate

db_sql() {
  docker compose exec -T db psql -X --no-password -v ON_ERROR_STOP=1 "$@"
}
run_check grant-roles db_sql -U postgres -d rayl < infrastructure/postgres-roles.sql
run_check repeat-grants db_sql -U postgres -d rayl < infrastructure/postgres-roles.sql
run_check role-contract db_sql -U postgres -d rayl < security/scripts/postgres-role-contract.sql

run_check api-build pnpm --filter '@rayl/server...' build
RAYL_QA_DATABASE_URL="postgresql://rayl_runtime:$RAYL_RUNTIME_DB_PASSWORD@127.0.0.1:$port/rayl" \
  run_check runtime-api node --input-type=module <<'JS'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { openDatabase } from './database/dist/index.js'
import { createApp } from './apps/server/dist/app.js'
import { postgresSessionStore } from './apps/server/dist/auth/postgres-store.js'
import { catalogStore } from './apps/server/dist/catalog/store.js'

const { db, close } = openDatabase(process.env.RAYL_QA_DATABASE_URL)
const store = postgresSessionStore(db)
const app = createApp({
  db, store, botToken: 'synthetic-local-bot', origin: 'https://localhost',
  catalogOptions: { catalog: catalogStore(db, new Set(['example.test'])) },
})
try {
  for (const url of ['/api/health', '/api/listings']) {
    const response = await app.inject({ method: 'GET', url })
    assert.equal(response.statusCode, 200)
    assert.equal(response.headers['x-content-type-options'], 'nosniff')
  }
  const now = new Date()
  const tokenHash = randomBytes(32).toString('hex')
  const session = await store.start({
    telegramId: 1n, telegramUsername: null, displayName: 'DEMO database fixture',
    telegramHash: randomBytes(32).toString('hex'), tokenHash, now,
    expiresAt: new Date(now.getTime() + 60_000),
  })
  assert.deepEqual(session?.roles, ['buyer'])
  assert.equal((await store.find(tokenHash, now))?.user.id, session.user.id)
  await store.revoke(tokenHash, now)
  assert.equal(await store.find(tokenHash, now), null)
} finally {
  await app.close()
  await close()
}
JS

# Record hash, length and access classification for synthetic database media.
run_check seed-backup-media db_sql -U rayl -d rayl <<'SQL'
WITH fixture(storage_key, mime_type, visibility, bytes) AS (
  VALUES
    ('qa-backup/photo-private', 'image/jpeg', 'private', decode('000102ff00', 'hex')),
    ('qa-backup/photo-public', 'image/jpeg', 'public', decode('030400fe00', 'hex')),
    ('qa-backup/video-private', 'video/mp4', 'private', decode('050607ff00', 'hex')),
    ('qa-backup/video-public', 'video/mp4', 'public', decode('080900fe00', 'hex'))
), assets AS (
  INSERT INTO media_assets (storage_key, owner_id, mime_type, status, byte_size, sha256)
  SELECT fixture.storage_key, users.id, fixture.mime_type, 'ready', octet_length(fixture.bytes),
         encode(sha256(fixture.bytes), 'hex')
  FROM fixture CROSS JOIN users WHERE users.telegram_id = 1
  RETURNING id, storage_key
)
INSERT INTO application_media (asset_id, visibility, bytes)
SELECT assets.id, fixture.visibility, fixture.bytes FROM assets JOIN fixture USING (storage_key);
SQL

media_manifest() {
  db_sql -U rayl -d "$1" -Atc "SELECT a.storage_key, a.mime_type, m.visibility,
         octet_length(m.bytes), encode(sha256(m.bytes), 'hex'),
         a.byte_size = octet_length(m.bytes) AND a.sha256 = encode(sha256(m.bytes), 'hex')
    FROM media_assets a JOIN application_media m ON m.asset_id = a.id
    WHERE starts_with(a.storage_key, 'qa-backup/') ORDER BY a.storage_key"
}
media_before=$(media_manifest rayl)
[[ $(printf '%s\n' "$media_before" | grep -c '|t$') == 4 ]]

mkdir "$fixture_dir/backups"
RAYL_BACKUP_DIR="$fixture_dir/backups" RAYL_BACKUP_DB_USER=rayl_backup \
  run_check backup-and-restore sh infrastructure/backup.sh --verify
shopt -s nullglob
archives=("$fixture_dir"/backups/rayl.*/publication.dump)
[[ ${#archives[@]} == 1 && -s "${archives[0]}" ]]
status=$(db_sql -U rayl -d rayl -Atc \
  'SELECT succeeded_at IS NOT NULL AND restored_at IS NOT NULL FROM backup_status WHERE singleton')
[[ "$status" == t ]]
printf 'A synthetic backup was created by the read-only role and verified by restore.\n'

identity="$fixture_dir/backup-test-key.txt"
recipient="$fixture_dir/backup-test-recipient.txt"
ciphertext="$fixture_dir/publication.dump.age"
run_check encryption-key age-keygen -o "$identity"
age-keygen -y "$identity" > "$recipient"
run_check encrypt-backup sh infrastructure/backup-encrypt.sh "${archives[0]}" "$recipient" "$ciphertext"
before=$(sha256sum < "$ciphertext")
if sh infrastructure/backup-encrypt.sh "${archives[0]}" "$recipient" "$ciphertext" \
  > "$fixture_dir/encryption-no-overwrite.log" 2>&1; then
  printf 'Backup encryption unexpectedly overwrote an existing file.\n' >&2
  exit 1
fi
[[ "$(sha256sum < "$ciphertext")" == "$before" ]]
run_check decrypt-backup age --decrypt --identity "$identity" --output "$fixture_dir/decrypted.dump" "$ciphertext"
run_check verify-encrypted-backup cmp "${archives[0]}" "$fixture_dir/decrypted.dump"
printf 'The synthetic archive was encrypted and restored byte-for-byte without replacing an existing copy.\n'

run_check create-media-restore-db docker compose exec -T db createdb -U postgres --owner=rayl --template=template0 rayl_qa_media_restore
run_check restore-decrypted-backup docker compose exec -T db pg_restore -U rayl \
  --dbname=rayl_qa_media_restore --single-transaction --exit-on-error --no-owner --no-acl \
  < "$fixture_dir/decrypted.dump"
media_after=$(media_manifest rayl_qa_media_restore)
[[ "$media_before" == "$media_after" ]]
printf 'Restored media SHA-256, bytes, type and visibility match all four synthetic records.\n'
