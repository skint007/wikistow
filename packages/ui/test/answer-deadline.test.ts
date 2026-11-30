import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { fetchWithin } from '../src/data/answer-deadline.ts';

const bytes = (text: string) => new TextEncoder().encode(text);

/**
 * A server, as `fetch`, that sends its answer's headers and `parts` of its
 * body, then nothing more; `closed` once the request is given up, as a real
 * `fetch` closes the connection when its signal aborts.
 */
function stalling(parts: string[] = ['{"plugins":']) {
  const seen = { closed: false, signal: null as AbortSignal | null };
  const send = async (_url: string, init: RequestInit) => {
    const signal = init.signal ?? null;
    seen.signal = signal;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const part of parts) controller.enqueue(bytes(part));
        signal?.addEventListener('abort', () => {
          seen.closed = true;
          controller.error(signal.reason);
        });
      },
      cancel() {
        seen.closed = true;
      },
    });
    return new Response(body, { headers: { 'content-type': 'application/json' } });
  };
  return { send, seen };
}

/** A server, as `fetch`, that never sends its answer's headers. */
const silent = async (_url: string, init: RequestInit) =>
  new Promise<Response>((_resolve, reject) => {
    init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
  });

/** Whether `promise` settled, and how. */
function settled<T>(promise: Promise<T>) {
  const state: { done: boolean; value?: T; error?: unknown } = { done: false };
  promise.then(
    (value) => Object.assign(state, { done: true, value }),
    (error: unknown) => Object.assign(state, { done: true, error }),
  );
  return state;
}

describe('fetchWithin', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('gives up on a body that stops coming, and closes the request', async () => {
    const { send, seen } = stalling();
    const gone = vi.fn();
    const response = await fetchWithin('/api/plugins/catalog', {}, { ms: 10_000, gone, send });
    const text = settled(response.text());
    await vi.advanceTimersByTimeAsync(9_999);
    expect(text.done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(text.done).toBe(true);
    expect(text.error).toBeDefined();
    expect(seen.closed).toBe(true);
    expect(gone).toHaveBeenCalledTimes(1);
  });

  it('waits as long as a slow body keeps coming', async () => {
    const gone = vi.fn();
    // Five parts, six seconds apart: thirty seconds in all, none of it silent for ten.
    const send = async () => {
      let sent = 0;
      const body = new ReadableStream<Uint8Array>({
        pull: (controller) =>
          new Promise<void>((resolve) => {
            setTimeout(() => {
              sent += 1;
              controller.enqueue(bytes(sent === 1 ? '[1' : `,${sent}`));
              if (sent === 5) {
                controller.enqueue(bytes(']'));
                controller.close();
              }
              resolve();
            }, 6_000);
          }),
      });
      return new Response(body, { headers: { 'content-type': 'application/json' } });
    };
    const response = await fetchWithin('/api/revisions', {}, { ms: 10_000, gone, send });
    const text = settled(response.text());
    await vi.advanceTimersByTimeAsync(30_000);
    expect(text).toEqual({ done: true, value: '[1,2,3,4,5]' });
    expect(gone).not.toHaveBeenCalled();
  });

  it('gives up on headers that don’t come in time, as the server gone', async () => {
    const gone = vi.fn();
    const answer = settled(fetchWithin('/api/me', {}, { ms: 5_000, gone, send: silent }));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(answer.done).toBe(true);
    expect(answer.error).toBeDefined();
    expect(gone).toHaveBeenCalledTimes(1);
  });

  it('takes the caller’s own cancel, before headers or during the body, for no sign of the server', async () => {
    const gone = vi.fn();
    const before = new AbortController();
    const answer = settled(
      fetchWithin('/api/pages', { signal: before.signal }, { ms: 10_000, gone, send: silent }),
    );
    before.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(answer.done).toBe(true);
    expect(answer.error).toBeDefined();

    const during = new AbortController();
    const { send, seen } = stalling();
    const response = await fetchWithin(
      '/api/pages',
      { signal: during.signal },
      { ms: 10_000, gone, send },
    );
    const text = settled(response.text());
    during.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(text.done).toBe(true);
    expect(text.error).toBeDefined();
    expect(seen.closed).toBe(true);
    expect(gone).not.toHaveBeenCalled();
  });

  it('keeps no deadline where none is given, as for a write', async () => {
    const gone = vi.fn();
    const { send, seen } = stalling();
    const own = new AbortController();
    const response = await fetchWithin(
      '/api/drafts',
      { signal: own.signal },
      { ms: null, gone, send },
    );
    const text = settled(response.text());
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(text.done).toBe(false);
    // The caller can still give it up.
    own.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(text.done).toBe(true);
    expect(seen.closed).toBe(true);
    expect(gone).not.toHaveBeenCalled();
  });

  it('tells of a write whose answer is cut off, though it keeps no deadline', async () => {
    const gone = vi.fn();
    const answered = vi.fn();
    const send = async () => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes('{"ok":'));
          controller.error(new TypeError('The connection was lost'));
        },
      });
      return new Response(body, { headers: { 'content-type': 'application/json' } });
    };
    const response = await fetchWithin('/api/drafts', {}, { ms: null, gone, answered, send });
    await expect(response.text()).rejects.toThrow('The connection was lost');
    expect(gone).toHaveBeenCalledTimes(1);
    expect(answered).not.toHaveBeenCalled();
  });

  it('counts an answer as come only once its body did', async () => {
    const answered = vi.fn();
    const { send } = stalling();
    const response = await fetchWithin('/api/pages', {}, { ms: 10_000, answered, send });
    const text = settled(response.text());
    await vi.advanceTimersByTimeAsync(5_000);
    expect(answered).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(text.error).toBeDefined();
    expect(answered).not.toHaveBeenCalled();

    const whole = await fetchWithin(
      '/api/pages',
      {},
      {
        ms: 10_000,
        answered,
        send: async () => new Response('{"ok":true}', { status: 201 }),
      },
    );
    expect(answered).not.toHaveBeenCalled();
    expect(await whole.json()).toEqual({ ok: true });
    expect(answered).toHaveBeenCalledTimes(1);
    expect(answered.mock.calls[0]?.[0]).toMatchObject({ status: 201 });
  });

  it('takes a body its reader cancels, mid-read, for no sign of the server', async () => {
    const gone = vi.fn();
    const answered = vi.fn();
    const { send, seen } = stalling([]);
    const response = await fetchWithin('/api/pages', {}, { ms: 10_000, gone, answered, send });
    const reader = response.body!.getReader();
    const read = settled(reader.read());
    await vi.advanceTimersByTimeAsync(1_000);
    await reader.cancel();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(read).toMatchObject({ done: true, value: { done: true } });
    expect(seen.closed).toBe(true);
    expect(gone).not.toHaveBeenCalled();
    // Nor a whole answer.
    expect(answered).not.toHaveBeenCalled();
  });

  it('reads a whole answer as it is, headers and status included', async () => {
    const send = async () =>
      new Response('{"error":{"code":"not-found","message":"No"}}', {
        status: 404,
        headers: { 'content-type': 'application/json', 'retry-after': '3' },
      });
    const response = await fetchWithin('/api/pages/x', {}, { ms: 10_000, send });
    expect(response.status).toBe(404);
    expect(response.headers.get('retry-after')).toBe('3');
    expect(await response.json()).toEqual({ error: { code: 'not-found', message: 'No' } });
    const empty = await fetchWithin(
      '/api/x',
      {},
      {
        ms: 10_000,
        send: async () => new Response(null, { status: 204 }),
      },
    );
    expect(empty.status).toBe(204);
    expect(empty.body).toBeNull();
  });
});

describe('fetchWithin, against a real server', () => {
  let server: Server | undefined;
  afterEach(async () => {
    server?.closeAllConnections();
    await new Promise((resolve) => server?.close(resolve));
    server = undefined;
  });

  it('closes the connection of an answer whose body stalls', async () => {
    let closed!: () => void;
    const socketClosed = new Promise<void>((resolve) => {
      closed = resolve;
    });
    server = createServer((request, response) => {
      request.socket.on('close', closed);
      response.writeHead(200, { 'content-type': 'application/json' });
      response.write('{"plugins":');
      // Then nothing, with the socket held open.
    });
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const gone = vi.fn();
    const response = await fetchWithin(
      `http://127.0.0.1:${port}/api/plugins/catalog`,
      {},
      {
        ms: 300,
        gone,
      },
    );
    expect(response.status).toBe(200);
    await expect(response.text()).rejects.toBeDefined();
    expect(gone).toHaveBeenCalledTimes(1);
    // The server sees its socket closed: the request isn't left open.
    await socketClosed;
  });
});
