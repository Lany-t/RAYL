#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

baseline_image=rayl-security-postgres-libxml2-baseline:local
preview_image=rayl-security-postgres-libxml2-preview:local
docker build --file infrastructure/Dockerfile --target postgres -t "$baseline_image" .
docker build --file infrastructure/Dockerfile --target postgres-libxml2-preview -t "$preview_image" .

baseline=
preview=
cleanup() {
  if [[ -n "$baseline" ]]; then docker rm -f -v "$baseline" >/dev/null || true; fi
  if [[ -n "$preview" ]]; then docker rm -f -v "$preview" >/dev/null || true; fi
}
trap cleanup EXIT

start_database() {
  docker run -d --network none -e POSTGRES_PASSWORD \
    -e POSTGRES_USER=rayl_xml_qa -e POSTGRES_DB=rayl_xml_qa "$1"
}

wait_for_database() {
  local container=$1 attempt
  for ((attempt=0; attempt<45; attempt++)); do
    if docker exec "$container" pg_isready -h 127.0.0.1 -U rayl_xml_qa -d rayl_xml_qa >/dev/null; then return; fi
    sleep 1
  done
  printf 'The isolated PostgreSQL instance did not start.\n' >&2
  return 1
}

query() {
  local container=$1
  shift
  docker exec -i --user postgres "$container" psql -XAtq --set=ON_ERROR_STOP=1 \
    --username=rayl_xml_qa --dbname=rayl_xml_qa "$@"
}

export POSTGRES_PASSWORD
POSTGRES_PASSWORD=$(openssl rand -hex 24)
baseline=$(start_database "$baseline_image")
preview=$(start_database "$preview_image")
unset POSTGRES_PASSWORD
wait_for_database "$baseline"
wait_for_database "$preview"

result=$(query "$preview" \
  --command="SELECT (XMLPARSE(DOCUMENT '<rayl>ok</rayl>') IS DOCUMENT)::int;")
if [[ "$result" != 1 ]]; then
  printf 'PostgreSQL did not return the expected result for the XML compatibility check.\n' >&2
  exit 1
fi
printf 'PostgreSQL started and parsed the synthetic XML document.\n'

query "$baseline" <<'SQL'
CREATE TABLE sample_catalog (id integer PRIMARY KEY, name text NOT NULL, attributes xml NOT NULL);
INSERT INTO sample_catalog VALUES (42, 'Demo item', XMLPARSE(DOCUMENT '<rayl>ok</rayl>'));
SQL
docker exec --user postgres "$baseline" pg_dump --username=rayl_xml_qa --dbname=rayl_xml_qa \
  --no-owner --no-privileges | query "$preview"
restored=$(query "$preview" --command="SELECT id, name, XMLSERIALIZE(DOCUMENT attributes AS text) FROM sample_catalog;")
if [[ "$restored" != '42|Demo item|<rayl>ok</rayl>' ]]; then
  printf 'The PostgreSQL dump did not restore the expected synthetic row.\n' >&2
  exit 1
fi
printf 'A synthetic dump from the standard image restored successfully in the preview.\n'
