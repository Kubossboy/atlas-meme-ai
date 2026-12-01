#!/usr/bin/env bash
# Restore a dump written by scripts/backup.sh into the Compose stack.
#
#   scripts/restore.sh backups/atlas-20261201T120000Z.dump
#
# This REPLACES the current database, including the paper ledger, with the
# state in the dump. It asks for confirmation unless RESTORE_CONFIRM=yes.
# Steps: stop API and worker, recreate the database, pg_restore, run the
# ledger check, start the stack again.
set -euo pipefail

cd "$(dirname "$0")/.."
dump="${1:-}"
DB_USER="${POSTGRES_USER:-atlas}"
DB_NAME="${POSTGRES_DB:-atlas}"
COMPOSE="${COMPOSE:-docker compose}"

if [ -z "$dump" ] || [ ! -s "$dump" ]; then
  echo "usage: scripts/restore.sh <backup.dump>" >&2
  exit 2
fi
if ! $COMPOSE exec -T postgres pg_restore --list <"$dump" >/dev/null; then
  echo "refusing: $dump is not a readable pg_dump archive" >&2
  exit 2
fi

if [ "${RESTORE_CONFIRM:-}" != "yes" ]; then
  echo "This replaces database '$DB_NAME' (and the paper ledger) with $dump."
  read -r -p "Type RESTORE to continue: " answer
  [ "$answer" = "RESTORE" ] || { echo "aborted"; exit 1; }
fi

echo "stopping API, worker, and dashboard"
$COMPOSE stop frontend worker backend

echo "recreating database $DB_NAME"
$COMPOSE exec -T postgres psql -v ON_ERROR_STOP=1 -U "$DB_USER" -d postgres \
  -c "DROP DATABASE IF EXISTS \"$DB_NAME\" WITH (FORCE)" \
  -c "CREATE DATABASE \"$DB_NAME\" OWNER \"$DB_USER\""

echo "restoring $dump"
$COMPOSE exec -T postgres pg_restore -U "$DB_USER" -d "$DB_NAME" --no-owner --exit-on-error <"$dump"

echo "checking the ledger"
$COMPOSE run --rm --no-deps -e RUN_MIGRATIONS=false backend python -m app.paper.check

echo "starting the stack"
$COMPOSE up -d
echo "restore complete"
