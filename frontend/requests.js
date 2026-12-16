// The calls that book a trade: the trades table's mutations, which are plain HTTP to the Restate server.
// It answers calls from a page on another origin. Each call throws Restate's message if it fails.
const RESTATE_URL = import.meta.env.VITE_RESTATE_URL ?? 'http://localhost:8080';

// Asks for a trade to be booked, by inserting it. The quantity is signed: positive buys, negative
// sells. The id is the request's own, so the same request sent again books nothing more. What happens
// next comes as the trade's status.
export async function requestTrade(id, { instrument_id, quantity }) {
  await post(`${RESTATE_URL}/restate/call/trades_mutations/insert_trades_one`, { object: { id, instrument_id, quantity } });
}

// Answers a trade that is waiting for approval, by setting its status: Booked or Rejected
export async function answerRequest(id, status) {
  await post(`${RESTATE_URL}/restate/call/trades_mutations/update_trades_by_pk`, { pk_columns: { id }, _set: { status } });
}

// Makes a call with a JSON body, and throws if the response is not ok
async function post(url, body) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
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
