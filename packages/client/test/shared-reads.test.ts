import { describe, expect, it } from 'vite-plus/test';
import { ownerRoutes, structureRoutes } from '@wikistow/contracts';
import { shareReads, type Fetch } from '../src/index.ts';

// Each request sent, answered when the test says.
function server() {
  const sent: {
    url: string;
    method: string;
    answer: (status?: number) => void;
    fail: () => void;
  }[] = [];
  const send: Fetch = (url, init) =>
    new Promise((resolve, reject) => {
      const n = sent.filter((s) => s.url === url).length + 1;
      sent.push({
        url,
        method: init.method ?? 'GET',
        answer: (status = 200) =>
          resolve(new Response(status === 204 ? null : JSON.stringify({ url, n }), { status })),
        fail: () => reject(new TypeError('Failed to fetch')),
      });
    });
  return { sent, send };
}

const SPACES = '/api/spaces';
const OWNERS = '/api/spaces/s1/owners';
const routes = [structureRoutes.listSpaces, ownerRoutes.owners];
const get: RequestInit = { method: 'GET' };
const body = async (response: Promise<Response>) => (await response).json();

describe('shared reads', () => {
  it('sends one request for a read asked for again while it is on its way', async () => {
    const { sent, send } = server();
    const { fetch } = shareReads(send, { routes });
    const first = fetch(SPACES, get);
    const second = fetch(SPACES, get);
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
    const { fetch } = shareReads(send, { routes, ms: 5_000, now: () => now });
    const first = fetch(SPACES, get);
    await Promise.resolve();
    sent[0]!.answer();
    await first;
    now = 4_999;
    expect(await body(fetch(SPACES, get))).toEqual({ url: SPACES, n: 1 });
    void fetch(OWNERS, get);
    void fetch(`${SPACES}?x=1`, get);
    now = 5_000;
    void fetch(SPACES, get);
    await Promise.resolve();
    expect(sent.map((s) => s.url)).toEqual([SPACES, OWNERS, `${SPACES}?x=1`, SPACES]);
  });

  it('reads afresh after a write, whether it is on its way or answered', async () => {
    const { sent, send } = server();
    const { fetch } = shareReads(send, { routes });
    const before = fetch(SPACES, get);
    await Promise.resolve();
    const write = fetch(SPACES, { method: 'POST' });
    await Promise.resolve();
    // Asked while the write is on its way: not the answer asked for before it.
    const during = fetch(SPACES, get);
    await Promise.resolve();
    sent[0]!.answer();
    await before;
    sent[1]!.answer(201);
    await write;
    sent[2]!.answer();
    await during;
    // Asked once the write is answered: not the one asked for while it was on its way.
    void fetch(SPACES, get);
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
    const { fetch, forget } = shareReads(send, {
      routes,
      reads: (path, init) => (init.method ?? 'GET') === 'GET' || path === '/api/revisions',
    });
    const first = fetch(SPACES, get);
    await Promise.resolve();
    sent[0]!.answer();
    await first;
    // A read sent as a POST changes nothing: the answer is still shared.
    void fetch('/api/revisions', { method: 'POST' });
    expect(await body(fetch(SPACES, get))).toEqual({ url: SPACES, n: 1 });
    forget();
    void fetch(SPACES, get);
    await Promise.resolve();
    expect(sent.map((s) => s.url)).toEqual([SPACES, '/api/revisions', SPACES]);
  });

  it('keeps no failure, and no answer that is not a success, past those waiting for it', async () => {
    const { sent, send } = server();
    const { fetch } = shareReads(send, { routes });
    const failing = [fetch(SPACES, get), fetch(SPACES, get)];
    await Promise.resolve();
    sent[0]!.fail();
    for (const failed of failing) await expect(failed).rejects.toThrow('Failed to fetch');
    const refused = [fetch(SPACES, get), fetch(SPACES, get)];
    await Promise.resolve();
    sent[1]!.answer(503);
    for (const answer of refused) expect((await answer).status).toBe(503);
    void fetch(SPACES, get);
    await Promise.resolve();
    expect(sent).toHaveLength(3);
  });

  it('shares no request given an abort signal, nor one of another route', async () => {
    const { sent, send } = server();
    const { fetch } = shareReads(send, { routes });
    const signal = new AbortController().signal;
    void fetch(SPACES, { ...get, signal });
    void fetch(SPACES, { ...get, signal });
    void fetch('/api/me', get);
    void fetch('/api/me', get);
    await Promise.resolve();
    expect(sent.map((s) => s.url)).toEqual([SPACES, SPACES, '/api/me', '/api/me']);
  });
});
