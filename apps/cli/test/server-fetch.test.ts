import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterEach, beforeAll, describe, expect, it } from 'vite-plus/test';
import { serverFetch } from '../src/server-fetch.ts';
// The desktop app's test servers: the CLI sends to the server as it does.
import {
  selfSigned,
  tlsServer,
  tunnelProxy,
  type Handler,
  type TlsServer,
} from '../../desktop/test/support/tls-server.ts';

let tls: { key: string; cert: string };
let server: TlsServer | null = null;

beforeAll(async () => {
  tls = await selfSigned();
});

afterEach(async () => {
  await server?.close();
  server = null;
});

const version: Handler = (request, response) => {
  request.resume();
  request.on('end', () => response.end(request.httpVersion));
};

describe('serverFetch', () => {
  it('sends requests sent together over one HTTP/2 connection', async () => {
    server = await tlsServer(tls, version);
    const send = serverFetch({ ca: tls.cert, proxyEnv: null });
    const answers = await Promise.all(
      Array.from({ length: 8 }, (_, n) =>
        send(`${server!.origin}/api/blobs/${n}`, {
          method: 'PUT',
          body: new Uint8Array(n * 10_000),
          redirect: 'error',
        }).then((response) => response.text()),
      ),
    );
    expect(answers).toEqual(Array.from({ length: 8 }, () => '2.0'));
    expect(server.connections()).toBe(1);
  });

  it('falls back to HTTP/1.1 for a server without HTTP/2', async () => {
    server = await tlsServer(tls, version, { h2: false });
    const send = serverFetch({ ca: tls.cert, proxyEnv: null });
    const response = await send(`${server.origin}/api/installation`, { redirect: 'error' });
    expect(await response.text()).toBe('1.1');
  });
});

/**
 * Run a Node process that sends one request to `address` with `serverFetch`,
 * as the CLI does, with the given Node options and environment (none of the
 * test runner's proxy settings), and give back what it was answered.
 */
async function sendFromNode(address: string, options: string[], env: Record<string, string>) {
  // A URL, which the child imports on any system (a Windows path would not do).
  const module = new URL('../src/server-fetch.ts', import.meta.url).href;
  const script = `
    const { serverFetch } = await import(process.argv[1]);
    const send = serverFetch({ ca: process.env.TEST_CA });
    console.log(await (await send(process.argv[2], {})).text());
  `;
  const kept = Object.entries(process.env).filter(
    ([name]) => !/^(https?_proxy|no_proxy|node_use_env_proxy|node_options)$/i.test(name),
  );
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [...options, '--input-type=module', '-e', script, module, address],
    { env: { ...Object.fromEntries(kept), TEST_CA: tls.cert, ...env }, timeout: 15_000 },
  );
  return stdout.trim();
}

describe('serverFetch in a command', () => {
  it('lets the command exit with the connection still open', { timeout: 20_000 }, async () => {
    server = await tlsServer(tls, version);
    // The connection stays open 60 s (`IDLE_CONNECTION_MS`): a process it
    // kept running would be stopped at the 15 s `sendFromNode` gives it.
    expect(await sendFromNode(`${server.origin}/api/installation`, [], {})).toBe('2.0');
  });

  it(
    'goes through the proxy the environment names when Node does',
    { timeout: 30_000 },
    async () => {
      server = await tlsServer(tls, version);
      const proxy = await tunnelProxy();
      const address = `${server.origin}/api/installation`;
      const named = { HTTPS_PROXY: proxy.url };
      try {
        // Named but not asked for: straight to the server, as Node's own `fetch` goes.
        expect(await sendFromNode(address, [], named)).toBe('2.0');
        expect(proxy.tunnels()).toBe(0);
        // Asked for, however Node is asked: the proxy, still HTTP/2 inside its tunnel.
        expect(await sendFromNode(address, [], { ...named, NODE_USE_ENV_PROXY: '1' })).toBe('2.0');
        expect(await sendFromNode(address, ['--use_env_proxy'], named)).toBe('2.0');
        expect(proxy.tunnels()).toBe(2);
        // And not when told otherwise after.
        const unasked = { ...named, NODE_OPTIONS: '--use-env-proxy' };
        expect(await sendFromNode(address, ['--no-use-env-proxy'], unasked)).toBe('2.0');
        expect(proxy.tunnels()).toBe(2);
      } finally {
        await proxy.close();
      }
    },
  );
});
