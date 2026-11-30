#!/usr/bin/env bash
# Load the Bhorsha tables and demo data into a hosted Postgres (Neon).
#
# The schema and seed exist only inside the Docker image (siam001/bhorsha-db), so this
# runs psql from that image against the hosted database. Needs Docker; no local psql.
#
#   DATABASE_URL='postgresql://user:pass@host/db?sslmode=require' ./scripts/load-hosted-db.sh
#   DATABASE_URL='...' ./scripts/load-hosted-db.sh --reset   # wipe and load a fresh seed
#
# Runs, in order: 01_schema.sql, 02_seed.sql, 03_typeorm_baseline.sql, then the
# read-only /scripts/verify.sql, which ends with "ALL CHECKS PASSED".
set -euo pipefail

IMAGE="${DB_IMAGE:-siam001/bhorsha-db:2.0.0}"
RESET=false

case "${1:-}" in
  "") ;;
  --reset) RESET=true ;;
  *) echo "Usage: DATABASE_URL='postgresql://...' $0 [--reset]" >&2; exit 2 ;;
esac

if [[ -z "${DATABASE_URL:-}" ]]; then
  echo "DATABASE_URL is not set. Copy it from Neon -> Connect (direct connection, not pooled)." >&2
  exit 2
fi

if ! docker info >/dev/null 2>&1; then
  echo "Docker is not running. Start Docker Desktop and try again." >&2
  exit 1
fi

# The URL goes in as an environment variable (-e DATABASE_URL), not as an argument,
# so the password does not show up in the process list.
in_image() {
  docker run --rm -e DATABASE_URL -e PGCONNECT_TIMEOUT=30 --entrypoint sh "$IMAGE" -c "$1"
}

host=$(printf '%s' "$DATABASE_URL" | sed -E 's#^[a-z]+://([^@]*@)?([^/:?]+).*#\2#')
echo "Database host: $host"

# Neon wakes a sleeping database on the first connection, which can take a few seconds.
has_tables=$(in_image 'psql "$DATABASE_URL" -tAc "SELECT to_regclass('"'"'public.users'"'"') IS NOT NULL"')

if [[ "$has_tables" == "t" ]]; then
  if [[ "$RESET" != true ]]; then
    echo "This database already has the Bhorsha tables. Nothing was changed."
    echo "To delete ALL its data and load a fresh seed, run again with --reset."
    exit 1
  fi
  read -r -p "Delete every table and row in '$host' and load a fresh seed? Type RESET: " answer
  if [[ "$answer" != "RESET" ]]; then
    echo "Cancelled. Nothing was changed."
    exit 1
  fi
  echo "Dropping the public schema..."
  in_image 'psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q -c "SET client_min_messages = warning" -c "DROP SCHEMA public CASCADE" -c "CREATE SCHEMA public"'
fi

echo "Loading schema, seed and migration baseline..."
in_image 'for f in /docker-entrypoint-initdb.d/*.sql; do
  echo "  $(basename "$f")"
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q -f "$f" >/dev/null
done'

echo "Verifying..."
# verify.sql prints its result as a NOTICE (stderr); its tables (stdout) are not needed here.
in_image 'psql "$DATABASE_URL" -q -f /scripts/verify.sql >/dev/null'
