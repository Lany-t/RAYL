#!/bin/sh
set -eu
umask 077

case "${1-}:$#" in
  :0|--verify:1) ;;
  *) printf 'Usage: RAYL_BACKUP_DIR=/absolute/path sh infrastructure/backup.sh [--verify]\n' >&2; exit 2 ;;
esac
case "${RAYL_BACKUP_DIR-}" in
  /*) ;;
  *) printf 'Set RAYL_BACKUP_DIR to an existing absolute directory\n' >&2; exit 2 ;;
esac

cd -- "$(dirname -- "$0")/.."
dump_user=${RAYL_BACKUP_DB_USER-rayl}
case "$dump_user" in
  rayl|rayl_backup) ;;
  *) printf 'RAYL_BACKUP_DB_USER must be rayl or rayl_backup\n' >&2; exit 2 ;;
esac
dir=$(mktemp -d "$RAYL_BACKUP_DIR/rayl.XXXXXXXX")
partial="$dir/publication.partial"
archive="$dir/publication.dump"
restore_db=

db() {
  docker compose exec -T db "$@"
}

cleanup() {
  rm -f -- "$partial"
  if [ ! -f "$archive" ]; then rmdir -- "$dir"; fi
  if [ -n "$restore_db" ]; then db dropdb -U postgres --if-exists "$restore_db"; fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

db pg_dump --username="$dump_user" -d rayl --format=custom --no-password > "$partial"
db pg_restore --list < "$partial" > /dev/null
mv -- "$partial" "$archive"
printf 'Backup: %s\n' "$archive"

if [ "${1-}" = --verify ]; then
  name="rayl_restore_${dir##*.}"
  db createdb -U postgres --owner=rayl --template=template0 "$name"
  restore_db=$name
  db pg_restore -U rayl --dbname="$restore_db" --single-transaction --exit-on-error --no-owner --no-acl < "$archive"
  migrations=$(db psql -X -At -U rayl -d "$restore_db" -v ON_ERROR_STOP=1 -c 'SELECT count(*) FROM drizzle.__drizzle_migrations')
  test "$migrations" -gt 0
  db psql -X -U rayl -d "$restore_db" -v ON_ERROR_STOP=1 -c \
    'SELECT (SELECT count(*) FROM publications) AS publications,
            (SELECT count(*) FROM application_media) AS media'
  printf 'Verified restore with %s migrations\n' "$migrations"
fi

# Backups must also work on databases predating the status table.
if [ "$(db psql -X -At -U rayl -d rayl -v ON_ERROR_STOP=1 -c "SELECT to_regclass('public.backup_status') IS NOT NULL")" = t ]; then
  verified=false
  if [ "${1-}" = --verify ]; then verified=true; fi
  db psql -X -U rayl -d rayl -v ON_ERROR_STOP=1 -c "INSERT INTO backup_status(singleton,succeeded_at,restored_at)
    VALUES(true,now(),CASE WHEN $verified THEN now() END) ON CONFLICT(singleton) DO UPDATE
    SET succeeded_at=excluded.succeeded_at,restored_at=coalesce(excluded.restored_at,backup_status.restored_at)"
fi
