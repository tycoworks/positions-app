-- The latest price per symbol
-- depends_on: {{ ref('record') }}
SELECT DISTINCT ON (symbol) symbol, price, timestamp
FROM market_data
ORDER BY symbol, timestamp DESC
