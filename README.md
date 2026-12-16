# positions-app

A live positions and trades UI, for testing real-time infrastructure for trading apps in the [tycoworks](https://blog.tycoworks.com) posts.

- [Postgres](https://www.postgresql.org/) holds the trades.
- [Materialize](https://materialize.com/) computes positions, P&L, and limits.
- [tycostream](https://github.com/tycoworks/tycostream) streams them to the browser as GraphQL subscriptions over server-sent events.
- [Restate](https://restate.dev/) checks limits and books trades from the page as durable workflows.
- [Hive Gateway](https://the-guild.dev/graphql/hive/docs/gateway) puts tycostream and Restate behind one GraphQL endpoint.

https://github.com/user-attachments/assets/093317fb-0e24-4d90-895d-3b1bdb01cfeb

## Running it

```
docker compose up -d
cd frontend
npm install
npm run dev
```

Open http://localhost:5173. The gateway's GraphQL explorer is at http://localhost:4000/graphql, and Restate's UI is at http://localhost:9070.

## Tests

To run the tests, on a freshly started stack:

```
cd test
npm install
npm test
```

## Versions

- [`v1`](https://github.com/tycoworks/positions-app/tree/v1), for [Can a Streaming Database Power Trading Apps?](https://www.tycoworks.com/p/can-a-streaming-database-power-a): streams through Kafka and Zilla
- [`v2`](https://github.com/tycoworks/positions-app/tree/v2), for [Can You Build a View Server with Materialize and GraphQL?](https://www.tycoworks.com/p/tycostream-turn-materialize-views): streams through tycostream
- [`v3`](https://github.com/tycoworks/positions-app/tree/v3), for [Can Durable Execution Platforms Power Trading Workflows?](https://www.tycoworks.com/p/durable-execution-trading-workflows): books trades through Restate

## Tested with

- Postgres 17
- Materialize v26.49
- tycostream v0.6.1
- Restate v1.8.1
- Hive Gateway v2.15.8
- Floci v2.4.0
