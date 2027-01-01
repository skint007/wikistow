import type { ClientContext, UnlockedVault } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import {
  accountRoutes,
  ANSWER_WAIT_HEADER,
  pageRoutes,
  peopleRoutes,
  pluginRoutes,
} from '@wikistow/contracts';
import { afterEach, expect, it, onTestFinished, vi } from 'vite-plus/test';
import { api } from '../src/api.ts';
import { connection } from '../src/data/connection.ts';
import { vaultStore } from '../src/vault/store.ts';

afterEach(() => {
  vaultStore.lock();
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
        controller.enqueue(new TextEncoder().encode('{"ok":'));
        signal?.addEventListener('abort', () => controller.error(signal.reason));
      },
      pull() {
        pulled = true;
      },
    });
    return new Response(body, { headers: { 'content-type': 'application/json' } });
  });
  // A write keeps no deadline.
  const write = api
    .call(accountRoutes.requestEmailChange, { body: { email: 'a@example.com' } })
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

// Reads sent as POST, so that what they carry stays out of the address (#801).
it('gives up the invite page’s check of its invitation as a read before the vault opens', async () => {
  vi.useFakeTimers();
  let sent: RequestInit | undefined;
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    sent = init;
    return silent(input, init);
  });
  const check = api
    .call(accountRoutes.inspectInvitation, { body: { token: 'a'.repeat(43) } })
    .catch((e: unknown) => e);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(await check).toMatchObject({ status: 0, code: 'network' });
  expect(new Headers(sent?.headers).get(ANSWER_WAIT_HEADER)).toBe('5000');
  expect(connection.get().online).toBe(false);
});

it('gives up a lookup of a person by email as a read', async () => {
  vi.useFakeTimers();
  let sent: RequestInit | undefined;
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    sent = init;
    return silent(input, init);
  });
  const lookup = api
    .call(peopleRoutes.lookupPerson, { body: { email: 'a@example.com' } })
    .catch((e: unknown) => e);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await lookup).toMatchObject({ status: 0, code: 'network' });
  expect(new Headers(sent?.headers).get(ANSWER_WAIT_HEADER)).toBe('10000');
  expect(connection.get().online).toBe(false);
});

it('asks the server first for a lookup while offline, as for a write, and sends it once it answers', async () => {
  const asked: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const path = new URL(input as string, 'http://app').pathname;
    asked.push(path);
    // The probe: any answer of the server's own says it is back.
    if (path === '/api/installation') return Response.json({ error: 'not-found' }, { status: 404 });
    return Response.json({ person: null });
  });
  connection.lost();
  const { person } = await api.call(peopleRoutes.lookupPerson, {
    body: { email: 'a@example.com' },
  });
  expect(person).toBeNull();
  expect(asked).toEqual(['/api/installation', '/api/people/lookup']);
  expect(connection.get().online).toBe(true);
});

it('gives up a write waiting offline for the server to answer once its caller gives it up', async () => {
  const asked: string[] = [];
  let probeEnded = false;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    asked.push(new URL(input as string, 'http://app').pathname);
    // The probe gets no answer for now.
    return silent(input, init).finally(() => (probeEnded = true));
  });
  connection.lost();
  const own = new AbortController();
  const call = api.call(
    pageRoutes.saveDraft,
    { params: { pageId: 'seed-page' }, body: {} } as never,
    { signal: own.signal },
  );
  await expect.poll(() => asked).toEqual(['/api/installation']);
  own.abort();
  const error = await call.catch((e: unknown) => e);
  expect(error).toMatchObject({ code: 'network' });
  // At once, the probe still waiting, and never sent.
  expect(probeEnded).toBe(false);
  expect(asked).toEqual(['/api/installation']);
});

/** A server that sends a file part by part, as `more` says, and nothing else, as while the browser holds other requests back. */
function onlyFiles(status = 200) {
  let file!: ReadableStreamDefaultController<Uint8Array>;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    if (!(input as string).includes(BLOB)) return silent(input, init);
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          file = controller;
        },
      }),
      { status },
    );
  });
  return { more: () => file.enqueue(new Uint8Array(2)) };
}
const BLOB = pageRoutes.BLOB_DOWNLOAD_PATH.replace(':hash', 'abc');

/**
 * An open vault, whose earlier API request went by `protocol`. The browser
 * says nothing of how the page itself came, as the service worker answered it.
 */
function openOver(protocol: string) {
  vi.spyOn(performance, 'getEntriesByType').mockImplementation((type) =>
    type === 'resource'
      ? ([
          { name: `${location.origin}/assets/app.js`, nextHopProtocol: '' },
          { name: `${location.origin}/api/me`, nextHopProtocol: protocol },
        ] as PerformanceResourceTiming[])
      : ([{ nextHopProtocol: '' }] as PerformanceNavigationTiming[]),
  );
  const key = () => new Uint8Array(32);
  const vault = {
    accountId: 'sam',
    vaultKey: key(),
    identity: { boxSecretKey: key(), signSecretKey: key() },
    retired: [],
  };
  const ctx = { keyring: { wipe: () => {} }, revisions: { close: () => {} }, spaces: new Map() };
  vaultStore.unlock(ctx as unknown as ClientContext, vault as unknown as UnlockedVault);
}

// Over HTTP/1.1 a browser has six connections to a server, and says nothing
// of a request it holds back until one is free (#1750).
it('stays online while a page’s images hold a read back, and notices as soon once they stop', async () => {
  vi.useFakeTimers();
  openOver('http/1.1');
  const { more } = onlyFiles();
  void api.download(BLOB).catch(() => {});
  await vi.advanceTimersByTimeAsync(0);
  const read = api.call(pluginRoutes.privatePlugins).catch((e: unknown) => e);
  for (let part = 0; part < 6; part += 1) {
    await vi.advanceTimersByTimeAsync(9_000);
    more();
    await vi.advanceTimersByTimeAsync(0);
  }
  expect(connection.get().online).toBe(true);
  // The server is gone: nothing more comes.
  await vi.advanceTimersByTimeAsync(9_999);
  expect(connection.get().online).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(await read).toMatchObject({ status: 0, code: 'network' });
  expect(connection.get().online).toBe(false);
});

for (const [why, protocol, locked] of [
  ['where the browser holds none back, as over HTTP/2', 'h2', false],
  ['once the vault locked, as an unlock goes on from what is kept', 'http/1.1', true],
] as const) {
  it(`waits no longer for a read beside images ${why}`, async () => {
    vi.useFakeTimers();
    openOver(protocol);
    const { more } = onlyFiles();
    void api.download(BLOB).catch(() => {});
    await vi.advanceTimersByTimeAsync(0);
    if (locked) vaultStore.lock();
    const read = api.call(pluginRoutes.privatePlugins).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(9_000);
    more();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(connection.get().online).toBe(false);
    expect(await read).toMatchObject({ status: 0, code: 'network' });
  });
}

it('asks whether the server is back no longer than ever while images come', async () => {
  vi.useFakeTimers();
  openOver('http/1.1');
  const { more } = onlyFiles();
  void api.download(BLOB).catch(() => {});
  await vi.advanceTimersByTimeAsync(0);
  connection.lost();
  // As Try again and Sign out do, which wait for it.
  let checked = false;
  void connection.check().then(() => (checked = true));
  await vi.advanceTimersByTimeAsync(4_000);
  more();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(checked).toBe(true);
});

/** The browser's other tabs, as this one hears them and they hear it. */
function otherTabs() {
  const channel = new BroadcastChannel('wikistow-files-coming');
  let heard = 0;
  channel.onmessage = () => (heard += 1);
  onTestFinished(() => channel.close());
  // Messages come by themselves, not by the fake clock: one sent back says those before it came.
  const arrived = () =>
    new Promise<void>((resolve) => {
      const [from, to] = [new BroadcastChannel('settled'), new BroadcastChannel('settled')];
      to.onmessage = () => {
        from.close();
        to.close();
        resolve();
      };
      from.postMessage(null);
    });
  return {
    fileComes: () => {
      channel.postMessage(null);
      return arrived();
    },
    heard: async () => {
      await arrived();
      return heard;
    },
  };
}

// The browser's tabs share its six connections to a server (#1849).
it('stays online while another tab’s images hold a read back, and notices as soon once they stop', async () => {
  vi.useFakeTimers();
  openOver('http/1.1');
  vi.spyOn(globalThis, 'fetch').mockImplementation(silent);
  const tabs = otherTabs();
  const read = api.call(pluginRoutes.privatePlugins).catch((e: unknown) => e);
  for (let part = 0; part < 3; part += 1) {
    await vi.advanceTimersByTimeAsync(9_000);
    await tabs.fileComes();
  }
  await vi.advanceTimersByTimeAsync(9_999);
  expect(connection.get().online).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(await read).toMatchObject({ status: 0, code: 'network' });
  expect(connection.get().online).toBe(false);
});

it('comes back online as another tab’s file comes, unless the vault is locked', async () => {
  openOver('http/1.1');
  const tabs = otherTabs();
  connection.lost();
  await tabs.fileComes();
  expect(connection.get().online).toBe(true);
  connection.lost();
  vaultStore.lock();
  await tabs.fileComes();
  expect(connection.get().online).toBe(false);
});

it('tells the other tabs that a file comes, every two seconds at most', async () => {
  vi.useFakeTimers();
  openOver('http/1.1');
  const tabs = otherTabs();
  const { more } = onlyFiles();
  void api.download(BLOB).catch(() => {});
  await vi.advanceTimersByTimeAsync(2_000);
  for (let part = 0; part < 8; part += 1) {
    more();
    await vi.advanceTimersByTimeAsync(500);
  }
  expect(await tabs.heard()).toBe(2);
});

for (const [what, protocol, status] of [
  ['over HTTP/2, where the browser holds none back', 'h2', 200],
  ['of a proxy’s error page', 'http/1.1', 502],
] as const) {
  it(`tells the other tabs nothing ${what}`, async () => {
    vi.useFakeTimers();
    openOver(protocol);
    const tabs = otherTabs();
    const { more } = onlyFiles(status);
    void api.download(BLOB).catch(() => {});
    await vi.advanceTimersByTimeAsync(2_000);
    more();
    await vi.advanceTimersByTimeAsync(0);
    expect(await tabs.heard()).toBe(0);
  });
}
