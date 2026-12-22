// The trades table's mutations, which book a trade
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

// Asks for a trade to be booked at the price given
export async function requestTrade(id, { instrument_id, quantity, price }) {
  await mutate(INSERT_TRADE, { object: { id, instrument_id, quantity, price } });
}

// Answers a trade that is waiting for approval, by setting its status
export async function answerRequest(id, status) {
  await mutate(UPDATE_TRADE, { id, status });
}
