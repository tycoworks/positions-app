-- Materialize reads the tables from Postgres (model/tables) through logical replication, as a table
-- of the same name for each. The connection named postgres is the one Materialize's recipe makes
-- for the Postgres it connects to.
{{ config(materialized='source') }}
FROM POSTGRES CONNECTION postgres (PUBLICATION 'record') FOR ALL TABLES
