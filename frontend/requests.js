// The calls that book a trade: the trades table's mutations, through the gateway. Each throws the
// gateway's message if it fails.
import { gql, mutate } from './graphql.js';

const INSERT_TRADE = gql`
  mutation InsertTrade($object: trades_insert_input!) {
    insert_trades_one(input: { object: $object })
  }
`;

const UPDATE_TRADE = gql`
  mutation UpdateTrade($id: String!, $status: trade_status!) {
    update_trades_by_pk(input: { pk_columns: { id: $id }, _set: { status: $status } })
  }
`;

// Asks for a trade to be booked, by inserting it. The quantity is signed: positive buys, negative
// sells. The id is the request's own, so the same request sent again books nothing more. What happens
// next comes as the trade's status.
export async function requestTrade(id, { instrument_id, quantity }) {
  await mutate(INSERT_TRADE, { object: { id, instrument_id, quantity } });
}

// Answers a trade that is waiting for approval, by setting its status: Booked or Rejected
export async function answerRequest(id, status) {
  await mutate(UPDATE_TRADE, { id, status });
}
