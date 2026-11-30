import { ApiError } from '@wikistow/client/api';
import { ANSWER_WAIT_HEADER, pluginRoutes } from '@wikistow/contracts';
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { api } from '../src/api.ts';
import { connection } from '../src/data/connection.ts';

afterEach(() => {
  connection.heard();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** `fetch` for a server that sends nothing until the request is given up. */
const silent = (_input: RequestInfo | URL, init?: RequestInit) =>
  new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
  });

it('takes a call its caller gave up before an answer for no sign the server is gone', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(silent);
  const own = new AbortController();
  const call = api.call(pluginRoutes.privatePlugins, {}, { signal: own.signal });
  own.abort();
  const error = await call.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ApiError);
  expect(error).toMatchObject({ code: 'network' });
  expect(connection.get().online).toBe(true);
});

it('gives up a read whose answer stops coming, as no answer, and goes offline', async () => {
  vi.useFakeTimers();
  let sent: RequestInit | undefined;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
    sent = init;
    const signal = init?.signal;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"ids":['));
        signal?.addEventListener('abort', () => controller.error(signal.reason));
      },
    });
    return new Response(body, { headers: { 'content-type': 'application/json' } });
  });
  const call = api.call(pluginRoutes.privatePlugins).catch((e: unknown) => e);
  await vi.advanceTimersByTimeAsync(10_000);
  const error = await call;
  expect(error).toBeInstanceOf(ApiError);
  expect(error).toMatchObject({ status: 0, code: 'network' });
  expect(sent?.signal?.aborted).toBe(true);
  expect(connection.get().online).toBe(false);
  // The desktop app is told how long the page waits.
  expect(new Headers(sent?.headers).get(ANSWER_WAIT_HEADER)).toBe('10000');
});
