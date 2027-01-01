import { ANSWER_WAIT_HEADER } from '@wikistow/contracts';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test';
import { forward } from '../src/forward.ts';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { proxiedByUndici7, serverFetch } from '../src/server-fetch.ts';
import {
  selfSigned,
  tlsServer,
  tunnelProxy,
  type Handler,
  type TlsServer,
} from './support/tls-server.ts';

const COOKIE = '__Secure-better-auth.session_token=abc.def';

let tls: { key: string; cert: string };
let server: TlsServer | null = null;

beforeAll(async () => {
  tls = await selfSigned();
});

afterEach(async () => {
  await server?.close();
  server = null;
});

/** Answers with the HTTP version it was asked in, and what it was sent. */
const echo: Handler = (request, response) => {
  const chunks: Buffer[] = [];
  request.on('data', (chunk: Buffer) => chunks.push(chunk));
  request.on('end', () => {
    response.setHeader('content-type', 'application/json');
    response.end(
      JSON.stringify({
        version: request.httpVersion,
        method: request.method,
        path: request.url,
        cookie: request.headers.cookie ?? null,
        origin: request.headers.origin ?? null,
        agent: request.headers['user-agent'] ?? null,
        note: request.headers['x-hop-note'] ?? null,
        body: Buffer.concat(chunks).toString(),
      }),
    );
  });
};

async function start(handler: Handler, h2 = true) {
  server = await tlsServer(tls, handler, { h2 });
  return {
    upstream: { origin: server.origin, cookie: COOKIE },
    // Straight to the server, whatever proxy the machine running the tests has.
    send: serverFetch({ ca: tls.cert, proxyEnv: null }),
  };
}

describe('serverFetch', () => {
  it('forwards over HTTP/2, every request on one connection', async () => {
    const { upstream, send } = await start(echo);
    // Sent together before any connection is open, and again once it is.
    for (let burst = 0; burst < 2; burst += 1) {
      const answers = await Promise.all(
        Array.from({ length: 12 }, (_, n) =>
          forward(new Request(`app://wikistow/api/pages?n=${n}`), upstream, send).then(
            ({ response }) => response.json(),
          ),
        ),
      );
      for (const [n, answer] of answers.entries()) {
        expect(answer).toMatchObject({
          version: '2.0',
          method: 'GET',
          path: `/api/pages?n=${n}`,
          cookie: COOKIE,
          origin: upstream.origin,
          // As Node's own `fetch` says, when the page names none.
          agent: 'node',
        });
      }
    }
    expect(server?.connections()).toBe(1);
  });

  it('keeps the connection open between requests a while apart', { timeout: 15_000 }, async () => {
    const { upstream, send } = await start(echo);
    await forward(new Request('app://wikistow/api/me'), upstream, send);
    // Node's own `fetch` closes an idle connection after 4 seconds.
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    const { response } = await forward(new Request('app://wikistow/api/me'), upstream, send);
    expect(await response.json()).toMatchObject({ version: '2.0' });
    expect(server?.connections()).toBe(1);
  });

  it('falls back to HTTP/1.1 for a server without HTTP/2, and keeps its connection', async () => {
    const { upstream, send } = await start(echo, false);
    for (let n = 0; n < 3; n += 1) {
      const { response } = await forward(
        new Request('app://wikistow/api/drafts', { method: 'POST', body: `{"n":${n}}` }),
        upstream,
        send,
      );
      expect(await response.json()).toMatchObject({ version: '1.1', body: `{"n":${n}}` });
      // Until then the finished request may still hold the connection.
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(server?.connections()).toBe(1);
  });

  it('takes only an address, as forward sends', async () => {
    const send = serverFetch({ proxyEnv: null });
    await expect(send(new Request('https://wiki.example.com/api/me'))).rejects.toThrow(TypeError);
  });

  it('sends a request body over HTTP/2, with headers HTTP/2 has no room for dropped', async () => {
    const { upstream, send } = await start(echo);
    const body = JSON.stringify({ text: 'x'.repeat(200_000) });
    const { response } = await forward(
      new Request('app://wikistow/api/drafts', {
        method: 'PUT',
        // The page's connection's own headers, which HTTP/2 refuses.
        headers: {
          'content-type': 'application/json',
          connection: 'keep-alive, x-hop-note',
          'x-hop-note': 'for the next hop only',
          'keep-alive': 'timeout=5',
          'proxy-connection': 'keep-alive',
          te: 'gzip',
          upgrade: 'h2c',
        },
        body,
      }),
      upstream,
      send,
    );
    expect(await response.json()).toMatchObject({
      version: '2.0',
      method: 'PUT',
      body,
      note: null,
    });
  });

  /**
   * Handed over whole, a file counts against the 10 MB a connection of
   * Electron's Node may hold, which then refuses every answer (#1940). These
   * tests' Node doesn't: `large-file.spec.ts` shows it in the app.
   */
  it('hands a file over only as the server takes it, and whole in the end', async () => {
    let arrived = () => {};
    const held = new Promise<void>((resolve) => (arrived = resolve));
    let read = () => {};
    const { upstream, send } = await start((request, response) => {
      if (request.method !== 'PUT') return echo(request, response);
      arrived();
      read = () => {
        let bytes = 0;
        request.on('data', (chunk: Buffer) => (bytes += chunk.length));
        request.on('end', () => response.end(`${bytes} of ${request.headers['content-length']}`));
      };
    });
    let handed = 0;
    const sent = (message: unknown) => {
      handed += (message as { chunk: Uint8Array }).chunk.byteLength;
    };
    subscribe('undici:request:bodyChunkSent', sent);
    try {
      const size = 12 * 1024 * 1024;
      const upload = forward(
        new Request('app://wikistow/api/blobs', { method: 'PUT', body: new Uint8Array(size) }),
        upstream,
        send,
      );
      await held;
      // Another request goes there and back meanwhile.
      const { response } = await forward(new Request('app://wikistow/api/me'), upstream, send);
      expect(await response.json()).toMatchObject({ version: '2.0' });
      expect(handed).toBeGreaterThan(0);
      expect(handed).toBeLessThan(1024 * 1024);
      read();
      expect(await (await upload).response.text()).toBe(`${size} of ${size}`);
      expect(handed).toBe(size);
    } finally {
      unsubscribe('undici:request:bodyChunkSent', sent);
    }
  });

  it('streams an answer as the server sends it', async () => {
    let finish = () => {};
    const { upstream, send } = await start((_request, response) => {
      response.setHeader('content-type', 'text/event-stream');
      response.write('first\n');
      finish = () => response.end('second\n');
    });
    const { response } = await forward(new Request('app://wikistow/api/changes'), upstream, send);
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    expect((await reader.read()).value).toBe('first\n');
    finish();
    expect((await reader.read()).value).toBe('second\n');
    expect((await reader.read()).done).toBe(true);
  });

  it('gives up a request the page abandons, keeping the connection for the next', async () => {
    const arrived = vi.fn();
    const closed = vi.fn();
    const { upstream, send } = await start((request, response) => {
      if (request.url === '/api/slow') {
        arrived();
        response.on('close', closed);
        return;
      }
      echo(request, response);
    });
    const page = new AbortController();
    const slow = forward(
      new Request('app://wikistow/api/slow', { signal: page.signal }),
      upstream,
      send,
    );
    await vi.waitFor(() => expect(arrived).toHaveBeenCalled());
    page.abort();
    await expect(slow).rejects.toBeDefined();
    await vi.waitFor(() => expect(closed).toHaveBeenCalled());

    // A read past its wait is given up the same way (#788).
    const waited = forward(
      new Request('app://wikistow/api/slow', { headers: { [ANSWER_WAIT_HEADER]: '50' } }),
      upstream,
      send,
    );
    await expect(waited).rejects.toMatchObject({ name: 'TimeoutError' });
    await vi.waitFor(() => expect(closed).toHaveBeenCalledTimes(2));

    const { response } = await forward(new Request('app://wikistow/api/me'), upstream, send);
    expect(await response.json()).toMatchObject({ version: '2.0' });
    expect(server?.connections()).toBe(1);
  });

  it('stops an answer the page stops reading', async () => {
    const closed = vi.fn();
    const { upstream, send } = await start((_request, response) => {
      response.on('close', closed);
      response.write('first\n');
    });
    const { response } = await forward(new Request('app://wikistow/api/changes'), upstream, send);
    const reader = response.body!.getReader();
    await reader.read();
    await reader.cancel();
    await vi.waitFor(() => expect(closed).toHaveBeenCalled());
  });
});

describe('serverFetch through a proxy', () => {
  it('tunnels to a plain-HTTP server, and leaves out what NO_PROXY names', async () => {
    const plain = createServer((_request, response) => response.end('plain'));
    await new Promise<void>((resolve) => plain.listen(0, '127.0.0.1', resolve));
    const { port } = plain.address() as AddressInfo;
    const proxy = await tunnelProxy();
    try {
      // Through a tunnel, as Electron's own `fetch` (undici 7) went.
      const proxied = serverFetch({ proxyEnv: { HTTP_PROXY: proxy.url } });
      expect(await (await proxied(`http://127.0.0.1:${port}/`)).text()).toBe('plain');
      expect(proxy.tunnels()).toBe(1);
      // `*.127.0.0.1` covers 127.0.0.1 itself, as it did for undici 7.
      const left = serverFetch({ proxyEnv: { HTTP_PROXY: proxy.url, NO_PROXY: '*.127.0.0.1' } });
      expect(await (await left(`http://127.0.0.1:${port}/`)).text()).toBe('plain');
      expect(proxy.tunnels()).toBe(1);
    } finally {
      plain.closeAllConnections();
      await new Promise((resolve) => plain.close(resolve));
      await proxy.close();
    }
  });

  it('reads NO_PROXY as undici 7 did', () => {
    const proxied = (url: string, noProxy: string) => proxiedByUndici7(new URL(url), noProxy);
    expect(proxied('https://wiki.example.org/', '')).toBe(true);
    expect(proxied('https://wiki.example.org/', '*')).toBe(false);
    // `*` counts only on its own.
    expect(proxied('https://wiki.example.org/', 'internal.example,*')).toBe(true);
    expect(proxied('https://wiki.example.org/', ' * ')).toBe(true);
    for (const entry of ['example.org', '.example.org', '*.example.org']) {
      expect(proxied('https://example.org/', entry)).toBe(false);
      expect(proxied('https://wiki.example.org/', entry)).toBe(false);
      expect(proxied('https://wikiexample.org/', entry)).toBe(true);
    }
    expect(proxied('https://wiki.example.org/', 'example.org:443')).toBe(false);
    expect(proxied('https://wiki.example.org:8443/', 'example.org:443')).toBe(true);
    expect(proxied('http://[::1]:3000/', '[::1]')).toBe(false);
    expect(proxied('http://[::1]:3000/', '::1')).toBe(true);
  });
});
