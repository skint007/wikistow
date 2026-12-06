import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeAll, describe, expect, it } from 'vite-plus/test';
import { serverFetch } from '../src/server-fetch.ts';
// The desktop app's test servers: the CLI sends to the server as it does.
import {
  selfSigned,
  tlsServer,
  type Handler,
  type TlsServer,
} from '../../desktop/test/support/tls-server.ts';

let tls: { key: string; cert: string };
let server: TlsServer | null = null;

beforeAll(() => {
  tls = selfSigned();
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
    const send = serverFetch({ ca: tls.cert });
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
    const send = serverFetch({ ca: tls.cert });
    const response = await send(`${server.origin}/api/installation`, { redirect: 'error' });
    expect(await response.text()).toBe('1.1');
  });

  it('lets the command exit with the connection still open', { timeout: 20_000 }, async () => {
    server = await tlsServer(tls, version);
    const module = fileURLToPath(new URL('../src/server-fetch.ts', import.meta.url));
    const script = `
      const { serverFetch } = await import(process.argv[1]);
      const send = serverFetch({ ca: process.env.TEST_CA });
      console.log(await (await send(process.argv[2], {})).text());
    `;
    const started = Date.now();
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ['--input-type=module', '-e', script, module, `${server.origin}/api/installation`],
      { env: { ...process.env, TEST_CA: tls.cert }, timeout: 15_000 },
    );
    expect(stdout.trim()).toBe('2.0');
    // Well before the connection would close on its own.
    expect(Date.now() - started).toBeLessThan(10_000);
  });
});
