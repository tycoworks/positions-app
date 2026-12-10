# positions-app

A live positions and trades UI, for testing real-time infrastructure for trading apps in the [tycoworks](https://www.tycoworks.com) posts.

[Materialize](https://materialize.com/) computes positions and P&L, and [tycostream](https://github.com/tycoworks/tycostream) streams them to the browser as GraphQL subscriptions over server-sent events.

https://github.com/user-attachments/assets/093317fb-0e24-4d90-895d-3b1bdb01cfeb

## Running it

```
docker compose up -d
cd ui
npm install
npm run dev
```

Open http://localhost:5173 and click a position to see its trades. tycostream's GraphQL explorer is at http://localhost:4000/graphql.

## Versions

- [`v1`](https://github.com/tycoworks/positions-app/tree/v1), for [Can a Streaming Database Power Trading Apps?](https://www.tycoworks.com/p/can-a-streaming-database-power-a): streams through Kafka and Zilla
- [`v2`](https://github.com/tycoworks/positions-app/tree/v2), for [Can You Build a View Server with Materialize and GraphQL?](https://www.tycoworks.com/p/tycostream-turn-materialize-views): streams through tycostream

## Tested with

- Materialize v26.49
- tycostream v0.6.1
