// Checks that a trade is booked once, whatever dies on the way. They run against the stack tilt up
// started on Kind, trade GOOG and MSFT, and leave each position where they found it:
//
//   cd test && npm install && npm test
//
// A pending trade expires after its symbol's approval wait, a minute in limit_rules. While they run,
// the tests shorten it to TEST_APPROVAL_WAIT, and put it back when they finish.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';

const GATEWAY = 'http://localhost:4000/graphql';
const RESTATE = 'http://localhost:8080';
const RESTATE_ADMIN = 'http://localhost:9070';
const CLUSTER = 'positions-app'; // the Kind cluster, and the namespace the app runs in
const HANDLERS_PODS = 'app=handlers';
const RESTATE_PODS = 'app.kubernetes.io/name=restate';
const HOLDS = "holds a handler by deploying a changed copy, which waits for a fault tool on Kubernetes";
const NO_INSTRUMENT = 999_999; // an id no instrument has

// The trades table's mutations, as the page sends them through the gateway
const INSERT_TRADE = `
  mutation InsertTrade($object: trades_insert_input!) {
    insert_trades_one(input: { object: $object })
  }
`;
const UPDATE_TRADE = `
  mutation UpdateTrade($id: String!, $status: trade_status!) {
    update_trades_by_pk(input: { pk_columns: { id: $id }, _set: { status: $status } })
  }
`;
// The limits each instrument has in environment/schema/postgres.sql
const POSITION_LIMIT = 500_000;
const APPROVAL_OVER = 100_000;

// The function as the stack deployed it, which is one bundled file, and the places in it where a test
// stops it: as insertTrade's INSERT starts and ends, and as readLimitCheck and updateTrade start
const BUNDLES = 'backend/dist';
const BUNDLE = 'index.js';
const DEPLOY = '/etc/floci/init/ready.d/deploy.sh';
const INSERT_STARTS = '  await record.insert(tradesTable).values(';
const INSERT_ENDS = '}).onConflictDoNothing();\n';
const READ_STARTS = 'async function readLimitCheck(id) {\n';
const UPDATE_STARTS = 'async function updateTrade(id, status) {\n';
const HOLD_SECONDS = 10;
const CHECK_SECONDS = 4; // what one check may take, as each of its two reads waits about a second for Materialize
const DEPLOY_SECONDS = 15; // what deploying the changed function may take, before its hold starts to count
const TEST_APPROVAL_WAIT = 45; // seconds: long enough to answer a trade once Restate is back in its Service after a restart

const root = new URL('..', import.meta.url).pathname;
// The tests read and change the trades and limit rules in the record, in Postgres, with the app's
// login, and read the views in Materialize, on the ports tilt up forwards to the Mac. They read the
// views as the function does, with real-time recency, so each read waits for every change to the
// record before it.
const database = new pg.Pool({ host: 'localhost', port: 6875, user: 'materialize', database: 'materialize', options: '-c real_time_recency=true' });
const login = secret('postgres-app');
const record = new pg.Pool({ host: 'localhost', port: 5432, user: login.username, password: login.password, database: login.dbname });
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
  await database.end();
  await record.end();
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
  await call(`trades/${id}/create`, { instrumentId: instruments.GOOG, quantity: 10 });
  await until(async () => (await state(id)) === 'Invalid', 15, 'the request under a used id was not turned away');
  assert.deepEqual(await statuses(id), ['Booked']);
  await becomes(await request('GOOG', -10), 'Booked'); // not held up by it
  assert.equal((await position('GOOG')).net, net);
});

test("a request that can't be a trade is turned away, and nothing is written", async () => {
  const id = randomUUID();
  await insert(id, NO_INSTRUMENT, 10);
  await until(async () => (await state(id)) === 'Invalid', 15);
  assert.deepEqual(await statuses(id), []);

  // A quantity that isn't a whole number is turned away at the gateway, by the mutation's types
  const errors = await graphql(INSERT_TRADE, { object: { id: randomUUID(), instrument_id: instruments.GOOG, quantity: 1.5 } });
  assert.equal(errors.length, 1, 'the gateway took a quantity that is not a whole number');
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
  // A request has a row from the start of its check, as Requested, so wait until all are decided
  await until(async () => (await counts()).reduce((sum, row) => sum + (row.status === 'Requested' ? 0 : row.trades), 0) === ids.length, ids.length * CHECK_SECONDS);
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

  // A status that no answer sets is turned away, by the machine, which has no event for it
  assert.equal((await graphql(UPDATE_TRADE, { id, status: 'Expired' })).length, 1, 'a client set a status no answer sets');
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
  // Back once a new pod is ready, so its Service sends to it, as the gateway's calls go
  await until(async () => pod('restate', RESTATE_PODS).uid !== uid && pod('restate', RESTATE_PODS).ready, 60, 'Restate never came back');
  // and on the Mac's port, once the port-forward has found the new pod
  await until(async () => (await fetch(`${RESTATE}/restate/health`).catch(() => ({}))).ok, 30);
  await answer(id, 'Booked');
  await becomes(id, 'Booked', 30);

  const back = await request('GOOG', -large); // put it back
  await becomes(back, 'Pending');
  await answer(back, 'Booked');
  await becomes(back, 'Booked');
  assert.equal((await position('GOOG')).net, net);
});

test("with the function killed straight after a request's INSERT commits, the step runs again and leaves one trade", { timeout: 240_000, skip: HOLDS }, async () => {
  // A function that stops for good after an INSERT that wrote a row, and not after one that found it there
  const stopped = [
    [INSERT_STARTS, INSERT_STARTS.replace('await', 'const written = await')],
    [INSERT_ENDS, `${INSERT_ENDS}  if (written.rowCount) await new Promise(() => {});\n`],
  ];
  await withChanged(stopped, async () => {
    const id = await request('GOOG', 10);
    await written(id, 60);
    assert.notEqual(await unfinished(id), '', "the function wasn't stopped, so Restate has recorded the step");

    killFunction();
    await until(async () => (await unfinished(id)) === '', 90, 'the step never finished');
    await becomes(id, 'Booked');
  });
  await becomes(await request('GOOG', -10), 'Booked'); // put it back
});

test("with the function killed between a request's row and its outcome, the retry finishes it, and the next request waits for it", { timeout: 240_000, skip: HOLDS }, async () => {
  const { net, value, price } = await position('MSFT');
  const side = value < 0 ? -1 : 1;
  const room = POSITION_LIMIT - Math.abs(value);
  const quantity = side * shares(90_000, price); // under the approval size, so it is booked
  // A function that holds a booked outcome until after the kill
  await withChanged([holdOutcome('Booked', HOLD_SECONDS * 2)], async () => {
    const first = await request('MSFT', quantity);
    await written(first);
    // A second request that fits beside the position alone, and not once the first is counted
    const second = await request('MSFT', side * shares(room - 90_000 + 20_000, price));
    // The kill must land while the outcome is held: the request has only its first row, and its check is unfinished
    assert.deepEqual(await statuses(first), ['Requested'], 'the outcome was written before the kill');
    assert.ok(await running(`limits/${instruments.MSFT}/check`), "the check wasn't held, so the kill would miss it");
    killFunction();
    await becomes(first, 'Booked', 90);
    await becomes(second, 'Rejected', 90);
    assert.equal((await position('MSFT')).net, net + quantity, 'the first trade is in the position once');
  });
  await becomes(await request('MSFT', -quantity), 'Booked'); // put it back
  assert.equal((await position('MSFT')).net, net);
});

test('a request waits unwritten while the one before it finishes, and is then decided with it counted', { timeout: 240_000, skip: HOLDS }, async () => {
  const { net, value, price } = await position('MSFT');
  const side = value < 0 ? -1 : 1;
  const room = POSITION_LIMIT - Math.abs(value);
  const quantity = side * shares(90_000, price); // under the approval size, so it is booked
  // A function that waits before it writes a trade as booked, and writes any other at once
  await withChanged([holdOutcome('Booked', HOLD_SECONDS)], async () => {
    const first = await request('MSFT', quantity);
    await written(first);
    // A second request that fits beside the position alone, and not once the first is counted
    const second = await request('MSFT', side * shares(room - 90_000 + 20_000, price));
    await sleep((HOLD_SECONDS * 1000) / 2);
    assert.deepEqual(await statuses(second), [], 'a request in the queue has no row, so the first is not counted against it');
    assert.deepEqual(await statuses(first), ['Requested'], "the first request's outcome is not written yet");

    await becomes(first, 'Booked', 90);
    await becomes(second, 'Rejected', 90);
  });
  await becomes(await request('MSFT', -quantity), 'Booked'); // put it back
  assert.equal((await position('MSFT')).net, net);
});

test('a rejected request is not counted against the request after it', { timeout: 240_000, skip: HOLDS }, async () => {
  const { net, value, price } = await position('MSFT');
  const side = value < 0 ? -1 : 1;
  const room = POSITION_LIMIT - Math.abs(value);
  const over = side * shares(room + 20_000, price); // more than is left, so it is rejected
  const fits = side * shares(90_000, price); // fits on its own, and not beside the first if that were counted
  // Holds the rejection's write, so a check that returned before writing would leave the first counted
  await withChanged([holdOutcome('Rejected', HOLD_SECONDS)], async () => {
    const first = await request('MSFT', over);
    await written(first);
    const second = await request('MSFT', fits);
    await becomes(first, 'Rejected', 90);
    await becomes(second, 'Booked', 90);
    assert.equal((await position('MSFT')).net, net + fits);
  });
  await becomes(await request('MSFT', -fits), 'Booked'); // put it back
  assert.equal((await position('MSFT')).net, net);
});

// Each stops a check part-way. Its row must end Rejected, with the machine Invalid, and the next check
// for the symbol must still run.
for (const { name, hold, quantity, stop } of [
  { name: 'cancelled while it reads the limits', hold: () => holdRead(HOLD_SECONDS), quantity: () => 10, stop: 'cancel' },
  { name: "cancelled while it writes a large trade's outcome", hold: () => holdOutcome('Pending', HOLD_SECONDS), quantity: () => large, stop: 'cancel' },
  { name: "killed while it writes a large trade's outcome", hold: () => holdOutcome('Pending', HOLD_SECONDS), quantity: () => large, stop: 'kill' },
]) {
  test(`a check ${name} leaves its request Rejected, and the next request is booked`, { timeout: 240_000, skip: HOLDS }, async () => {
    const { net } = await position('GOOG');
    await withChanged([hold()], async () => {
      const id = await request('GOOG', quantity());
      await written(id);
      const check = await running(`limits/${instruments.GOOG}/check`);
      await admin(`invocations/${check}/${stop}`, undefined, 'PATCH');
      await until(async () => (await statuses(id)).join() === 'Rejected' && (await state(id)) === 'Invalid', 90, 'the request never ended Rejected, with its machine Invalid');
    });
    await becomes(await request('GOOG', 10), 'Booked'); // not held up by it
    await becomes(await request('GOOG', -10), 'Booked'); // put it back
    assert.equal((await position('GOOG')).net, net);
  });
}

test('every request left exactly one trade, and none is still requested or pending', async () => {
  const trades = await sql(record, 'SELECT id, count(*)::int AS rows, max(status) AS status FROM trades WHERE id = ANY($1::text[]) GROUP BY id', [requests]);
  assert.equal(trades.length, requests.length, 'a request left no trade');
  assert.deepEqual(trades.filter((trade) => trade.rows !== 1 || trade.status === 'Pending' || trade.status === 'Requested'), []);
});

// Asks for a trade, under a new id or the one given, and gives the id back
async function request(symbol, quantity, id = randomUUID()) {
  await insert(id, instruments[symbol], quantity);
  if (!requests.includes(id)) requests.push(id);
  return id;
}

// Inserts a trade, through the gateway
async function insert(id, instrument_id, quantity) {
  assert.deepEqual(await graphql(INSERT_TRADE, { object: { id, instrument_id, quantity } }), []);
}

// Answers a trade that is waiting for approval, through the gateway, by setting its status: Booked or
// Rejected
async function answer(id, status) {
  assert.deepEqual(await graphql(UPDATE_TRADE, { id, status }), []);
}

// Sends a GraphQL operation to the gateway, and gives its errors' messages
async function graphql(query, variables) {
  const response = await fetch(GATEWAY, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  const { errors = [] } = await response.json();
  return errors.map((error) => error.message);
}

// The state of a trade's machine, as Restate holds it
async function state(id) {
  return (await call(`trades/${id}/snapshot`, {})).value;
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

// Waits for a trade's first row, as Requested
async function written(id, seconds = 15) {
  await until(async () => (await statuses(id)).join() === 'Requested', seconds, `request ${id} was never written`);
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

// A change to the function that makes writing a trade's outcome wait, when the outcome is this status,
// until a fixed time, this many seconds after the copy should be deployed. A try after that time
// doesn't wait.
function holdOutcome(status, seconds) {
  return holdAt(UPDATE_STARTS, seconds, `status === ${JSON.stringify(status)}`);
}

// The same, for a request's read of the limits
function holdRead(seconds) {
  return holdAt(READ_STARTS, seconds, 'true');
}

function holdAt(place, seconds, condition) {
  const until = Date.now() + (DEPLOY_SECONDS + seconds) * 1000;
  return [place, `${place}  if (${condition}) await new Promise((resolve) => setTimeout(resolve, Math.max(0, ${until} - Date.now())));\n`];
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

// Deploys a copy of the function's bundle with these changes, as a function of its own that takes
// Restate's new work while the body runs. Then new work goes to the real function again. Each change
// is a place in the bundle and what goes there instead.
async function withChanged(changes, body) {
  let bundle = readFileSync(`${root}${BUNDLES}/${BUNDLE}`, 'utf8');
  for (const [place, replacement] of changes) {
    assert.equal(bundle.split(place).length, 2, `${BUNDLE} has changed, so this test needs the new place to stop it`);
    bundle = bundle.replace(place, () => replacement);
  }
  const { deployment_id: id } = await admin('services/trades');
  const deployed = (await admin('deployments')).deployments.find((deployment) => deployment.id === id).arn;
  const name = `book-trade-${randomUUID().slice(0, 8)}`;
  writeFileSync(`${root}${BUNDLES}/${name}.js`, bundle);
  try {
    compose('exec', '-T', 'floci', DEPLOY, name, `${name}.js`);
    await body();
  } finally {
    rmSync(`${root}${BUNDLES}/${name}.js`, { force: true });
    await admin('deployments', { arn: deployed, force: true });
  }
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

// Runs docker compose in the app's folder
function compose(...args) {
  return docker('compose', ...args);
}

function docker(...args) {
  return execFileSync('docker', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

// Tries a condition four times a second until it holds, and fails if it doesn't in time
async function until(condition, seconds, message = 'timed out') {
  const deadline = Date.now() + seconds * 1000;
  while (!(await condition())) {
    assert.ok(Date.now() < deadline, message);
    await sleep(250);
  }
}
