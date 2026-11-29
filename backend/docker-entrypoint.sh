#!/bin/sh
set -eu

if [ "${RUN_MIGRATIONS:-false}" = "true" ]; then
  python - <<'PY'
import os
import time

import psycopg

url = os.environ["DATABASE_URL"].replace("postgresql+psycopg://", "postgresql://", 1)
last_error = "database unavailable"
for _ in range(30):
    try:
        with psycopg.connect(url, connect_timeout=2) as connection:
            connection.execute("SELECT 1")
        raise SystemExit(0)
    except Exception as exc:
        last_error = type(exc).__name__
        time.sleep(1)
print(last_error)
raise SystemExit(1)
PY
  alembic upgrade head
fi

exec "$@"
