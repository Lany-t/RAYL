#!/bin/sh
set -eu
umask 077

if [ "$#" -ne 3 ]; then
  printf 'Usage: sh infrastructure/backup-encrypt.sh <dump> <recipient-file> <encrypted-output>\n' >&2
  exit 2
fi

archive=$1
recipients=$2
output=$3
test -r "$archive" && test -s "$archive" && test -r "$recipients" && test -s "$recipients" || {
  printf 'The backup and public recipient file must both be readable and non-empty.\n' >&2
  exit 2
}
partial=$(mktemp -- "$(dirname -- "$output")/.rayl-encrypted.XXXXXXXX")
trap 'rm -f -- "$partial"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

age --encrypt --recipients-file "$recipients" < "$archive" > "$partial"
test -s "$partial"
ln -T -- "$partial" "$output"
