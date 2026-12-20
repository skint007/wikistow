// A read that tells the app when the server says the session ended, from
// the read itself (#1422): heard however many screens share the query, and
// after the screen that asked has gone, as `agentRead` does for agents.
import { ApiError } from '@wikistow/client/api';

export function hearsSignOut<T>(signedOut: () => void, read: () => Promise<T>): () => Promise<T> {
  return () =>
    read().catch((error: unknown) => {
      if (error instanceof ApiError && error.code === 'unauthenticated') signedOut();
      throw error;
    });
}
