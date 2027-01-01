// A file the server says it won't take is refused before it is encrypted and
// sent (#1953), by what the server says at that moment, never by an old answer.
import { InstallationId, systemRoutes } from '@wikistow/contracts';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import {
  createApiClient,
  createPageWriter,
  generateIdentity,
  hash,
  IdentityId,
  keptOperations,
  memoryKeptStore,
  newId,
  newPayload,
  PageId,
  RevisionId,
  serverWrites,
  SpaceId,
  type ClientContext,
} from '../src/index.ts';

afterEach(() => void vi.useRealTimers());

const SEALING = 40;
const file = (size: number) => ({
  name: 'a.bin',
  mediaType: 'application/octet-stream',
  bytes: new Uint8Array(size),
});

/** A session that heard `heard`, with a server that now says `says`, or gives no answer. */
async function session({
  heard,
  says = heard,
}: {
  heard: number | undefined;
  says?: number | 'nothing of it' | 'no answer' | 'nothing yet' | undefined;
}) {
  const installationId = newId(InstallationId);
  const store = memoryKeptStore();
  const identity = generateIdentity({ id: newId(IdentityId), kind: 'human' });
  const content = await keptOperations.KeptContent.open(store, { identity, installationId });
  const state = { online: true, asked: 0, uploaded: [] as number[], givenUp: null as Error | null };
  const api = createApiClient({
    fetch: async (path, init) => {
      if (path !== systemRoutes.installation.path) {
        const blob = init.body as Uint8Array;
        state.uploaded.push(blob.length);
        return Response.json({ hash: hash(blob), size: blob.length }, { status: 201 });
      }
      state.asked += 1;
      if (says === 'nothing yet') {
        return new Promise((_, reject) =>
          init.signal?.addEventListener('abort', () => {
            state.givenUp = init.signal?.reason as Error;
            reject(state.givenUp);
          }),
        );
      }
      if (says === 'no answer') {
        state.online = false;
        throw new TypeError('No answer');
      }
      return Response.json({
        installationId,
        publicRegistration: false,
        ...(typeof says === 'number' && { maxUploadBytes: says }),
      });
    },
  });
  const ctx = { api, installationId, identity, maxUploadBytes: heard } as ClientContext;
  const writer = createPageWriter({
    queue: content.queue,
    server: serverWrites(ctx),
    isOnline: () => state.online,
  });
  const page = { spaceId: newId(SpaceId), pageId: newId(PageId) };
  const kept = async () => (await store.queue.list()).length;
  return { ctx, state, writer, page, queue: content.queue, kept };
}

const tooLarge = { status: 413, code: 'payload-too-large' };

describe('a file over the server’s limit', () => {
  it('is refused unsent, where one exactly at the limit once encrypted goes', async () => {
    const { state, writer, page, kept } = await session({ heard: 100 });
    await writer.attach(page, file(100 - SEALING));
    // What the limit is checked against is what the server is sent.
    expect(state.uploaded).toEqual([100]);
    // Nothing was asked for a file the server was known to take.
    expect(state.asked).toBe(0);
    const before = await kept();

    await expect(writer.attach(page, file(101 - SEALING))).rejects.toMatchObject(tooLarge);
    expect(state.uploaded).toEqual([100]);
    expect(await kept()).toBe(before);
  });

  it('is refused in a live session too, and on a page whose changes wait here', async () => {
    const { state, writer, page, queue } = await session({ heard: 100 });
    await expect(
      writer.draft(page, { seen: null }).attach(file(100), { server: true }),
    ).rejects.toMatchObject(tooLarge);
    await queue.saveDraft({
      page,
      basedOn: newId(RevisionId),
      region: null,
      payload: newPayload({ title: 'Lisbon', markdown: 'Hi' }),
      seen: null,
    });
    await expect(writer.attach(page, file(100))).rejects.toMatchObject(tooLarge);
    expect(state.uploaded).toEqual([]);
  });

  it('goes once the limit was raised, asked for only the once', async () => {
    const { state, writer, page } = await session({ heard: 100, says: 200 });
    await writer.attach(page, file(100));
    await writer.attach(page, file(100));
    expect(state).toMatchObject({ asked: 1, uploaded: [140, 140] });
  });

  it('is left to the server where it doesn’t say its limit', async () => {
    const older = await session({ heard: undefined });
    await older.writer.attach(older.page, file(100));
    expect(older.state).toMatchObject({ asked: 0, uploaded: [140] });
    // Put back to an older version since.
    const since = await session({ heard: 100, says: 'nothing of it' });
    await since.writer.attach(since.page, file(100));
    expect(since.state).toMatchObject({ asked: 1, uploaded: [140] });
  });

  it('goes to the server where asking takes long, given up before the app would count as offline', async () => {
    vi.useFakeTimers();
    const { state, writer, page } = await session({ heard: 100, says: 'nothing yet' });
    const attached = writer.attach(page, file(100));
    await vi.advanceTimersByTimeAsync(4_999);
    await attached;
    expect(state).toMatchObject({ online: true, asked: 1, uploaded: [140] });
    // The phone takes a `TimeoutError` for a server that doesn't answer.
    expect(state.givenUp?.name).toBe('AbortError');
  });

  it('waits on this device offline, also where asking finds the app offline', async () => {
    const offline = await session({ heard: 100 });
    offline.state.online = false;
    const ref = await offline.writer.attach(offline.page, file(100));
    expect(offline.state).toMatchObject({ asked: 0, uploaded: [] });
    expect(await offline.queue.held([ref])).toEqual([ref]);

    const lost = await session({ heard: 100, says: 'no answer' });
    const kept = await lost.writer.attach(lost.page, file(100));
    expect(lost.state).toMatchObject({ asked: 1, uploaded: [] });
    expect(await lost.queue.held([kept])).toEqual([kept]);
  });
});
