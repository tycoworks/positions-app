-- Materialize's side of positions-app: a source reading the record from Postgres, the views over it,
-- and an index on each view that's read directly, which keeps its rows up to date in memory. Loading
-- it starts again from nothing. Postgres's address and login arrive as host, database, user, and
-- password.

DROP CONNECTION IF EXISTS postgres CASCADE;
DROP SECRET IF EXISTS postgres_password;

CREATE SECRET postgres_password AS :'password';
CREATE CONNECTION postgres TO POSTGRES (
  HOST :'host',
  DATABASE :'database',
  USER :'user',
  PASSWORD SECRET postgres_password
);

-- The publication's one replication slot, and a table for each of the record's tables
CREATE SOURCE record FROM POSTGRES CONNECTION postgres (PUBLICATION 'record');
CREATE TABLE instruments FROM SOURCE record (REFERENCE public.instruments);
CREATE TABLE trades FROM SOURCE record (REFERENCE public.trades);
CREATE TABLE trade_status FROM SOURCE record (REFERENCE public.trade_status);
CREATE TABLE limit_rules FROM SOURCE record (REFERENCE public.limit_rules);
CREATE TABLE market_data FROM SOURCE record (REFERENCE public.market_data);

-- The latest price per symbol
CREATE VIEW latest_market_data AS
SELECT DISTINCT ON (symbol) symbol, price, timestamp
FROM market_data
ORDER BY symbol, timestamp DESC;

-- Each instrument's trades of each status, added up
CREATE VIEW trade_aggregates AS
SELECT
  instrument_id,
  status,
  SUM(quantity) AS quantity,
  SUM(quantity * price) AS cost,
  SUM(quantity * price) FILTER (WHERE quantity > 0) AS buys,
  SUM(quantity * price) FILTER (WHERE quantity < 0) AS sells
FROM trades
GROUP BY instrument_id, status;

-- Positions and P&L per instrument, at the latest price
CREATE VIEW positions AS
SELECT
  i.id AS instrument_id,
  i.symbol,
  booked.quantity AS net_position,
  md.price AS latest_price,
  booked.quantity * md.price AS market_value,
  booked.cost / NULLIF(booked.quantity, 0) AS avg_cost_basis,
  booked.quantity * md.price - booked.cost AS theoretical_pnl
FROM trade_aggregates AS booked
JOIN instruments AS i ON i.id = booked.instrument_id
JOIN latest_market_data AS md ON md.symbol = i.symbol
WHERE booked.status = 'Booked';
CREATE DEFAULT INDEX ON positions;

-- Each instrument's limits, and what is left to buy and to sell. Booked trades count at the latest
-- price. A pending trade counts on its own side, at the price it was requested at. A trade still being
-- checked counts in its check.
CREATE VIEW limits AS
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
JOIN latest_market_data AS md ON md.symbol = i.symbol
LEFT JOIN positions AS p ON p.instrument_id = i.id
LEFT JOIN trade_aggregates AS pending ON pending.instrument_id = i.id AND pending.status = 'Pending';
CREATE DEFAULT INDEX ON limits;

-- Each requested trade's check: whether its side of the limit holds with every requested trade counted
-- on top of the limits, and whether it needs approval.
CREATE VIEW limit_checks AS
SELECT
  t.id,
  CASE WHEN t.quantity > 0
    THEN l.available_to_buy - requested.buys >= 0
    ELSE l.available_to_sell + requested.sells >= 0
  END AS fits,
  abs(t.quantity * t.price) > l.approval_over AS needs_approval,
  l.approval_wait_seconds
FROM trades AS t
JOIN limits AS l ON l.instrument_id = t.instrument_id
JOIN trade_aggregates AS requested ON requested.instrument_id = t.instrument_id AND requested.status = 'Requested'
WHERE t.status = 'Requested';
CREATE DEFAULT INDEX ON limit_checks;

-- The trades that aren't booked: those being checked, those waiting for approval, and those turned
-- down.
CREATE VIEW requests AS
SELECT id, instrument_id, quantity, price, executed_at, status
FROM trades
WHERE status <> 'Booked';
CREATE DEFAULT INDEX ON requests;
