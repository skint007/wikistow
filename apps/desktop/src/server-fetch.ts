import { Agent, fetch as agentFetch } from 'undici';

/**
 * How long a connection to the server stays open with nothing on it. Node's
 * own `fetch` closes one after 4 seconds, so each burst of requests paid a
 * new TCP and TLS handshake. This stays under the idle timeouts servers and
 * proxies commonly use (nginx 75 s, Traefik 180 s), so the app closes an idle
 * connection before the server does, and never sends on one it is closing.
 * A server that says how long it keeps one (`Keep-Alive: timeout=…`) is
 * believed instead, less a moment.
 */
export const IDLE_CONNECTION_MS = 60_000;

/**
 * A `fetch` for the server's API (#944): HTTP/2 when the server offers it
 * (ALPN), so every request to a server shares one long-lived connection,
 * and HTTP/1.1 otherwise, kept alive as long. Otherwise it is Node's
 * `fetch`: it keeps no cookies, follows the caller's `redirect`, streams
 * bodies both ways, and gives a request up when its signal aborts (over
 * HTTP/2, by resetting only its stream). It takes an address, never a
 * `Request`. `tls` is for tests, to trust their own certificate authority.
 */
export function serverFetch(tls?: { ca: string }): typeof fetch {
  const dispatcher = new Agent({
    allowH2: true,
    keepAliveTimeout: IDLE_CONNECTION_MS,
    ...(tls ? { connect: tls } : {}),
  });
  const send = (address: string | URL, init?: RequestInit) => {
    if (typeof address !== 'string' && !(address instanceof URL))
      return Promise.reject(new TypeError('serverFetch takes an address, not a Request'));
    // undici's own types, for the same Fetch standard Node's global follows.
    return agentFetch(address, { ...(init as object), dispatcher });
  };
  return send as unknown as typeof fetch;
}
