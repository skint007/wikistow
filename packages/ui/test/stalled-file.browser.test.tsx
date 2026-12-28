// A file on its way that stops moving, or whose vault locks, is given up, so
// the tab's turn at keeping pages or sending changes goes back (#1700).
import type { ClientContext, UnlockedVault } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { pageRoutes, publicLinkRoutes } from '@wikistow/contracts';
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { api } from '../src/api.ts';
import { connection } from '../src/data/connection.ts';
import { vaultStore } from '../src/vault/store.ts';

const RealXHR = globalThis.XMLHttpRequest;
afterEach(() => {
  globalThis.XMLHttpRequest = RealXHR;
  connection.heard();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const download = () => api.download(pageRoutes.BLOB_DOWNLOAD_PATH.replace(':hash', 'abc'));
const upload = () =>
  api.upload(
    pageRoutes.BLOB_UPLOAD_PATH.replace(':pageId', 'seed'),
    new Uint8Array(3),
    pageRoutes.BlobUploadResult,
  );
const MINUTE = 60_000;

/** An answer that never comes, until the request is given up. */
const silent = (init?: RequestInit) =>
  new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
  });

/** A server that sends a file's headers, then a part each time `more` is called. */
function slowServer() {
  let body!: ReadableStreamDefaultController<Uint8Array>;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
    const signal = init?.signal;
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          body = controller;
          signal?.addEventListener('abort', () => controller.error(signal.reason));
        },
      }),
    );
  });
  return { more: () => body.enqueue(new Uint8Array(2)), end: () => body.close() };
}

/** The browser's uploads, whose progress and answer a test tells. */
function uploads() {
  const sent: FakeXHR[] = [];
  class FakeXHR extends EventTarget {
    upload = new EventTarget();
    status = 0;
    statusText = '';
    response: ArrayBuffer | null = null;
    responseType = '';
    aborted = false;
    asked = '';
    headers = new Headers();
    open(method: string, url: string) {
      this.asked = `${method} ${url}`;
    }
    setRequestHeader(name: string, value: string) {
      this.headers.set(name, value);
    }
    getAllResponseHeaders() {
      return 'content-type: application/json\r\nretry-after: 40\r\n';
    }
    send() {
      sent.push(this);
    }
    abort() {
      this.aborted = true;
      this.dispatchEvent(new Event('abort'));
    }
    moves() {
      this.upload.dispatchEvent(new Event('progress'));
    }
    answers(status: number, json: unknown) {
      this.status = status;
      this.response = new TextEncoder().encode(JSON.stringify(json)).buffer;
      this.dispatchEvent(new Event('load'));
    }
    fails() {
      this.dispatchEvent(new Event('error'));
    }
  }
  globalThis.XMLHttpRequest = FakeXHR as unknown as typeof XMLHttpRequest;
  return sent;
}

const given = { status: 0, code: 'network' };

it('gives up a download that stops coming, and stays online', async () => {
  vi.useFakeTimers();
  const { more } = slowServer();
  const file = download().catch((e: unknown) => e);
  await vi.advanceTimersByTimeAsync(0);
  more();
  await vi.advanceTimersByTimeAsync(MINUTE);
  expect(await file).toBeInstanceOf(ApiError);
  expect(await file).toMatchObject(given);
  // Other requests are answered: the writes on their way go on.
  expect(connection.get().online).toBe(true);
});

it('waits for a download as long as it keeps coming', async () => {
  vi.useFakeTimers();
  const { more, end } = slowServer();
  const file = download();
  for (let part = 0; part < 10; part += 1) {
    await vi.advanceTimersByTimeAsync(MINUTE - 1_000);
    more();
  }
  end();
  await vi.advanceTimersByTimeAsync(0);
  expect((await file).length).toBe(20);
});

it('waits for a download the browser holds back while others use its connections', async () => {
  vi.useFakeTimers();
  // One connection, as a browser has six over HTTP/1.1: the second is sent once the first has ended.
  let first!: ReadableStreamDefaultController<Uint8Array>;
  const freed = Promise.withResolvers<void>();
  let asked = 0;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
    asked += 1;
    if (asked === 1) {
      return new Response(
        new ReadableStream<Uint8Array>({ start: (controller) => void (first = controller) }),
      );
    }
    await Promise.race([freed.promise, silent(init)]);
    return new Response(new Uint8Array(3));
  });
  const files = [download(), download()].map((file) =>
    file.then(
      (bytes) => bytes.length,
      () => 'given up',
    ),
  );
  await vi.advanceTimersByTimeAsync(0);
  for (let part = 0; part < 5; part += 1) {
    await vi.advanceTimersByTimeAsync(MINUTE / 2);
    first.enqueue(new Uint8Array(1));
  }
  await vi.advanceTimersByTimeAsync(MINUTE / 2);
  first.close();
  freed.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect(await Promise.all(files)).toEqual([5, 3]);
});

it('gives up every download once none of them moves', async () => {
  vi.useFakeTimers();
  vi.spyOn(globalThis, 'fetch').mockImplementation((_input, init) => silent(init));
  const files = [download(), download()].map((file) => file.catch((e: unknown) => e));
  await vi.advanceTimersByTimeAsync(MINUTE);
  expect(await Promise.all(files)).toMatchObject([given, given]);
});

it('gives up files on their way as another session takes the open one’s place', async () => {
  const session = () => {
    const key = () => new Uint8Array(32);
    const vault = {
      accountId: 'sam',
      vaultKey: key(),
      identity: { boxSecretKey: key(), signSecretKey: key() },
      retired: [],
    };
    const ctx = {
      keyring: { wipe: () => {} },
      revisions: { close: () => {} },
      spaces: new Map(),
    };
    vaultStore.unlock(ctx as unknown as ClientContext, vault as unknown as UnlockedVault);
  };
  session();
  const sent = uploads();
  const file = upload().catch((e: unknown) => e);
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  // As replacing the person's keys does, with no lock between.
  session();
  expect(await file).toMatchObject(given);
  vaultStore.lock();
});

it('gives up an upload that stops moving, and stays online', async () => {
  vi.useFakeTimers();
  const sent = uploads();
  const file = upload().catch((e: unknown) => e);
  await vi.advanceTimersByTimeAsync(0);
  // On its way for longer than the wait, as on a slow connection.
  for (let part = 0; part < 5; part += 1) {
    await vi.advanceTimersByTimeAsync(4 * MINUTE);
    sent[0]!.moves();
  }
  expect(sent[0]!.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(5 * MINUTE);
  expect(sent[0]!.aborted).toBe(true);
  expect(await file).toBeInstanceOf(ApiError);
  expect(await file).toMatchObject(given);
  expect(connection.get().online).toBe(true);
});

it('gives up files on their way as the vault locks, and stays online', async () => {
  const sent = uploads();
  slowServer();
  const files = [upload(), download()].map((file) => file.catch((e: unknown) => e));
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  await vi.waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
  vaultStore.lock();
  expect(await Promise.all(files)).toMatchObject([given, given]);
  expect(sent[0]!.aborted).toBe(true);
  expect(connection.get().online).toBe(true);
  // The next session's go.
  const next = upload();
  await vi.waitFor(() => expect(sent).toHaveLength(2));
  sent[1]!.answers(201, { hash: 'a'.repeat(43), size: 3 });
  await next.catch(() => {});
  expect(sent[1]!.aborted).toBe(false);
});

it('answers an upload as fetch does: its result, a refusal, or no answer', async () => {
  const sent = uploads();
  const refused = upload().catch((e: unknown) => e);
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  sent[0]!.answers(413, { error: { code: 'payload-too-large', message: 'Too large' } });
  expect(await refused).toMatchObject({
    status: 413,
    code: 'payload-too-large',
    retryAfterSeconds: 40,
  });
  expect(sent[0]!.asked).toBe('PUT /api/pages/seed/blobs');
  expect(sent[0]!.headers.get('content-type')).toBe('application/octet-stream');
  expect(connection.get().online).toBe(true);
  const failed = upload().catch((e: unknown) => e);
  await vi.waitFor(() => expect(sent).toHaveLength(2));
  sent[1]!.fails();
  expect(await failed).toMatchObject(given);
  expect(connection.get().online).toBe(false);
});

it('takes an answer no Response can hold, as a proxy’s status of 999, for none', async () => {
  const sent = uploads();
  const file = upload().catch((e: unknown) => e);
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  sent[0]!.answers(999, {});
  expect(await file).toMatchObject(given);
});

it('lets a public copy’s files go on as the vault locks', async () => {
  const sent = uploads();
  const path = publicLinkRoutes.FILE_UPLOAD_PATH.replace(':copyId', 'copy').replace(
    ':attachmentId',
    'file',
  );
  const file = api.upload(path, new Uint8Array(3), publicLinkRoutes.FileUploadResult);
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  vaultStore.lock();
  expect(sent[0]!.aborted).toBe(false);
  sent[0]!.answers(200, { ok: true });
  expect(await file).toEqual({ ok: true });
});

it('gives up an upload once the app goes offline, as any write', async () => {
  const sent = uploads();
  const file = upload().catch((e: unknown) => e);
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  connection.lost();
  expect(await file).toMatchObject(given);
  expect(sent[0]!.aborted).toBe(true);
});
