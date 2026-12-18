#!/usr/bin/env bash
# Simulated prices, in place of a price feed. Trades are booked from the page. compose.yaml runs it
# inside the stack:
#
#   data.sh setup         allow real-time recency, and run model/tables' migrations in Postgres and
#                         model/views.sql in Materialize, unless each has run already
#   data.sh prices [secs] every secs (default 0.5), a price for each symbol, written to Postgres
set -euo pipefail
cd "$(dirname "$0")"

mz() { PGOPTIONS="-c client_min_messages=warning" psql -X -q -v ON_ERROR_STOP=1 -h "${CONNECTION_MATERIALIZE_HOST:-localhost}" -p "${CONNECTION_MATERIALIZE_PORT:-6875}" -U "${CONNECTION_MATERIALIZE_USERNAME:-materialize}" "${CONNECTION_MATERIALIZE_DATABASE:-materialize}" "$@"; }
# Materialize's system user, on its internal port. Only it can change system settings.
system() { PGOPTIONS="-c client_min_messages=warning" psql -X -q -v ON_ERROR_STOP=1 -h "${CONNECTION_MATERIALIZE_HOST:-localhost}" -p "${DATABASE_SYSTEM_PORT:-6877}" -U mz_system materialize "$@"; }
record() { PGPASSWORD="${CONNECTION_POSTGRES_LOGIN_PASSWORD:-postgres}" PGOPTIONS="-c client_min_messages=warning" psql -X -q -v ON_ERROR_STOP=1 -h "${CONNECTION_POSTGRES_HOST:-localhost}" -p "${CONNECTION_POSTGRES_PORT:-5432}" -U "${CONNECTION_POSTGRES_USERNAME:-postgres}" "${CONNECTION_POSTGRES_DATABASE:-postgres}" "$@"; }

symbols=(AAPL GOOG MSFT)
prices=(201.00 170.00 460.00)

# Materialize reads the tables from Postgres, so it takes Postgres's address too
setup() {
  # The function reads the views with real-time recency, which Materialize allows only with this on
  system -c "ALTER SYSTEM SET allow_real_time_recency = true"
  if [ -n "$(record -tA -c "SELECT 1 FROM pg_tables WHERE tablename = 'trades'")" ]; then
    echo "tables already created"
  else
    # The migrations drizzle-kit applies through Radius, run in order with psql until Compose goes
    for migration in /model/tables/*.sql; do record -f "$migration"; done
    # Materialize's login reads these tables and nothing else
    record -v record_name="${CONNECTION_POSTGRES_DATABASE:-postgres}" -v source_user="${SOURCE_USER:-postgres}" <<'SQL'
GRANT CONNECT ON DATABASE :"record_name" TO :"source_user";
GRANT SELECT ON instruments, trades, limit_rules, market_data TO :"source_user";
SQL
    echo "tables created"
  fi
  if [ -n "$(mz -tA -c "SELECT 1 FROM mz_materialized_views WHERE name = 'positions'")" ]; then
    echo "views already created"
  else
    mz -v record_host="${CONNECTION_POSTGRES_HOST:-localhost}" -v record_port="${CONNECTION_POSTGRES_PORT:-5432}" -v record_name="${CONNECTION_POSTGRES_DATABASE:-postgres}" \
      -v source_user="${SOURCE_USER:-postgres}" -v source_password="${SOURCE_PASSWORD:-postgres}" -f /model/views.sql
    echo "views created"
  fi
}

# Start from the latest prices already in Materialize, if any.
load_state() {
  local i p
  for i in "${!symbols[@]}"; do
    p=$(mz -tA -c "SELECT price FROM latest_market_data WHERE symbol = '${symbols[$i]}'")
    if [ -n "$p" ]; then prices[$i]=$p; fi
  done
}

# A random walk of up to 0.2% a tick.
walk() { awk -v p="$1" -v r="$RANDOM" 'BEGIN { printf "%.2f", p * (1 + (r - 16384) / 16384 * 0.002) }'; }

price_sql() {
  prices[$1]=$(walk "${prices[$1]}")
  echo "INSERT INTO market_data VALUES ('${symbols[$1]}', ${prices[$1]}, (extract(epoch FROM now()) * 1000)::bigint);"
}

# One psql session for the whole loop, fed a statement at a time.
prices() {
  local secs=${1:-0.5} i
  load_state
  while true; do
    for i in "${!symbols[@]}"; do price_sql "$i"; done
    sleep "$secs"
  done | record
}

case "${1:-}" in
  setup) setup ;;
  prices) prices "${2:-}" ;;
  *) echo "usage: $0 setup | prices [secs]" >&2; exit 1 ;;
esac
