// The trades table's mutations, which book a trade. They're plain HTTP to the Restate server, which
// answers calls from a page on another origin. Each call throws Restate's message if it fails.
const RESTATE_URL = import.meta.env.VITE_RESTATE_URL ?? 'http://localhost:8080';
const MUTATIONS = 'trades_mutations';

// Asks for a trade to be booked at the price given
export async function requestTrade(id, { instrument_id, quantity, price }) {
  await post('insert_trades_one', { object: { id, instrument_id, quantity, price } });
}

// Answers a trade that is waiting for approval, by setting its status
export async function answerRequest(id, status) {
  await post('update_trades_by_pk', { pk_columns: { id }, _set: { status } });
}

// Calls one of the mutations with its input, and throws if the response is not ok
async function post(mutation, input) {
  const response = await fetch(`${RESTATE_URL}/restate/call/${MUTATIONS}/${mutation}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!response.ok) throw new Error(await errorText(response));
}

// Restate's message if the response has one, or else its text or status
async function errorText(response) {
  const text = await response.text();
  try {
    return JSON.parse(text).message ?? text;
  } catch {
    return text || `${response.status} ${response.statusText}`;
  }
}
