#!/usr/bin/env bash
# The demo's schema: the tables and views into Postgres, then, for tycoworks, the source and views into
# Materialize. Each file starts again from nothing, so loading them resets the demo's data. It runs as a Job, which Kubernetes
# runs again if it fails, as it can while Postgres or Materialize is starting.
set -euo pipefail
cd "$(dirname "$0")"

# As the app's login, so the tables are the app's to write
PGPASSWORD=$CONNECTION_POSTGRES_LOGIN_PASSWORD psql -X -q -v ON_ERROR_STOP=1 -h "$CONNECTION_POSTGRES_HOST" \
  -p "$CONNECTION_POSTGRES_PORT" -U "$CONNECTION_POSTGRES_USERNAME" "$CONNECTION_POSTGRES_DATABASE" -f postgres.sql

# Materialize reads Postgres with the superuser's login, which goes in on stdin rather than on the
# command line
if [ "${BACKEND:?}" = tycoworks ]; then
  {
    printf "\\set host '%s'\n" "$SOURCE_POSTGRES_HOST"
    printf "\\set database '%s'\n" "$CONNECTION_POSTGRES_DATABASE"
    printf "\\set user '%s'\n" "$SOURCE_POSTGRES_USERNAME"
    printf "\\set password '%s'\n" "$SOURCE_POSTGRES_PASSWORD"
    cat materialize.sql
  } | psql -X -q -v ON_ERROR_STOP=1 -h "$CONNECTION_MATERIALIZE_HOST" -p "$CONNECTION_MATERIALIZE_PORT" \
    -U "$CONNECTION_MATERIALIZE_USERNAME" "$CONNECTION_MATERIALIZE_DATABASE" -f -
fi
