import type { Fetch } from '@wikistow/client';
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

/** Tests' own certificate authority, environment and Node options. */
export type ServerFetchOptions = {
  ca?: string;
  env?: Record<string, string | undefined>;
  execArgv?: readonly string[];
};

/** Whether Node's own `fetch` would use the proxy the environment names. */
function usesEnvProxy(env: Record<string, string | undefined>, execArgv: readonly string[]) {
  const flag = (args: readonly string[]) => args.includes('--use-env-proxy');
  return (
    env['NODE_USE_ENV_PROXY'] === '1' ||
    flag(execArgv) ||
    flag((env['NODE_OPTIONS'] ?? '').split(/\s+/))
  );
}

/** The proxies `env` names, as Node's `fetch` reads them. */
function proxies(env: Record<string, string | undefined>) {
  const named = {
    httpProxy: env['http_proxy'] ?? env['HTTP_PROXY'],
    httpsProxy: env['https_proxy'] ?? env['HTTPS_PROXY'],
    noProxy: env['no_proxy'] ?? env['NO_PROXY'],
  };
  return Object.fromEntries(Object.entries(named).filter(([, value]) => value !== undefined));
}

/**
 * A `fetch` for the server's API (#944): HTTP/2 when the server offers it
 * (ALPN), so the requests a command sends together (an export's files, an
 * import's attachments) share one long-lived connection, and HTTP/1.1
 * otherwise, kept alive as long. Idle connections don't keep the process
 * running. Like Node's `fetch`, it goes through the proxy `HTTPS_PROXY` or
 * `HTTP_PROXY` names only when Node is asked to (`NODE_USE_ENV_PROXY=1` or
 * `--use-env-proxy`).
 */
export function serverFetch(options: ServerFetchOptions = {}): Fetch {
  const { ca, env = process.env, execArgv = process.execArgv } = options;
  const settings = {
    allowH2: true,
    keepAliveTimeout: IDLE_CONNECTION_MS,
    ...(ca ? { connect: { ca } } : {}),
  };
  const dispatcher = usesEnvProxy(env, execArgv)
    ? new EnvHttpProxyAgent({ ...settings, ...proxies(env) })
    : new Agent(settings);
  // undici's own types for the same Fetch standard Node's global follows.
  return ((url: string, init: RequestInit) =>
    agentFetch(url, { ...(init as object), dispatcher })) as unknown as Fetch;
}
