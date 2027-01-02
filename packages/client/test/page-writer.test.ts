// Where the page writer sends each write (ADR 0009, decision 7): to the
// server, or into this device's queue offline, online while what it writes
// on has a change waiting, and after a request that got no answer, under
// the IDs it was sent with. A refusal is the caller's to show, and nothing
// is queued. Over a queue in memory and a fake server.
import { describe, expect, it } from 'vite-plus/test';
import {
  ApiError,
  createPageWriter,
  DropsForGood,
  FolderId,
  generateIdentity,
  IdentityId,
  InstallationId,
  keptOperations,
  linkTableOf,
  memoryKeptStore,
  newFolderMetadata,
  newId,
  newPayload,
  OWNER_REGION,
  PageId,
  queueOperations,
  QueueReadFailed,
  RevisionId,
  ShareId,
  SpaceId,
  sealAttachment,
  type ClientContext,
  type pageOperations,
  type ServerWrites,
} from '../src/index.ts';
import { JoinId, LiveSessionId } from '@wikistow/contracts';

type Connection = 'online' | 'offline' | 'no answer' | 'refused';

/** A writer over a fresh queue, with a server that records what it's asked. */
async function writerOn(connection: Connection) {
  const installationId = newId(InstallationId);
  const identity = generateIdentity({ id: newId(IdentityId), kind: 'human' });
  const store = memoryKeptStore();
  const kept = await keptOperations.KeptContent.open(store, {
    identity,
    installationId,
  });
  const queue = kept.queue;
  const asked: (keyof ServerWrites)[] = [];
  // The IDs the last request was sent with.
  const sent: {
    pageId?: PageId;
    revisionId?: RevisionId;
    folderId?: FolderId;
    markdown?: string | undefined;
  } = {};
  const answer = <T>(call: keyof ServerWrites, value: T): Promise<T> => {
    asked.push(call);
    if (connection === 'no answer') return Promise.reject(new ApiError(0, 'network', 'No answer'));
    if (connection === 'refused') return Promise.reject(new ApiError(404, 'not-found', 'Gone'));
    return Promise.resolve(value);
  };
  const server: ServerWrites = {
    createPage: async ({ pageId, revisionId, markdown, madeIn, requestFailed }) => {
      Object.assign(sent, { pageId, revisionId, markdown });
      // Asked, its request went, as its failure says.
      const made = await answer('createPage', pageId).catch((error: unknown) => {
        requestFailed?.(error);
        throw error;
      });
      madeIn?.(OWNER_REGION);
      return made;
    },
    createFolder: ({ folderId }) => {
      sent.folderId = folderId;
      return answer('createFolder', undefined);
    },
    saveDraft: ({ revisionId = newId(RevisionId), payload }) => {
      sent.revisionId = revisionId;
      return answer('saveDraft', {
        revisionId,
        repaired: false,
        region: OWNER_REGION,
        payload,
        inUse: payload,
        renamed: [],
        linksKept: false,
      });
    },
    checkFileSize: async () => {},
    uploadAttachment: (page, file) =>
      answer(
        'uploadAttachment',
        sealAttachment({ target: { installationId, ...page, audience: 'draft' }, ...file }).ref,
      ),
    uploadBlob: () => answer('uploadBlob', undefined),
    updateMetadata: () => answer('updateMetadata', undefined),
    deleteNode: () => answer('deleteNode', undefined),
  };
  const writer = createPageWriter({ queue, server, isOnline: () => connection !== 'offline' });
  return {
    writer,
    queue,
    sent,
    calls: () => asked,
    kept: { store, installationId, content: kept },
  };
}

const file = { name: 'a.txt', mediaType: 'text/plain', bytes: new Uint8Array([1, 2, 3]) };

/** A page the server has, and its draft. */
const pageOnServer = () => {
  const page: pageOperations.PageRef = { spaceId: newId(SpaceId), pageId: newId(PageId) };
  return {
    page,
    basedOn: newId(RevisionId),
    payload: newPayload({ title: 'Lisbon', markdown: 'Hi' }),
  };
};

const CONNECTIONS: Connection[] = ['online', 'offline', 'no answer', 'refused'];
const cases = CONNECTIONS.flatMap((connection) =>
  [false, true].map((waiting) => ({ connection, waiting })),
);

// Where a write goes: the server alone, the queue alone (the server never
// asked), the queue after the server was asked and didn't answer, or
// nowhere, as the server refused it.
const where = ({ connection, waiting }: { connection: Connection; waiting: boolean }) => {
  if (connection === 'offline' || waiting) return 'queue';
  return connection === 'online' ? 'server' : connection === 'no answer' ? 'lost' : 'refused';
};

describe('the page writer', () => {
  it('reads a waiting change with the pages picked for its links in its table (#1301)', async () => {
    const { writer, queue } = await writerOn('offline');
    const { page, basedOn, payload } = pageOnServer();
    const [before, picked] = [newId(PageId), newId(PageId)];
    const typed = {
      ...payload,
      extensions: {
        'wikistow.links': {
          format: 1,
          links: [
            { key: 'plan', pageId: before },
            { key: 'peas', pageId: before },
          ],
        },
      },
    };
    const drafts = writer.draft(page, { seen: null });
    const linkChoices = new Map([['plan', picked]]);
    const saved = await drafts.save({ basedOn, payload: typed, linkChoices });
    const asPicked = new Map([
      ['peas', before],
      ['plan', picked],
    ]);
    // For what shows it, while the view builds its next save on it as typed.
    expect(linkTableOf(saved.payload)).toEqual(asPicked);
    expect(saved.inUse).toEqual(typed);
    // As the index reads it.
    expect(linkTableOf((await queue.drafts())[0]!.payload)).toEqual(asPicked);
    // Sent as typed, its picks beside it.
    expect(await queue.entry(page.pageId)).toMatchObject({
      payload: typed,
      picks: { plan: picked },
    });
  });

  it('fails to read a waiting change for a live join while it can’t be read, never as none (#1233)', async () => {
    const { writer, queue, kept } = await writerOn('offline');
    const { page, basedOn, payload } = pageOnServer();
    await queue.saveDraft({ page, basedOn, region: null, payload, seen: null });
    const drafts = writer.draft(page, { seen: null });
    const read = kept.store.queue.read.bind(kept.store.queue);
    kept.store.queue.read = async () => {
      throw new Error('Not now');
    };
    await expect(drafts.joinEntry()).rejects.toBeInstanceOf(QueueReadFailed);
    // What only shows it still counts it as none.
    expect(await drafts.waitingChange()).toBeNull();
    kept.store.queue.read = read;
    expect((await drafts.joinEntry()).entry).toMatchObject({ id: page.pageId, payload });
  });

  describe.each(cases)('$connection, with a change waiting: $waiting', (row) => {
    const expected = where(row);

    it('saves a draft', async () => {
      const { writer, queue, sent, calls } = await writerOn(row.connection);
      const { page, basedOn, payload } = pageOnServer();
      let seen: number | null = null;
      if (row.waiting) {
        seen = await queue.saveDraft({ page, basedOn, region: null, payload, seen: null });
      }
      const drafts = writer.draft(page, { seen });
      const next = { ...payload, markdown: 'Hi again' };

      const saving = drafts.save({ basedOn, payload: next });

      if (expected === 'refused') {
        await expect(saving).rejects.toMatchObject({ code: 'not-found' });
        expect(calls()).toEqual(['saveDraft']);
        expect(await queue.entries()).toEqual([]);
        return;
      }
      const written = await saving;
      const entry = await queue.entry(page.pageId);
      if (expected === 'server') {
        expect(calls()).toEqual(['saveDraft']);
        expect(entry).toBeNull();
        expect(written.linksKept).toBe(false);
        return;
      }
      // Into the queue, shown as saved on its base, as typed.
      expect(written).toMatchObject({ revisionId: basedOn, payload: next, linksKept: true });
      expect(entry).toMatchObject({ kind: 'page', basedOn, payload: { markdown: 'Hi again' } });
      if (expected === 'queue') {
        expect(calls()).toEqual([]);
        expect(entry).toMatchObject({ sending: null });
      } else {
        // Kept under the revision ID it was sent with, to be sent again under it.
        expect(calls()).toEqual(['saveDraft']);
        expect(entry).toMatchObject({ sending: { revisionId: sent.revisionId } });
      }
      // The next save goes on top of what's waiting.
      expect(await drafts.waitingHead()).toBe(basedOn);
    });

    it('makes a page', async () => {
      const { writer, queue, sent, calls } = await writerOn(row.connection);
      const spaceId = newId(SpaceId);
      const parentId = row.waiting
        ? (await queue.newFolder({ spaceId, parentId: null, metadata: newFolderMetadata('Trips') }))
            .id
        : newId(FolderId);

      const making = writer.newPage({ spaceId, parentId, title: 'Lisbon' });

      if (expected === 'refused') {
        await expect(making).rejects.toMatchObject({ code: 'not-found' });
        expect(calls()).toEqual(['createPage']);
        expect(await queue.entries()).toEqual([]);
        return;
      }
      const pageId = await making;
      const entry = await queue.entry(pageId);
      if (expected === 'server') {
        expect(calls()).toEqual(['createPage']);
        expect(sent.pageId).toBe(pageId);
        expect(entry).toBeNull();
        return;
      }
      expect(entry).toMatchObject({
        kind: 'page',
        spaceId,
        newPage: { parentId },
        payload: { title: 'Lisbon' },
      });
      if (expected === 'queue') {
        expect(calls()).toEqual([]);
      } else {
        // The page's ID and its first draft's are the ones the request used.
        expect(calls()).toEqual(['createPage']);
        expect(sent.pageId).toBe(pageId);
        expect(entry).toMatchObject({
          newPage: { revisionId: sent.revisionId },
          sending: { revisionId: sent.revisionId },
        });
      }
    });

    it('makes a page with its first draft’s text, and names that draft', async () => {
      const { writer, queue, sent } = await writerOn(row.connection);
      const spaceId = newId(SpaceId);
      const parentId = row.waiting
        ? (await queue.newFolder({ spaceId, parentId: null, metadata: newFolderMetadata('Trips') }))
            .id
        : newId(FolderId);

      const making = writer.newPageDraft({ spaceId, parentId, title: 'Lisbon', markdown: 'Hi' });

      if (expected === 'refused') {
        await expect(making).rejects.toMatchObject({ code: 'not-found' });
        return;
      }
      const { pageId, revisionId } = await making;
      const entry = await queue.entry(pageId);
      if (expected === 'server') {
        expect(sent).toMatchObject({ pageId, revisionId, markdown: 'Hi' });
        expect(entry).toBeNull();
      } else {
        expect(entry).toMatchObject({
          newPage: { revisionId },
          payload: { title: 'Lisbon', markdown: 'Hi' },
        });
      }
      // A save on top of it goes where the page is.
      const drafts = writer.draft({ spaceId, pageId }, { seen: null });
      const basedOn = (await drafts.waitingHead()) ?? revisionId;
      expect(basedOn).toBe(revisionId);
      await drafts.save({
        basedOn,
        payload: newPayload({ title: 'Lisbon', markdown: 'Hi there' }),
      });
      if (expected !== 'server') {
        expect(await queue.entry(pageId)).toMatchObject({ payload: { markdown: 'Hi there' } });
      }
    });

    it.each([false, true])(
      'makes a page under the IDs its caller kept, once, sent before: %s',
      async (before) => {
        const { writer, queue, sent, calls } = await writerOn(row.connection);
        const spaceId = newId(SpaceId);
        const parentId = row.waiting
          ? (
              await queue.newFolder({
                spaceId,
                parentId: null,
                metadata: newFolderMetadata('Trips'),
              })
            ).id
          : newId(FolderId);
        const ids = { pageId: newId(PageId), revisionId: newId(RevisionId), sent: before };
        const input = { spaceId, parentId, title: 'Lisbon', markdown: 'Hi', ids };

        const making = writer.newPageDraft(input);

        if (expected === 'refused') {
          await expect(making).rejects.toMatchObject({ code: 'not-found' });
          return;
        }
        const made = await making;
        expect(made).toEqual({
          pageId: ids.pageId,
          revisionId: ids.revisionId,
          version: expected === 'server' ? null : expect.any(Number),
          // Made on the server, in the region it says; else here, to be sealed once sent.
          region: expected === 'server' ? OWNER_REGION : null,
        });
        if (expected === 'server') {
          expect(sent).toMatchObject({ pageId: ids.pageId, revisionId: ids.revisionId });
          return;
        }
        const entry = await queue.entry(ids.pageId);
        expect(entry).toMatchObject({
          newPage: { revisionId: ids.revisionId },
          payload: { markdown: 'Hi' },
          version: made.version,
        });
        // Kept as sent if a request under them got no answer, or may have
        // gone before (a reload): the server may have it, under them.
        const asSent = expected === 'lost' || before;
        expect(entry).toMatchObject({
          sending: asSent ? { revisionId: ids.revisionId } : null,
        });
        // Made again, as after a reload: refused, the page waiting as it was.
        const asked = calls().length;
        await expect(
          writer.newPageDraft({ ...input, markdown: 'Other', ids: { ...ids, sent: true } }),
        ).rejects.toMatchObject({ status: 409, code: 'duplicate' });
        expect(calls()).toHaveLength(asked);
        expect(await queue.entry(ids.pageId)).toEqual(entry);
      },
    );

    it('makes a folder', async () => {
      const { writer, queue, sent, calls } = await writerOn(row.connection);
      const spaceId = newId(SpaceId);
      const parentId = row.waiting
        ? (await queue.newFolder({ spaceId, parentId: null, metadata: newFolderMetadata('Trips') }))
            .id
        : null;

      const making = writer.newFolder({ spaceId, parentId, name: 'Photos' });

      if (expected === 'refused') {
        await expect(making).rejects.toMatchObject({ code: 'not-found' });
        expect(calls()).toEqual(['createFolder']);
        expect(await queue.entries()).toEqual([]);
        return;
      }
      const folderId = await making;
      const entry = await queue.entry(folderId);
      if (expected === 'server') {
        expect(calls()).toEqual(['createFolder']);
        expect(sent.folderId).toBe(folderId);
        expect(entry).toBeNull();
        return;
      }
      expect(entry).toMatchObject({ kind: 'folder', spaceId, parentId });
      if (expected === 'queue') {
        expect(calls()).toEqual([]);
      } else {
        // Under the ID the request used.
        expect(calls()).toEqual(['createFolder']);
        expect(sent.folderId).toBe(folderId);
      }
    });

    it('adds a file', async () => {
      const { writer, queue, calls, kept } = await writerOn(row.connection);
      const { page, basedOn, payload } = pageOnServer();
      if (row.waiting) await queue.saveDraft({ page, basedOn, region: null, payload, seen: null });

      const added = writer.attach(page, file);

      if (expected === 'lost' || expected === 'refused') {
        // A file is no change to send later: it fails, as the upload did,
        // and nothing of it is kept.
        await expect(added).rejects.toBeInstanceOf(ApiError);
        expect(calls()).toEqual(['uploadBlob']);
        expect((await kept.store.queue.list()).filter((item) => item.name.startsWith('b'))).toEqual(
          [],
        );
        return;
      }
      const ref = await added;
      if (expected === 'server') {
        // Uploaded, and kept here too until a save naming it lands (#1048).
        expect(calls()).toEqual(['uploadBlob']);
        expect(await queue.held([ref])).toEqual([ref]);
      } else {
        // Sealed for the draft now, and kept here until a save naming it lands.
        expect(calls()).toEqual([]);
        expect(await queue.held([ref])).toEqual([ref]);
      }
    });
  });

  it('uploads files the queue holds before a save online, and lets go of them after', async () => {
    const { writer, queue, calls } = await writerOn('online');
    const { page, basedOn, payload } = pageOnServer();
    // Added while the page's draft saved into the queue, which has been sent since.
    const ref = await queue.attach(page, file);
    const drafts = writer.draft(page, { seen: null });

    await drafts.save({ basedOn, payload: { ...payload, attachments: [ref] } });

    expect(calls()).toEqual(['uploadBlob', 'saveDraft']);
    await expect.poll(() => queue.held([ref])).toEqual([]);
  });

  it('keeps a file uploaded online until a save naming it lands, without uploading it again (#1048)', async () => {
    const { writer, queue, calls } = await writerOn('online');
    const { page, basedOn, payload } = pageOnServer();
    const ref = await writer.attach(page, file);
    const drafts = writer.draft(page, { seen: null });

    await drafts.save({ basedOn, payload: { ...payload, attachments: [ref] } });

    // Uploaded just now: not again before the save.
    expect(calls()).toEqual(['uploadBlob', 'saveDraft']);
    await expect.poll(() => queue.held([ref])).toEqual([]);
  });

  it('refuses a file online that this device can’t keep, uploading nothing (#1048)', async () => {
    const { writer, queue, calls } = await writerOn('online');
    const { page } = pageOnServer();
    queue.close();

    await expect(writer.attach(page, file)).rejects.toMatchObject({ name: 'QueueClosed' });

    expect(calls()).toEqual([]);
  });

  it('refuses a save whose answer was lost over a change another window queued meanwhile', async () => {
    const { queue } = await writerOn('online');
    const { page, basedOn, payload } = pageOnServer();
    // The server took the save, and another window queued its own before the answer was lost.
    const server = {
      saveDraft: async () => {
        await queue.saveDraft({ page, basedOn, region: null, payload, seen: null });
        throw new ApiError(0, 'network', 'No answer');
      },
      uploadBlob: async () => {},
    } as unknown as ServerWrites;
    const drafts = createPageWriter({ queue, server, isOnline: () => true }).draft(page, {
      seen: null,
    });
    const mine = { ...payload, markdown: 'Mine' };

    await expect(drafts.save({ basedOn, payload: mine })).rejects.toMatchObject({
      code: 'stale-head',
    });

    // Theirs stays as it was, and this view keeps its draft, to merge with it.
    expect(drafts.conflictWithDevice()).toBe(true);
    const theirs = await queue.entry(page.pageId);
    expect(theirs?.kind === 'page' && theirs.payload).toEqual(payload);
  });

  it('keeps a file uploaded for a live session too, as the session may end before its save', async () => {
    const { writer, queue, calls } = await writerOn('online');
    const { page } = pageOnServer();

    const ref = await writer.draft(page, { seen: null }).attach(file, { server: true });

    expect(calls()).toEqual(['uploadBlob']);
    expect(await queue.held([ref])).toEqual([ref]);
  });

  it('lets go of the files of a save found landed under its ID before', async () => {
    const { queue } = await writerOn('online');
    const { page, basedOn, payload } = pageOnServer();
    const ref = await queue.attach(page, file);
    const server = {
      saveDraft: async () => {
        throw new ApiError(409, 'duplicate', 'That version exists');
      },
      uploadBlob: async () => {},
    } as unknown as ServerWrites;
    const drafts = createPageWriter({ queue, server, isOnline: () => true }).draft(page, {
      seen: null,
    });

    const saving = drafts.save({
      basedOn,
      payload: { ...payload, attachments: [ref] },
      revisionId: newId(RevisionId),
    });

    await expect(saving).rejects.toMatchObject({ code: 'duplicate' });
    await expect.poll(() => queue.held([ref])).toEqual([]);
  });

  it('uploads nothing for a session that ended while the file was being kept', async () => {
    const { queue } = await writerOn('online');
    const { page } = pageOnServer();
    const put: Uint8Array[] = [];

    const attaching = queue.attachOnline(page, file, async (blob) => void put.push(blob));
    queue.close();

    await expect(attaching).rejects.toMatchObject({ name: 'QueueClosed' });
    expect(put).toEqual([]);
  });

  it('keeps a save whose file got no answer as one never sent', async () => {
    const { queue } = await writerOn('online');
    const { page, basedOn, payload } = pageOnServer();
    const ref = await queue.attach(page, file);
    const server = {
      saveDraft: async () => {
        throw new Error('Never asked');
      },
      uploadBlob: async () => {
        throw new ApiError(0, 'network', 'No answer');
      },
    } as unknown as ServerWrites;
    const drafts = createPageWriter({ queue, server, isOnline: () => true }).draft(page, {
      seen: null,
    });

    await drafts.save({ basedOn, payload: { ...payload, attachments: [ref] } });

    // Waiting here, its ID the queue's to pick once it is sent.
    const entry = await queue.entryNow(page.pageId);
    expect(entry?.payload.attachments).toEqual([ref]);
    expect(entry?.sending).toBeNull();
  });

  it('keeps a retry whose file got no answer as sent under its ID', async () => {
    const { queue } = await writerOn('online');
    const { page, basedOn, payload } = pageOnServer();
    const ref = await queue.attach(page, file);
    const server = {
      saveDraft: async () => {
        throw new Error('Never asked');
      },
      uploadBlob: async () => {
        throw new ApiError(0, 'network', 'No answer');
      },
    } as unknown as ServerWrites;
    const drafts = createPageWriter({ queue, server, isOnline: () => true }).draft(page, {
      seen: null,
    });
    const given = newId(RevisionId);

    await drafts.save({
      basedOn,
      payload: { ...payload, attachments: [ref] },
      revisionId: given,
      sent: true,
    });

    expect((await queue.entryNow(page.pageId))?.sending?.revisionId).toBe(given);
  });

  it('keeps a retry whose file was refused as sent under its ID, to learn whether it landed', async () => {
    const { queue } = await writerOn('online');
    const { page, basedOn, payload } = pageOnServer();
    const ref = await queue.attach(page, file);
    const server = {
      saveDraft: async () => {
        throw new Error('Never asked');
      },
      uploadBlob: async () => {
        throw new ApiError(429, 'rate-limited', 'Too many');
      },
    } as unknown as ServerWrites;
    const drafts = createPageWriter({ queue, server, isOnline: () => true }).draft(page, {
      seen: null,
    });
    const given = newId(RevisionId);

    await drafts.save({
      basedOn,
      payload: { ...payload, attachments: [ref] },
      revisionId: given,
      sent: true,
    });

    expect((await queue.entryNow(page.pageId))?.sending?.revisionId).toBe(given);
    // A retry refused for the page or the session itself is the caller's to show.
    const gone = {
      ...server,
      uploadBlob: async () => {
        throw new ApiError(404, 'not-found', 'Gone');
      },
    } as unknown as ServerWrites;
    const lostPage = pageOnServer();
    const ref3 = await queue.attach(lostPage.page, file);
    const refusedRetry = createPageWriter({ queue, server: gone, isOnline: () => true }).draft(
      lostPage.page,
      { seen: null },
    );
    await expect(
      refusedRetry.save({
        basedOn: lostPage.basedOn,
        payload: { ...lostPage.payload, attachments: [ref3] },
        revisionId: newId(RevisionId),
        sent: true,
      }),
    ).rejects.toMatchObject({ code: 'not-found' });
    expect(await queue.entryNow(lostPage.page.pageId)).toBeNull();
    // A first try refused so is the caller's to show.
    const other = pageOnServer();
    const ref2 = await queue.attach(other.page, file);
    const fresh = createPageWriter({ queue, server, isOnline: () => true }).draft(other.page, {
      seen: null,
    });
    await expect(
      fresh.save({ basedOn: other.basedOn, payload: { ...other.payload, attachments: [ref2] } }),
    ).rejects.toMatchObject({ code: 'rate-limited' });
  });

  it('sends a save whose file is refused for good, to learn whether it landed', async () => {
    const { queue } = await writerOn('online');
    const { page, basedOn, payload } = pageOnServer();
    const ref = await queue.attach(page, file);
    const given = newId(RevisionId);
    // A server that takes no hash refuses the stored file as too large, though the try landed.
    let landed = false;
    const asked: RevisionId[] = [];
    const server = {
      saveDraft: async ({ revisionId }: { revisionId: RevisionId }) => {
        asked.push(revisionId);
        throw landed
          ? new ApiError(409, 'duplicate', 'Landed')
          : new ApiError(422, 'missing-blob', 'No such file');
      },
      uploadBlob: async () => {
        throw new ApiError(413, 'payload-too-large', 'Too large');
      },
    } as unknown as ServerWrites;
    const drafts = createPageWriter({ queue, server, isOnline: () => true }).draft(page, {
      seen: null,
    });
    const retry = {
      basedOn,
      payload: { ...payload, attachments: [ref] },
      revisionId: given,
      sent: true,
    };

    // Never landed: the file's refusal, and nothing is queued.
    await expect(drafts.save(retry)).rejects.toMatchObject({ code: 'payload-too-large' });
    expect(asked).toEqual([given]);
    expect(await queue.entryNow(page.pageId)).toBeNull();
    // A first try refused so goes too, as the server may have its file.
    await expect(
      drafts.save({ basedOn, payload: { ...payload, attachments: [ref] } }),
    ).rejects.toMatchObject({ code: 'payload-too-large' });
    expect(asked).toHaveLength(2);
    asked.pop();
    // Landed: as for any duplicate, the caller learns so.
    landed = true;
    await expect(drafts.save(retry)).rejects.toMatchObject({ code: 'duplicate' });
    expect(asked).toEqual([given, given]);
  });

  for (const fails of ['listing', 'read'] as const) {
    it(`saves online though a file’s ${fails} fails for now, unless the server lacks it (#1840)`, async () => {
      const { queue, kept } = await writerOn('online');
      const { page, basedOn, payload } = pageOnServer();
      const ref = await queue.attach(page, file);
      const [unread] = (await kept.store.queue.list()).map((item) => item.name);
      const later = await queue.attach(page, { ...file, bytes: new Uint8Array([4]) });
      const { list, read } = kept.store.queue;
      // As the desktop's folder while another program holds it.
      if (fails === 'listing') {
        kept.store.queue.list = async () => [];
        kept.store.queue.listOrFail = async () => {
          throw new Error('EBUSY');
        };
      } else {
        kept.store.queue.read = async (name) => {
          if (name === unread) throw new Error('EBUSY');
          return read(name);
        };
      }
      let has = false;
      const saves: RevisionId[] = [];
      let uploads = 0;
      const server = {
        saveDraft: async ({ revisionId }: { revisionId: RevisionId }) => {
          if (!has) throw new ApiError(422, 'missing-blob', 'No such file');
          saves.push(revisionId);
          return { revisionId };
        },
        uploadBlob: async () => void uploads++,
      } as unknown as ServerWrites;
      const drafts = createPageWriter({ queue, server, isOnline: () => true }).draft(page, {
        seen: null,
      });
      const save = { basedOn, payload: { ...payload, attachments: [ref, later] } };

      // The server lacks it: told as what it is, to try again, and nothing is queued.
      await expect(drafts.save(save)).rejects.toBeInstanceOf(QueueReadFailed);
      // It has it, as one uploaded when it was added: the text is saved.
      has = true;
      await drafts.save(save);
      expect(saves).toHaveLength(1);
      // Those that can be read go up all the same.
      expect(uploads).toBe(fails === 'read' ? 1 : 0);
      Object.assign(kept.store.queue, { list, read, listOrFail: undefined });
      expect(await queue.entryNow(page.pageId)).toBeNull();
    });
  }

  it('keeps a lost answer from writing over a change that fails to read for now', async () => {
    const { queue, kept } = await writerOn('online');
    const { page, basedOn, payload } = pageOnServer();
    await queue.saveDraft({ page, basedOn, region: null, payload, seen: null });
    const read = kept.store.queue.read.bind(kept.store.queue);
    kept.store.queue.read = async (name) => {
      if (name.startsWith('e')) throw new Error('Busy for now');
      return read(name);
    };

    await expect(
      queue.lost({
        page,
        basedOn,
        region: null,
        payload: { ...payload, markdown: 'Mine' },
        revisionId: newId(RevisionId),
      }),
    ).rejects.toBeInstanceOf(QueueReadFailed);

    kept.store.queue.read = read;
    const entry = await queue.entryNow(page.pageId);
    expect(entry?.payload.markdown).toBe('Hi');
    expect(entry?.sending).toBeNull();
  });

  it('reads a page’s waiting entries strictly for a decision, leniently for showing', async () => {
    const { queue, kept } = await writerOn('online');
    const { page, basedOn, payload } = pageOnServer();
    await queue.saveDraft({ page, basedOn, region: null, payload, seen: null });
    expect((await queue.waitingNow(page.pageId)).map((entry) => entry.kind)).toEqual(['page']);
    const read = kept.store.queue.read.bind(kept.store.queue);
    kept.store.queue.read = async (name) => {
      if (name.startsWith('e')) throw new Error('Busy for now');
      return read(name);
    };
    // Shown as none, but never decided on as none.
    expect(await queue.waiting(page.pageId)).toEqual([]);
    await expect(queue.waitingNow(page.pageId)).rejects.toBeInstanceOf(QueueReadFailed);
    kept.store.queue.read = read;
  });

  it('keeps a save from writing over a change that fails to read for now', async () => {
    const { queue, kept } = await writerOn('online');
    const { page, basedOn, payload } = pageOnServer();
    await queue.saveDraft({ page, basedOn, region: null, payload, seen: null });
    const read = kept.store.queue.read.bind(kept.store.queue);
    kept.store.queue.read = async (name) => {
      if (name.startsWith('e')) throw new Error('Busy for now');
      return read(name);
    };

    await expect(
      queue.saveDraft({
        page,
        basedOn,
        region: null,
        payload: { ...payload, markdown: 'Mine' },
        seen: null,
        asBased: true,
      }),
    ).rejects.toBeInstanceOf(QueueReadFailed);

    kept.store.queue.read = read;
    expect((await queue.entryNow(page.pageId))?.payload.markdown).toBe('Hi');
  });

  it('tells the files only this device has from those it uploaded just now', async () => {
    const { writer, queue } = await writerOn('online');
    const { page } = pageOnServer();
    const uploaded = await writer.attach(page, file);
    const here = await queue.attach(page, { ...file, name: 'b.txt', bytes: new Uint8Array([4]) });

    expect(await queue.notUploaded([uploaded, here])).toEqual([here]);
  });

  it('lets go of no file while a waiting change can’t be read, which may name it', async () => {
    const { writer, queue, kept } = await writerOn('online');
    const { page, basedOn, payload } = pageOnServer();
    const ref = await writer.attach(page, file);
    await queue.saveDraft({
      page,
      basedOn,
      region: null,
      payload: { ...payload, attachments: [ref] },
      seen: null,
    });
    const read = kept.store.queue.read.bind(kept.store.queue);
    kept.store.queue.read = async (name) => {
      if (name.startsWith('e')) throw new Error('Busy for now');
      return read(name);
    };

    // It fails, as it can't tell the file isn't named.
    await expect(writer.letGo([ref])).rejects.toBeInstanceOf(QueueReadFailed);

    kept.store.queue.read = read;
    expect(await queue.held([ref])).toEqual([ref]);
  });

  it('lets go of a file uploaded online that no draft will list', async () => {
    const { writer, queue } = await writerOn('online');
    const { page } = pageOnServer();
    const ref = await writer.attach(page, file);

    await writer.letGo([ref]);

    expect(await queue.held([ref])).toEqual([]);
  });

  it('saves a draft under the revision ID given, and keeps one with no answer under it', async () => {
    const given = newId(RevisionId);
    const online = await writerOn('online');
    const first = pageOnServer();
    await online.writer.draft(first.page, { seen: null }).save({ ...first, revisionId: given });
    expect(online.sent.revisionId).toBe(given);

    const lost = await writerOn('no answer');
    const second = pageOnServer();
    await lost.writer.draft(second.page, { seen: null }).save({ ...second, revisionId: given });
    expect(lost.sent.revisionId).toBe(given);
    // Kept as sent under that ID, to be sent again under it.
    const entry = await lost.queue.entryNow(second.page.pageId);
    expect(entry?.sending?.revisionId).toBe(given);
  });

  it('refuses a write once the session ended, rather than say it kept it (#670)', async () => {
    const { writer, queue } = await writerOn('offline');
    const spaceId = newId(SpaceId);
    const pageId = await writer.newPage({ spaceId, parentId: null, title: 'Lisbon' });
    const page = { spaceId, pageId };
    const ref = await writer.attach(page, file);
    const before = await queue.entries();
    queue.close();

    const drafts = writer.draft(page, {
      seen: before[0]!.kind === 'page' ? before[0]!.version : null,
    });
    const basedOn = (await drafts.waitingHead())!;
    const payload = { ...newPayload({ title: 'Lisbon', markdown: 'Hi' }), attachments: [ref] };
    const closed = { name: 'QueueClosed' };
    await expect(drafts.save({ basedOn, payload })).rejects.toMatchObject(closed);
    await expect(writer.attach(page, file)).rejects.toMatchObject(closed);
    await expect(writer.newPage({ spaceId, parentId: null, title: 'Porto' })).rejects.toMatchObject(
      closed,
    );
    expect(await queue.entries()).toEqual(before);
    expect(await queue.held([ref])).toEqual([ref]);
  });

  it('keeps a save sent before under its ID offline, to read as landed if it did (#1049)', async () => {
    const given = newId(RevisionId);
    const { writer, queue } = await writerOn('offline');
    const { page, basedOn, payload } = pageOnServer();
    const drafts = writer.draft(page, { seen: null });

    await drafts.save({ basedOn, payload, revisionId: given, sent: true });

    const entry = await queue.entryNow(page.pageId);
    expect(entry?.sending).toMatchObject({ revisionId: given, version: entry?.version, payload });
    // Typed into since: what went before stays recorded, to go first.
    await drafts.save({ basedOn, payload: { ...payload, markdown: 'More' } });
    expect((await queue.entryNow(page.pageId))?.sending?.revisionId).toBe(given);
  });

  it('leaves an ID never sent to the queue offline', async () => {
    const { writer, queue } = await writerOn('offline');
    const { page, basedOn, payload } = pageOnServer();

    await writer
      .draft(page, { seen: null })
      .save({ basedOn, payload, revisionId: newId(RevisionId) });

    expect((await queue.entryNow(page.pageId))?.sending).toBeNull();
  });

  it('tells a conflict with another window’s change from one with the server', async () => {
    const { writer, queue } = await writerOn('online');
    const { page, basedOn, payload } = pageOnServer();
    const drafts = writer.draft(page, { seen: null });
    // Another window saved into the page's change after this one opened.
    await queue.saveDraft({ page, basedOn, region: null, payload, seen: null });

    await expect(drafts.save({ basedOn, payload })).rejects.toMatchObject({ code: 'stale-head' });
    expect(drafts.conflictWithDevice()).toBe(true);

    // Taking its head, the next save goes on top of it.
    expect(await drafts.waitingHead()).toBe(basedOn);
    expect(drafts.conflictWithDevice()).toBe(false);
    await drafts.save({ basedOn, payload: { ...payload, markdown: 'Mine' } });
    expect(await queue.entry(page.pageId)).toMatchObject({ payload: { markdown: 'Mine' } });
  });

  it('says which version its view showed, never one a head lookup moved it onto (#1218)', async () => {
    const { writer, queue } = await writerOn('online');
    const { page, basedOn, payload } = pageOnServer();
    const drafts = writer.draft(page, { seen: null });
    // Another window saved into the page's change, which this view never showed.
    const theirs = await queue.saveDraft({ page, basedOn, region: null, payload, seen: null });
    expect(await drafts.waitingHead()).toBe(basedOn);
    expect(drafts.seen()).toBe(theirs);
    expect(drafts.shown()).toBeNull();
    // Saved into, or merged with, it is the view's.
    await drafts.save({ basedOn, payload: { ...payload, markdown: 'Mine' } });
    expect(drafts.shown()).toBe(drafts.seen());
    drafts.mergedWith(41, 1);
    expect(drafts.shown()).toBe(41);
  });

  it('says how much of a change its view showed, told from one made since (#1784)', async () => {
    const { writer, queue } = await writerOn('offline');
    const { page, basedOn, payload } = pageOnServer();
    const drafts = writer.draft(page, { seen: null });
    await drafts.save({ basedOn, payload });
    const own = (await drafts.waitingChange())!;
    await drafts.save({ basedOn, payload });
    expect(drafts.showed(own)).toBe('held');
    expect(drafts.showed({ version: own.version + 1, at: own.at })).toBe('held');
    // Another window typed on in it.
    const later = await queue.saveDraft({
      page,
      basedOn,
      region: null,
      payload,
      seen: own.version + 1,
    });
    expect(drafts.showed({ version: later, at: own.at })).toBe('older');

    // It goes, and the other window makes one of its own: a later version, none of it shown.
    await queue.discard((await queue.entry(page.pageId))!);
    await queue.saveDraft({ page, basedOn, region: null, payload, seen: null });
    const next = (await drafts.waitingChange())!;
    expect(drafts.showed(next)).toBe('none');
    expect(drafts.showed(own)).toBe('held');

    // Opened on it, or merged with, it is shown, and so is what a save went over.
    const opened = writer.draft(page, { seen: next.version, at: next.at });
    expect(opened.showed(next)).toBe('held');
    drafts.mergedWith(next.version, next.at);
    expect(drafts.showed(next)).toBe('held');
    const over = writer.draft(page, { seen: null });
    await over.waitingHead();
    expect(over.showed(next)).toBe('none');
    await over.save({ basedOn, payload });
    expect(over.showed(next)).toBe('held');
  });

  it('leaves a change on its draft once merged with, whatever theirs went on top of before (#1784)', async () => {
    const { writer, queue } = await writerOn('offline');
    const { page, basedOn: older, payload } = pageOnServer();
    const drafts = writer.draft(page, { seen: null });
    drafts.onTopOf(older);
    const newer = newId(RevisionId);
    await queue.saveDraft({ page, basedOn: newer, region: null, payload, seen: null });
    const { version, at } = (await drafts.waitingChange())!;
    drafts.mergedWith(version, at);
    await drafts.save({ basedOn: older, payload });
    expect(await queue.entry(page.pageId)).toMatchObject({ basedOn: newer });
    // Unless it says so after.
    drafts.onTopOf(older);
    await drafts.save({ basedOn: older, payload });
    expect(await queue.entry(page.pageId)).toMatchObject({ basedOn: older });
  });

  it('queues a page whose creation got no answer before its request went as never sent (#1126)', async () => {
    const { queue } = await writerOn('online');
    const spaceId = newId(SpaceId);
    // Its folder's lookup gets no answer: the creation request never goes.
    const writer = createPageWriter({
      queue,
      server: {
        createPage: () => Promise.reject(new ApiError(0, 'network', 'No answer')),
        deleteNode: () => Promise.reject(new Error('never asked')),
      } as unknown as ServerWrites,
      isOnline: () => true,
    });
    const { pageId } = await writer.newPageDraft({
      spaceId,
      parentId: null,
      title: 'Lisbon',
      markdown: 'Hi',
    });
    expect(await queue.entry(pageId)).toMatchObject({ newPage: {}, sending: null });
    // Never sent, deleting it drops it, with nothing to ask the server.
    expect(await writer.deleteNode({ spaceId, nodeId: pageId, node: 'page', name: 'Lisbon' })).toBe(
      'dropped',
    );
    expect(await queue.entries()).toEqual([]);
  });

  it('deletes nothing while a store that lists nothing where it can’t list fails to (#1600)', async () => {
    const { writer, queue, calls, kept } = await writerOn('online');
    const spaceId = newId(SpaceId);
    const metadata = newFolderMetadata('Trips');
    const { id } = await queue.newFolder({ spaceId, parentId: null, metadata });
    await queue.move({ spaceId, id: newId(PageId), node: 'page', name: 'Lisbon', parentId: id });
    // As the desktop's.
    const list = kept.store.queue.list.bind(kept.store.queue);
    kept.store.queue.list = async () => [];
    kept.store.queue.listOrFail = async () => {
      throw new Error('EBUSY');
    };

    const folder = { spaceId, node: 'folder', name: 'Trips' } as const;
    // One the server has, behind the move waiting, and the one made here, with what is in it.
    await expect(writer.deleteNode({ ...folder, nodeId: newId(FolderId) })).rejects.toBeInstanceOf(
      QueueReadFailed,
    );
    await expect(writer.deleteNode({ ...folder, nodeId: id })).rejects.toBeInstanceOf(
      QueueReadFailed,
    );
    expect(calls()).toEqual([]);
    await expect(queue.entriesOrFail()).rejects.toBeInstanceOf(QueueReadFailed);

    kept.store.queue.list = list;
    delete kept.store.queue.listOrFail;
    expect((await queue.entriesOrFail()).map((entry) => entry.kind)).toEqual(['folder', 'move']);
    expect(await writer.deleteNode({ ...folder, nodeId: id })).toBe('dropped');
  });

  it('drops nothing made here that the person was told goes to the trash (#1600)', async () => {
    const { writer, queue, calls } = await writerOn('online');
    const spaceId = newId(SpaceId);
    const { id } = await queue.newPage({
      spaceId,
      parentId: null,
      payload: newPayload({ title: 'Lisbon', markdown: 'Hi' }),
    });
    const page = { spaceId, nodeId: id, node: 'page', name: 'Lisbon' } as const;
    await expect(writer.deleteNode({ ...page, mayDrop: false })).rejects.toBeInstanceOf(
      DropsForGood,
    );
    expect(await queue.entry(id)).not.toBeNull();
    expect(await writer.deleteNode({ ...page, mayDrop: true })).toBe('dropped');
    expect(calls()).toEqual([]);
  });

  it('keeps a draft’s files when its delete can’t list what names them (#1600)', async () => {
    const { writer, queue, kept } = await writerOn('offline');
    const { page, basedOn, payload } = pageOnServer();
    const ref = await writer.attach(page, file);
    const typed = { ...payload, attachments: [ref] };
    const drafts = writer.draft(page, { seen: null });
    await drafts.save({ basedOn, payload: typed });
    await writer.publish({ page, title: 'Lisbon', draftHead: basedOn });
    const list = kept.store.queue.list.bind(kept.store.queue);
    kept.store.queue.list = async () => [];
    kept.store.queue.listOrFail = async () => {
      throw new Error('EBUSY');
    };
    const { spaceId, pageId } = page;
    await writer.deleteNode({ spaceId, nodeId: pageId, node: 'page', name: 'Lisbon' });
    kept.store.queue.list = list;
    delete kept.store.queue.listOrFail;
    expect((await queue.entries()).map((entry) => entry.kind)).toEqual(['page', 'delete']);
    expect(await queue.held([ref])).toEqual([ref]);
  });

  it('drops a page’s changes as its delete waits, or keeps both as they were, whichever read or write fails (#1617)', async () => {
    for (const connection of ['offline', 'online'] as const) {
      let failed = 0;
      for (let step = 1; ; step += 1) {
        const { writer, queue, calls, kept } = await writerOn(connection);
        const { page, basedOn, payload } = pageOnServer();
        const { spaceId, pageId } = page;
        await queue.saveDraft({ page, basedOn, region: null, payload, seen: null });
        await queue.publish({ page, title: 'Lisbon', draftHead: basedOn });
        const was = await queue.entries();
        // The device's storage fails once.
        let steps = 0;
        const { queue: items } = kept.store;
        const real = { ...items };
        for (const call of ['read', 'write', 'remove'] as const) {
          const run = items[call].bind(items) as (...args: unknown[]) => Promise<unknown>;
          Object.assign(items, {
            [call]: async (...args: unknown[]) => {
              if (++steps === step) throw new Error('EBUSY');
              return run(...args);
            },
          });
        }
        const deleting = { spaceId, nodeId: pageId, node: 'page', name: '' } as const;
        const outcome = await writer.deleteNode({ ...deleting, dropChanges: true }).then(
          (deleted) => deleted,
          () => 'failed' as const,
        );
        if (steps < step) break;
        Object.assign(items, real);
        const left = await queue.entries();
        // It says it went only if it did; nothing goes to the server by itself.
        if (outcome === 'failed') expect(left, `${connection}, step ${step}`).toEqual(was);
        else expect(left.map((entry) => entry.kind)).toEqual(['delete']);
        expect(calls()).toEqual([]);
        if (outcome === 'failed') failed += 1;
      }
      expect(failed).toBeGreaterThan(2);
    }
  });

  it('goes behind a move queued as its changes were dropped (#1600)', async () => {
    const { writer, queue, calls, kept } = await writerOn('online');
    const { page, basedOn, payload } = pageOnServer();
    const { spaceId, pageId } = page;
    await queue.saveDraft({ page, basedOn, region: null, payload, seen: null });
    // Another tab's move, whose turn comes just before the delete's.
    const turn = kept.store.queueExclusive.bind(kept.store);
    Object.assign(kept.store, {
      queueExclusive: async (work: () => Promise<unknown>) => {
        Object.assign(kept.store, { queueExclusive: turn });
        await queue.move({ spaceId, id: pageId, node: 'page', name: '', parentId: null });
        return turn(work);
      },
    });
    const deleting = { spaceId, nodeId: pageId, node: 'page', name: '' } as const;
    expect(await writer.deleteNode({ ...deleting, dropChanges: true })).toBe('waiting');
    expect(calls()).toEqual([]);
    expect((await queue.waitingNow(pageId)).map((entry) => entry.kind)).toEqual(['move', 'delete']);
  });

  it('sends what another tab typed as the page was deleted, never drops it unseen (#1617)', async () => {
    const { writer, queue, kept } = await writerOn('online');
    const { page, basedOn, payload } = pageOnServer();
    const { spaceId, pageId } = page;
    const save = { page, basedOn, region: null };
    const seen = await queue.saveDraft({ ...save, payload, seen: null });
    const typed = { ...payload, markdown: 'Typed in another tab' };
    const turn = kept.store.queueExclusive.bind(kept.store);
    Object.assign(kept.store, {
      queueExclusive: async (work: () => Promise<unknown>) => {
        Object.assign(kept.store, { queueExclusive: turn });
        await queue.saveDraft({ ...save, payload: typed, seen });
        return turn(work);
      },
    });
    const deleting = { spaceId, nodeId: pageId, node: 'page', name: '' } as const;
    expect(await writer.deleteNode({ ...deleting, dropChanges: true })).toBe('waiting');
    // The draft first, then the page with it, to the trash.
    const left = await queue.waitingNow(pageId);
    expect(left.map((entry) => entry.kind)).toEqual(['page', 'delete']);
    expect(left[0]).toMatchObject({ payload: { markdown: 'Typed in another tab' } });
  });

  it('puts no page in the trash, nor drops its changes, while what waits can’t be read (#1600)', async () => {
    const { writer, queue, calls, kept } = await writerOn('online');
    const { page, basedOn, payload } = pageOnServer();
    await queue.saveDraft({ page, basedOn, region: null, payload, seen: null });
    const read = kept.store.queue.read.bind(kept.store.queue);
    kept.store.queue.read = async () => {
      throw new Error('EBUSY');
    };
    const deleted = { spaceId: page.spaceId, nodeId: page.pageId, node: 'page', name: '' } as const;
    for (const dropChanges of [false, true]) {
      await expect(writer.deleteNode({ ...deleted, dropChanges })).rejects.toBeInstanceOf(
        QueueReadFailed,
      );
    }
    kept.store.queue.read = read;
    expect(calls()).toEqual([]);
    expect(await queue.waiting(page.pageId)).toHaveLength(1);
    // Its changes dropped, only its delete waits.
    expect(await writer.deleteNode({ ...deleted, dropChanges: true })).toBe('waiting');
    expect((await queue.waitingNow(page.pageId)).map((entry) => entry.kind)).toEqual(['delete']);
  });

  it('sends a folder’s delete behind a move waiting in its space, online too (#1306)', async () => {
    const { writer, queue, calls } = await writerOn('online');
    const spaceId = newId(SpaceId);
    const folder = { spaceId, nodeId: newId(FolderId), node: 'folder', name: 'Trips' } as const;
    const moving = { id: newId(PageId), node: 'page', name: 'Lisbon', parentId: null } as const;

    // Another space's move, and a page's delete, which has nothing in it, change nothing.
    await queue.move({ spaceId: newId(SpaceId), ...moving });
    expect(await writer.deleteNode(folder)).toBe('trashed');
    await queue.move({ spaceId, ...moving, id: newId(PageId) });
    expect(await writer.deleteNode({ ...folder, nodeId: newId(PageId), node: 'page' })).toBe(
      'trashed',
    );
    expect(calls()).toEqual(['deleteNode', 'deleteNode']);

    expect(await writer.deleteNode(folder)).toBe('waiting');
    expect(calls()).toHaveLength(2);
    expect((await queue.entries()).map((entry) => entry.kind)).toEqual(['move', 'move', 'delete']);
  });

  it('sends a folder’s delete behind text waiting in its space, online too (#1997)', async () => {
    const { writer, queue, calls } = await writerOn('online');
    const { page, basedOn, payload } = pageOnServer();
    await queue.saveDraft({ page, basedOn, region: null, payload, seen: null });
    const folder = { nodeId: newId(FolderId), node: 'folder', name: 'Trips' } as const;
    // Another space's folder has none of it.
    expect(await writer.deleteNode({ ...folder, spaceId: newId(SpaceId) })).toBe('trashed');
    expect(calls()).toEqual(['deleteNode']);

    expect(await writer.deleteNode({ ...folder, spaceId: page.spaceId })).toBe('waiting');
    expect(calls()).toHaveLength(1);
    expect((await queue.entries()).map((entry) => entry.kind)).toEqual(['page', 'delete']);
  });

  it('puts no folder in the trash while it can’t read whether a move waits (#1306)', async () => {
    const { writer, queue, calls, kept } = await writerOn('online');
    const spaceId = newId(SpaceId);
    await queue.move({
      spaceId,
      id: newId(PageId),
      node: 'page',
      name: 'Lisbon',
      parentId: null,
    });
    const [listed] = await kept.store.queue.list();
    const read = kept.store.queue.read;
    kept.store.queue.read = async (name) => {
      if (name === listed?.name) throw new Error('Storage failed');
      return read.call(kept.store.queue, name);
    };
    await expect(
      writer.deleteNode({ spaceId, nodeId: newId(FolderId), node: 'folder', name: 'Trips' }),
    ).rejects.toBeInstanceOf(QueueReadFailed);
    expect(calls()).toEqual([]);
  });

  it('counts no changes before signing out where the queue can’t be listed (#1599)', async () => {
    const { queue, kept } = await writerOn('offline');
    const { page, basedOn, payload } = pageOnServer();
    await queue.saveDraft({ page, basedOn, region: null, payload, seen: null });
    expect(await queueOperations.queuedChanges(kept.store)).toBe(1);
    // As the desktop's store answers a folder it can't list.
    kept.store.queue.list = async () => [];
    kept.store.queue.listOrFail = async () => {
      throw new Error('EBUSY');
    };
    await expect(queueOperations.queuedChanges(kept.store)).rejects.toThrow('EBUSY');
  });

  it('says the region the server made a page in, and none for one made here (#1095)', async () => {
    const spaceId = newId(SpaceId);
    const input = { spaceId, parentId: null, title: 'Lisbon', markdown: 'Hi' };
    const online = await writerOn('online');
    const share = { kind: 'share', spaceId, shareId: newId(ShareId) } as const;
    const writer = createPageWriter({
      queue: online.queue,
      server: {
        createPage: async ({ madeIn }) => madeIn?.(share),
      } as ServerWrites,
      isOnline: () => true,
    });
    expect(await writer.newPageDraft(input)).toMatchObject({ version: null, region: share });
    for (const connection of ['offline', 'no answer'] as const) {
      const { writer } = await writerOn(connection);
      expect(await writer.newPageDraft(input)).toMatchObject({ region: null });
    }
  });

  it('never keeps a save only for its region here, which the queue would send wherever the page is then (#1095)', async () => {
    const only = { basedOnRegion: OWNER_REGION, onlyThere: true };
    for (const connection of ['offline', 'no answer'] as const) {
      const { writer, queue, calls } = await writerOn(connection);
      const { page, basedOn, payload } = pageOnServer();
      await expect(
        writer.draft(page, { seen: null }).save({ basedOn, payload, ...only }),
      ).rejects.toMatchObject({ code: 'network' });
      expect(await queue.entries()).toEqual([]);
      expect(calls()).toEqual(connection === 'offline' ? [] : ['saveDraft']);
    }
    // Online, over a change waiting here: that goes first, so this can't.
    const { writer, queue, calls } = await writerOn('online');
    const { page, basedOn, payload } = pageOnServer();
    await queue.saveDraft({ page, basedOn, region: null, payload, seen: null });
    const before = await queue.entries();
    const drafts = writer.draft(page, {
      seen: before[0]!.kind === 'page' ? before[0]!.version : null,
    });
    await expect(
      drafts.save({ basedOn, payload: { ...payload, markdown: 'Mine' }, ...only }),
    ).rejects.toMatchObject({ code: 'stale-head' });
    expect(await queue.entries()).toEqual(before);
    expect(calls()).toEqual([]);
    // Online with nothing waiting, it goes to the server as any save.
    const online = await writerOn('online');
    const fresh = pageOnServer();
    await online.writer.draft(fresh.page, { seen: null }).save({ ...fresh, ...only });
    expect(online.calls()).toEqual(['saveDraft']);
  });
});

describe('typing from a live session kept here', () => {
  const liveOf = ({ payload }: { payload: ReturnType<typeof newPayload> }) => ({
    base: newPayload({ title: 'Lisbon', markdown: 'Hi' }),
    typed: payload,
    sessionId: LiveSessionId.parse('session-1'),
    joinId: JoinId.parse('join-1'),
    baseSeq: 0,
    seq: 2,
    putIn: null,
  });

  it('says beside it that its base may count another’s text as the person’s, for as long as it holds that base (#1199)', async () => {
    const { writer, queue } = await writerOn('offline');
    const { page, basedOn, payload } = pageOnServer();
    const drafts = writer.draft(page, { seen: null });
    const live = liveOf({ payload });
    await drafts.save({ basedOn, payload, live, liveInDoubt: true });
    const entry = async () => {
      const now = await queue.entryNow(page.pageId);
      if (!now) throw new Error('not kept');
      return now;
    };
    expect(await queue.inDoubt(await entry())).toBe(true);
    // Typed into since, the base kept beside it as it was: still in doubt.
    await drafts.save({ basedOn, payload: { ...payload, markdown: 'Hi, more' } });
    expect(await queue.inDoubt(await entry())).toBe(true);
    // Put in, at a later join's message: the base the session holds is no
    // longer the one kept, and the entry's text grows from it.
    await queue.markPutIn(page.pageId, (await entry()).version, {
      ...live,
      putIn: { sessionId: live.sessionId, joinId: JoinId.parse('join-2'), seq: 4 },
    });
    expect(await queue.inDoubt(await entry())).toBe(true);
    await drafts.save({ basedOn, payload: { ...payload, markdown: 'Hi, after' } });
    const after = await entry();
    expect(after.live?.joinId).toBe('join-2');
    expect(await queue.inDoubt(after)).toBe(false);
    // Kept again with a base not in doubt: what said so goes.
    await drafts.keep({ basedOn, region: null, payload, live, liveInDoubt: true });
    expect(await queue.inDoubt(await entry())).toBe(true);
    await drafts.keep({ basedOn, region: null, payload, live, liveInDoubt: false });
    expect(await queue.inDoubt(await entry())).toBe(false);
    // The entry itself carries nothing new, as older tabs read it strictly.
    expect(Object.keys((await entry()).live ?? {}).sort((a, b) => a.localeCompare(b))).toEqual([
      'base',
      'baseSeq',
      'joinId',
      'putIn',
      'seq',
      'sessionId',
      'typed',
    ]);
  });

  it('keeps the pages picked for its links beside it, and with what the session took once put in (#1765)', async () => {
    const { writer, queue } = await writerOn('offline');
    const { page, basedOn, payload } = pageOnServer();
    const drafts = writer.draft(page, { seen: null });
    const live = liveOf({ payload });
    const picked = newId(PageId);
    const linkChoices = new Map([['plan', picked]]);
    const version = await drafts.keep({ basedOn, region: null, payload, live, linkChoices });
    expect(await queue.entry(page.pageId)).toMatchObject({ picks: { plan: picked } });
    expect(await drafts.waitingChange()).toMatchObject({ picks: { plan: picked } });
    await queue.markPutIn(page.pageId, version, {
      ...live,
      putIn: { sessionId: live.sessionId, joinId: JoinId.parse('join-2'), seq: 4 },
    });
    // Picked again since, outside the session: that one is new to it.
    const again = new Map([['plan', newId(PageId)]]);
    await drafts.save({ basedOn, payload, linkChoices: again });
    const after = (await queue.entryNow(page.pageId))!;
    expect(after.picks).toEqual(Object.fromEntries(again));
    expect(linkTableOf(after.live!.typed)).toEqual(linkChoices);
  });

  it('keeps the entry’s own base marked when a write of a later one fails (#1199)', async () => {
    const { writer, queue, kept } = await writerOn('offline');
    const { page, basedOn, payload } = pageOnServer();
    const drafts = writer.draft(page, { seen: null });
    const live = liveOf({ payload });
    await drafts.keep({ basedOn, region: null, payload, live, liveInDoubt: true });
    const first = await queue.entryNow(page.pageId);
    // The next keep's entry can't be written, as with the device full.
    const write = kept.store.queue.write.bind(kept.store.queue);
    kept.store.queue.write = async (name, bytes) => {
      if (name.startsWith('e')) throw new Error('No room');
      return write(name, bytes);
    };
    await expect(
      drafts.keep({ basedOn, region: null, payload, live: { ...live, seq: 3 }, liveInDoubt: true }),
    ).rejects.toThrow('No room');
    expect(await queue.entryNow(page.pageId)).toEqual(first);
    expect(await queue.inDoubt(first!)).toBe(true);
    // Nor does a failed keep with a base not in doubt take the mark away.
    await expect(
      drafts.keep({ basedOn, region: null, payload, live, liveInDoubt: false }),
    ).rejects.toThrow('No room');
    expect(await queue.inDoubt(first!)).toBe(true);
    kept.store.queue.write = write;
  });

  it('marks a base that comes in doubt at the same join and seqs as when it was kept certain (#1199)', async () => {
    const { writer, queue } = await writerOn('offline');
    const { page, basedOn, payload } = pageOnServer();
    const drafts = writer.draft(page, { seen: null });
    const live = liveOf({ payload });
    // A peer types beside the person's unsent text: the same base comes in doubt.
    const doubts: boolean[] = [];
    for (const liveInDoubt of [false, true, true]) {
      await drafts.keep({ basedOn, region: null, payload, live, liveInDoubt });
      doubts.push(await queue.inDoubt((await queue.entryNow(page.pageId))!));
    }
    expect(doubts).toEqual([false, true, true]);
  });

  it('keeps the entry’s own base marked through many writes that fail (#1199)', async () => {
    const { writer, queue, kept } = await writerOn('offline');
    const { page, basedOn, payload } = pageOnServer();
    const drafts = writer.draft(page, { seen: null });
    const live = liveOf({ payload });
    await drafts.keep({ basedOn, region: null, payload, live, liveInDoubt: true });
    const first = await queue.entryNow(page.pageId);
    const write = kept.store.queue.write.bind(kept.store.queue);
    kept.store.queue.write = async (name, bytes) => {
      if (name.startsWith('e')) throw new Error('No room');
      return write(name, bytes);
    };
    for (let seq = 3; seq < 40; seq++) {
      await expect(
        drafts.keep({ basedOn, region: null, payload, live: { ...live, seq }, liveInDoubt: true }),
      ).rejects.toThrow('No room');
    }
    kept.store.queue.write = write;
    expect(await queue.entryNow(page.pageId)).toEqual(first);
    expect(await queue.inDoubt(first!)).toBe(true);
  });

  it('refuses to say for an entry changed or gone since it was read (#1199)', async () => {
    const { writer, queue } = await writerOn('offline');
    const { page, basedOn, payload } = pageOnServer();
    const drafts = writer.draft(page, { seen: null });
    const live = liveOf({ payload });
    await drafts.keep({ basedOn, region: null, payload, live, liveInDoubt: true });
    const read = await queue.entryNow(page.pageId);
    // Another window discards it, and what said its base is in doubt goes with it.
    await queue.discard({ kind: 'page', id: page.pageId });
    await expect(queue.inDoubt(read!)).rejects.toThrow('changed meanwhile');
  });

  it('keeps the doubt for an entry made again from a view that holds its base (#1199)', async () => {
    const { writer, queue } = await writerOn('offline');
    const { page, basedOn, payload } = pageOnServer();
    const live = liveOf({ payload });
    const first = writer.draft(page, { seen: null });
    await first.keep({ basedOn, region: null, payload, live, liveInDoubt: true });
    const kept = await queue.entryNow(page.pageId);
    // Another view opened it, its base read from the queue; then it went, held by a draft.
    const other = writer.draft(page, { seen: kept!.version });
    expect(await first.withdraw(kept!.version)).toBe(true);
    // That view saves again offline, with the base it holds, saying nothing of it.
    await other.save({
      basedOn,
      payload: { ...payload, markdown: 'Hi, again' },
      live: kept!.live ?? null,
    });
    const again = await queue.entryNow(page.pageId);
    expect(again?.at).not.toBe(kept!.at);
    expect(again && (await queue.inDoubt(again))).toBe(true);
    // Another base for the page isn't.
    await other.keep({
      basedOn,
      region: null,
      payload,
      live: { ...live, joinId: JoinId.parse('join-9') },
    });
    const third = await queue.entryNow(page.pageId);
    expect(third && (await queue.inDoubt(third))).toBe(false);
  });

  it('keeps the entry’s own base marked over a damaged mark when the write fails (#1199)', async () => {
    const { writer, queue, kept } = await writerOn('offline');
    const { page, basedOn, payload } = pageOnServer();
    const drafts = writer.draft(page, { seen: null });
    const live = liveOf({ payload });
    await drafts.keep({ basedOn, region: null, payload, live, liveInDoubt: true });
    const first = await queue.entryNow(page.pageId);
    // What marks it is damaged: it reads as in doubt.
    const doubt = (await kept.store.queue.list()).find((item) => item.name.startsWith('d'));
    await kept.store.queue.write(doubt!.name, new Uint8Array([1, 2, 3]));
    expect(await queue.inDoubt(first!)).toBe(true);
    const write = kept.store.queue.write.bind(kept.store.queue);
    kept.store.queue.write = async (name, bytes) => {
      if (name.startsWith('e')) throw new Error('No room');
      return write(name, bytes);
    };
    await expect(
      drafts.keep({ basedOn, region: null, payload, live: { ...live, seq: 3 }, liveInDoubt: true }),
    ).rejects.toThrow('No room');
    kept.store.queue.write = write;
    expect(await queue.inDoubt(first!)).toBe(true);
  });

  it('keeps a change saved into while it is copied into a new page of its own (#1200)', async () => {
    const { writer, queue } = await writerOn('offline');
    const { page, basedOn, payload } = pageOnServer();
    const live = liveOf({ payload });
    const version = await writer
      .draft(page, { seen: null })
      .keep({ basedOn, region: null, payload, live, stopped: true });
    // Another tab merges into it as the copy is made.
    const make = queue.newPage.bind(queue);
    queue.newPage = async (input) => {
      const made = await make(input);
      await queue.saveDraft({
        page,
        basedOn,
        region: null,
        payload: { ...payload, markdown: 'Merged' },
        seen: version,
        onTop: true,
      });
      return made;
    };
    const ctx = { installationId: newId(InstallationId) } as unknown as ClientContext;
    await queue.saveAsNewPage(ctx, page.pageId, page.spaceId, { version });
    expect(await queue.entry(page.pageId)).toMatchObject({ payload: { markdown: 'Merged' } });
    // Merged before it was chosen, it isn't copied away as the one shown.
    queue.newPage = make;
    const before = (await queue.entries()).length;
    await expect(
      queue.saveAsNewPage(ctx, page.pageId, page.spaceId, { version }),
    ).rejects.toMatchObject({ code: 'stale-head' });
    expect(await queue.entry(page.pageId)).toMatchObject({ payload: { markdown: 'Merged' } });
    expect(await queue.entries()).toHaveLength(before);
  });

  it('keeps a live change’s conflict through Try again, for Merge… alone to settle (#1200)', async () => {
    const { writer, queue } = await writerOn('offline');
    const { page, basedOn, payload } = pageOnServer();
    const live = liveOf({ payload });
    await writer
      .draft(page, { seen: null })
      .keep({ basedOn, region: null, payload, live, stopped: true });
    const key = { kind: 'page', id: page.pageId } as const;
    expect(await queue.retry(key)).toBe(false);
    expect(await queue.entry(page.pageId)).toMatchObject({ failure: { kind: 'conflict' } });
    // One made with no session is tried again, as before.
    const other = pageOnServer();
    await queue.saveDraft({ ...other, region: null, seen: null, stopped: true });
    expect(await queue.retry({ kind: 'page', id: other.page.pageId })).toBe(true);
    expect(await queue.entry(other.page.pageId)).toMatchObject({ failure: null });
  });
});

describe('a change saved as a new page, a file of it not to be read (#1884)', () => {
  type Items = ReturnType<typeof memoryKeptStore>['items'];
  // Each way a store answers a file it holds and can't read for now: a throw,
  // as the browser's, or as missing, as the desktop app's; and a queue that
  // can't be listed to tell which.
  const unread = {
    'fails to be read': (items: Items, name: string) => {
      const read = items.read.bind(items);
      items.read = async (at) => {
        if (at === name) throw new Error('I/O error');
        return read(at);
      };
      return () => void (items.read = read);
    },
    'reads as missing, though listed': (items: Items, name: string) => {
      const read = items.read.bind(items);
      items.read = async (at) => (at === name ? null : read(at));
      return () => void (items.read = read);
    },
    'reads as missing where nothing can be listed': (items: Items, name: string) => {
      const read = items.read.bind(items);
      items.read = async (at) => (at === name ? null : read(at));
      // As the desktop app's: its `list` answers a folder it can't list as empty.
      const list = items.list.bind(items);
      items.list = async () => [];
      items.listOrFail = async () => {
        throw new Error('The folder is held');
      };
      return () => {
        items.read = read;
        items.list = list;
        delete items.listOrFail;
      };
    },
  };

  /** A change waiting for a page gone, with a file added offline and one this device never had. */
  async function changeWithFiles() {
    const { queue, kept } = await writerOn('offline');
    const { page, basedOn, payload } = pageOnServer();
    const listed = async () => (await kept.store.queue.list()).map((item) => item.name);
    const before = await listed();
    const here = await queue.attach(page, file);
    const name = (await listed()).find((each) => !before.includes(each))!;
    const never = sealAttachment({
      target: { installationId: kept.installationId, ...page, audience: 'draft' },
      ...file,
      name: 'never.txt',
    }).ref;
    const version = await queue.saveDraft({
      page,
      basedOn,
      region: null,
      payload: { ...payload, attachments: [here, never] },
      seen: null,
    });
    const ctx = {
      installationId: kept.installationId,
      keptContent: kept.content,
    } as unknown as ClientContext;
    return {
      queue,
      page,
      basedOn,
      payload,
      version,
      ctx,
      here,
      never,
      name,
      store: kept.store,
      content: kept.content,
      listed,
    };
  }

  it.each(Object.entries(unread))(
    'makes no new page of a change whose file %s, and keeps the file',
    async (_, fail) => {
      const { queue, page, ctx, here, never, name, store, listed } = await changeWithFiles();
      const before = await listed();
      const recover = fail(store.queue, name);
      await expect(queue.saveAsNewPage(ctx, page.pageId, page.spaceId)).rejects.toBeInstanceOf(
        QueueReadFailed,
      );
      // The lists of what is left out answer as they did.
      const entry = await queue.entryNow(page.pageId).catch(() => null);
      if (entry) {
        expect((await queue.filesHere(ctx, entry)).missing).toEqual([here, never]);
      }
      recover();
      expect(await listed()).toEqual(before);
      expect(await queue.blob(here.blobHash)).not.toBeNull();
      // Read again: the new page has it. The one never here is left out.
      const copy = await queue.saveAsNewPage(ctx, page.pageId, page.spaceId);
      const made = await queue.entry(copy);
      if (made?.kind !== 'page') throw new Error('No new page');
      expect(made.payload.attachments.map((ref) => ref.name)).toEqual([file.name]);
      expect(await queue.blob(made.payload.attachments[0]!.blobHash)).not.toBeNull();
      expect(await queue.entry(page.pageId)).toBeNull();
    },
  );

  it.each(Object.entries(unread))(
    'makes no new page where a file only the kept pages hold %s',
    async (_, fail) => {
      const made = await changeWithFiles();
      const { queue, page, ctx, basedOn, payload, version, content, store } = made;
      // One of the page's own, opened here before the page went.
      const { ref, blob } = sealAttachment({
        target: { installationId: ctx.installationId, ...page, audience: 'draft' },
        ...file,
        name: 'opened.txt',
      });
      const listed = async () => (await store.items.list()).map((item) => item.name);
      const before = await listed();
      await content.keepBlob(ref.blobHash, blob);
      const name = (await listed()).find((each) => !before.includes(each))!;
      await queue.saveDraft({
        page,
        basedOn,
        region: null,
        payload: { ...payload, attachments: [ref] },
        seen: version,
      });
      const recover = fail(store.items, name);
      await expect(queue.saveAsNewPage(ctx, page.pageId, page.spaceId)).rejects.toBeInstanceOf(
        QueueReadFailed,
      );
      expect(await queue.entries()).toHaveLength(1);
      recover();
      const copy = await queue.saveAsNewPage(ctx, page.pageId, page.spaceId);
      expect(await queue.entry(copy)).toMatchObject({
        payload: { attachments: [{ name: 'opened.txt' }] },
      });
    },
  );

  it('takes the copy the kept pages hold where the queue’s can’t be read', async () => {
    const made = await changeWithFiles();
    const { queue, page, ctx, here, name, content, store } = made;
    await content.keepBlob(here.blobHash, (await queue.blob(here.blobHash))!);
    unread['fails to be read'](store.queue, name);
    const copy = await queue.saveAsNewPage(ctx, page.pageId, page.spaceId);
    expect(await queue.entry(copy)).toMatchObject({
      payload: { attachments: [{ name: file.name }] },
    });
  });

  it('leaves out a file damaged for good, as it can never be read', async () => {
    const { queue, page, ctx, name, store } = await changeWithFiles();
    await store.queue.write(name, new Uint8Array([1, 2, 3]));
    const copy = await queue.saveAsNewPage(ctx, page.pageId, page.spaceId);
    expect(await queue.entry(copy)).toMatchObject({ payload: { attachments: [] } });
  });
});

describe('files no queued change names (#1049)', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const open = async () => {
    const store = memoryKeptStore();
    const who = {
      identity: generateIdentity({ id: newId(IdentityId), kind: 'human' }),
      installationId: newId(InstallationId),
    };
    const kept = await keptOperations.KeptContent.open(store, who);
    return { store, who, queue: kept.queue };
  };

  it('go once seen so for a week, never at once, as a view may be about to save one', async () => {
    const { queue } = await open();
    const { page, basedOn, payload } = pageOnServer();
    const loose = await queue.attach(page, file);
    const listed = await queue.attach(page, file);
    await queue.saveDraft({
      page,
      basedOn,
      region: null,
      payload: { ...payload, attachments: [listed] },
      seen: null,
    });
    const now = Date.now();

    expect(await queue.reclaim(now)).toBe(0);
    expect(await queue.reclaim(now + 6 * DAY)).toBe(0);
    expect(await queue.held([loose, listed])).toEqual([loose, listed]);
    expect(await queue.reclaim(now + 7 * DAY)).toBe(1);
    expect(await queue.held([loose, listed])).toEqual([listed]);
  });

  it('count afresh once named, and stay while a change can’t be read', async () => {
    const { store, queue } = await open();
    const { page, basedOn, payload } = pageOnServer();
    const ref = await queue.attach(page, file);
    const now = Date.now();
    expect(await queue.reclaim(now)).toBe(0);
    // A change that doesn't open may name it.
    await store.queue.write('e-unreadable', new Uint8Array([1, 2, 3]));
    expect(await queue.reclaim(now + 8 * DAY)).toBe(0);
    await store.queue.remove(['e-unreadable']);
    // Named meanwhile, then left out again, as a session opening saw: its
    // week starts over.
    const named = await queue.saveDraft({
      page,
      basedOn,
      region: null,
      payload: { ...payload, attachments: [ref] },
      seen: null,
    });
    expect(await queue.reclaim(now + 9 * DAY)).toBe(0);
    await queue.saveDraft({ page, basedOn, region: null, payload, seen: named });
    expect(await queue.reclaim(now + 10 * DAY)).toBe(0);
    expect(await queue.reclaim(now + 16 * DAY)).toBe(0);
    expect(await queue.held([ref])).toEqual([ref]);
    expect(await queue.reclaim(now + 17 * DAY)).toBe(1);
  });

  it('are reclaimed as a session opens', async () => {
    const { store, who, queue } = await open();
    const { page } = pageOnServer();
    const ref = await queue.attach(page, file);
    // First seen a week and more ago.
    await queue.reclaim(Date.now() - 8 * DAY);

    const next = await keptOperations.KeptContent.open(store, who);

    expect(await next.queue.held([ref])).toEqual([]);
    // Nothing left to note.
    expect(await store.queue.list()).toEqual([]);
  });

  it('never go while held for what outlives a session, as a share held across a lock', async () => {
    const { store, who, queue } = await open();
    const { page } = pageOnServer();
    const share = {};
    const held = await queue.attach(page, file);
    queue.hold(share, [held]);
    const later = Date.now() + 30 * DAY;
    await queue.reclaim(Date.now());

    const next = await keptOperations.KeptContent.open(store, who);
    expect(await next.queue.reclaim(later)).toBe(0);
    expect(await next.queue.held([held])).toEqual([held]);
    // Let go of, it is noted afresh.
    next.queue.release(share);
    expect(await next.queue.reclaim(later)).toBe(0);
    expect(await next.queue.reclaim(later + 7 * DAY)).toBe(1);
  });

  it('stay held whatever key the hold was taken under, as one taken mid-lock', async () => {
    const { store, who, queue } = await open();
    const { page } = pageOnServer();
    const share = {};
    const held = await queue.attach(page, file);
    // Held through a queue whose key isn't the file's, as a lock's zeroed one.
    const other = await keptOperations.KeptContent.open(store, {
      ...who,
      identity: generateIdentity({ id: newId(IdentityId), kind: 'human' }),
    });
    other.queue.hold(share, [held]);
    const later = Date.now() + 30 * DAY;
    await queue.reclaim(Date.now());

    const next = await keptOperations.KeptContent.open(store, who);
    expect(await next.queue.reclaim(later)).toBe(0);
    expect(await next.queue.held([held])).toEqual([held]);
    next.queue.release(share);
  });

  it('go as one listing shows them, never beside entries a failed listing left out', async () => {
    const { store, queue } = await open();
    const { page, basedOn, payload } = pageOnServer();
    const ref = await queue.attach(page, file);
    await queue.reclaim(Date.now() - 8 * DAY);
    await queue.saveDraft({
      page,
      basedOn,
      region: null,
      payload: { ...payload, attachments: [ref] },
      seen: null,
    });
    // The first listing fails as the desktop's does, showing nothing.
    const list = store.queue.list.bind(store.queue);
    let failed = false;
    store.queue.list = async () => {
      if (failed) return list();
      failed = true;
      return [];
    };

    await queue.reclaim();

    store.queue.list = list;
    expect(await queue.held([ref])).toEqual([ref]);
  });
});
