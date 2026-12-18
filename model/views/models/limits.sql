-- Each instrument's limits: the rules set for it, how much of its position limit is used, and what is
-- left to buy and to sell. Booked trades count at the latest price, through the position's market
-- value. A requested or pending trade counts on its own side, at the price it was requested at.
-- depends_on: {{ ref('record') }}
SELECT
  i.id AS instrument_id,
  i.symbol,
  md.price AS latest_price,
  l.position_limit,
  l.approval_over,
  l.approval_wait_seconds,
  COALESCE(p.market_value, 0) AS market_value,
  COALESCE(pending.buys, 0) AS pending_buys,
  COALESCE(pending.sells, 0) AS pending_sells,
  l.position_limit - COALESCE(p.market_value, 0) - COALESCE(pending.buys, 0) AS available_to_buy,
  l.position_limit + COALESCE(p.market_value, 0) + COALESCE(pending.sells, 0) AS available_to_sell,
  -- The share of the limit used on the fuller side, long or short
  GREATEST(
    COALESCE(p.market_value, 0) + COALESCE(pending.buys, 0),
    -(COALESCE(p.market_value, 0) + COALESCE(pending.sells, 0))
  ) / l.position_limit AS utilisation
FROM instruments AS i
JOIN limit_rules AS l ON l.instrument_id = i.id
JOIN {{ ref('latest_market_data') }} AS md ON md.symbol = i.symbol
LEFT JOIN {{ ref('positions') }} AS p ON p.instrument_id = i.id
LEFT JOIN (
  SELECT
    instrument_id,
    SUM(quantity * price) FILTER (WHERE quantity > 0) AS buys,
    SUM(quantity * price) FILTER (WHERE quantity < 0) AS sells
  FROM trades
  WHERE status IN ('Requested', 'Pending')
  GROUP BY instrument_id
) AS pending ON pending.instrument_id = i.id
