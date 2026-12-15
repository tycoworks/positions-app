# v4 plan

v4 grows positions-app into a trading app that does what TraderX 009 does, and runs it the way TraderX's 007 and 010 ask. [TraderX](https://github.com/finos/traderX) is FINOS's sample trading app, and its specs stand in for a production app's requirements. TraderX's backend tests check each part. The page is positions-app's own, so it isn't checked against TraderX's UI.

This file is the plan while v4 is built, and each step's pull request updates it.

## What changes

| v3 | v4 |
|---|---|
| Tables in Materialize | Postgres holds the record, and Materialize reads it through logical replication |
| One set of positions | Portfolios, each with its own trades, positions, orders, limits, and people |
| Trades from the ticket | Trades from the ticket, and orders matched on an exchange |
| `data.sh` writes the prices | A simulator sends orders to the exchange, which publishes each symbol's bid, ask, and last price |
| The page calls tycostream and Restate | The page calls Hive Gateway, one GraphQL endpoint for both |
| Limits for each symbol | Limits for each portfolio and symbol, with open orders holding their share |
| One page | Orders, Positions, Portfolios, and Status tabs, with a portfolio selector that includes All Portfolios |
| Docker Compose | Docker Compose, then Kubernetes on Kind, with Prometheus, Grafana, and Loki |

## Parts

| Part | Its job |
|---|---|
| Postgres | Holds the record |
| Materialize | Computes the app's views over the record, and, in a schema of the exchange's own, its book, each order's fills, and its prices |
| tycostream | Serves the views as GraphQL queries and subscriptions |
| Restate | Runs every write. One Restate server runs three deployments, the app's, the exchange's, and the simulator's, each a function on Floci, as in v3 |
| Hive Gateway | Gives the page one GraphQL endpoint for reads and writes |
| Kafka | The only link between the app, the exchange, and the simulator. The app and the simulator send orders to `orders`. The exchange sends each one's fills to its own topic, `fills.app` or `fills.simulator`, as an exchange sends each firm its own fills. Its prices view sends each symbol's bid, ask, and last to `prices` |
| The exchange | A matching engine, deployed on its own. It matches orders by price, then time, with its views in Materialize and a `book` object in Restate |
| The simulator | The rest of the market, deployed on its own. It sends orders to the exchange as the app does |

## Restate's parts

| Part | Kind | Key | Its job |
|---|---|---|---|
| `trades` | XState machine as an object, from v3 | Request id | Takes a ticket trade from requested to booked, pending, rejected, or expired |
| `limits` | Object, from v3 | Portfolio and symbol | Checks one trade or order at a time against what's left of the limit, so two can't both take the last of it |
| `portfolios` | Service | None | Gives a new portfolio its id from a sequence, then passes the call to the portfolio |
| `portfolio` | Object | Portfolio id | Creates and renames the portfolio, and adds people to it |
| `orders` | Service | None | Gives a new order its id, then passes create, cancel, and force-fill to the order |
| `order` | XState machine as an object | Order id | Takes an order from new to filled or cancelled. It sends itself to the exchange, applies each fill once, and books a trade for each |
| Kafka subscriptions | Built into Restate | Topic, partition, and offset | Hand each book the orders sent to its symbol, and each order its fills |
| `book` | Object, in the exchange | Symbol | Takes the symbol's orders one at a time. It writes each to the exchange's tables, reads its fills from the `fill_candidates` view, writes them, and sends each to its sender's fills topic |
| `simulator` | Object, in the simulator | One, for the market | On a random timer, walks each symbol's fair price with TraderX's walk, quotes a bid and an ask around it, and now and then sends an order that trades against the quotes. It takes the other side of a force fill |

## Matching

Matching is a chain. Each order meets the book the order before it left, so its fills depend on every earlier order's fills. A view can't follow a chain, but it can work out one link, so Materialize and Restate split the work.

- **Materialize works out the fills.** The exchange keeps its orders and fills in tables of its own. Its `book` view holds each resting order with what's left of it, ranked by price, then time. Its `fill_candidates` view takes an order that has just arrived and walks the other side of the book in that ranking, giving each resting order it crosses its fill, until the new order is used up. Its prices view gives each symbol's best bid and ask from the book, and its last price from the fills.
- **Restate walks the chain.** The `book` object takes one order at a time. It writes the order to the exchange's tables, reads that order's fills from `fill_candidates`, and writes them, so the next order meets the book they leave. Materialize reads its own tables' writes at once, so the view is never behind the object. v3's `limits` object reads its view the same way.

This caps each symbol at one order at a time, which suits a simulated market and nothing like a real exchange's volumes.

## Limits

A limit belongs to a portfolio and a symbol. An order holds its share of the limit from the moment it's placed, since any open order may fill. Its unfilled quantity counts as a pending buy or sell, as a requested trade does in v3, at its limit price, or at the last price for a market order. The `limits` object checks each new order against what's left. A fill moves its quantity from pending into the position, so it needs no second check, and a cancel frees what's left. A trade from the ticket is checked when it's booked, as in v3.

## The page

The page keeps v3's look and its plain AG Grid grids, and gains four tabs.

- **Orders.** The order ticket, and the open orders with Cancel.
- **Positions.** The totals, the trade ticket, the positions with their limits, and the selected position's trades and requests underneath, as in v3.
- **Portfolios.** The portfolios, with create and rename, and the people on the selected one, with search and add.
- **Status.** Each part, up or down, from Prometheus's probes.

A portfolio selector on Orders and Positions picks one portfolio or All Portfolios. All Portfolios hides the tickets, adds a Portfolio column, adds Force fill to the orders, and adds the positions up by symbol. A badge in the header shows whether the page's connection is live.

The page shows the rows it's sent. Business logic lives in Materialize views or in Restate, so the side and notional that v3's page works out for a request move into a view. Each grid applies each message from its subscription as one AG Grid transaction.

## Requirements

The functional requirements in TraderX's specs for 001, 008, and 009, then the operational ones in 007 and 010. Where a requirement names a technology v4 doesn't use, its row says Replaced. The Test column names the TraderX tests that check the row, or the requirement check where none does, and each step confirms its own rows.

### 001

| Requirement | What it asks | v4 | Test |
|---|---|---|---|
| FR-003 | Load the accounts | The `portfolios` view | Account tests |
| FR-004 | Load an account's trades and positions | The `trades` and `positions` views, filtered by portfolio | Trade tests |
| FR-005, FR-014 | Live trade and position updates for an account | Subscriptions on the same views | Trade tests |
| FR-015 | Update a position's row in place | `positions` is keyed by portfolio and symbol, so a change arrives as an update to its row | Trade tests |
| FR-016 | All Accounts, with positions merged by security | `positions` adds every portfolio's positions up by symbol, under portfolio 0 | Requirement check |
| FR-017 | No trade ticket in All Accounts | The page | None, as the page isn't checked |
| FR-006, FR-018 | The ticker list, lookup, and typeahead | The `instruments` view, searched with `_ilike` | Requirement check |
| FR-007 | Check the ticker and account before booking | The `trades` object, before it asks `limits` | Trade tests |
| FR-008 | Save the trade and its state, and update the position | The `trades` object saves the trade, and `positions` is a view over the trades | Trade tests |
| FR-009 | Create and rename accounts, and add people to them | The `portfolio` object, reached through `portfolios` | Account tests |
| FR-010, FR-019 | Search people, check a person, and show full names | The `people` view, searched with `_ilike`. The `portfolio` object checks a person before adding them | People tests |

### 008

| Requirement | What it asks | v4 | Test |
|---|---|---|---|
| FR-1001 to FR-1003 | Stamp each trade with the current price, and save it | The `trades` object reads the last price from `prices` in a step. A trade from a fill takes the fill's price | Trade tests |
| FR-1004 | An average cost on each position | `positions`, with TraderX's rule, the cost of the trades since the position was last flat over the quantity | Requirement check |
| FR-1005 | Prices on `pricing.<TICKER>` subjects | Replaced. The exchange sends each symbol's bid, ask, and last to Kafka, keyed by symbol, and Materialize reads them into `prices` | Pricing tests |
| FR-1006, FR-1006a, FR-1007, FR-1016, FR-1017 | How prices are made | The simulator's fair price, with TraderX's walk, bands, start modes, and cadence ported as they are. The prices come from the trades its orders make on the exchange | Pricing tests |
| FR-1008 to FR-1012 | Price, value, P&L, totals, markers, and highlights | Each trade keeps its price. `positions` gives each position its open and last prices, value, and P&L, and a view totals each portfolio. The page draws the markers and highlights | Requirement check |
| FR-1013 | The ticket's live price | A subscription on `prices`, filtered by symbol, with the bid, ask, and last | Pricing tests |
| FR-1014, FR-1015 | One list of tickers, with FB shown as META | `instruments`, and the simulator quotes each one | Requirement check |
| FR-1018 to FR-1020 | A price snapshot, then the stream, ordered by `asOf` | A subscription on `prices` sends each price first, then each change. The view keeps `asOf` | Pricing tests |
| FR-1021 to FR-1032 | The pub/sub inspector for NATS | Replaced by Hive's GraphQL explorer | None |

### 009

| Requirement | What it asks | v4 | Test |
|---|---|---|---|
| FR-01301 | The order statuses | The `order` object, with TraderX's statuses | Order tests |
| FR-01302 | An order matcher in Spring Boot | Replaced. The exchange's `book` object matches orders by price, then time, and sends each fill over Kafka | Exchange tests |
| FR-01303 | Limit and market orders. A market order fills at once, or waits as `NEW` with no price | The `order` object. A market order trades against the book, and any part the book can't fill is cancelled, rather than waiting as `NEW` | Exchange tests and conformance pack |
| FR-01303A, FR-01303B, FR-01317 | The launcher buttons, the Admin tab, and the System menu | The page. Every portfolio's orders show on the Orders tab under All Portfolios, with Force fill | None, as the page isn't checked |
| FR-01304 | An account's open orders, with cancel | The `open_orders` view filtered by portfolio, and `cancelOrder` | Order tests |
| FR-01305 | Every account's orders, with cancel and force-fill | The `open_orders` view, `cancelOrder`, and `forceFillOrder` | Order tests |
| FR-01306, FR-01311, FR-01312 | Order calls, with each change pushed in the shape of a read | Replaced. Mutations through Hive, and changes on the `open_orders` subscription as the rows a query returns | Order tests |
| FR-01308 | Orders survive a restart | Each order is a row in Postgres, Restate keeps its machine, and Kafka keeps its topics in a volume | Durability tests |
| FR-01309 | Fill in-the-money orders on each tick, in full under 1,000 and otherwise half | Replaced. Fills come only from matching against the orders the simulator sends | Exchange tests |
| FR-01310 | Every fill books a trade through trade-service | Replaced. The order books a trade for each fill, once | Order and durability tests |
| FR-01313, FR-01314 | Live views load by REST, then update by push, with no polling | Replaced. Each subscription sends its rows, then each change | Order tests |
| FR-01315 | The inspector lists the order subjects | Replaced by Hive's GraphQL explorer | None |
| FR-01307 | 008's flows keep working | The 008 rows above | As above |

### 007

| Requirement | What it asks | v4 | Test |
|---|---|---|---|
| FR-01101, FR-01102 | Nothing changes for the app | Nothing does | Every test |
| NFR-01101 | Grafana, Prometheus, Loki, Tempo, Promtail, an OpenTelemetry Collector, and Blackbox Exporter | The same, with Grafana Alloy in place of Promtail, which reached end of life in March 2026 | Monitoring check |
| NFR-01102 | Dashboards and data sources provisioned from files | The same | Monitoring check |
| NFR-01103 | Prometheus probes the app's endpoints | Blackbox Exporter probes each part, and the Status tab shows the results | Monitoring check |
| NFR-01104, NFR-01107 | Logs in Loki, and a check that the log dashboards have content | The same | Monitoring check |
| NFR-01105 | Monitoring is healthy before the app counts as started | Each monitoring part has a health check | Monitoring check |
| NFR-01106 | Every part with metrics is scraped and on a dashboard | Restate, Materialize, Hive, and Kafka, with Restate's requests, errors, and latency for each service, and how far the views trail Postgres | Monitoring check |
| NFR-01111, NFR-01112 | Read-only Grafana with no login, and no `admin/admin` | The same | Monitoring check |
| FR-740 to FR-742 | How long metrics, logs, and traces are kept | The same settings | Monitoring check |

### 010

| Requirement | What it asks | v4 | Test |
|---|---|---|---|
| FR-401, FR-404 | The app works as in 009, with the same live prices and updates | The same views and subscriptions | Every test, on Kind |
| FR-402 | One address for the page and the API | A Gateway API route serves the page and `/graphql` on one address | Every test, on Kind |
| FR-403 | TraderX's API paths stay the same | Replaced. One GraphQL path, `/graphql` | None |
| NFR-401 | Kubernetes on a local Kind cluster | Kind | Every test, on Kind |
| NFR-402, NFR-407 | NGINX in the cluster, with forwarded headers | Replaced by a Gateway API route, since the community ingress-nginx controller is retired | Every test, on Kind |
| NFR-406 | Monitoring on Kubernetes | The 007 parts run on Kind | Monitoring check, on Kind |
| NFR-410 | Tests wait until every part answers through the route | The same | Every test, on Kind |
| NFR-411 | The route refuses frontend dev-only paths | The file server serves only the built page | Requirement check |

### Kept and not carried

Three decimals for prices and costs (NFR-1004), no polling (NFR-01314 and NFR-01315), and the conformance pack (NFR-01323) are kept.

The rest are about TraderX's own build, so they aren't carried. They cover the start order, ports, and smoke scripts (FR-001, FR-002, FR-012, and FR-013), the REST contracts, which the GraphQL schema replaces (FR-011), and the title and About page (FR-020 to FR-024), since the page is positions-app's own. In the non-functional requirements they cover Java and Spring Boot, TraderX's generator and its generated manifests, image publishing and deploy bundles, Promtail's settings, and upgrading older order tables.

## Steps

Each step is a pull request, tested before the next starts.

### What the app does

1. **Postgres, Hive, and the Live badge.** v3's tables move to Postgres, and Hive fronts tycostream and Restate. Nothing new for the user. Done when v3's tests pass through Hive.
2. **Portfolios.** Portfolios, the people on them, and people search, with the `portfolios` service and the `portfolio` object. The Portfolios tab, and the portfolio selector with All Portfolios. Done when TraderX's account and people tests pass.
3. **Trades and positions for each portfolio.** Each trade carries its portfolio. The views value each position, total each portfolio, and add All Portfolios up by symbol. Limits move to each portfolio and symbol. Done when TraderX's trade tests pass.
4. **The exchange and the simulator.** The exchange's views and its `book` object match each symbol's orders, and the simulator's quotes and orders make the trades that set the last price. The exchange's prices go to Kafka, the app reads them into `prices`, and `data.sh` goes. Done when the exchange's tests and TraderX's pricing tests pass.
5. **Orders.** The Orders tab and the order ticket, the `orders` service, and the `order` object, which sends each order to the exchange and books a trade for each fill. Cancel, and the `open_orders` view with each order's last price. Open orders hold their share of the limit. Done when TraderX's order tests pass.
6. **Force fill.** Force fill asks the simulator to take the other side of what's left of an order, and works under All Portfolios. Done when the 009 conformance pack passes.
7. **The full run.** Every test below, from a fresh stack, including the durability cases and Restate replaying every step.

### How it runs

8. **Monitoring.** 007's parts on Compose, with dashboards for each part and the Status tab reading the probes. Done when the monitoring check passes.
9. **Kubernetes on Kind.** Each part runs on Kind, from its vendor's Helm chart where one exists, behind a Gateway API route. Done when every test passes on Kind, and the durability cases hold with pods killed.
10. **Tilt.** Later, for the edit, build, and deploy loop on Kind.

## How we'll know

- TraderX's backend tests pass, as ported from its REST and NATS calls to GraphQL. They're shell scripts in `test/traderx/`, with each call changed to v4's GraphQL and each assertion kept as TraderX wrote it. Where v4 names something differently, such as a portfolio for TraderX's account, or v3's `Booked` for TraderX's `Settled`, the test uses v4's name, and this file lists the change.
- The 009 conformance pack passes, through an adapter that passes each of its REST calls to GraphQL.
- The exchange's own tests pass. They check matching by price, then time, partial fills, cancels, and the bid, ask, and last it publishes.
- v3's tests pass.
- A requirement check covers each row that no TraderX test does, named by its FR id.
- The durability tests pass. They're v3's cases, plus a fill whose handler is killed mid-way books once, and an order placed before Restate is replaced still cancels.
- Every test passes with Restate replaying each handler from the start at every step.
- In part 2, every test passes on Kind.

## Open

- **Large orders.** v3 sends a trade over a set size to a second person for approval. The lean is that an order over that size waits for approval before it goes to the exchange, so trades and orders pass the same gate.
- **Where the handlers run on Kind.** Floci stands in for AWS Lambda on Compose, and doesn't fit a cluster. The lean is a plain service, built from the same code.
- **tycostream's metrics,** once it reports them ([tycostream #37](https://github.com/tycoworks/tycostream/issues/37)).

## Decided

- v4 calls TraderX's account a portfolio, since an account reads as a client's, and "book" already names each symbol's order book in the exchange. A portfolio owns trades and positions and has people who may trade it, as TraderX's account does. It's the only level, since TraderX has no other.
- The exchange works as a real one. It publishes each symbol's bid, ask, and last, and fills come only from matching against the orders the simulator sends. TraderX's matcher, which fills an order against a price, isn't carried. Positions are valued at the last price.
- There's no NGINX config of our own. Hive is the one endpoint for the API, and on Kind a Gateway API route puts the page and `/graphql` on one address.
- Radius, image publishing, FDC3, and CDM are out.
- Logins, permissions, scaling, and failover are out, since TraderX's spec doesn't ask for them.
