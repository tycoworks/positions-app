-- Each instrument's trades of each status, added up: the net quantity, the cost at the price each was
-- requested at, and that cost split into buys and sells. Positions read the booked ones, the limits the
-- pending ones, and the checks the requested ones.
-- depends_on: {{ ref('record') }}
SELECT
  instrument_id,
  status,
  SUM(quantity) AS quantity,
  SUM(quantity * price) AS cost,
  SUM(quantity * price) FILTER (WHERE quantity > 0) AS buys,
  SUM(quantity * price) FILTER (WHERE quantity < 0) AS sells
FROM trades
GROUP BY instrument_id, status
