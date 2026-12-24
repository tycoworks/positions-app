# positions-app

A live positions and trades UI, for testing real-time infrastructure for trading apps in the [tycoworks](https://blog.tycoworks.com) posts.

- [Postgres](https://www.postgresql.org/) holds the trades.
- [Materialize](https://materialize.com/) computes positions, P&L, and limits.
- [tycostream](https://github.com/tycoworks/tycostream) streams them to the browser as GraphQL subscriptions over server-sent events.
- [Restate](https://restate.dev/) checks limits and books trades from the page as durable workflows.

https://github.com/user-attachments/assets/093317fb-0e24-4d90-895d-3b1bdb01cfeb

## Running it

It runs on [test-environment](https://github.com/tycoworks/test-environment), which must be running first, with [Tilt](https://tilt.dev/) rebuilding and redeploying changes. You need Docker, kubectl, tilt, and Node.js. Then:

```
tilt up
```

Open http://localhost:5173. Tilt's page is at http://localhost:10350. To remove the app, `tilt down`.

## Testing it

With the stack up:

```
cd test
npm install
npm test
```

They take about 3 minutes, and kill the handlers and Restate along the way.

## Versions

- [`v1`](https://github.com/tycoworks/positions-app/tree/v1), for [Can a Streaming Database Power Trading Apps?](https://www.tycoworks.com/p/can-a-streaming-database-power-a): streams through Kafka and Zilla
- [`v2`](https://github.com/tycoworks/positions-app/tree/v2), for [Can You Build a View Server with Materialize and GraphQL?](https://www.tycoworks.com/p/tycostream-turn-materialize-views): streams through tycostream
- [`v3`](https://github.com/tycoworks/positions-app/tree/v3), for [Can Durable Execution Platforms Power Trading Workflows?](https://www.tycoworks.com/p/durable-execution-trading-workflows): books trades through Restate

## Tested with

- test-environment v0.2.0
- tycostream v0.7.0
