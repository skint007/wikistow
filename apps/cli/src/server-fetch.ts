import type { Fetch } from '@wikistow/client';
import { Agent, fetch as agentFetch } from 'undici';

/**
 * How long a connection to the server stays open with nothing on it, as the
 * desktop app keeps its own (`apps/desktop/src/server-fetch.ts`): Node's
 * `fetch` closes one after 4 seconds. Under the idle timeouts servers and
 * proxies commonly use (nginx 75 s, Traefik 180 s), so the CLI closes an
 * idle connection before the server does. A server that says how long it
 * keeps one (`Keep-Alive: timeout=…`) is believed instead, less a moment.
 */
export const IDLE_CONNECTION_MS = 60_000;

/**
 * A `fetch` for the server's API (#944): HTTP/2 when the server offers it
 * (ALPN), so the requests a command sends together (an export's files, an
 * import's attachments) share one long-lived connection, and HTTP/1.1
 * otherwise, kept alive as long. Idle connections don't keep the process
 * running. `tls` is for tests, to trust their own certificate authority.
 */
export function serverFetch(tls?: { ca: string }): Fetch {
  const dispatcher = new Agent({
    allowH2: true,
    keepAliveTimeout: IDLE_CONNECTION_MS,
    ...(tls ? { connect: tls } : {}),
  });
  // undici's own types for the same Fetch standard Node's global follows.
  return ((url: string, init: RequestInit) =>
    agentFetch(url, { ...(init as object), dispatcher })) as unknown as Fetch;
}
