import { ANSWER_WAIT_HEADER } from '@wikistow/contracts';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test';
import { forward } from '../src/forward.ts';
import { serverFetch } from '../src/server-fetch.ts';
import { selfSigned, tlsServer, type Handler, type TlsServer } from './support/tls-server.ts';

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
        body: Buffer.concat(chunks).toString(),
      }),
    );
  });
};

async function start(handler: Handler, h2 = true) {
  server = await tlsServer(tls, handler, { h2 });
  return {
    upstream: { origin: server.origin, cookie: COOKIE },
    send: serverFetch({ ca: tls.cert }),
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
    const send = serverFetch();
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
          connection: 'keep-alive',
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
    expect(await response.json()).toMatchObject({ version: '2.0', method: 'PUT', body });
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
