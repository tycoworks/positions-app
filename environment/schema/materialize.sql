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

\ir views.sql

-- An index on each view that's read directly
CREATE DEFAULT INDEX ON positions;
CREATE DEFAULT INDEX ON limits;
CREATE DEFAULT INDEX ON limit_checks;
CREATE DEFAULT INDEX ON requests;
