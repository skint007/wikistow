import { describe, expect, it } from 'vite-plus/test';
import { structureRoutes } from '@wikistow/contracts';
import { createApiClient, shareReads, type Fetch } from '../src/index.ts';

// Each request sent, answered when the test says; one whose signal aborts
// fails as fetch does.
function server() {
  const sent: {
    url: string;
    method: string;
    signal: AbortSignal | null;
    answer: (status?: number) => void;
    fail: () => void;
  }[] = [];
  const send: Fetch = (url, init) =>
    new Promise((resolve, reject) => {
      const n = sent.filter((s) => s.url === url).length + 1;
      const signal = init.signal ?? null;
      signal?.addEventListener('abort', () => reject(signal.reason));
      sent.push({
        url,
        method: init.method ?? 'GET',
        signal,
        answer: (status = 200) =>
          resolve(
            new Response(status === 204 ? null : JSON.stringify({ url, n }), {
              status,
              headers: { 'content-type': 'application/json' },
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
// Long enough for a request to be sent, or a settled one let go.
const turn = () => new Promise((resolve) => setTimeout(resolve));

describe('shared reads', () => {
  it('joins a read asked for again while it is on its way', async () => {
    const { sent, send } = server();
    const { shared } = shareReads(send);
    const first = shared(SPACES, get);
    const second = shared(SPACES, get);
    await turn();
    expect(sent).toHaveLength(1);
    sent[0]!.answer();
    // Each caller reads an answer of its own.
    expect(await body(first)).toEqual({ url: SPACES, n: 1 });
    expect(await body(second)).toEqual({ url: SPACES, n: 1 });
  });

  it('asks again once the read is answered: no answer outlives its request', async () => {
    const { sent, send } = server();
    const { shared } = shareReads(send);
    const first = shared(SPACES, get);
    await turn();
    sent[0]!.answer();
    await first;
    const second = shared(SPACES, get);
    await turn();
    expect(sent).toHaveLength(2);
    sent[1]!.answer();
    expect(await body(second)).toEqual({ url: SPACES, n: 2 });
  });

  it('joins only a read of the same address', async () => {
    const { sent, send } = server();
    const { shared } = shareReads(send);
    void shared(SPACES, get);
    void shared(OWNERS, get);
    void shared(`${SPACES}?x=1`, get);
    void shared(SPACES, get);
    await turn();
    expect(sent.map((s) => s.url)).toEqual([SPACES, OWNERS, `${SPACES}?x=1`]);
  });

  it('gives a failure, or an answer that isn’t a success, to every caller that joined, and no later one', async () => {
    const { sent, send } = server();
    const { shared } = shareReads(send);
    const failing = [shared(SPACES, get), shared(SPACES, get)];
    await turn();
    sent[0]!.fail();
    for (const failed of failing) await expect(failed).rejects.toThrow('Failed to fetch');
    const refused = [shared(SPACES, get), shared(SPACES, get)];
    await turn();
    sent[1]!.answer(503);
    for (const answer of refused) expect((await answer).status).toBe(503);
    void shared(SPACES, get);
    await turn();
    expect(sent).toHaveLength(3);
  });

  it('lets one caller give up without giving up the read for the others', async () => {
    const { sent, send } = server();
    const { shared } = shareReads(send);
    const stop = new AbortController();
    const leaving = shared(SPACES, { ...get, signal: stop.signal });
    const staying = shared(SPACES, get);
    await turn();
    // Sent with a signal of its own, not the caller's.
    expect(sent[0]!.signal).not.toBe(stop.signal);
    stop.abort();
    await expect(leaving).rejects.toMatchObject({ name: 'AbortError' });
    expect(sent[0]!.signal!.aborted).toBe(false);
    sent[0]!.answer();
    expect(await body(staying)).toEqual({ url: SPACES, n: 1 });
  });

  it('gives up the read once every caller has, and asks afresh for the next', async () => {
    const { sent, send } = server();
    const { shared } = shareReads(send);
    const stops = [new AbortController(), new AbortController()];
    const reads = stops.map((stop) => shared(SPACES, { ...get, signal: stop.signal }));
    await turn();
    stops[0]!.abort();
    expect(sent[0]!.signal!.aborted).toBe(false);
    stops[1]!.abort();
    expect(sent[0]!.signal!.aborted).toBe(true);
    for (const read of reads) await expect(read).rejects.toMatchObject({ name: 'AbortError' });
    // Nobody given an abort they didn't ask for: the next read is sent anew.
    const next = shared(SPACES, get);
    await turn();
    expect(sent).toHaveLength(2);
    sent[1]!.answer();
    expect(await body(next)).toEqual({ url: SPACES, n: 2 });
  });

  it('sends nothing for a caller that gave up before asking', async () => {
    const { sent, send } = server();
    const { shared } = shareReads(send);
    await expect(shared(SPACES, { ...get, signal: AbortSignal.abort() })).rejects.toMatchObject({
      name: 'AbortError',
    });
    await turn();
    expect(sent).toHaveLength(0);
  });

  it('joins no read sent before a write, whether it is on its way or answered', async () => {
    const { sent, send } = server();
    const { fetch, shared } = shareReads(send);
    const before = shared(SPACES, get);
    await turn();
    const write = fetch(SPACES, { method: 'POST' });
    await turn();
    // Asked while the write is on its way: not the read sent before it.
    const during = shared(SPACES, get);
    await turn();
    sent[1]!.answer(201);
    await write;
    // Asked once the write is answered: not the one sent while it was on its way.
    void shared(SPACES, get);
    await turn();
    expect(sent.map((s) => `${s.method} ${s.url}`)).toEqual([
      `GET ${SPACES}`,
      `POST ${SPACES}`,
      `GET ${SPACES}`,
      `GET ${SPACES}`,
    ]);
    sent[0]!.answer();
    sent[2]!.answer();
    expect(await body(before)).toEqual({ url: SPACES, n: 1 });
    expect(await body(during)).toEqual({ url: SPACES, n: 3 });
  });

  it('joins no read sent before it was told to forget, and a read sent as a POST forgets nothing', async () => {
    const { sent, send } = server();
    const { fetch, shared, forget } = shareReads(send, {
      reads: (path, init) => (init.method ?? 'GET') === 'GET' || path === '/api/revisions',
    });
    void shared(SPACES, get);
    await turn();
    void fetch('/api/revisions', { method: 'POST' });
    void shared(SPACES, get);
    await turn();
    forget();
    void shared(SPACES, get);
    await turn();
    expect(sent.map((s) => s.url)).toEqual([SPACES, '/api/revisions', SPACES]);
  });

  it('never joins nor is joined by a read through fetch', async () => {
    const { sent, send } = server();
    const { fetch, shared } = shareReads(send);
    const stop = new AbortController();
    void fetch(OWNERS, get);
    void shared(OWNERS, get);
    void fetch(OWNERS, { ...get, signal: stop.signal });
    void fetch(OWNERS, get);
    await turn();
    expect(sent).toHaveLength(4);
    // A read through fetch keeps its caller's signal.
    expect(sent[2]!.signal).toBe(stop.signal);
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
    await turn();
    expect(sent).toHaveLength(2);
    for (const request of sent) request.answer();
    // The fake's answers aren't a space list; only how many were sent matters.
    for (const call of calls) await expect(call).rejects.toThrow();
  });
});
