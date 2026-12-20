-- Each instrument's trades of each status, added up
SELECT
  instrument_id,
  status,
  SUM(quantity) AS quantity,
  SUM(quantity * price) AS cost,
  SUM(quantity * price) FILTER (WHERE quantity > 0) AS buys,
  SUM(quantity * price) FILTER (WHERE quantity < 0) AS sells
FROM {{ source('record', 'trades') }}
GROUP BY instrument_id, status
