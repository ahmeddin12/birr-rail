#!/usr/bin/env bash
# The nightly backup. Dumps both databases, then stores the dumps, encrypted, in the restic
# repository named in .env, which must be off this server. Keeps 7 daily, 4 weekly and
# 6 monthly snapshots. Run it from cron, as docs/deploying.md shows.
set -euo pipefail
cd "$(dirname "$0")"

in_postgres() { docker compose exec -T postgres "$@"; }
restic() { docker compose run --rm -T backup "$@"; }

# The dumps wait in a volume of their own between the two steps, and no longer.
trap 'in_postgres sh -c "rm -f /backup/*.dump"' EXIT

for database in payments demo_shop; do
  # A failed dump stops the script here, so a partial one is never stored.
  in_postgres pg_dump --username postgres --format custom --file "/backup/$database.dump" "$database"
done
restic backup --tag nightly /backup
restic forget --tag nightly --keep-daily 7 --keep-weekly 4 --keep-monthly 6 --prune
