#!/usr/bin/env bash
# The demo's schema: Materialize's settings, then the tables into Postgres and the views into
# Materialize. Each file starts again from nothing, so loading them resets the demo's data.
set -euo pipefail
cd "$(dirname "$0")/.."
: "${CLUSTER:?}" "${NAMESPACE:?}"

k() { kubectl --context "kind-$CLUSTER" --namespace "$NAMESPACE" "$@"; }
secret() { k get secret "$1" -o jsonpath="{.data.$2}" | base64 -d; }

k wait cluster/postgres --for=condition=Ready --timeout=300s
k rollout status statefulset/materialize --timeout=300s

# As the app's login, so the tables are the app's to write
k exec -i svc/postgres-rw -c postgres -- psql -X -q -v ON_ERROR_STOP=1 -U postgres \
  -d "$(secret postgres-app dbname)" -c "SET ROLE $(secret postgres-app username)" -f - < model/postgres.sql

mz() { k exec -i statefulset/materialize -- psql -X -q -v ON_ERROR_STOP=1 -h localhost "$@"; }
# Real-time recency lets the handlers read their own writes, and a tick shorter than the default shows
# each change sooner
mz -p 6877 -U mz_system materialize \
  -c "ALTER SYSTEM SET allow_real_time_recency = on" \
  -c "ALTER SYSTEM SET default_timestamp_interval = '250 ms'"
# Postgres's login goes in on stdin rather than on the command line
{
  printf "\\set host '%s'\n" "$(secret postgres-superuser host)"
  printf "\\set database '%s'\n" "$(secret postgres-app dbname)"
  printf "\\set user '%s'\n" "$(secret postgres-superuser username)"
  printf "\\set password '%s'\n" "$(secret postgres-superuser password)"
  cat model/materialize.sql
} | mz -p 6875 -U materialize materialize -f -
