// A file the server says it won't take is refused before it is encrypted and
// sent (#1953), by what the server says at that moment, never by an old answer.
import { InstallationId, pageRoutes, systemRoutes } from '@wikistow/contracts';
import { describe, expect, it } from 'vite-plus/test';
import { ApiError, type ApiClient } from '../src/api/client.ts';
import {
  createPageWriter,
  generateIdentity,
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
  says?: number | 'nothing of it' | 'no answer' | undefined;
}) {
  const installationId = newId(InstallationId);
  const store = memoryKeptStore();
  const identity = generateIdentity({ id: newId(IdentityId), kind: 'human' });
  const content = await keptOperations.KeptContent.open(store, { identity, installationId });
  const state = { online: true, asked: 0, uploaded: [] as number[] };
  const api = {
    call: async (route: unknown) => {
      expect(route).toBe(systemRoutes.installation);
      state.asked += 1;
      if (says === 'no answer') {
        state.online = false;
        throw new ApiError(0, 'network', 'No answer');
      }
      return { installationId, ...(typeof says === 'number' && { maxUploadBytes: says }) };
    },
    upload: async (_path: string, blob: Uint8Array) => {
      state.uploaded.push(blob.length);
      return pageRoutes.BlobUploadResult;
    },
  } as unknown as ApiClient;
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
    expect(since.state.uploaded).toEqual([140]);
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
