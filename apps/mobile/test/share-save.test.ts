// Saving a share (#1046) over the client's own page writer and a queue in
// memory, against a fake server that, as one older than the hash check
// (#1048), refuses any upload past its limit, bytes it has too.
import {
  checkPayloadSize,
  ChangesHeld,
  createPageWriter,
  FolderId,
  generateIdentity,
  hash,
  IdentityId,
  InstallationId,
  keptOperations,
  memoryKeptStore,
  newId,
  newPayload,
  OWNER_REGION,
  type AttachmentRef,
  type ClientContext,
  type ServerWrites,
} from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { PageId, RevisionId, SpaceId } from '@wikistow/contracts';
import { describe, expect, it } from 'vite-plus/test';
import type { PagesLibrary } from '../src/pages.ts';
import { saveShare, type ShareSaving } from '../src/share-save.ts';
import type { HeldShare } from '../src/shares-in.ts';

const WEEK = 7 * 24 * 60 * 60 * 1000;
const noAnswer = () => new ApiError(0, 'network', 'No answer');

/** A server without the hash check: what it was sent, and its upload limit. */
function olderServer() {
  const state = {
    online: true,
    /** Uploads at most this many bytes, those it has already too. */
    limit: Infinity,
    staged: new Set<string>(),
    saved: [] as AttachmentRef[][],
    uploads: 0,
    /** After each upload it took. */
    uploaded: () => {},
    /** Refuses every upload as the account full. */
    full: false,
    /** Drafts saved, their answers then lost, before any answers again. */
    losingSaves: 0,
    /** After a page is made, before it answers: throwing loses the answer. */
    made: async (_page: { pageId: PageId; revisionId: RevisionId }) => {},
    /** Each page's draft head, which a draft goes on top of or is refused as stale. */
    heads: new Map<PageId, RevisionId>(),
    /** Every draft saved, by ID, which a save again under it finds landed. */
    landed: new Set<RevisionId>(),
    /** The draft a save goes on was removed (retention): refused before the request goes. */
    baseGone: false,
  };
  const uploadBlob = async (_page: unknown, blob: Uint8Array) => {
    if (!state.online) throw noAnswer();
    state.uploads += 1;
    if (state.full) throw new ApiError(413, 'storage-full', 'Full');
    if (blob.length > state.limit) throw new ApiError(413, 'payload-too-large', 'Too large');
    state.staged.add(hash(blob));
    state.uploaded();
  };
  const saveDraft: ServerWrites['saveDraft'] = async ({ page, basedOn, revisionId, payload }) => {
    if (!state.online) throw noAnswer();
    // Its own ID first, as the server checks a replay under the heads' lock.
    if (revisionId && state.landed.has(revisionId)) {
      throw new ApiError(409, 'duplicate', 'That revision ID is taken');
    }
    if (state.heads.get(page.pageId) !== basedOn) {
      throw new ApiError(409, 'stale-head', 'Someone saved this page since');
    }
    if (payload.attachments.some((ref) => !state.staged.has(ref.blobHash))) {
      throw new ApiError(422, 'missing-blob', 'An attachment was not uploaded for this page');
    }
    state.saved.push(payload.attachments);
    const landed = revisionId ?? newId(RevisionId);
    state.landed.add(landed);
    state.heads.set(page.pageId, landed);
    if (state.losingSaves > 0) {
      state.losingSaves -= 1;
      throw noAnswer();
    }
    return {
      revisionId: landed,
      repaired: false,
      region: OWNER_REGION,
      payload,
      inUse: payload,
      renamed: [],
      linksKept: false,
    };
  };
  const server: ServerWrites = {
    createPage: async ({ pageId, revisionId }) => {
      if (!state.online) throw noAnswer();
      state.heads.set(pageId, revisionId);
      await state.made({ pageId, revisionId });
      return pageId;
    },
    createFolder: async () => {},
    saveDraft,
    checkFileSize: async () => {},
    uploadAttachment: async () => {
      throw new Error('The share attaches through the queue');
    },
    uploadBlob,
    updateMetadata: async () => {},
    deleteNode: async () => {},
  };
  return { state, server };
}

/** A phone's session over `store`: opened again after a lock, as the app does. */
async function phone() {
  const identity = generateIdentity({ id: newId(IdentityId), kind: 'human' });
  const installationId = newId(InstallationId);
  const store = memoryKeptStore();
  const { state, server } = olderServer();
  const open = () => keptOperations.KeptContent.open(store, { identity, installationId });
  let kept = await open();
  let held = true;
  const library = {
    pageWriter: (ctx: ClientContext, isOnline: () => boolean) =>
      createPageWriter({ queue: ctx.keptContent?.queue ?? null, server, isOnline }),
    editing: { checkPayloadSize, maxAttachments: 20 } as unknown as PagesLibrary['editing'],
    newPayload,
    uploadHeld: (_ctx: ClientContext, page: unknown, blob: Uint8Array) =>
      server.uploadBlob(page as never, blob),
    // As the app's: the request's own failure is heard, not one before it,
    // as a base draft retention removed, which the fake makes `stale-head`.
    saveDraft: (async (
      _ctx: ClientContext,
      input: Parameters<ServerWrites['saveDraft']>[0] & { requestFailed?: (e: unknown) => void },
    ) => {
      if (state.baseGone) {
        throw new ApiError(409, 'stale-head', 'Someone saved since you loaded the page');
      }
      return server.saveDraft(input).catch((error: unknown) => {
        input.requestFailed?.(error);
        throw error;
      });
    }) as unknown as PagesLibrary['saveDraft'],
  };
  const saving = (): ShareSaving => ({
    ctx: { keptContent: kept } as unknown as ClientContext,
    library,
    online: () => state.online,
    read: async (path) => new TextEncoder().encode(path.repeat(path.startsWith('big') ? 50 : 1)),
    stillHeld: () => held,
  });
  return {
    state,
    saving,
    queue: () => kept.queue,
    /** Locked and opened again: a new session, whose queue knows nothing uploaded. */
    async lock() {
      kept.close();
      kept = await open();
    },
    signedOut() {
      held = false;
    },
  };
}

/** A share of files, by their copies' paths. */
const shareOf = (...paths: string[]): HeldShare => ({
  shared: {
    text: 'Seeds',
    subject: null,
    files: paths.map((path) => ({ path, name: `${path}.txt`, mediaType: 'text/plain', size: 1 })),
    refused: 0,
  },
  account: null,
  progress: {
    ids: {
      pageId: newId(PageId),
      revisionId: newId(RevisionId),
      filesRevisionId: newId(RevisionId),
    },
    sent: false,
    target: null,
    made: false,
    attached: new Map(),
    uploaded: new Map(),
    leftOut: new Set(),
    found: false,
    filesSent: false,
    refusal: null,
    saved: false,
    conflict: false,
    dropped: false,
    running: null,
    release: null,
  },
});

const place = { spaceId: newId(SpaceId), folderId: null, path: ['Home'] };

/**
 * A share whose first file went up online, and whose second was kept on
 * the phone only, as the connection went; then the sheet went, as with a
 * lock, before the draft with them was saved. The server then lowers its
 * limit below both, so it refuses either sent again.
 */
async function halfOnline(device: Awaited<ReturnType<typeof phone>>) {
  const share = shareOf('big-a', 'big-b');
  device.state.uploaded = () => {
    device.state.online = false;
  };
  const first = await saveShare(
    device.saving(),
    share,
    place,
    'Seeds',
    () => share.progress.attached.size === 2,
  );
  expect(first).toEqual({ kind: 'gone' });
  device.state.uploaded = () => {};
  device.state.online = true;
  device.state.limit = 10;
  const [a, b] = ['big-a', 'big-b'].map((path) => share.progress.attached.get(path)!);
  return { share, a: a!, b: b! };
}

describe('saving a share', () => {
  it('leaves out only the file the server lacks, after a refusal with the draft', async () => {
    const device = await phone();
    const { share, a, b } = await halfOnline(device);

    const outcome = await saveShare(device.saving(), share, place, 'Seeds', () => false);

    expect(outcome).toMatchObject({ kind: 'saved', leftOut: true });
    // The one it took online stays, though it'd refuse it now: only those
    // the phone alone has were checked.
    expect(device.state.saved.at(-1)?.map((ref) => ref.blobHash)).toEqual([a.blobHash]);
    expect(share.progress.leftOut).toEqual(new Set(['big-b']));
    expect(await device.queue().held([b])).toEqual([]);
  });

  it('still knows after a lock which file the server took at attach (#1071)', async () => {
    const device = await phone();
    const { share, a } = await halfOnline(device);
    await device.lock();
    // The new session's queue no longer knows it uploaded the first.
    expect(await device.queue().notUploaded([a])).toHaveLength(1);

    const outcome = await saveShare(device.saving(), share, place, 'Seeds', () => false);

    expect(outcome).toMatchObject({ kind: 'saved', leftOut: true });
    expect(device.state.saved.at(-1)?.map((ref) => ref.blobHash)).toEqual([a.blobHash]);
    expect(share.progress.leftOut).toEqual(new Set(['big-b']));
  });

  it('finishes a share whose page the server made, its answer lost, as another window kept a change to it (#1127)', async () => {
    const device = await phone();
    const share = shareOf('a');
    // The page is made, and another window keeps a change to it on the
    // phone, before the answer is lost: the writer's fallback finds that
    // change, and says the share's IDs are taken.
    device.state.made = async ({ pageId, revisionId }) => {
      device.state.made = async () => {};
      await device.queue().saveDraft({
        page: { spaceId: place.spaceId, pageId },
        basedOn: revisionId,
        region: null,
        payload: newPayload({ title: 'Seeds', markdown: 'Seeds, and theirs' }),
        seen: null,
      });
      throw noAnswer();
    };

    // The connection goes once the page is made: the share waits to be
    // online, tried again offline too, never writing into that change.
    device.state.uploaded = () => {
      device.state.online = false;
    };
    expect(await saveShare(device.saving(), share, place, 'Seeds', () => false)).toEqual({
      kind: 'failed',
    });
    expect(await saveShare(device.saving(), share, place, 'Seeds', () => false)).toEqual({
      kind: 'failed',
    });
    device.state.uploaded = () => {};
    device.state.online = true;
    const outcome = await saveShare(device.saving(), share, place, 'Seeds', () => false);

    // Its page is there: the share goes on from it, never stuck as failed,
    // and its own draft is on the server, to open.
    expect(outcome).toMatchObject({
      kind: 'saved',
      pageId: share.progress.ids.pageId,
      waiting: false,
    });
    expect(share.progress).toMatchObject({ sent: true, made: true, found: true, saved: true });
    // Its file went to the server with the draft naming it, never into the
    // other window's change, which waits as that window kept it, to meet
    // the share's draft as a conflict.
    const ref = share.progress.attached.get('a')!;
    expect(device.state.saved.at(-1)).toEqual([ref]);
    const waiting = await device.queue().entry(share.progress.ids.pageId);
    expect(waiting).toMatchObject({
      payload: { markdown: 'Seeds, and theirs', attachments: [] },
    });
  });

  /** A change another window keeps for the page as it is made, its answer then lost (#1127). */
  const theirsAsMade = (device: Awaited<ReturnType<typeof phone>>, goOffline = false) => {
    device.state.made = async ({ pageId, revisionId }) => {
      device.state.made = async () => {};
      await device.queue().saveDraft({
        page: { spaceId: place.spaceId, pageId },
        basedOn: revisionId,
        region: null,
        payload: newPayload({ title: 'Seeds', markdown: 'Seeds, and theirs' }),
        seen: null,
      });
      if (goOffline) device.state.online = false;
      throw noAnswer();
    };
  };

  it('lets another place be chosen after one refused for a change waiting here (#1549)', async () => {
    const device = await phone();
    const share = shareOf();
    const { made } = device.state;
    device.state.made = async () => {
      throw new ChangesHeld();
    };
    expect(await saveShare(device.saving(), share, place, 'Seeds', () => false)).toEqual({
      kind: 'failed',
      held: true,
    });
    expect(share.progress).toMatchObject({ sent: false, target: null });
    device.state.made = made;
    const elsewhere = { ...place, folderId: newId(FolderId) };
    const outcome = await saveShare(device.saving(), share, elsewhere, 'Seeds', () => false);
    expect(outcome).toMatchObject({ kind: 'saved' });
    expect(share.progress.target).toMatchObject({ folderId: elsewhere.folderId });
  });

  it('says a share of text found made is on the server, beside another window’s change (#1127)', async () => {
    const device = await phone();
    const share = shareOf();
    theirsAsMade(device);
    const outcome = await saveShare(device.saving(), share, place, 'Seeds', () => false);
    expect(outcome).toMatchObject({ kind: 'saved', waiting: false });
    expect(await device.queue().entry(share.progress.ids.pageId)).toMatchObject({
      payload: { markdown: 'Seeds, and theirs' },
    });
  });

  it('never sends again a file the server took for a found share’s draft, whose answer was lost (#1127)', async () => {
    const device = await phone();
    const share = shareOf('big-a');
    // Made, then offline: its file is kept on the phone only.
    theirsAsMade(device, true);
    expect(await saveShare(device.saving(), share, place, 'Seeds', () => false)).toEqual({
      kind: 'failed',
    });
    // Online, its file goes up, and the draft's answer is lost.
    device.state.online = true;
    device.state.losingSaves = 1;
    expect(await saveShare(device.saving(), share, place, 'Seeds', () => false)).toEqual({
      kind: 'failed',
    });
    const uploads = device.state.uploads;
    // The server lowers its limit below it: it isn't sent again, nor left out.
    device.state.limit = 10;
    const outcome = await saveShare(device.saving(), share, place, 'Seeds', () => false);
    expect(outcome).toMatchObject({ kind: 'saved', waiting: false, leftOut: false });
    expect(device.state.uploads).toBe(uploads);
    expect(device.state.saved.at(-1)).toEqual([share.progress.attached.get('big-a')]);
  });

  it('saves a found share’s draft to the server again beside another window’s change stopped as a conflict (#1127)', async () => {
    const device = await phone();
    const share = shareOf('a');
    theirsAsMade(device);
    // Its draft lands on the server, its answer lost.
    device.state.losingSaves = 1;
    expect(await saveShare(device.saving(), share, place, 'Seeds', () => false)).toEqual({
      kind: 'failed',
    });
    // The other window's change, sent, meets it as a conflict, and stops.
    const pageId = share.progress.ids.pageId;
    const theirs = await device.queue().entry(pageId);
    if (theirs?.kind !== 'page') throw new Error('No change waiting');
    await device.queue().saveDraft({
      page: { spaceId: place.spaceId, pageId },
      basedOn: share.progress.ids.revisionId,
      region: null,
      payload: theirs.payload,
      seen: theirs.version,
      stopped: true,
    });
    const outcome = await saveShare(device.saving(), share, place, 'Seeds', () => false);
    expect(outcome).toMatchObject({ kind: 'saved', waiting: false });
    expect(await device.queue().entry(pageId)).toMatchObject({
      payload: { markdown: 'Seeds, and theirs' },
      failure: { kind: 'conflict' },
    });
  });

  it('never sends again a file the server took for a found share, once another is refused (#1127)', async () => {
    const device = await phone();
    const share = shareOf('big-a', 'b');
    // Made, then offline: its files are kept on the phone only.
    theirsAsMade(device, true);
    expect(await saveShare(device.saving(), share, place, 'Seeds', () => false)).toEqual({
      kind: 'failed',
    });
    // Online, the server refuses the large one, takes the other, and then
    // the connection goes before the draft.
    device.state.online = true;
    // Sealed, the small one is still well under this; the large one isn't.
    device.state.limit = 200;
    device.state.uploaded = () => {
      device.state.online = false;
    };
    const checked = await saveShare(device.saving(), share, place, 'Seeds', () => false);
    expect(checked).toEqual({ kind: 'failed' });
    // Back, past a limit lowered below the one it took: that one isn't sent again.
    device.state.uploaded = () => {};
    device.state.online = true;
    device.state.limit = 0;
    const outcome = await saveShare(device.saving(), share, place, 'Seeds', () => false);
    expect(outcome).toMatchObject({ kind: 'saved', waiting: false, leftOut: true });
    expect(share.progress.leftOut).toEqual(new Set(['big-a']));
    expect(device.state.saved.at(-1)).toEqual([share.progress.attached.get('b')]);
  });

  it('keeps a found share to the server once the other window’s change goes, sending nothing twice (#1127)', async () => {
    const device = await phone();
    const share = shareOf('a');
    // Made, then offline: its file is kept on the phone only.
    theirsAsMade(device, true);
    expect(await saveShare(device.saving(), share, place, 'Seeds', () => false)).toEqual({
      kind: 'failed',
    });
    // Online, its file goes up, the draft's answer is lost, and the other
    // window's change is discarded.
    device.state.online = true;
    device.state.losingSaves = 1;
    expect(await saveShare(device.saving(), share, place, 'Seeds', () => false)).toEqual({
      kind: 'failed',
    });
    await device.queue().discard({ kind: 'page', id: share.progress.ids.pageId });
    const uploads = device.state.uploads;
    const outcome = await saveShare(device.saving(), share, place, 'Seeds', () => false);
    expect(outcome).toMatchObject({ kind: 'saved', waiting: false });
    expect(device.state.uploads).toBe(uploads);
    expect(await device.queue().entries()).toEqual([]);
  });

  it('still sends a found share’s draft when a file it has is refused again past a lowered limit (#1127)', async () => {
    const device = await phone();
    const share = shareOf('big-a');
    // Made, then offline: its file is kept on the phone only.
    theirsAsMade(device, true);
    expect(await saveShare(device.saving(), share, place, 'Seeds', () => false)).toEqual({
      kind: 'failed',
    });
    // Online, its file goes up, the draft's answer is lost, and an hour
    // passes, with a lock: nothing remembers it went.
    device.state.online = true;
    device.state.losingSaves = 1;
    expect(await saveShare(device.saving(), share, place, 'Seeds', () => false)).toEqual({
      kind: 'failed',
    });
    share.progress.uploaded.clear();
    await device.lock();
    // The server, older than the hash check, refuses it again, though it
    // has it, past a lowered limit or as the account is full: the draft goes
    // all the same, with it.
    device.state.limit = 10;
    device.state.full = true;
    const outcome = await saveShare(device.saving(), share, place, 'Seeds', () => false);
    expect(outcome).toMatchObject({ kind: 'saved', leftOut: false });
    expect(device.state.saved.at(-1)).toEqual([share.progress.attached.get('big-a')]);
  });

  /** The other window's change waiting here is sent, and lands on the server: nothing waits now. */
  const theirsLand = async (device: Awaited<ReturnType<typeof phone>>, pageId: PageId) => {
    await device.queue().discard({ kind: 'page', id: pageId });
    device.state.heads.set(pageId, newId(RevisionId));
  };

  it('keeps a found share’s draft on the phone as a conflict once another window’s change landed first (#1180)', async () => {
    const device = await phone();
    const share = shareOf('a');
    // Made, then offline: its file is kept on the phone only.
    theirsAsMade(device, true);
    expect(await saveShare(device.saving(), share, place, 'Seeds', () => false)).toEqual({
      kind: 'failed',
    });
    const pageId = share.progress.ids.pageId;
    await theirsLand(device, pageId);
    device.state.online = true;

    const outcome = await saveShare(device.saving(), share, place, 'Seeds', () => false);

    // Never put on top of theirs unseen, nor failed for good: it waits here,
    // stopped as a conflict on the draft it was made on, with its file.
    expect(outcome).toEqual({
      kind: 'saved',
      pageId,
      waiting: false,
      leftOut: false,
      conflict: true,
    });
    const ref = share.progress.attached.get('a')!;
    expect(await device.queue().entry(pageId)).toMatchObject({
      basedOn: share.progress.ids.revisionId,
      payload: { attachments: [ref] },
      failure: { kind: 'conflict' },
    });
    expect(await device.queue().held([ref])).toEqual([ref]);
    // Asked again, as after a lock: the same, nothing saved again.
    const saves = device.state.saved.length;
    expect(await saveShare(device.saving(), share, place, 'Seeds', () => false)).toEqual(outcome);
    expect(device.state.saved).toHaveLength(saves);
    // Let go of, its file stays for the change naming it.
    share.progress.release?.();
    await device.queue().reclaim(Date.now() + WEEK + 1);
    await device.queue().reclaim(Date.now() + 2 * (WEEK + 1));
    expect(await device.queue().held([ref])).toEqual([ref]);
  });

  it('never writes a found share’s conflict over another window’s change waiting here (#1180)', async () => {
    const device = await phone();
    const share = shareOf('a');
    theirsAsMade(device, true);
    expect(await saveShare(device.saving(), share, place, 'Seeds', () => false)).toEqual({
      kind: 'failed',
    });
    const pageId = share.progress.ids.pageId;
    await theirsLand(device, pageId);
    // Another window keeps a second change, on top of what landed.
    const head = device.state.heads.get(pageId)!;
    const theirs = newPayload({ title: 'Seeds', markdown: 'Theirs again' });
    await device.queue().saveDraft({
      page: { spaceId: place.spaceId, pageId },
      basedOn: head,
      region: null,
      payload: theirs,
      seen: null,
    });
    device.state.online = true;

    // Tried again once that change has gone.
    expect(await saveShare(device.saving(), share, place, 'Seeds', () => false)).toEqual({
      kind: 'failed',
    });
    expect(await device.queue().entry(pageId)).toMatchObject({
      basedOn: head,
      payload: { markdown: 'Theirs again' },
      failure: null,
    });
    await theirsLand(device, pageId);
    expect(await saveShare(device.saving(), share, place, 'Seeds', () => false)).toMatchObject({
      kind: 'saved',
      conflict: true,
    });
  });

  it('keeps no conflict for a stale base found before the request went (#1180)', async () => {
    const device = await phone();
    const share = shareOf('a');
    theirsAsMade(device, true);
    expect(await saveShare(device.saving(), share, place, 'Seeds', () => false)).toEqual({
      kind: 'failed',
    });
    const pageId = share.progress.ids.pageId;
    await theirsLand(device, pageId);
    device.state.online = true;
    // Its base gone, as by draft retention: the server was never asked.
    device.state.baseGone = true;
    expect(await saveShare(device.saving(), share, place, 'Seeds', () => false)).toEqual({
      kind: 'failed',
    });
    expect(await device.queue().entry(pageId)).toBeNull();
    expect(share.progress).toMatchObject({ saved: false, conflict: false });
    share.progress.release?.();
  });

  it('leaves out of a found share’s conflict a file the server refused, keeping the rest (#1180)', async () => {
    const device = await phone();
    const share = shareOf('big-a', 'b');
    // Made, then offline: its files are kept on the phone only.
    theirsAsMade(device, true);
    expect(await saveShare(device.saving(), share, place, 'Seeds', () => false)).toEqual({
      kind: 'failed',
    });
    const pageId = share.progress.ids.pageId;
    await theirsLand(device, pageId);
    // Back, past a limit the large one is over, sealed; the small one isn't.
    device.state.online = true;
    device.state.limit = 200;

    const outcome = await saveShare(device.saving(), share, place, 'Seeds', () => false);

    expect(outcome).toMatchObject({ kind: 'saved', conflict: true, leftOut: true });
    expect(share.progress.leftOut).toEqual(new Set(['big-a']));
    const b = share.progress.attached.get('b')!;
    expect(await device.queue().entry(pageId)).toMatchObject({
      payload: { attachments: [b] },
      failure: { kind: 'conflict' },
    });
    share.progress.release?.();
  });

  it('keeps no conflict naming a file this phone doesn’t hold (#1180)', async () => {
    const device = await phone();
    const share = shareOf('a');
    // Made, then offline: its file is kept on the phone only.
    theirsAsMade(device, true);
    expect(await saveShare(device.saving(), share, place, 'Seeds', () => false)).toEqual({
      kind: 'failed',
    });
    // The queue no longer holds it, as when a change of keys failed to move it.
    const ref = share.progress.attached.get('a')!;
    share.progress.release?.();
    await device.queue().sent([ref]);
    expect(await device.queue().held([ref])).toEqual([]);
    const pageId = share.progress.ids.pageId;
    await theirsLand(device, pageId);
    device.state.online = true;

    expect(await saveShare(device.saving(), share, place, 'Seeds', () => false)).toEqual({
      kind: 'failed',
    });
    expect(await device.queue().entry(pageId)).toBeNull();
    expect(share.progress).toMatchObject({ saved: false, conflict: false });
  });

  it('keeps no conflict naming a file the server took just now but this phone lost (#1180)', async () => {
    const device = await phone();
    const share = shareOf('a');
    theirsAsMade(device);
    // Found, online: its file goes to the server at attach, then the sheet goes.
    expect(
      await saveShare(
        device.saving(),
        share,
        place,
        'Seeds',
        () => share.progress.attached.size === 1,
      ),
    ).toEqual({ kind: 'gone' });
    const ref = share.progress.attached.get('a')!;
    expect(share.progress.uploaded.has(ref.blobHash)).toBe(true);
    // The queue no longer holds it: the server lets go of it after a day,
    // maybe before the person merges, so the conflict waits for it.
    share.progress.release?.();
    await device.queue().sent([ref]);
    const pageId = share.progress.ids.pageId;
    await theirsLand(device, pageId);
    expect(await saveShare(device.saving(), share, place, 'Seeds', () => false)).toEqual({
      kind: 'failed',
    });
    expect(await device.queue().entry(pageId)).toBeNull();
  });

  it('keeps no conflict while another window’s publish of the page waits here (#1180)', async () => {
    const device = await phone();
    const share = shareOf('a');
    theirsAsMade(device, true);
    expect(await saveShare(device.saving(), share, place, 'Seeds', () => false)).toEqual({
      kind: 'failed',
    });
    const pageId = share.progress.ids.pageId;
    // Its change landed, and its publish waits, as the connection went between them.
    await theirsLand(device, pageId);
    const head = device.state.heads.get(pageId)!;
    await device.queue().publish({
      page: { spaceId: place.spaceId, pageId },
      title: 'Seeds',
      draftHead: head,
    });
    device.state.online = true;

    expect(await saveShare(device.saving(), share, place, 'Seeds', () => false)).toEqual({
      kind: 'failed',
    });
    expect(await device.queue().entry(pageId)).toBeNull();
    const waiting = await device.queue().waiting(pageId);
    expect(waiting).toHaveLength(1);
    expect(waiting[0]).toMatchObject({ kind: 'publish', draftHead: head, failure: null });
    share.progress.release?.();
  });

  it('keeps no conflict while the account is full, trying again once there’s room (#1180)', async () => {
    const device = await phone();
    const share = shareOf('a');
    theirsAsMade(device, true);
    expect(await saveShare(device.saving(), share, place, 'Seeds', () => false)).toEqual({
      kind: 'failed',
    });
    const pageId = share.progress.ids.pageId;
    await theirsLand(device, pageId);
    device.state.online = true;
    device.state.full = true;
    expect(await saveShare(device.saving(), share, place, 'Seeds', () => false)).toEqual({
      kind: 'failed',
    });
    expect(await device.queue().entry(pageId)).toBeNull();
    device.state.full = false;
    expect(await saveShare(device.saving(), share, place, 'Seeds', () => false)).toMatchObject({
      kind: 'saved',
      conflict: true,
      leftOut: false,
    });
    share.progress.release?.();
  });

  it('sends a found share’s files to the server at attach beside another window’s change (#1191)', async () => {
    const device = await phone();
    const share = shareOf('a');
    theirsAsMade(device);
    // The sheet goes once the file is attached, before any draft names it.
    const outcome = await saveShare(
      device.saving(),
      share,
      place,
      'Seeds',
      () => share.progress.attached.size === 1,
    );
    expect(outcome).toEqual({ kind: 'gone' });
    const ref = share.progress.attached.get('a')!;
    expect(device.state.staged.has(ref.blobHash)).toBe(true);
    expect(share.progress.uploaded.has(ref.blobHash)).toBe(true);
    // The other window's change waits as it was kept.
    expect(await device.queue().entry(share.progress.ids.pageId)).toMatchObject({
      payload: { markdown: 'Seeds, and theirs', attachments: [] },
    });
    share.progress.release?.();
  });

  it('notes only what the server took, not what waits on the phone', async () => {
    const device = await phone();
    const { share, a, b } = await halfOnline(device);
    expect([...share.progress.uploaded.keys()]).toEqual([a.blobHash]);
    expect(share.progress.uploaded.has(b.blobHash)).toBe(false);
  });

  it('holds its files across sessions only while it is the share held', async () => {
    for (const held of [true, false]) {
      const device = await phone();
      // Signed out while the file goes up: the share is let go of meanwhile.
      if (!held) device.state.uploaded = () => device.signedOut();
      const share = shareOf('a');
      // The sheet goes once the file is attached, before a draft names it,
      // as with a lock: only a hold keeps the file from reclaim, in the
      // session opened after.
      const outcome = await saveShare(
        device.saving(),
        share,
        place,
        'Seeds',
        () => share.progress.attached.size === 1,
      );
      expect(outcome).toEqual({ kind: 'gone' });
      const ref = share.progress.attached.get('a')!;
      await device.lock();
      const now = Date.now();
      await device.queue().reclaim(now);
      await device.queue().reclaim(now + WEEK + 1);
      expect(await device.queue().held([ref])).toHaveLength(held ? 1 : 0);
      expect(share.progress.release === null).toBe(!held);
      share.progress.release?.();
    }
  });
});
