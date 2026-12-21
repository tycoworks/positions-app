// The mutations that book a trade, in each backend's form. tycoworks takes the trades table's
// mutations. hasura takes its own insert into the trades table, and an action for the answer.
import { BACKEND, Backend, gql, mutate } from './graphql.js';

const REQUEST_TRADE = {
  [Backend.Tycoworks]: {
    mutation: gql`
      mutation InsertTrade($object: trades_insert_input!) {
        insert_trades_one(input: { object: $object })
      }
    `,
    variables: (trade) => ({ object: trade }),
  },
  [Backend.Hasura]: {
    // A request sent again under the same id writes nothing
    mutation: gql`
      mutation InsertTrade($object: trades_insert_input!) {
        insert_trades_one(object: $object, on_conflict: { constraint: trades_pkey, update_columns: [] }) {
          id
        }
      }
    `,
    variables: (trade) => ({ object: trade }),
  },
};

const ANSWER_REQUEST = {
  [Backend.Tycoworks]: gql`
    mutation UpdateTrade($id: String!, $status: trade_status!) {
      update_trades_by_pk(input: { pk_columns: { id: $id }, _set: { status: $status } })
    }
  `,
  [Backend.Hasura]: gql`
    mutation AnswerRequest($id: String!, $status: trade_answer!) {
      answer_request(id: $id, status: $status)
    }
  `,
};

// Asks for a trade to be booked at the price given
export async function requestTrade(id, { instrument_id, quantity, price }) {
  const { mutation, variables } = REQUEST_TRADE[BACKEND];
  await mutate(mutation, variables({ id, instrument_id, quantity, price }));
}

// Answers a trade that is waiting for approval, by setting its status
export async function answerRequest(id, status) {
  await mutate(ANSWER_REQUEST[BACKEND], { id, status });
}
