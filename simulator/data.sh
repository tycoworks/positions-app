#!/usr/bin/env bash
# Simulated prices, in place of a price feed. Trades are booked from the page. app.bicep's simulator
# runs it, with the names Radius gives what connects to Postgres and Materialize:
#
#   data.sh prices [secs] every secs (default 0.5), a price for each symbol, written to Postgres
set -euo pipefail

mz() { PGOPTIONS="-c client_min_messages=warning" psql -X -q -v ON_ERROR_STOP=1 -h "${CONNECTION_MATERIALIZE_HOST:?}" -p "${CONNECTION_MATERIALIZE_PORT:?}" -U "${CONNECTION_MATERIALIZE_USERNAME:?}" "${CONNECTION_MATERIALIZE_DATABASE:?}" "$@"; }
record() { PGPASSWORD="${CONNECTION_POSTGRES_LOGIN_PASSWORD:?}" PGOPTIONS="-c client_min_messages=warning" psql -X -q -v ON_ERROR_STOP=1 -h "${CONNECTION_POSTGRES_HOST:?}" -p "${CONNECTION_POSTGRES_PORT:?}" -U "${CONNECTION_POSTGRES_USERNAME:?}" "${CONNECTION_POSTGRES_DATABASE:?}" "$@"; }

symbols=(AAPL GOOG MSFT)
prices=(201.00 170.00 460.00)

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
  prices) prices "${2:-}" ;;
  *) echo "usage: $0 prices [secs]" >&2; exit 1 ;;
esac
