-- Materialize reads the tables from Postgres through logical replication, as a table of the same name
-- for each.
{{ config(materialized='source') }}
FROM POSTGRES CONNECTION postgres (PUBLICATION 'record') FOR ALL TABLES
