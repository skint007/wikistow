import { Agent, EnvHttpProxyAgent, fetch as agentFetch } from 'undici';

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

/** Tests' own certificate authority, environment and Node options. */
export type ServerFetchOptions = {
  ca?: string;
  env?: Record<string, string | undefined>;
  execArgv?: readonly string[];
};

/**
 * Whether Node's own `fetch` uses the proxy the environment names, decided
 * as Node decides it: the last `--use-env-proxy` or `--no-use-env-proxy` in
 * `NODE_OPTIONS` and then the command line, or else `NODE_USE_ENV_PROXY=1`.
 */
export function usesEnvProxy(
  env: Record<string, string | undefined>,
  execArgv: readonly string[],
): boolean {
  const options = (env['NODE_OPTIONS'] ?? '')
    .split(/\s+/)
    .map((option) => option.replace(/^(["'])(.*)\1$/, '$2'));
  const flags = [...options, ...execArgv].filter(
    (option) => option === '--use-env-proxy' || option === '--no-use-env-proxy',
  );
  const last = flags.at(-1);
  return last ? last === '--use-env-proxy' : env['NODE_USE_ENV_PROXY'] === '1';
}

/**
 * The proxies `env` names, as Electron's Node `fetch` (undici 7) read them.
 * Each is given, empty when unnamed, so undici never reads `process.env`
 * instead. Undici 7 took `*.example.org` in `NO_PROXY` to cover
 * `example.org` too, where undici 8 covers only its subdomains, so the
 * domain is named as well.
 */
function proxies(env: Record<string, string | undefined>) {
  const noProxy = (env['no_proxy'] ?? env['NO_PROXY'] ?? '')
    .split(/[,\s]/)
    .flatMap((entry) => (entry.startsWith('*.') ? [entry, entry.slice(2)] : [entry]))
    .join(',');
  return {
    httpProxy: env['http_proxy'] ?? env['HTTP_PROXY'] ?? '',
    httpsProxy: env['https_proxy'] ?? env['HTTPS_PROXY'] ?? '',
    noProxy,
    // Undici 7 reached a plain-HTTP server through a proxy's tunnel too.
    proxyTunnel: true,
  };
}

/**
 * A `fetch` for the server's API (#944): HTTP/2 when the server offers it
 * (ALPN), so every request to a server shares one long-lived connection,
 * and HTTP/1.1 otherwise, kept alive as long. Otherwise it is Node's
 * `fetch`: it keeps no cookies, follows the caller's `redirect`, streams
 * bodies both ways, and gives a request up when its signal aborts (over
 * HTTP/2, by resetting only its stream). It takes an address, never a
 * `Request`. Like Node's `fetch`, it goes through the proxy `HTTPS_PROXY` or
 * `HTTP_PROXY` names only when Node is asked to (`NODE_USE_ENV_PROXY=1` or
 * `--use-env-proxy`).
 */
export function serverFetch(options: ServerFetchOptions = {}): typeof fetch {
  const { ca, env = process.env, execArgv = process.execArgv } = options;
  const settings = {
    allowH2: true,
    keepAliveTimeout: IDLE_CONNECTION_MS,
    // undici offers HTTP/1.1 first otherwise, which a server that takes
    // the client's choice would pick.
    connect: { preferH2: true, ...(ca ? { ca } : {}) },
  };
  const dispatcher = usesEnvProxy(env, execArgv)
    ? new EnvHttpProxyAgent({ ...settings, ...proxies(env) })
    : new Agent(settings);
  const send = (address: string | URL, init?: RequestInit) => {
    if (typeof address !== 'string' && !(address instanceof URL))
      return Promise.reject(new TypeError('serverFetch takes an address, not a Request'));
    // undici's own types, for the same Fetch standard Node's global follows.
    return agentFetch(address, { ...(init as object), dispatcher });
  };
  return send as unknown as typeof fetch;
}
