// Data layer for the API's GraphQL, which one of two backends serves, named in VITE_BACKEND. tycoworks
// is the gateway in front of tycostream and Restate, whose subscriptions arrive over server-sent
// events. hasura is Hasura, whose subscriptions arrive over a WebSocket.
import { ApolloClient, InMemoryCache } from '@apollo/client/core';
import { GraphQLWsLink } from '@apollo/client/link/subscriptions';
import { YogaLink } from '@graphql-yoga/apollo-link';
import { createClient } from 'graphql-ws';
export { gql } from '@apollo/client/core';

export const Backend = Object.freeze({ Tycoworks: 'tycoworks', Hasura: 'hasura' });

export const BACKEND = import.meta.env.VITE_BACKEND;
if (!Object.values(Backend).includes(BACKEND)) {
  throw new Error(`VITE_BACKEND names the backend, ${Object.values(Backend).join(' or ')}, not ${BACKEND}`);
}

const LINKS = {
  [Backend.Tycoworks]: () => new YogaLink({ endpoint: 'http://localhost:4000/graphql' }),
  [Backend.Hasura]: () => new GraphQLWsLink(createClient({ url: 'ws://localhost:4000/v1/graphql' })),
};

// How long the page waits to subscribe again after a connection ends
const RETRY_SECONDS = 2;

// The operations an update carries, tycostream's row_operation
export const Operation = Object.freeze({ Insert: 'INSERT', Update: 'UPDATE', Delete: 'DELETE' });

const client = new ApolloClient({
  link: LINKS[BACKEND](),
  cache: new InMemoryCache(),
});

// Calls onData with each message's data, and whether it's the first on its connection. When the
// connection ends or fails, it subscribes again. The cache stays out of it, since nothing reads it.
export function subscribe(query, variables, onData) {
  let first = true;
  let ended = false;
  let subscription;
  const end = () => {
    if (ended) return;
    ended = true;
    subscription?.unsubscribe();
    setTimeout(() => subscribe(query, variables, onData), RETRY_SECONDS * 1000);
  };
  subscription = client.subscribe({ query, variables, fetchPolicy: 'no-cache' }).subscribe({
    next: ({ data, error }) => {
      if (error) {
        console.error('Subscription error:', error);
        end();
        return;
      }
      if (!data) return;
      onData(data, first);
      first = false;
    },
    error: (error) => {
      console.error('Subscription error:', error);
      end();
    },
    complete: end,
  });
}

// Throws the backend's message if the mutation fails
export async function mutate(mutation, variables) {
  await client.mutate({ mutation, variables, fetchPolicy: 'no-cache' });
}
