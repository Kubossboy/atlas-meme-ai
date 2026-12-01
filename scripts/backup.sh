#!/usr/bin/env bash
# Logical Postgres backup of the running Compose stack.
#
#   scripts/backup.sh                 # writes backups/atlas-<UTC time>.dump
#   BACKUP_DIR=/srv/backups KEEP_DAYS=30 scripts/backup.sh
#
# The dump (pg_dump custom format) holds schema and data, including the paper
# ledger. It is checked with pg_restore --list before older dumps are rotated.
# Copy the backup directory off the server (rsync, rclone, object storage).
set -euo pipefail

cd "$(dirname "$0")/.."
BACKUP_DIR="${BACKUP_DIR:-backups}"
KEEP_DAYS="${KEEP_DAYS:-14}"
DB_USER="${POSTGRES_USER:-atlas}"
DB_NAME="${POSTGRES_DB:-atlas}"
COMPOSE="${COMPOSE:-docker compose}"

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
target="$BACKUP_DIR/atlas-$stamp.dump"
partial="$target.partial"

$COMPOSE exec -T postgres pg_dump -U "$DB_USER" -d "$DB_NAME" --format=custom --no-owner >"$partial"

if [ ! -s "$partial" ]; then
  echo "backup failed: empty dump" >&2
  rm -f "$partial"
  exit 1
fi
# Verify the archive is readable and contains the ledger before keeping it.
# Read the whole listing first: `pg_restore | grep -q` would end the pipe early,
# and with pipefail the SIGPIPE makes a good archive look broken.
if ! listing="$($COMPOSE exec -T postgres pg_restore --list <"$partial")" \
  || ! grep -q "TABLE DATA public paper_ledger_entries" <<<"$listing"; then
  echo "backup failed: archive unreadable or missing paper_ledger_entries" >&2
  rm -f "$partial"
  exit 1
fi
mv "$partial" "$target"
chmod 600 "$target"
echo "backup written: $target ($(du -h "$target" | cut -f1))"

find "$BACKUP_DIR" -name 'atlas-*.dump' -type f -mtime "+$KEEP_DAYS" -print -delete | sed 's/^/rotated: /'
