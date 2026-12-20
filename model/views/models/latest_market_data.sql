-- The latest price per symbol
SELECT DISTINCT ON (symbol) symbol, price, timestamp
FROM {{ source('record', 'market_data') }}
ORDER BY symbol, timestamp DESC
