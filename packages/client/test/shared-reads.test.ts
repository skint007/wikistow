import { describe, expect, it } from 'vite-plus/test';
import { structureRoutes } from '@wikistow/contracts';
import { createApiClient, shareReads, type Fetch } from '../src/index.ts';

// Each request sent, answered when the test says.
function server() {
  const sent: {
    url: string;
    method: string;
    answer: (status?: number, type?: string) => void;
    fail: () => void;
  }[] = [];
  const send: Fetch = (url, init) =>
    new Promise((resolve, reject) => {
      const n = sent.filter((s) => s.url === url).length + 1;
      sent.push({
        url,
        method: init.method ?? 'GET',
        answer: (status = 200, type = 'application/json') =>
          resolve(
            new Response(status === 204 ? null : JSON.stringify({ url, n }), {
              status,
              headers: { 'content-type': type },
            }),
          ),
        fail: () => reject(new TypeError('Failed to fetch')),
      });
    });
  return { sent, send };
}

const SPACES = '/api/spaces';
const OWNERS = '/api/spaces/s1/owners';
const get: RequestInit = { method: 'GET' };
const body = async (response: Promise<Response>) => (await response).json();

describe('shared reads', () => {
  it('sends one request for a read asked for again while it is on its way', async () => {
    const { sent, send } = server();
    const { shared } = shareReads(send);
    const first = shared(SPACES, get);
    const second = shared(SPACES, get);
    await Promise.resolve();
    expect(sent).toHaveLength(1);
    sent[0]!.answer();
    // Each caller reads an answer of its own.
    expect(await body(first)).toEqual({ url: SPACES, n: 1 });
    expect(await body(second)).toEqual({ url: SPACES, n: 1 });
  });

  it('shares an answer until its time is up, and only for the same address', async () => {
    const { sent, send } = server();
    let now = 0;
    const { shared } = shareReads(send, { ms: 5_000, now: () => now });
    const first = shared(SPACES, get);
    await Promise.resolve();
    sent[0]!.answer();
    await first;
    now = 4_999;
    expect(await body(shared(SPACES, get))).toEqual({ url: SPACES, n: 1 });
    void shared(OWNERS, get);
    void shared(`${SPACES}?x=1`, get);
    now = 5_000;
    void shared(SPACES, get);
    await Promise.resolve();
    expect(sent.map((s) => s.url)).toEqual([SPACES, OWNERS, `${SPACES}?x=1`, SPACES]);
  });

  it('gives a shared read no answer older than one read from the server before it', async () => {
    const { sent, send } = server();
    const { fetch, shared } = shareReads(send);
    // A shared answer, then the same read from the server, as owner work
    // reads a space's owners while the app shows the ones it read before.
    const shown = shared(OWNERS, get);
    await Promise.resolve();
    sent[0]!.answer();
    await shown;
    const fresh = fetch(OWNERS, get);
    const after = shared(OWNERS, get);
    await Promise.resolve();
    expect(sent).toHaveLength(2);
    sent[1]!.answer();
    // Each reads the server's answer whole.
    expect(await body(fresh)).toEqual({ url: OWNERS, n: 2 });
    expect(await body(after)).toEqual({ url: OWNERS, n: 2 });
    expect(await body(shared(OWNERS, get))).toEqual({ url: OWNERS, n: 2 });
  });

  it('gives a shared read no answer asked for before a read from the server', async () => {
    const { sent, send } = server();
    const { fetch, shared } = shareReads(send);
    const before = shared(OWNERS, get);
    await Promise.resolve();
    const fresh = fetch(OWNERS, get);
    const after = shared(OWNERS, get);
    await Promise.resolve();
    sent[0]!.answer();
    expect(await body(before)).toEqual({ url: OWNERS, n: 1 });
    sent[1]!.answer();
    expect(await body(fresh)).toEqual({ url: OWNERS, n: 2 });
    expect(await body(after)).toEqual({ url: OWNERS, n: 2 });
  });

  it('reads afresh after a read from the server given a signal, never sharing it', async () => {
    const { sent, send } = server();
    const { fetch, shared } = shareReads(send);
    const shown = shared(OWNERS, get);
    await Promise.resolve();
    sent[0]!.answer();
    await shown;
    const stop = new AbortController();
    void fetch(OWNERS, { ...get, signal: stop.signal });
    const after = shared(OWNERS, get);
    await Promise.resolve();
    expect(sent).toHaveLength(3);
    sent[2]!.answer();
    expect(await body(after)).toEqual({ url: OWNERS, n: 3 });
  });

  it('reads afresh after a write, whether it is on its way or answered', async () => {
    const { sent, send } = server();
    const { fetch, shared } = shareReads(send);
    const before = shared(SPACES, get);
    await Promise.resolve();
    const write = fetch(SPACES, { method: 'POST' });
    await Promise.resolve();
    // Asked while the write is on its way: not the answer asked for before it.
    const during = shared(SPACES, get);
    await Promise.resolve();
    sent[0]!.answer();
    await before;
    sent[1]!.answer(201);
    await write;
    sent[2]!.answer();
    await during;
    // Asked once the write is answered: not the one asked for while it was on its way.
    void shared(SPACES, get);
    await Promise.resolve();
    expect(sent.map((s) => `${s.method} ${s.url}`)).toEqual([
      `GET ${SPACES}`,
      `POST ${SPACES}`,
      `GET ${SPACES}`,
      `GET ${SPACES}`,
    ]);
  });

  it('reads afresh once told to forget, and never shares a read sent as a POST', async () => {
    const { sent, send } = server();
    const { fetch, shared, forget } = shareReads(send, {
      reads: (path, init) => (init.method ?? 'GET') === 'GET' || path === '/api/revisions',
    });
    const first = shared(SPACES, get);
    await Promise.resolve();
    sent[0]!.answer();
    await first;
    // A read sent as a POST changes nothing: the answer is still shared.
    void fetch('/api/revisions', { method: 'POST' });
    expect(await body(shared(SPACES, get))).toEqual({ url: SPACES, n: 1 });
    forget();
    void shared(SPACES, get);
    await Promise.resolve();
    expect(sent.map((s) => s.url)).toEqual([SPACES, '/api/revisions', SPACES]);
  });

  it('keeps no failure, and no answer that is not a success in JSON, past those waiting for it', async () => {
    const { sent, send } = server();
    const { shared } = shareReads(send);
    const failing = [shared(SPACES, get), shared(SPACES, get)];
    await Promise.resolve();
    sent[0]!.fail();
    for (const failed of failing) await expect(failed).rejects.toThrow('Failed to fetch');
    const refused = [shared(SPACES, get), shared(SPACES, get)];
    await Promise.resolve();
    sent[1]!.answer(503);
    for (const answer of refused) expect((await answer).status).toBe(503);
    // A proxy's page, not the API's JSON, as a server that moved gives.
    const proxied = shared(SPACES, get);
    await Promise.resolve();
    sent[2]!.answer(200, 'text/html');
    await proxied;
    void shared(SPACES, get);
    await Promise.resolve();
    expect(sent).toHaveLength(4);
  });

  it('shares no request given an abort signal, and none asked through fetch', async () => {
    const { sent, send } = server();
    const { fetch, shared } = shareReads(send);
    const signal = new AbortController().signal;
    void shared(SPACES, { ...get, signal });
    void shared(SPACES, { ...get, signal });
    // A read the caller acts on asks the server, and takes nothing shared.
    void shared(OWNERS, get);
    void fetch(OWNERS, get);
    void fetch(OWNERS, get);
    await Promise.resolve();
    expect(sent.map((s) => s.url)).toEqual([SPACES, SPACES, OWNERS, OWNERS, OWNERS]);
  });

  it('shares only the calls asked to share', async () => {
    const { sent, send } = server();
    const { fetch, shared } = shareReads(send);
    const api = createApiClient({ fetch, shared });
    const calls = [
      api.call(structureRoutes.listSpaces, {}, { shared: true }),
      api.call(structureRoutes.listSpaces, {}, { shared: true }),
      api.call(structureRoutes.listSpaces),
    ];
    await Promise.resolve();
    expect(sent).toHaveLength(2);
    for (const request of sent) request.answer();
    // The fake's answers aren't a space list; only how many were sent matters.
    for (const call of calls) await expect(call).rejects.toThrow();
  });
});
