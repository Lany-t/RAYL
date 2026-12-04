#!/usr/bin/env bash
set -euo pipefail

unset DOCKER_HOST
export DOCKER_CONTEXT=default
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
cd "$root"

fixture_dir=$(mktemp -d)
image="rayl-postgres-alpine-qa:$(basename "$fixture_dir" | tr '[:upper:]' '[:lower:]')"
source_db=''
target_db=''
cleanup() {
  if [[ -n "$target_db" ]]; then docker rm -fv "$target_db" >/dev/null 2>&1 || true; fi
  if [[ -n "$source_db" ]]; then docker rm -fv "$source_db" >/dev/null 2>&1 || true; fi
  docker image rm "$image" >/dev/null 2>&1 || true
  rm -f "$fixture_dir/fixture.dump"
  rmdir "$fixture_dir"
}
trap cleanup EXIT

export POSTGRES_PASSWORD POSTGRES_INITDB_ARGS
POSTGRES_PASSWORD=$(openssl rand -hex 24)
POSTGRES_INITDB_ARGS='--encoding=UTF8 --locale=C --locale-provider=builtin --builtin-locale=C.UTF-8'
docker build --file infrastructure/Dockerfile --target postgres -t "$image" .

source_db=$(docker run -d --network none -e POSTGRES_PASSWORD -e POSTGRES_INITDB_ARGS \
  -e POSTGRES_DB=rayl postgres:18.7-trixie)
target_db=$(docker run -d --network none -e POSTGRES_PASSWORD -e POSTGRES_INITDB_ARGS \
  -e POSTGRES_DB=rayl "$image")
unset POSTGRES_PASSWORD POSTGRES_INITDB_ARGS

for database in "$source_db" "$target_db"; do
  for attempt in {1..30}; do
    if docker exec "$database" pg_isready -h 127.0.0.1 -U postgres -d rayl >/dev/null; then break; fi
    sleep 1
  done
  docker exec "$database" pg_isready -h 127.0.0.1 -U postgres -d rayl >/dev/null
  docker exec "$database" psql -X -U postgres -d rayl -v ON_ERROR_STOP=1 -Atc \
    "SELECT datlocprovider, datlocale FROM pg_database WHERE datname=current_database()" |
    grep -Fxq 'b|C.UTF-8'
done

docker exec -i "$source_db" psql -X -U postgres -d rayl -v ON_ERROR_STOP=1 >/dev/null <<'SQL'
CREATE TABLE qa_catalog (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name text NOT NULL,
  details xml NOT NULL
);
CREATE INDEX qa_catalog_lower_name ON qa_catalog (lower(name) text_pattern_ops);
INSERT INTO qa_catalog (name, details) VALUES
  ('ОБУВЬ', '<catalog><item>sample</item></catalog>'),
  ('Écharpe', '<catalog><item>fixture</item></catalog>');
SQL

docker exec "$source_db" pg_dump -U postgres -d rayl -Fc > "$fixture_dir/fixture.dump"
docker exec -i "$target_db" pg_restore -U postgres -d rayl --exit-on-error --single-transaction \
  < "$fixture_dir/fixture.dump"

restored_catalog=$(docker exec -i "$target_db" psql -X -U postgres -d rayl -v ON_ERROR_STOP=1 -At <<'SQL'
SELECT count(*),
       max(lower(name)) FILTER (WHERE id = 1),
       max((xpath('/catalog/item/text()', details))[1]::text) FILTER (WHERE id = 1),
       to_regclass('public.qa_catalog_lower_name') IS NOT NULL
FROM qa_catalog;
SQL
)
if [[ "$restored_catalog" != '2|обувь|sample|t' ]]; then
  printf 'The restored catalog rows, Unicode fold, XML, or index did not match the fixture.\n' >&2
  exit 1
fi
docker exec "$target_db" psql -X -U postgres -d rayl -v ON_ERROR_STOP=1 -Atc \
  "INSERT INTO qa_catalog (name, details) VALUES ('QA', '<catalog/>') RETURNING id" |
    grep -Fxq '3'
printf 'Logical restore passed from Debian to Alpine with builtin C.UTF-8, XML, and index recreation.\n'
