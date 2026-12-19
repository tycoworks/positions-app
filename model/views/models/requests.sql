-- The trades that aren't booked: those being checked, those waiting for approval, and those turned
-- down.
-- depends_on: {{ ref('record') }}
SELECT id, instrument_id, quantity, price, executed_at, status
FROM trades
WHERE status <> 'Booked'
