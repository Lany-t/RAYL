#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

image=rayl-security-postgres-libxml2-preview:local
docker build --file infrastructure/Dockerfile --target postgres-libxml2-preview -t "$image" .

container=
cleanup() {
  if [[ -n "$container" ]]; then docker rm -f -v "$container" >/dev/null; fi
}
trap cleanup EXIT

export POSTGRES_PASSWORD
POSTGRES_PASSWORD=$(openssl rand -hex 24)
container=$(docker run -d --network none -e POSTGRES_PASSWORD \
  -e POSTGRES_USER=rayl_xml_qa -e POSTGRES_DB=rayl_xml_qa "$image")
unset POSTGRES_PASSWORD
for ((attempt=0; attempt<45; attempt++)); do
  if docker exec "$container" pg_isready -h 127.0.0.1 -U rayl_xml_qa -d rayl_xml_qa >/dev/null; then break; fi
  sleep 1
done
docker exec "$container" pg_isready -h 127.0.0.1 -U rayl_xml_qa -d rayl_xml_qa >/dev/null

result=$(docker exec --user postgres "$container" psql -XAtq --set=ON_ERROR_STOP=1 \
  --username=rayl_xml_qa --dbname=rayl_xml_qa \
  --command="SELECT (XMLPARSE(DOCUMENT '<rayl>ok</rayl>') IS DOCUMENT)::int;")
if [[ "$result" != 1 ]]; then
  printf 'PostgreSQL did not return the expected result for the XML compatibility check.\n' >&2
  exit 1
fi
printf 'PostgreSQL started and parsed the synthetic XML document.\n'
