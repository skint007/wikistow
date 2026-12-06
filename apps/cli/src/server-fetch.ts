import type { Fetch } from '@wikistow/client';
import { globalAgent, type AgentOptions } from 'node:https';
import { Agent, EnvHttpProxyAgent, fetch as agentFetch } from 'undici';

/**
 * How long a connection to the server stays open with nothing on it, as the
 * desktop app keeps its own (`apps/desktop/src/server-fetch.ts`): Node's
 * `fetch` closes one after 4 seconds. Under the idle timeouts servers and
 * proxies commonly use (nginx 75 s, Traefik 180 s), so the CLI closes an
 * idle connection before the server does. A server that says how long it
 * keeps one (`Keep-Alive: timeout=…`) is believed instead, less a moment.
 */
export const IDLE_CONNECTION_MS = 60_000;

/** The proxy settings Node took from the environment, as `http.Agent` reads them. */
export type ProxyEnv = NonNullable<AgentOptions['proxyEnv']>;

export type ServerFetchOptions = {
  /** Tests' own certificate authority. */
  ca?: string;
  /**
   * The environment's proxies, or null to go straight to the server. By
   * default, what Node itself uses: it sets them on its global agents only
   * when asked to (`NODE_USE_ENV_PROXY=1`, `--use-env-proxy`).
   */
  proxyEnv?: ProxyEnv | null;
};

/**
 * A `fetch` for the server's API (#944): HTTP/2 when the server offers it
 * (ALPN), so the requests a command sends together (an export's files, an
 * import's attachments) share one long-lived connection, and HTTP/1.1
 * otherwise, kept alive as long. Idle connections don't keep the process
 * running. Otherwise it is Node's `fetch`: it says it is `node`, and goes
 * through the environment's proxy only when Node's would.
 */
export function serverFetch(options: ServerFetchOptions = {}): Fetch {
  const { ca, proxyEnv = globalAgent.options.proxyEnv ?? null } = options;
  const settings = {
    allowH2: true,
    keepAliveTimeout: IDLE_CONNECTION_MS,
    // undici offers HTTP/1.1 first otherwise, which a server that takes
    // the client's choice would pick.
    connect: { preferH2: true, ...(ca ? { ca } : {}) },
  };
  // Each proxy named, empty when not, so undici never reads `process.env`.
  const dispatcher = proxyEnv
    ? new EnvHttpProxyAgent({
        ...settings,
        httpProxy: proxyEnv.http_proxy ?? proxyEnv.HTTP_PROXY ?? '',
        httpsProxy: proxyEnv.https_proxy ?? proxyEnv.HTTPS_PROXY ?? '',
        noProxy: proxyEnv.no_proxy ?? proxyEnv.NO_PROXY ?? '',
      })
    : new Agent(settings);
  // Async, so even a header it refuses comes back as a rejection.
  return async (url, init) => {
    const headers = new Headers(init.headers);
    if (!headers.has('user-agent')) headers.set('user-agent', 'node');
    // undici's own types, for the same Fetch standard Node's global follows.
    return agentFetch(url, {
      ...(init as object),
      headers: [...headers],
      dispatcher,
    }) as unknown as Promise<Response>;
  };
}
