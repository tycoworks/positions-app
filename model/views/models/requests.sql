-- The trades that aren't booked: those being checked, those waiting for approval, and those turned
-- down. The page shows them as requests, apart from those being checked. A trade leaves this view
-- once it is booked, and counts in its position.
-- depends_on: {{ ref('record') }}
SELECT id, instrument_id, quantity, price, executed_at, status
FROM trades
WHERE status <> 'Booked'
