-- Post 1's positions logic: positions and P&L per instrument, from instruments and booked trades, at the
-- latest price.
-- depends_on: {{ ref('record') }}
SELECT
  i.id AS instrument_id,
  i.symbol,
  booked.quantity AS net_position,
  md.price AS latest_price,
  booked.quantity * md.price AS market_value,
  booked.cost / NULLIF(booked.quantity, 0) AS avg_cost_basis,
  booked.quantity * md.price - booked.cost AS theoretical_pnl
FROM {{ ref('trade_aggregates') }} AS booked
JOIN instruments AS i ON i.id = booked.instrument_id
JOIN {{ ref('latest_market_data') }} AS md ON md.symbol = i.symbol
WHERE booked.status = 'Booked'
