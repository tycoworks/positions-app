-- The latest price per symbol, from market_data, the price feed: symbol, price and timestamp (epoch
-- milliseconds).
-- depends_on: {{ ref('record') }}
SELECT DISTINCT ON (symbol) symbol, price, timestamp
FROM market_data
ORDER BY symbol, timestamp DESC
