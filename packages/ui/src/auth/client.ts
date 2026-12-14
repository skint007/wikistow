import { passkeyClient } from '@better-auth/passkey/client';
import { twoFactorClient } from 'better-auth/client/plugins';
import { createAuthClient } from 'better-auth/react';
import { desktop } from '../desktop';
import { inSessionTurn } from './session-turn';

// The desktop app's pages live at `app://wikistow`, which Better Auth won't
// take as a base URL. There they name this stand-in instead, and every
// request goes to their own origin, where the app forwards it to the server.
const STAND_IN = 'http://wikistow.desktop';

const sendToOwnOrigin = (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : input, STAND_IN);
  return fetch(`${url.pathname}${url.search}`, init);
};

/**
 * Better Auth's browser client: sign-in, two-factor, passkeys, passwords,
 * and sign-out. All but its reads go in the session turn (`session-turn.ts`).
 */
export const authClient = createAuthClient({
  basePath: '/api/auth',
  plugins: [twoFactorClient(), passkeyClient()],
  ...(desktop && { baseURL: STAND_IN }),
  fetchOptions: {
    customFetchImpl: inSessionTurn(
      desktop ? sendToOwnOrigin : (input, init) => globalThis.fetch(input, init),
    ),
  },
});
