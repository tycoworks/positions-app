-- Post 1's positions logic: positions and P&L per instrument, from instruments and trades, at the
-- latest price.
-- depends_on: {{ ref('record') }}
SELECT
  i.id AS instrument_id,
  i.symbol,
  SUM(t.quantity) AS net_position,
  md.price AS latest_price,
  SUM(t.quantity) * md.price AS market_value,
  SUM(t.price * t.quantity) / NULLIF(SUM(t.quantity), 0) AS avg_cost_basis,
  SUM(t.quantity) * md.price - SUM(t.price * t.quantity) AS theoretical_pnl
FROM trades AS t
JOIN instruments AS i ON i.id = t.instrument_id
JOIN {{ ref('latest_market_data') }} AS md ON md.symbol = i.symbol
WHERE t.status = 'Booked'
GROUP BY i.id, i.symbol, md.price
