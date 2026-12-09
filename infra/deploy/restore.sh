#!/usr/bin/env bash
# Restores one database from the backups into a new database beside it, <name>_restored. The
# live database is not touched: compare the two, then swap them with the apps stopped, as
# docs/deploying.md shows.
# Usage: ./restore.sh payments|demo_shop [snapshot id, from `restic snapshots`; default latest]
set -euo pipefail
cd "$(dirname "$0")"

database=${1:-}
snapshot=${2:-latest}
case $database in
  payments) owner=birrrail ;;
  demo_shop) owner=demo_shop ;;
  *)
    echo 'Usage: ./restore.sh payments|demo_shop [snapshot id]' >&2
    exit 2
    ;;
esac
target=${database}_restored

in_postgres() { docker compose exec -T postgres "$@"; }
restic() { docker compose run --rm -T backup "$@"; }

trap 'in_postgres rm -f "/backup/$database.dump"' EXIT

restic restore "$snapshot" --target / --include "/backup/$database.dump"
# Fails if the target already exists: an earlier restore is never overwritten.
in_postgres psql --username postgres --dbname postgres --set ON_ERROR_STOP=1 \
  --command "CREATE DATABASE $target OWNER $owner" \
  --command "REVOKE ALL ON DATABASE $target FROM PUBLIC"
in_postgres pg_restore --username postgres --dbname "$target" --role "$owner" --no-owner \
  --exit-on-error "/backup/$database.dump"
echo "Restored $database from snapshot $snapshot into $target."
