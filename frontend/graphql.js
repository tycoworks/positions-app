// Data layer for tycostream's GraphQL subscriptions, which arrive over server-sent events. Each
// message is one timestamp's updates, the first the snapshot. Each update carries an operation, the
// row's key, and the row's data: the whole row for an INSERT and for an UPDATE of a row that changed,
// and null for a DELETE and for an UPDATE where only a list changed. A list's updates come beside the
// data, in their parent's update.
import { ApolloClient, InMemoryCache } from '@apollo/client/core';
import { YogaLink } from '@graphql-yoga/apollo-link';
export { gql } from '@apollo/client/core';

const TYCOSTREAM_URL = import.meta.env.VITE_TYCOSTREAM_URL ?? 'http://localhost:4000/graphql';

// How long the page waits to subscribe again after a connection ends
const RETRY_SECONDS = 2;

// The operations an update carries, tycostream's row_operation
export const Operation = Object.freeze({ Insert: 'INSERT', Update: 'UPDATE', Delete: 'DELETE' });

const client = new ApolloClient({
  link: new YogaLink({ endpoint: TYCOSTREAM_URL }),
  cache: new InMemoryCache(),
});

// Calls onUpdates with each message's updates, and whether they're the snapshot a connection starts
// with. When the connection ends or fails, it subscribes again, and the new connection starts with a
// new snapshot. The cache stays out of it, since nothing reads it.
export function subscribe(source, query, variables, onUpdates) {
  let snapshot = true;
  let ended = false;
  let subscription;
  const end = () => {
    if (ended) return;
    ended = true;
    subscription?.unsubscribe();
    setTimeout(() => subscribe(source, query, variables, onUpdates), RETRY_SECONDS * 1000);
  };
  subscription = client.subscribe({ query, variables, fetchPolicy: 'no-cache' }).subscribe({
    next: ({ data, error }) => {
      if (error) {
        console.error('Subscription error:', error);
        end();
        return;
      }
      const updates = data?.[source];
      if (!updates) return;
      onUpdates(updates, snapshot);
      snapshot = false;
    },
    error: (error) => {
      console.error('Subscription error:', error);
      end();
    },
    complete: end,
  });
}
