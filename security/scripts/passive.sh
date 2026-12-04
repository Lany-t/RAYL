#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(git rev-parse --show-toplevel)"

reports_base=${RUNNER_TEMP:-"$PWD/.tmp"}
mkdir -p "$reports_base"
reports=$(mktemp -d "$reports_base/rayl-passive.XXXXXXXX")
tag=$(basename "$reports")
postgres="rayl-security-postgres:$tag"
api_image="rayl-security-server:$tag"
zap=docker.io/zaproxy/zap-stable:2.17.0@sha256:9624669db72f54d86c4b46a7064518bd9bf79d8c61a4c31befa9923489f328af
network=
db=
api=
cleanup() {
  if [[ -n "$api" ]]; then docker rm -f -v "$api" >/dev/null || true; fi
  if [[ -n "$db" ]]; then docker rm -f -v "$db" >/dev/null || true; fi
  if [[ -n "$network" ]]; then docker network rm "$network" >/dev/null || true; fi
  docker image rm "$api_image" "$postgres" >/dev/null 2>&1 || true
}
trap cleanup EXIT

docker build -f infrastructure/Dockerfile --target postgres -t "$postgres" . > "$reports/build-postgres.log" 2>&1
docker pull "$zap" > "$reports/zap-pull.log" 2>&1
docker build -f infrastructure/Dockerfile --target server -t "$api_image" . > "$reports/build.log" 2>&1
network=$(docker network create --internal "$tag")
[[ "$(docker network inspect -f '{{.Internal}}' "$network")" == true ]]

export POSTGRES_PASSWORD DATABASE_URL TELEGRAM_BOT_TOKEN
POSTGRES_PASSWORD=$(openssl rand -hex 24)
DATABASE_URL="postgresql://rayl_qa:$POSTGRES_PASSWORD@rayl-qa-db:5432/rayl_security_qa"
TELEGRAM_BOT_TOKEN="0:$(openssl rand -hex 24)"
db=$(docker run -d --network "$network" --network-alias rayl-qa-db \
  -e POSTGRES_PASSWORD -e POSTGRES_USER=rayl_qa -e POSTGRES_DB=rayl_security_qa "$postgres")
unset POSTGRES_PASSWORD
for ((attempt=0; attempt<45; attempt++)); do
  if docker exec "$db" pg_isready -h 127.0.0.1 -U rayl_qa -d rayl_security_qa >/dev/null; then break; fi
  sleep 1
done
docker exec "$db" pg_isready -h 127.0.0.1 -U rayl_qa -d rayl_security_qa >/dev/null
docker run --rm --network "$network" -e DATABASE_URL "$api_image" \
  node database/dist/migrate.js > "$reports/migrate.log" 2>&1
api=$(docker run -d --network "$network" --network-alias rayl-qa-api \
  -e DATABASE_URL -e TELEGRAM_BOT_TOKEN -e RAYL_ORIGIN=https://rayl-qa.invalid \
  -e RAYL_HOST=0.0.0.0 -e RAYL_BUYER_NOTIFICATIONS=0 "$api_image")
unset DATABASE_URL TELEGRAM_BOT_TOKEN
health="fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
for ((attempt=0; attempt<45; attempt++)); do
  if docker exec "$api" node -e "$health" >/dev/null; then break; fi
  sleep 1
done
docker exec "$api" node -e "$health" >/dev/null

docker run --rm --network "$network" --user "$(id -u):$(id -g)" \
  -e HOME=/zap/wrk -v "$reports:/zap/wrk" -v "$PWD/security/configs:/plan:ro" "$zap" \
  zap.sh -dir /zap/wrk/state -cmd -autorun /plan/zap-passive.yaml > "$reports/zap.log" 2>&1
node security/scripts/report.mjs zap "$reports/zap-passive.json" zap-passive
printf 'Passive HTTP review completed. Review report privately.\n'
