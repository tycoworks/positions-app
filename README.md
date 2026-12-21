# positions-app

A live positions and trades UI, for testing real-time infrastructure for trading apps in the [tycoworks](https://blog.tycoworks.com) posts.

- [Postgres](https://www.postgresql.org/) holds the trades.
- [Materialize](https://materialize.com/) computes positions, P&L, and limits.
- [tycostream](https://github.com/tycoworks/tycostream) streams them to the browser as GraphQL subscriptions over server-sent events.
- [Restate](https://restate.dev/) checks limits and books trades from the page as durable workflows.
- [Hive Gateway](https://the-guild.dev/graphql/hive/docs/gateway) puts tycostream and Restate behind one GraphQL endpoint.

https://github.com/user-attachments/assets/093317fb-0e24-4d90-895d-3b1bdb01cfeb

## Running it

It runs on a local [Kind](https://kind.sigs.k8s.io/) cluster, with [Tilt](https://tilt.dev/) rebuilding and redeploying changes. You need Docker, kind, ctlptl, kubectl, helm, tilt, and Node.js. Then name the backend that serves the API, `tycoworks` or `hasura`:

```
ctlptl apply -f environment/cluster.yaml
tilt up -- --backend=tycoworks
```

Open http://localhost:5173. The API is on port 4000, at http://localhost:4000/graphql for `tycoworks` and http://localhost:4000/v1/graphql for `hasura`, whose console is at http://localhost:4000/console, with the admin secret in `backend/api/api.yaml`. Tilt's page is at http://localhost:10350. To remove it all, `ctlptl delete -f environment/cluster.yaml`.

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

- Postgres 19
- Materialize v26.49
- tycostream v0.6.1
- Restate v1.8.1
- Hive Gateway v2.15.8
- Kind v0.33.0, with Kubernetes v1.37.0
- CloudNativePG 1.31.0
- Restate operator 3.4.1
