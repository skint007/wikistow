import { ApiError } from '@wikistow/client/api';
import { ANSWER_WAIT_HEADER, pageRoutes, peopleRoutes, pluginRoutes } from '@wikistow/contracts';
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

it('doesn’t come back online for an answer that stalls after its headers', async () => {
  vi.useFakeTimers();
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    // The first read gets no headers; the second, sent a second later, gets
    // them after the first gave up, then nothing more.
    if ((input as string).includes('/api/plugins/private')) return silent(input, init);
    await new Promise((resolve) => setTimeout(resolve, 9_500));
    const signal = init?.signal;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"plugins":'));
        signal?.addEventListener('abort', () => controller.error(signal.reason));
      },
    });
    return new Response(body, { headers: { 'content-type': 'application/json' } });
  });
  const first = api.call(pluginRoutes.privatePlugins).catch((e: unknown) => e);
  await vi.advanceTimersByTimeAsync(1_000);
  const second = api.call(pluginRoutes.catalogInfo).catch((e: unknown) => e);
  await vi.advanceTimersByTimeAsync(9_000);
  expect(await first).toMatchObject({ code: 'network' });
  expect(connection.get().online).toBe(false);
  // The second's headers came, but not its body.
  await vi.advanceTimersByTimeAsync(1_000);
  expect(connection.get().online).toBe(false);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await second).toMatchObject({ status: 0, code: 'network' });
  expect(connection.get().online).toBe(false);
});

it('goes offline at a proxy’s error, though its body never ends', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('<html>Bad gateway'));
      },
    });
    return new Response(body, { status: 502, headers: { 'content-type': 'text/html' } });
  });
  // An attachment's download keeps no deadline, so its body may wait for ever.
  void api.download(pageRoutes.BLOB_DOWNLOAD_PATH.replace(':hash', 'abc')).catch(() => {});
  await vi.waitFor(() => expect(connection.get().online).toBe(false));
});

it('doesn’t go offline again for a stalled answer once the server answered since', async () => {
  vi.useFakeTimers();
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
    const signal = init?.signal;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('<html>Bad gateway'));
        signal?.addEventListener('abort', () => controller.error(signal.reason));
      },
    });
    return new Response(body, { status: 502, headers: { 'content-type': 'text/html' } });
  });
  const read = api.call(pluginRoutes.privatePlugins).catch((e: unknown) => e);
  await vi.advanceTimersByTimeAsync(0);
  expect(connection.get().online).toBe(false);
  // The probe hears the server, and the app is back.
  connection.heard();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await read).toMatchObject({ status: 0, code: 'network' });
  expect(connection.get().online).toBe(true);
});

it('goes offline for a body that stalls, though other answers came while it was coming', async () => {
  vi.useFakeTimers();
  let more!: () => void;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    if (!(input as string).includes('/api/plugins/catalog')) {
      return new Response('{"ids":[]}', { headers: { 'content-type': 'application/json' } });
    }
    const signal = init?.signal;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"plugins":'));
        // One more part when asked, then nothing.
        more = () => controller.enqueue(new TextEncoder().encode('['));
        signal?.addEventListener('abort', () => controller.error(signal.reason));
      },
    });
    return new Response(body, { headers: { 'content-type': 'application/json' } });
  });
  const large = api.call(pluginRoutes.catalogInfo).catch((e: unknown) => e);
  await vi.advanceTimersByTimeAsync(1_000);
  // Small reads answer while the large one's body is coming.
  await api.call(pluginRoutes.privatePlugins);
  await api.call(pluginRoutes.privatePlugins);
  more();
  // And one after its last part came, just before the link drops.
  await api.call(pluginRoutes.privatePlugins);
  // Then nothing more comes.
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await large).toMatchObject({ status: 0, code: 'network' });
  expect(connection.get().online).toBe(false);
});

it('gives up a write whose answer’s body is still coming once the app goes offline', async () => {
  let pulled = false;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
    const signal = init?.signal;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"person":'));
        signal?.addEventListener('abort', () => controller.error(signal.reason));
      },
      pull() {
        pulled = true;
      },
    });
    return new Response(body, { headers: { 'content-type': 'application/json' } });
  });
  // Sent as POST, so a write here: it keeps no deadline.
  const write = api
    .call(peopleRoutes.lookupPerson, { body: { email: 'a@example.com' } })
    .catch((e: unknown) => e);
  // Once its headers came, and its body is being read.
  await vi.waitFor(() => expect(pulled).toBe(true));
  connection.lost();
  expect(await write).toMatchObject({ status: 0, code: 'network' });
});

it('doesn’t go offline again for a body silent since before the app came back', async () => {
  vi.useFakeTimers();
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
    const signal = init?.signal;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"plugins":'));
        signal?.addEventListener('abort', () => controller.error(signal.reason));
      },
    });
    return new Response(body, { headers: { 'content-type': 'application/json' } });
  });
  const read = api.call(pluginRoutes.catalogInfo).catch((e: unknown) => e);
  await vi.advanceTimersByTimeAsync(1_000);
  // Another request found the server gone, and the probe then heard it.
  connection.lost();
  connection.heard();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await read).toMatchObject({ status: 0, code: 'network' });
  expect(connection.get().online).toBe(true);
});
