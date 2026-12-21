-- The record: positions-app's tables in Postgres, with some fake data, and the views over them.
-- Loading it starts again from nothing.

DROP PUBLICATION IF EXISTS record;
DROP TABLE IF EXISTS instruments, trades, trade_status, limit_rules, market_data CASCADE;

CREATE TABLE instruments (
  id integer PRIMARY KEY,
  symbol text NOT NULL,
  name text
);

-- The statuses a trade can be in
CREATE TABLE trade_status (
  value text PRIMARY KEY
);

INSERT INTO trade_status VALUES ('Submitted'), ('Requested'), ('Pending'), ('Booked'), ('Rejected'), ('Expired');

CREATE TABLE trades (
  id text PRIMARY KEY,
  instrument_id integer,
  quantity integer NOT NULL,  -- positive for a buy, negative for a sell
  price numeric NOT NULL,
  executed_at timestamp NOT NULL DEFAULT now()::timestamp,  -- when it was requested, until it's booked
  status text NOT NULL REFERENCES trade_status
);

-- For the views, which add up and look up trades by instrument and status
CREATE INDEX ON trades (instrument_id, status);

-- The rules that limit trading in each instrument.
CREATE TABLE limit_rules (
  instrument_id integer PRIMARY KEY,
  position_limit numeric NOT NULL,         -- the most its market value may be, long or short
  approval_over numeric NOT NULL,          -- a trade worth more than this needs a second person's approval
  approval_wait_seconds integer NOT NULL   -- how long such a trade waits for an answer before it expires
);

-- The price feed.
CREATE TABLE market_data (
  symbol text NOT NULL,
  price numeric NOT NULL,
  timestamp bigint NOT NULL  -- epoch milliseconds
);

-- For finding each symbol's latest price
CREATE INDEX ON market_data (symbol, timestamp);

INSERT INTO instruments VALUES
  (1, 'AAPL', 'Apple Inc.'),
  (2, 'GOOG', 'Alphabet Inc.'),
  (3, 'MSFT', 'Microsoft Corporation');

INSERT INTO limit_rules VALUES
  (1, 500000, 100000, 60),
  (2, 500000, 100000, 60),
  (3, 500000, 100000, 60);

INSERT INTO trades VALUES
  ('1', 1, 500, 198.40, '2025-06-02 14:31:07', 'Booked'),
  ('2', 1, 300, 200.10, '2025-06-02 15:02:44', 'Booked'),
  ('3', 1, -200, 203.20, '2025-06-02 16:18:30', 'Booked'),
  ('4', 2, 200, 172.30, '2025-06-02 14:45:12', 'Booked'),
  ('5', 2, 150, 174.75, '2025-06-02 17:09:58', 'Booked'),
  ('6', 3, -800, 462.20, '2025-06-02 14:52:21', 'Booked'),
  ('7', 3, 300, 458.40, '2025-06-02 18:37:05', 'Booked');

-- Materialize reads these tables' changes from this publication. It needs each change's whole row.
ALTER TABLE instruments REPLICA IDENTITY FULL;
ALTER TABLE trades REPLICA IDENTITY FULL;
ALTER TABLE trade_status REPLICA IDENTITY FULL;
ALTER TABLE limit_rules REPLICA IDENTITY FULL;
ALTER TABLE market_data REPLICA IDENTITY FULL;
CREATE PUBLICATION record FOR TABLE instruments, trades, trade_status, limit_rules, market_data;

\ir views.sql
