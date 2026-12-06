import { globalAgent, type AgentOptions } from 'node:https';
import { Agent, EnvHttpProxyAgent, fetch as agentFetch, type Dispatcher } from 'undici';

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

/** The proxy settings Node took from the environment, as `http.Agent` reads them. */
export type ProxyEnv = NonNullable<AgentOptions['proxyEnv']>;

export type ServerFetchOptions = {
  /** Tests' own certificate authority. */
  ca?: string;
  /**
   * The environment's proxies, or null to go straight to the server. By
   * default, what Node itself uses: it sets them on its global agents only
   * when asked to (`NODE_USE_ENV_PROXY=1`, `--use-env-proxy`), and Electron's
   * main process does too.
   */
  proxyEnv?: ProxyEnv | null;
};

/**
 * Whether undici 7, the `fetch` in Electron's Node, sent a request for
 * `url` through the proxy, given `NO_PROXY`. Undici 8 reads `NO_PROXY`
 * differently (`*.example.org` no longer covers `example.org`; `*` counts
 * anywhere in the list), so the app keeps the rules it had.
 */
export function proxiedByUndici7(url: URL, noProxy: string): boolean {
  const entries = noProxy
    .split(/[,\s]/)
    .filter(Boolean)
    .map((entry) => {
      const parsed = /^(.+):(\d+)$/.exec(entry);
      return {
        hostname: (parsed?.[1] ?? entry).replace(/^\*?\./, '').toLowerCase(),
        port: parsed ? Number.parseInt(parsed[2] ?? '', 10) : 0,
      };
    });
  if (entries.length === 0) return true;
  if (noProxy === '*') return false;
  const hostname = url.host.replace(/:\d*$/, '').toLowerCase();
  const port = Number.parseInt(url.port, 10) || (url.protocol === 'https:' ? 443 : 80);
  return !entries.some(
    (entry) =>
      (!entry.port || entry.port === port) &&
      (hostname === entry.hostname || hostname.endsWith(`.${entry.hostname}`)),
  );
}

/**
 * A `fetch` for the server's API (#944): HTTP/2 when the server offers it
 * (ALPN), so every request to a server shares one long-lived connection,
 * and HTTP/1.1 otherwise, kept alive as long. Otherwise it is the `fetch`
 * it replaces, Electron's Node one: it keeps no cookies, follows the
 * caller's `redirect`, streams bodies both ways, gives a request up when its
 * signal aborts (over HTTP/2, by resetting only its stream), says it is
 * `node`, and goes through the environment's proxy only when Node does, as
 * undici 7 went. It takes an address, never a `Request`.
 */
export function serverFetch(options: ServerFetchOptions = {}): typeof fetch {
  const { ca, proxyEnv = globalAgent.options.proxyEnv ?? null } = options;
  const settings = {
    allowH2: true,
    keepAliveTimeout: IDLE_CONNECTION_MS,
    // undici offers HTTP/1.1 first otherwise, which a server that takes
    // the client's choice would pick.
    connect: { preferH2: true, ...(ca ? { ca } : {}) },
  };
  const direct = new Agent(settings);
  // Every request it gets goes through the proxy named for its protocol, if
  // any; which go to it is decided here, as undici 7 decided.
  const proxied = proxyEnv
    ? new EnvHttpProxyAgent({
        ...settings,
        httpProxy: proxyEnv.http_proxy ?? proxyEnv.HTTP_PROXY ?? '',
        httpsProxy: proxyEnv.https_proxy ?? proxyEnv.HTTPS_PROXY ?? '',
        noProxy: '',
        // Undici 7 reached a plain-HTTP server through a proxy's tunnel too.
        proxyTunnel: true,
      })
    : null;
  const noProxy = proxyEnv?.no_proxy ?? proxyEnv?.NO_PROXY ?? '';
  const send = async (address: string | URL, init?: RequestInit) => {
    if (typeof address !== 'string' && !(address instanceof URL))
      throw new TypeError('serverFetch takes an address, not a Request');
    const dispatcher: Dispatcher =
      proxied && proxiedByUndici7(new URL(address), noProxy) ? proxied : direct;
    const headers = new Headers(init?.headers);
    if (!headers.has('user-agent')) headers.set('user-agent', 'node');
    // undici's own types, for the same Fetch standard Node's global follows.
    return agentFetch(address, { ...(init as object), headers: [...headers], dispatcher });
  };
  return send as unknown as typeof fetch;
}
