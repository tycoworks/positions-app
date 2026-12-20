-- The trades that aren't booked: those being checked, those waiting for approval, and those turned
-- down.
SELECT id, instrument_id, quantity, price, executed_at, status
FROM {{ source('record', 'trades') }}
WHERE status <> 'Booked'
