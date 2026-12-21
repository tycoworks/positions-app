// Checks that a trade is booked once, whatever dies on the way. They run against the stack tilt up
// started on Kind, through whichever backend it named, trade GOOG and MSFT, and leave each position
// where they found it:
//
//   cd test && npm install && npm test
//
// A pending trade expires after its symbol's approval wait, a minute in limit_rules. While they run,
// the tests shorten it to TEST_APPROVAL_WAIT, and put it back when they finish.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';

const RESTATE = 'http://localhost:8080';
const RESTATE_ADMIN = 'http://localhost:9070';
const CLUSTER = 'positions-app'; // the Kind cluster, and the namespace the app runs in
const HANDLERS_PODS = 'app=handlers';
const RESTATE_PODS = 'app.kubernetes.io/name=restate';
const NO_INSTRUMENT = 999_999; // an id no instrument has

// The backend tilt up named, and its API, with the mutations the page sends it
const BACKEND = kubectl('--namespace', CLUSTER, 'get', 'configmap', 'backend', '-o', 'jsonpath={.data.NAME}');
const API = {
  // The gateway, with the trades table's mutations
  tycoworks: {
    url: 'http://localhost:4000/graphql',
    request: `
      mutation InsertTrade($object: trades_insert_input!) {
        insert_trades_one(input: { object: $object })
      }
    `,
    requestVariables: (trade) => ({ object: trade }),
    answer: `
      mutation UpdateTrade($id: String!, $status: trade_status!) {
        update_trades_by_pk(input: { pk_columns: { id: $id }, _set: { status: $status } })
      }
    `,
  },
  // Hasura, with its own insert into the trades table, and an action for the answer
  hasura: {
    url: 'http://localhost:4000/v1/graphql',
    request: `
      mutation InsertTrade($object: trades_insert_input!) {
        insert_trades_one(object: $object, on_conflict: { constraint: trades_pkey, update_columns: [] }) {
          id
        }
      }
    `,
    requestVariables: (trade) => ({ object: trade }),
    answer: `
      mutation AnswerRequest($id: String!, $status: trade_answer!) {
        answer_request(id: $id, status: $status)
      }
    `,
  },
}[BACKEND];
// The limits each instrument has in environment/schema/postgres.sql
const POSITION_LIMIT = 500_000;
const APPROVAL_OVER = 100_000;

// A request's row, as a check writes it
const INSERT_REQUEST = "INSERT INTO trades (id, instrument_id, quantity, price, executed_at, status) VALUES ($1, $2, $3, $4, now()::timestamp, 'Requested')";
const CHECK_SECONDS = 4; // what one check may take, as each of its two reads waits about a second for Materialize
const HOLD_SECONDS = 2 * CHECK_SECONDS; // long enough for a check that isn't held to finish
const TEST_APPROVAL_WAIT = 45; // seconds: long enough to answer a trade once Restate is back in its Service after a restart

// The tests read and change the trades and limit rules in the record, in Postgres, with the app's
// login, on the ports tilt up forwards to localhost. They read the views where the handlers do: in
// Materialize for tycoworks, with real-time recency, so each read waits for every change to the record
// before it, and in Postgres beside the record for hasura.
const login = secret('postgres-app');
const record = new pg.Pool({ host: 'localhost', port: 5432, user: login.username, password: login.password, database: login.dbname });
const database = BACKEND === 'tycoworks'
  ? new pg.Pool({ host: 'localhost', port: 6875, user: 'materialize', database: 'materialize', options: '-c real_time_recency=true' })
  : record;
const requests = []; // every request the tests make
let approvalWait; // seconds, as the tests set it
let approvalWaits; // each instrument's approval wait before the tests, to put back
let instruments; // each symbol's instrument id
let large; // GOOG shares worth just enough to need approval

before(async () => {
  // Restate's operator marks the handlers Ready once Restate sends them new calls, which from empty can
  // be after their pod is ready
  kubectl('--namespace', CLUSTER, 'wait', 'restatedeployment/handlers', '--for=condition=Ready', '--timeout=60s');
  ({ rows: approvalWaits } = await record.query('SELECT instrument_id, approval_wait_seconds FROM limit_rules'));
  await record.query('UPDATE limit_rules SET approval_wait_seconds = $1', [TEST_APPROVAL_WAIT]);
  approvalWait = TEST_APPROVAL_WAIT;
  instruments = Object.fromEntries((await sql(record, 'SELECT symbol, id FROM instruments')).map((row) => [row.symbol, row.id]));
  for (const symbol of ['GOOG', 'MSFT']) {
    const { value } = await position(symbol);
    assert.ok(Math.abs(value) < 350_000, `${symbol} is too near its limit. Reset the demo's data: tilt trigger schema`);
  }
  large = shares(APPROVAL_OVER + 5_000, (await position('GOOG')).price);
});

after(async () => {
  for (const { instrument_id, approval_wait_seconds } of approvalWaits ?? []) {
    await record.query('UPDATE limit_rules SET approval_wait_seconds = $1 WHERE instrument_id = $2', [approval_wait_seconds, instrument_id]);
  }
  for (const pool of new Set([database, record])) await pool.end();
});

test('a change to the record is in the next read of the views', async () => {
  for (const wait of [TEST_APPROVAL_WAIT + 1, TEST_APPROVAL_WAIT]) {
    await record.query('UPDATE limit_rules SET approval_wait_seconds = $1', [wait]);
    const rows = await sql(database, 'SELECT DISTINCT approval_wait_seconds AS wait FROM limits');
    assert.deepEqual(rows.map((row) => row.wait), [wait], 'Materialize answered before it had the change, so real-time recency is off');
  }
});

test('a small trade is booked once, and the position moves by its quantity', async () => {
  const { net } = await position('GOOG');
  await becomes(await request('GOOG', 10), 'Booked');
  assert.equal((await position('GOOG')).net, net + 10);
});

test('the same request sent twice books one trade', async () => {
  const { net } = await position('GOOG');
  const id = await request('GOOG', -10);
  await request('GOOG', -10, id);
  await becomes(id, 'Booked');
  assert.equal((await position('GOOG')).net, net - 10);
});

test('a request under an id Restate has forgotten is turned away, and the next request is booked', async () => {
  const { net } = await position('GOOG');
  const id = await request('GOOG', 10);
  await becomes(id, 'Booked');
  // Starts the machine again, as the insert does once Restate no longer keeps the id as its idempotency key
  await call(`trades/${id}/create`, { instrumentId: instruments.GOOG, quantity: 10, price: await lastPrice('GOOG') });
  await until(async () => (await state(id)) === 'Invalid', 15, 'the request under a used id was not turned away');
  assert.deepEqual(await statuses(id), ['Booked']);
  await becomes(await request('GOOG', -10), 'Booked'); // not held up by it
  assert.equal((await position('GOOG')).net, net);
});

test("a request that can't be a trade is turned away, and books nothing", async () => {
  const id = randomUUID();
  await insert(id, NO_INSTRUMENT, 10, 100);
  await until(async () => (await state(id)) === 'Invalid', 15);
  // Through Hasura the client writes the request's row itself, so the row stays, rejected
  assert.deepEqual(await statuses(id), BACKEND === 'hasura' ? ['Rejected'] : []);

  // A quantity that isn't a whole number is turned away by the API, by the mutation's types
  const errors = await graphql(API.request, API.requestVariables({ id: randomUUID(), instrument_id: instruments.GOOG, quantity: 1.5, price: await lastPrice('GOOG') }));
  assert.equal(errors.length, 1, 'the API took a quantity that is not a whole number');
});

test('a trade that would pass the limit is rejected', async () => {
  const { net, value, price } = await position('MSFT');
  const side = value < 0 ? -1 : 1; // further the way MSFT already leans, where the limit is nearest
  await becomes(await request('MSFT', side * shares(POSITION_LIMIT - Math.abs(value) + 20_000, price)), 'Rejected');
  assert.equal((await position('MSFT')).net, net);
});

test('trades sent at once book only the ones that fit', async () => {
  const { net, value, price } = await position('MSFT');
  const side = value < 0 ? -1 : 1;
  const room = POSITION_LIMIT - Math.abs(value);
  // Each is under the approval size, and sized so that exactly `fit` fit, with room to spare either side
  const fit = Math.max(3, Math.ceil(room / 95_000 - 0.5));
  const quantity = side * shares(room / (fit + 0.5), price);
  const ids = await Promise.all(Array.from({ length: fit + 2 }, () => request('MSFT', quantity)));

  const counts = () => sql(record, 'SELECT status, count(*)::int AS trades FROM trades WHERE id = ANY($1::text[]) GROUP BY status', [ids]);
  // A request can have a row before it's decided, Submitted or Requested, so wait until all are decided
  const undecided = ['Submitted', 'Requested'];
  await until(async () => (await counts()).reduce((sum, row) => sum + (undecided.includes(row.status) ? 0 : row.trades), 0) === ids.length, ids.length * CHECK_SECONDS);
  assert.deepEqual(Object.fromEntries((await counts()).map((row) => [row.status, row.trades])), { Booked: fit, Rejected: 2 });

  for (let i = 0; i < fit; i++) await becomes(await request('MSFT', -quantity), 'Booked'); // put it back
  assert.equal((await position('MSFT')).net, net);
});

test('a large trade is pending until approved, and counts towards the limit meanwhile', async () => {
  const { net, value, price } = await position('GOOG');
  const id = await request('GOOG', large);
  await becomes(id, 'Pending');
  assert.equal((await position('GOOG')).net, net, 'a pending trade is not in the position');
  await until(async () => (await unfinished(id)) === 'trades deliverScheduled scheduled', 5, "while a trade is pending, Restate holds one call for it: its machine's expiry, scheduled");

  // A second trade that fits beside the position alone, and not once the pending one is counted
  const other = await request('GOOG', shares(POSITION_LIMIT - value - (large * price) / 2, price));
  await becomes(other, 'Rejected');

  // A status that no answer sets is turned away, by the machine, which has no event for it, or by the
  // API's types
  assert.equal((await graphql(API.answer, { id, status: 'Expired' })).length, 1, 'a client set a status no answer sets');
  await becomes(id, 'Pending');

  await answer(id, 'Booked');
  await becomes(id, 'Booked');
  assert.equal((await position('GOOG')).net, net + large);
});

test('a pending trade that is rejected is not booked, and a later answer changes nothing', async () => {
  const { net } = await position('GOOG');
  const id = await request('GOOG', -large);
  await becomes(id, 'Pending');
  const made = await requestedAt(id);
  await answer(id, 'Rejected');
  await becomes(id, 'Rejected');
  assert.equal(await requestedAt(id), made, 'a rejected request keeps the time it was made');
  await answer(id, 'Booked'); // the machine has no move for it from rejected, so it is ignored
  await becomes(id, 'Rejected');
  assert.equal((await position('GOOG')).net, net);
});

test('a pending trade expires when nobody answers', { timeout: 180_000 }, async () => {
  const id = await request('GOOG', -large);
  await becomes(id, 'Pending');
  const made = await requestedAt(id);
  await becomes(id, 'Expired', approvalWait + 15);
  assert.equal(await requestedAt(id), made, 'an expired request keeps the time it was made');
});

test('with the function killed while a trade is pending, approving it books it once', async () => {
  const { net } = await position('GOOG');
  const id = await request('GOOG', -large);
  await becomes(id, 'Pending');
  killFunction();
  await answer(id, 'Booked');
  await becomes(id, 'Booked', 30);
  assert.equal((await position('GOOG')).net, net - large);
});

test('with Restate killed while a trade is pending, approving it books it once', async () => {
  const { net } = await position('GOOG');
  const id = await request('GOOG', large);
  await becomes(id, 'Pending');
  const { uid } = pod('restate', RESTATE_PODS);
  kill('restate', RESTATE_PODS);
  // Back once a new pod is ready, so its Service sends to it, as the API's calls go
  await until(async () => pod('restate', RESTATE_PODS).uid !== uid && pod('restate', RESTATE_PODS).ready, 60, 'Restate never came back');
  // and on localhost's port, once the port-forward has found the new pod
  await until(async () => (await fetch(`${RESTATE}/restate/health`).catch(() => ({}))).ok, 30);
  await answer(id, 'Booked');
  await becomes(id, 'Booked', 30);

  const back = await request('GOOG', -large); // put it back
  await becomes(back, 'Pending');
  await answer(back, 'Booked');
  await becomes(back, 'Booked');
  assert.equal((await position('GOOG')).net, net);
});

test('a request whose row a crash left behind is checked once, and leaves one trade', async () => {
  // A check that dies straight after its INSERT commits leaves the row, and Restate runs the step again
  const { net, price } = await position('GOOG');
  const id = randomUUID();
  await record.query(INSERT_REQUEST, [id, instruments.GOOG, 10, price]);
  await becomes(await request('GOOG', 10, id), 'Booked');
  assert.equal((await position('GOOG')).net, net + 10, 'the trade is in the position once');
  await becomes(await request('GOOG', -10), 'Booked'); // put it back
});

test('with the handlers killed while a check writes its request, the step runs again and leaves one trade', async () => {
  // The check dies before Restate records its INSERT, so Restate runs the step again on a new pod
  const { net } = await position('GOOG');
  const id = await held('GOOG', 10, 'request', killFunction);
  await becomes(id, 'Booked', 60);
  assert.equal((await position('GOOG')).net, net + 10, 'the trade is in the position once');
  await becomes(await request('GOOG', -10), 'Booked'); // put it back
});

test('a rejected request is not counted against the request after it', async () => {
  const { net, value, price } = await position('MSFT');
  const side = value < 0 ? -1 : 1;
  const room = POSITION_LIMIT - Math.abs(value);
  const over = side * shares(room + 20_000, price); // more than is left, so it is rejected
  const fits = side * shares(90_000, price); // fits on its own, and not beside the first if that were counted
  // Holds the rejection's write, so a check that answered before writing it would leave the first counted
  let second;
  const first = await held('MSFT', over, 'outcome', async () => {
    second = await request('MSFT', fits);
  });
  await becomes(first, 'Rejected');
  await becomes(second, 'Booked');
  assert.equal((await position('MSFT')).net, net + fits);
  await becomes(await request('MSFT', -fits), 'Booked'); // put it back
  assert.equal((await position('MSFT')).net, net);
});

// Each stops a check part-way, at one of its writes. Its row must end Rejected, with the machine
// Invalid, and the next check for the symbol must still run. A row left Requested fails the test, which
// then rejects the row itself, or the instrument's limit would count it for good.
for (const { name, at, quantity, stop, todo } of [
  // A known failure: Restate's TypeScript SDK throws a cancel while the step is still running, though
  // Restate's docs say it waits for the step to finish. So the rejection finds no row, and the INSERT
  // lands after it. See restatedev/sdk-typescript#855.
  { name: 'cancelled while it writes its request', at: 'request', quantity: () => 10, stop: 'cancel', todo: 'the SDK throws a cancel before the step finishes' },
  { name: "cancelled while it writes a large trade's outcome", at: 'outcome', quantity: () => large, stop: 'cancel' },
  { name: "killed while it writes a large trade's outcome", at: 'outcome', quantity: () => large, stop: 'kill' },
]) {
  test(`a check ${name} leaves its request Rejected, and the next request is booked`, { todo }, async () => {
    const { net } = await position('GOOG');
    const id = await held('GOOG', quantity(), at, async () => {
      const check = await running(`limits/${instruments.GOOG}/check`);
      await admin(`invocations/${check}/${stop}`, undefined, 'PATCH');
    });
    try {
      await until(async () => (await statuses(id)).join() === 'Rejected' && (await state(id)) === 'Invalid', 30, 'the request never ended Rejected, with its machine Invalid');
    } finally {
      await record.query("UPDATE trades SET status = 'Rejected' WHERE id = $1 AND status = 'Requested'", [id]);
    }
    await becomes(await request('GOOG', 10), 'Booked'); // not held up by it
    await becomes(await request('GOOG', -10), 'Booked'); // put it back
    assert.equal((await position('GOOG')).net, net);
  });
}

test('every request left exactly one trade, and none is still waiting', async () => {
  const trades = await sql(record, 'SELECT id, count(*)::int AS rows, max(status) AS status FROM trades WHERE id = ANY($1::text[]) GROUP BY id', [requests]);
  assert.equal(trades.length, requests.length, 'a request left no trade');
  assert.deepEqual(trades.filter((trade) => trade.rows !== 1 || ['Submitted', 'Requested', 'Pending'].includes(trade.status)), []);
});

// Asks for a trade at its instrument's last price, as the page does, under a new id or the one given,
// and gives the id back
async function request(symbol, quantity, id = randomUUID()) {
  await insert(id, instruments[symbol], quantity, await lastPrice(symbol));
  if (!requests.includes(id)) requests.push(id);
  return id;
}

// Asks for a trade, through the API
async function insert(id, instrument_id, quantity, price) {
  assert.deepEqual(await graphql(API.request, API.requestVariables({ id, instrument_id, quantity, price })), []);
}

// An instrument's last price, from the views in Postgres, which both backends have
async function lastPrice(symbol) {
  const [row] = await sql(record, 'SELECT latest_price FROM positions WHERE symbol = $1', [symbol]);
  return Number(row.latest_price);
}

// Answers a trade that is waiting for approval, through the API, by setting its status: Booked or
// Rejected
async function answer(id, status) {
  assert.deepEqual(await graphql(API.answer, { id, status }), []);
}

// Sends a GraphQL operation to the API, and gives its errors' messages
async function graphql(query, variables) {
  const response = await fetch(API.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  const { errors = [] } = await response.json();
  return errors.map((error) => error.message);
}

// The state of a trade's machine, as Restate holds it. Through Hasura, a trade has none until the
// trigger on its insert has run.
async function state(id) {
  const response = await fetch(`${RESTATE}/restate/call/trades/${id}/snapshot`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  if (response.status === 404) return undefined;
  const text = await response.text();
  assert.ok(response.ok, `Restate answered ${response.status}: ${text}`);
  return JSON.parse(text).value;
}

// Calls one of the function's handlers through Restate, and gives its reply
async function call(handler, body) {
  const response = await fetch(`${RESTATE}/restate/call/${handler}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  const text = await response.text();
  assert.ok(response.ok, `Restate answered ${response.status}: ${text}`);
  return text ? JSON.parse(text) : undefined;
}

// Waits for a trade to have this status, on its one row and in its machine, and fails if it doesn't in time
async function becomes(id, status, seconds = 15) {
  await until(async () => (await statuses(id)).join() === status && (await state(id)) === status, seconds, `trade ${id} never became ${status}`);
}

// The time on a trade's row, as text, which is when it was made until it is booked
async function requestedAt(id) {
  const [row] = await sql(record, 'SELECT executed_at::text AS time FROM trades WHERE id = $1', [id]);
  return row.time;
}

// The status of each row a trade has. A trade written once has one.
async function statuses(id) {
  return (await sql(record, 'SELECT status FROM trades WHERE id = $1', [id])).map((row) => row.status);
}

async function position(symbol) {
  const [row] = await sql(database, 'SELECT net_position, market_value, latest_price FROM positions WHERE symbol = $1', [symbol]);
  return { net: Number(row.net_position), value: Number(row.market_value), price: Number(row.latest_price) };
}

// The whole number of shares worth about this many dollars
function shares(dollars, price) {
  return Math.max(1, Math.floor(dollars / price));
}

// The id of the call to this handler that Restate is running, as service/key/handler
async function running(target) {
  let found;
  await until(async () => {
    const { rows } = await admin('query', { query: `SELECT id FROM sys_invocation WHERE target = '${target}' AND status = 'running'` });
    found = rows[0]?.id;
    return found;
  }, 15, `no call to ${target} is running`);
  return found;
}

// The calls Restate holds for a trade that haven't finished, as service, handler, and status
async function unfinished(id) {
  const { rows } = await admin('query', { query: `SELECT target, status FROM sys_invocation WHERE target LIKE '%/${id}/%' AND status != 'completed'` });
  return rows.map((row) => `${row.target.split('/')[0]} ${row.target.split('/').pop()} ${row.status}`).join();
}

async function sql(pool, text, values) {
  return (await pool.query(text, values)).rows;
}

// Sends a request, and holds its check at one of its writes for HOLD_SECONDS, running the body as the
// hold starts. The hold is a lock in the record, which the check's own statement waits on:
// - at 'request', the test writes a row under the same id and leaves its transaction open, so the
//   check's INSERT waits to see whether that row commits. It's rolled back, so the check's row goes in.
// - at 'outcome', the test writes the request's row before the check, at the latest price, and locks
//   it. The check finds its row written, as it does when it runs again after a crash, so its INSERT
//   does nothing and its UPDATE waits. A check reading Postgres writes its outcome too soon after its
//   request for the test to lock the row in between.
// Through Hasura, any insert starts a check, by its trigger, so the test can't send the request after
// it locks the row. It holds the check at its first read instead, of the limits, until the row is
// locked:
// - at 'request', the row is the client's, Submitted, and the check's UPDATE to Requested waits.
// - at 'outcome', the test writes the row, Requested, so that UPDATE has nothing to do, and the
//   outcome's UPDATE waits.
// Gives the request's id.
async function held(symbol, quantity, at, body) {
  const id = randomUUID();
  const client = await record.connect();
  try {
    await client.query('BEGIN');
    if (BACKEND === 'hasura') {
      await gated(async () => {
        if (at === 'request') await request(symbol, quantity, id);
        else await record.query(INSERT_REQUEST, [id, instruments[symbol], quantity, await lastPrice(symbol)]);
        await client.query('SELECT 1 FROM trades WHERE id = $1 FOR UPDATE', [id]);
      });
      if (at === 'outcome') await request(symbol, quantity, id); // writes nothing, as the row is there
      await waiting('update "trades"');
    } else if (at === 'request') {
      await client.query(INSERT_REQUEST, [id, instruments[symbol], quantity, 0]);
      await request(symbol, quantity, id);
      await waiting('insert into "trades"');
    } else {
      await record.query(INSERT_REQUEST, [id, instruments[symbol], quantity, await lastPrice(symbol)]);
      await client.query('SELECT 1 FROM trades WHERE id = $1 FOR UPDATE', [id]);
      await request(symbol, quantity, id);
      await waiting('update "trades"');
    }
    const ends = Date.now() + HOLD_SECONDS * 1000;
    await body();
    await sleep(Math.max(0, ends - Date.now()));
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
  return id;
}

// Runs the body with the limit rules locked, so a check that starts meanwhile waits at its first read,
// of the limits, until the body is done
async function gated(body) {
  const gate = await record.connect();
  try {
    await gate.query('BEGIN');
    await gate.query('LOCK TABLE limit_rules IN ACCESS EXCLUSIVE MODE');
    await body();
  } finally {
    await gate.query('COMMIT');
    gate.release();
  }
}

// Waits until a statement of the handlers' that starts with this text waits on a lock
async function waiting(statement) {
  await until(async () => (await sql(record, "SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query ILIKE $1", [`${statement}%`])).length > 0, 15, `no ${statement} waited on the test's lock`);
}

// Kills the handlers' pods
function killFunction() {
  kill(CLUSTER, HANDLERS_PODS);
}

// Deletes the pods with this label for immediate shutdown, and waits until they're gone, so a
// StatefulSet never runs two at once. Their controller starts new ones, with none of the old ones'
// restarts to back off from.
function kill(namespace, selector) {
  kubectl('--namespace', namespace, 'delete', 'pods', '-l', selector, '--now');
}

// The first pod with this label, and whether it's ready
function pod(namespace, selector) {
  const [found] = JSON.parse(kubectl('--namespace', namespace, 'get', 'pods', '-l', selector, '-o', 'json')).items;
  return { uid: found?.metadata.uid, ready: found?.status.conditions?.some((condition) => condition.type === 'Ready' && condition.status === 'True') ?? false };
}

// A Secret's values, in the app's namespace
function secret(name) {
  const data = JSON.parse(kubectl('--namespace', CLUSTER, 'get', 'secret', name, '-o', 'jsonpath={.data}'));
  return Object.fromEntries(Object.entries(data).map(([key, value]) => [key, Buffer.from(value, 'base64').toString()]));
}

function kubectl(...args) {
  return execFileSync('kubectl', ['--context', `kind-${CLUSTER}`, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

// Asks Restate's admin API for something, or tells it to do something, and gives its reply
async function admin(path, body, method = body ? 'POST' : 'GET') {
  const response = await fetch(`${RESTATE_ADMIN}/${path}`, {
    method,
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: body && JSON.stringify(body),
  });
  const text = await response.text();
  assert.ok(response.ok, `Restate answered ${response.status}: ${text}`);
  return text ? JSON.parse(text) : undefined;
}

// Tries a condition every so many milliseconds, four times a second unless told, until it holds, and
// fails if it doesn't in time
async function until(condition, seconds, message = 'timed out', every = 250) {
  const deadline = Date.now() + seconds * 1000;
  while (!(await condition())) {
    assert.ok(Date.now() < deadline, message);
    await sleep(every);
  }
}
