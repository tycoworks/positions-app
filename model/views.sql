-- Compose's copy of model/views, which dbt makes through Radius. Compose runs it with psql until it
-- goes.
--
-- Materialize reads the tables from Postgres (model/tables) through logical replication, as a table
-- of the same name for each. data.sh passes Postgres's address, and the login the source reads with.
CREATE SECRET source_password AS :'source_password';
CREATE CONNECTION postgres TO POSTGRES (
  HOST :'record_host',
  PORT :record_port,
  USER :'source_user',
  PASSWORD SECRET source_password,
  DATABASE :'record_name',
  SSL MODE 'disable'
);
CREATE SOURCE record FROM POSTGRES CONNECTION postgres (PUBLICATION 'record') FOR ALL TABLES;

-- Post 1's positions logic: the latest price per symbol, then positions and P&L per instrument.
-- Reads instruments and trades, and market_data, the price feed: symbol, price and timestamp (epoch
-- milliseconds).

CREATE MATERIALIZED VIEW latest_market_data AS
  SELECT DISTINCT ON (symbol) symbol, price, timestamp
  FROM market_data
  ORDER BY symbol, timestamp DESC;

-- Each instrument's trades of each status, added up: the net quantity, the cost at the price each was
-- requested at, and that cost split into buys and sells. Positions read the booked ones, the limits the
-- pending ones, and the checks the requested ones.
CREATE MATERIALIZED VIEW trade_aggregates AS
  SELECT
    instrument_id,
    status,
    SUM(quantity) AS quantity,
    SUM(quantity * price) AS cost,
    SUM(quantity * price) FILTER (WHERE quantity > 0) AS buys,
    SUM(quantity * price) FILTER (WHERE quantity < 0) AS sells
  FROM trades
  GROUP BY instrument_id, status;

CREATE MATERIALIZED VIEW positions AS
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

-- Each instrument's limits: the rules set for it, how much of its position limit is used, and what is
-- left to buy and to sell. Booked trades count at the latest price, through the position's market
-- value. A pending trade counts on its own side, at the price it was requested at. A trade still being
-- checked counts in its check.
CREATE MATERIALIZED VIEW limits AS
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

-- Each requested trade's check: whether its side of the limit holds with every requested trade counted
-- on top of the limits, and whether it needs approval.
CREATE MATERIALIZED VIEW limit_checks AS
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

-- The trades that aren't booked: those being checked, those waiting for approval, and those turned
-- down. The page shows them as requests, apart from those being checked. A trade leaves this view
-- once it is booked, and counts in its position.
CREATE MATERIALIZED VIEW requests AS
  SELECT id, instrument_id, quantity, price, executed_at, status
  FROM trades
  WHERE status <> 'Booked';
