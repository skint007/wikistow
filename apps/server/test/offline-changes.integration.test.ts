// Changes made offline, sent once the server answers (ADR 0009, decision 7):
// in order, under the IDs recorded before each request, so a lost answer is
// told from a change that never landed, and a page changed or trashed
// meanwhile waits for the person rather than being overwritten.
import {
  ApiError,
  createApiClient,
  createPageWriter,
  inlineVaultCrypto,
  memoryKeptStore,
  newId,
  newFolderMetadata,
  newPayload,
  noAnswer,
  openSession,
  positionBetween,
  positionsBetween,
  PublishSending,
  QueueReadFailed,
  replaceKeysOperations as replaceKeys,
  FolderId as FolderIdSchema,
  linkKey,
  linkTableOf,
  moveOperations as moves,
  PageId,
  pageOperations as pages,
  orderOperations as order,
  publicationOperations as publications,
  publicLinkOperations as links,
  queueOperations,
  sharingOperations as sharing,
  type FolderId,
  type Position,
  type SpaceId,
  RevisionId,
  serverWrites,
  spaceKeys,
  spaceOperations as spaces,
  stoppedWhy,
  type ServerWrites,
  trashOperations as trash,
  utf8,
  type ClientContext,
  type QueuedPage,
} from '@wikistow/client';
import * as reading from '@wikistow/client/reading-changes';
import { FAST_KDF } from '@wikistow/client/testing';
import {
  contactsRoutes,
  identityRoutes,
  JoinId,
  LiveSessionId,
  pageRoutes,
  publicationRoutes,
  publicLinkRoutes,
  sharingRoutes,
  structureRoutes,
} from '@wikistow/contracts';
import { fileBlobStore, schema, sweepBlobs, sweepDrafts } from '@wikistow/server';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vite-plus/test';
import { personWithVault } from './support/content.ts';
import { createTestApp, type TestApp } from './support/harness.ts';
import { shareLibrary } from './support/sharing.ts';

let t: TestApp;

// The clock `ms` ahead, for this process, until the returned undo.
function clockAhead(ms: number): () => void {
  const now = Date.now.bind(Date);
  const spy = vi.spyOn(Date, 'now').mockImplementation(() => now() + ms);
  return () => spy.mockRestore();
}

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.drop());

/** A person whose session keeps a queue on the device, with a page in a space of theirs. */
async function device() {
  const person = await personWithVault(t);
  const store = memoryKeptStore();
  const ctx = await openSession(person.api, person.vault, { content: store });
  const queue = ctx.keptContent?.queue;
  if (!queue) throw new Error('The session keeps nothing');
  const spaceId = await spaces.createSpace(ctx, { name: 'Notes' });
  const pageId = await pages.createPage(ctx, {
    spaceId,
    parentId: null,
    title: 'Plan',
    markdown: 'first words',
  });
  const page: pages.PageRef = { spaceId, pageId };
  const head = async (at = page) => (await pages.loadPage(ctx, at.pageId)).heads.draftHead;
  const based = await head();
  if (!based) throw new Error('No draft');
  // The same session, whose answers to `path` are lost: the request lands, its answer doesn't.
  const losing = (path: string): ClientContext => ({
    ...ctx,
    api: createApiClient({
      fetch: async (url, init) => {
        const answer = await person.browser.fetch(url, init);
        if (init?.method === 'POST' || init?.method === 'PUT' || init?.method === 'DELETE') {
          if (new URL(url, 'http://app').pathname === path) throw new TypeError('Lost');
        }
        return answer;
      },
    }),
  });
  const draft = async (at = page) => {
    const id = await head(at);
    if (!id) throw new Error('No draft');
    const opened = await pages.openRevisionOf(ctx, at, 'draft', id, { fresh: true });
    if (opened.opened.kind !== 'current') throw new Error('Not readable');
    return { ...opened.opened.payload, basedOn: opened.record.basedOn };
  };
  const payload = (markdown: string) => newPayload({ title: 'Plan', markdown });
  // The same session, whose uploads of new bytes are refused, as by a full
  // account or a lowered upload limit. Bytes the server stores already, named
  // by their hash, go, as the server takes them whatever its limits.
  const refusing: ClientContext = {
    ...ctx,
    api: createApiClient({
      fetch: async (url, init) => {
        const at = new URL(url, 'http://app');
        const given = at.searchParams.get('hash');
        const stored =
          given !== null &&
          (
            await t.db
              .select({ hash: schema.blobs.hash })
              .from(schema.blobs)
              .where(eq(schema.blobs.hash, given))
          ).length > 0;
        if (init?.method === 'PUT' && at.pathname.endsWith('/blobs') && !stored) {
          return Response.json(
            { error: { code: 'storage-full', message: 'Full' } },
            { status: 413 },
          );
        }
        return person.browser.fetch(url, init);
      },
    }),
  };
  // The same session, as a server that takes no `hash` sees it with a full
  // account: its first `times` draft uploads are refused, stored bytes too.
  const oldServer = (times = Infinity): ClientContext => {
    let refusals = 0;
    return {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          const at = new URL(url, 'http://app');
          const draftUpload =
            at.pathname.endsWith('/blobs') && at.searchParams.get('audience') === 'draft';
          if (init?.method === 'PUT' && draftUpload && refusals++ < times) {
            return Response.json(
              { error: { code: 'storage-full', message: 'Full' } },
              { status: 413 },
            );
          }
          return person.browser.fetch(url, init);
        },
      }),
    };
  };
  // The same session, whose reads are refused for now, as by the rate limit.
  const busyReading: ClientContext = {
    ...ctx,
    api: createApiClient({
      fetch: async (url, init) =>
        (init?.method ?? 'GET') === 'GET'
          ? Response.json(
              { error: { code: 'rate-limited', message: 'Too many requests' } },
              { status: 429 },
            )
          : person.browser.fetch(url, init),
    }),
  };
  // The same session, whose requests to `path` the server refuses as `code`, saving nothing.
  const failing = (path: string, code: string, status: number, method = 'POST'): ClientContext => ({
    ...ctx,
    api: createApiClient({
      fetch: async (url, init) =>
        init?.method === method && new URL(url, 'http://app').pathname === path
          ? Response.json({ error: { code, message: 'Refused' } }, { status })
          : person.browser.fetch(url, init),
    }),
  });
  // The same session, whose answers to `path` can't be read: the request lands.
  const unreadable = (path: string): ClientContext => ({
    ...ctx,
    api: createApiClient({
      fetch: async (url, init) => {
        const answer = await person.browser.fetch(url, init);
        if (init?.method === 'POST' && new URL(url, 'http://app').pathname === path) {
          return new Response('{"half', { headers: { 'content-type': 'application/json' } });
        }
        return answer;
      },
    }),
  });
  const attach = (name: string) =>
    queue.attach(page, { name, mediaType: 'text/plain', bytes: utf8(name) });
  return {
    person,
    store,
    ctx,
    queue,
    spaceId,
    page,
    based,
    head,
    draft,
    losing,
    refusing,
    oldServer,
    busyReading,
    failing,
    unreadable,
    attach,
    payload,
  };
}

describe('changes made offline', () => {
  it('go in order: a folder, then a page in it with a file, made in two steps', async () => {
    const { ctx, queue, spaceId, draft } = await device();
    const folder = await queue.newFolder({
      spaceId,
      parentId: null,
      metadata: newFolderMetadata('Trips'),
    });
    const made = await queue.newPage({
      spaceId,
      parentId: folder.id,
      payload: newPayload({ title: 'Packing', markdown: 'socks' }),
    });
    const at = { spaceId, pageId: made.id };
    if (!made.newPage) throw new Error('Not a new page');
    const ref = await queue.attach(at, {
      name: 'list.txt',
      mediaType: 'text/plain',
      bytes: utf8('tent'),
    });
    await queue.saveDraft({
      page: at,
      basedOn: made.newPage.revisionId,
      region: null,
      payload: { ...made.payload, attachments: [ref] },
      seen: made.version,
    });
    // A file attached since the last save, which no entry names yet, stays for the next.
    const next = await queue.attach(at, {
      name: 'later.txt',
      mediaType: 'text/plain',
      bytes: utf8('stove'),
    });

    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(await queue.blob(next.blobHash)).not.toBeNull();
    const tree = await ctx.api.call(structureRoutes.tree, { params: { spaceId } });
    expect(tree.folders.map((f) => f.id)).toContain(folder.id);
    expect(tree.pages.find((p) => p.id === made.id)?.parentId).toBe(folder.id);
    const sent = await draft(at);
    expect(sent.markdown).toBe('socks');
    expect(sent.attachments.map((a) => a.name)).toEqual(['list.txt']);
    // Its second step is on top of the first draft, made with the ID recorded for it.
    expect(sent.basedOn).toBe(made.newPage.revisionId);
    const file = await pages.readAttachment(ctx, at, 'draft', sent.attachments[0]!);
    expect(new TextDecoder().decode(file)).toBe('tent');
  });

  it('send an offline page’s files only into the region its first step made it in, stopping once it moved (#1133)', async () => {
    const { person, store, ctx, queue, spaceId, draft } = await device();
    const made = await queue.newPage({
      spaceId,
      parentId: null,
      payload: newPayload({ title: 'Shot', markdown: 'Look at this' }),
    });
    if (!made.newPage) throw new Error('Not a new page');
    const at = { spaceId, pageId: made.id };
    const ref = await queue.attach(at, {
      name: 'shot.png',
      mediaType: 'text/plain',
      bytes: utf8('pixels'),
    });
    await queue.saveDraft({
      page: at,
      basedOn: made.newPage.revisionId,
      region: null,
      payload: { ...made.payload, attachments: [ref] },
      seen: made.version,
    });
    // Made, then the connection drops before the draft with its file goes.
    const dropping: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) =>
          init?.method === 'POST' &&
          new URL(url, 'http://app').pathname === `/api/pages/${made.id}/drafts`
            ? Promise.reject(new TypeError('Dropped'))
            : person.browser.fetch(url, init),
      }),
    };
    expect(await queue.send(dropping)).toBe('offline');
    expect(await queue.entries()).toMatchObject([{ newPage: null }]);
    expect((await store.queue.list()).filter((item) => item.name.startsWith('r'))).toHaveLength(1);
    // Meanwhile, another device moves the new page into a shared folder.
    const shared = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Shared' });
    await sharing.shareFolder(ctx, {
      preview: await sharing.previewShare(ctx, { spaceId, rootId: shared }),
      people: [],
    });
    const preview = await moves.previewMove(ctx, { spaceId, nodeId: made.id, parentId: shared });
    await moves.moveNode(ctx, { preview });
    // Its file stays here, stopped with why, rather than following the move.
    expect(await queue.send(ctx)).toBe('sent');
    const [stopped, ...others] = await queue.entries();
    expect(others).toEqual([]);
    expect(stopped?.failure).toMatchObject({
      kind: 'refused',
      message: expect.stringContaining('shared folder'),
    });
    // Its try, which can't land where the page is now, goes; its region
    // stays, so nothing sends its file there, Try again included.
    expect(stopped).toMatchObject({ sending: null });
    expect((await draft(at)).attachments).toEqual([]);
    await queue.retry({ kind: 'page', id: made.id });
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toMatchObject([{ failure: { kind: 'refused' } }]);
    expect((await draft(at)).attachments).toEqual([]);
    // Moved back where it was made, it goes.
    const back = await moves.previewMove(ctx, { spaceId, nodeId: made.id, parentId: null });
    await moves.moveNode(ctx, { preview: back });
    await queue.retry({ kind: 'page', id: made.id });
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect((await draft(at)).attachments.map((a) => a.name)).toEqual(['shot.png']);
    // The region was kept beside the entry, which an older app reads as it
    // always did, and goes with it.
    expect((await store.queue.list()).filter((item) => !item.name.startsWith('b'))).toEqual([]);
  });

  // A page made offline, holding `file` once saved into, and a move of it
  // into a folder shared since.
  async function offlinePage(d: Awaited<ReturnType<typeof device>>) {
    const { ctx, queue, spaceId } = d;
    const made = await queue.newPage({
      spaceId,
      parentId: null,
      payload: newPayload({ title: 'Shot', markdown: 'Look at this' }),
    });
    if (!made.newPage) throw new Error('Not a new page');
    const at = { spaceId, pageId: made.id };
    const file = async () => {
      const ref = await queue.attach(at, {
        name: 'shot.png',
        mediaType: 'text/plain',
        bytes: utf8('pixels'),
      });
      await queue.saveDraft({
        page: at,
        basedOn: made.newPage!.revisionId,
        region: null,
        payload: { ...made.payload, attachments: [ref] },
        seen: made.version,
      });
    };
    const move = async () => {
      const shared = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Shared' });
      await sharing.shareFolder(ctx, {
        preview: await sharing.previewShare(ctx, { spaceId, rootId: shared }),
        people: [],
      });
      const preview = await moves.previewMove(ctx, { spaceId, nodeId: made.id, parentId: shared });
      await moves.moveNode(ctx, { preview });
    };
    const createPath = pageRoutes.createPage.path.replace(':spaceId', spaceId);
    return { made, at, file, move, createPath };
  }

  it('keep an offline page’s files where it was made when its creation’s answer was lost (#1170)', async () => {
    const d = await device();
    const { ctx, queue, draft, losing } = d;
    const { at, file, move, createPath } = await offlinePage(d);
    await file();
    // Made, its answer lost: no region came back with it.
    expect(await queue.send(losing(createPath))).toBe('offline');
    // Another device moves it into a shared folder.
    await move();
    // Sent again, answered `duplicate`: its file stays here, stopped with why.
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toMatchObject([
      {
        newPage: null,
        failure: { kind: 'refused', message: expect.stringContaining('while its files waited') },
      },
    ]);
    expect((await draft(at)).attachments).toEqual([]);
  });

  it('keep the files of a page whose creation the writer’s lost answer queued where it was made (#1170)', async () => {
    const d = await device();
    const { ctx, queue, spaceId, draft, losing } = d;
    const path = pageRoutes.createPage.path.replace(':spaceId', spaceId);
    const writer = createPageWriter({
      queue,
      server: serverWrites(losing(path)),
      isOnline: () => true,
    });
    const made = await writer.newPageDraft({
      spaceId,
      parentId: null,
      title: 'Shot',
      markdown: 'Look at this',
    });
    expect(made.version).not.toBeNull();
    const at = { spaceId, pageId: made.pageId };
    const ref = await queue.attach(at, {
      name: 'shot.png',
      mediaType: 'text/plain',
      bytes: utf8('pixels'),
    });
    const [waiting] = (await queue.entries()) as QueuedPage[];
    await queue.saveDraft({
      page: at,
      basedOn: made.revisionId,
      region: null,
      payload: { ...waiting!.payload, attachments: [ref] },
      seen: made.version!,
    });
    const shared = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Shared' });
    await sharing.shareFolder(ctx, {
      preview: await sharing.previewShare(ctx, { spaceId, rootId: shared }),
      people: [],
    });
    const preview = await moves.previewMove(ctx, { spaceId, nodeId: at.pageId, parentId: shared });
    await moves.moveNode(ctx, { preview });
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toMatchObject([
      { failure: { kind: 'refused', message: expect.stringContaining('while its files waited') } },
    ]);
    expect((await draft(at)).attachments).toEqual([]);
  });

  it('send no file of an offline page whose creation went before any region was kept (#1170)', async () => {
    const { ctx, queue, spaceId, draft } = await device();
    // Made on the server under IDs a request whose answer was lost used, by
    // an app that kept no region for it.
    const pageId = newId(PageId);
    const revisionId = newId(RevisionId);
    await pages.createPage(ctx, { spaceId, parentId: null, title: 'Shot', pageId, revisionId });
    const lost = await queue.newPage({
      spaceId,
      parentId: null,
      payload: newPayload({ title: 'Shot', markdown: '' }),
      pageId,
      revisionId,
    });
    const at = { spaceId, pageId };
    const ref = await queue.attach(at, {
      name: 'shot.png',
      mediaType: 'text/plain',
      bytes: utf8('pixels'),
    });
    await queue.saveDraft({
      page: at,
      basedOn: revisionId,
      region: null,
      payload: { ...lost.payload, attachments: [ref] },
      seen: lost.version,
    });
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toMatchObject([
      {
        newPage: null,
        failure: { kind: 'refused', message: expect.stringContaining('first saved in') },
      },
    ]);
    expect((await draft(at)).attachments).toEqual([]);
    // Taken out, the rest goes as any draft.
    const [stopped] = (await queue.entries()) as QueuedPage[];
    await queue.saveDraft({
      page: at,
      basedOn: stopped!.basedOn!,
      region: null,
      payload: { ...stopped!.payload, attachments: [], markdown: 'no file' },
      seen: stopped!.version,
    });
    await queue.retry({ kind: 'page', id: pageId });
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect((await draft(at)).markdown).toBe('no file');
  });

  it('let go of a file try of an offline page whose region isn’t known, recorded before a stop that didn’t finish (#1170)', async () => {
    const { ctx, store, queue, spaceId, draft } = await device();
    const pageId = newId(PageId);
    const revisionId = newId(RevisionId);
    await pages.createPage(ctx, { spaceId, parentId: null, title: 'Shot', pageId, revisionId });
    const lost = await queue.newPage({
      spaceId,
      parentId: null,
      payload: newPayload({ title: 'Shot', markdown: '' }),
      pageId,
      revisionId,
    });
    const at = { spaceId, pageId };
    const ref = await queue.attach(at, {
      name: 'shot.png',
      mediaType: 'text/plain',
      bytes: utf8('pixels'),
    });
    await queue.saveDraft({
      page: at,
      basedOn: revisionId,
      region: null,
      payload: { ...lost.payload, attachments: [ref] },
      seen: lost.version,
    });
    // Made, then its file's try recorded, and the app ends before it stops.
    const name = (await store.queue.list())
      .map((item) => item.name)
      .find((one) => one.startsWith('e'))!;
    const write = store.queue.write.bind(store.queue);
    let writes = 0;
    store.queue.write = async (at_, bytes) => {
      if (at_ === name && ++writes === 3) throw new Error('Ended');
      return write(at_, bytes);
    };
    await expect(queue.send(ctx)).rejects.toThrow();
    store.queue.write = write;
    const [recorded] = (await queue.entries()) as QueuedPage[];
    expect(recorded?.sending).not.toBeNull();
    // Sent again, it stops, its try let go, so with the file taken out the rest goes.
    expect(await queue.send(ctx)).toBe('sent');
    const [stopped] = (await queue.entries()) as QueuedPage[];
    expect(stopped).toMatchObject({ sending: null, failure: { kind: 'refused' } });
    await queue.saveDraft({
      page: at,
      basedOn: stopped!.basedOn!,
      region: null,
      payload: { ...stopped!.payload, attachments: [], markdown: 'no file' },
      seen: stopped!.version,
    });
    await queue.retry({ kind: 'page', id: pageId });
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect((await draft(at)).markdown).toBe('no file');
  });

  it('keep the region another tab’s creation landed in from a try of it sealed later (#1170)', async () => {
    const { person, store, ctx, queue, spaceId, draft } = await device();
    // Another tab of this app, sending from the same store, as tabs do
    // where no Web Lock keeps one sender: its own guard.
    const other = await openSession(person.api, person.vault, {
      content: { ...store, sending: async (work) => (await work(), true) },
    });
    const folder = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Trips' });
    const made = await queue.newPage({
      spaceId,
      parentId: folder,
      payload: newPayload({ title: 'Shot', markdown: 'Look at this' }),
    });
    const at = { spaceId, pageId: made.id };
    const ref = await queue.attach(at, {
      name: 'shot.png',
      mediaType: 'text/plain',
      bytes: utf8('pixels'),
    });
    await queue.saveDraft({
      page: at,
      basedOn: made.newPage!.revisionId,
      region: null,
      payload: { ...made.payload, attachments: [ref] },
      seen: made.version,
    });
    // This tab records the creation, then waits before sealing it.
    const target = structureRoutes.target.path.replace(':spaceId', spaceId);
    let paused!: () => void;
    const pausing = new Promise<void>((resolve) => (paused = resolve));
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let gated = false;
    const waiting: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          if (!gated && new URL(url, 'http://app').pathname === target) {
            gated = true;
            paused();
            await released;
          }
          return person.browser.fetch(url, init);
        },
      }),
    };
    const sending = queue.send(waiting);
    await pausing;
    // Meanwhile the other tab makes the page where the folder is now, its
    // file left to go, as its upload gets no answer.
    const dropping: ClientContext = {
      ...other,
      api: createApiClient({
        fetch: async (url, init) =>
          init?.method === 'PUT' && new URL(url, 'http://app').pathname.endsWith('/blobs')
            ? Promise.reject(new TypeError('Dropped'))
            : person.browser.fetch(url, init),
      }),
    };
    expect(await other.keptContent!.queue.send(dropping)).toBe('offline');
    expect(await queue.entries()).toMatchObject([{ newPage: null, failure: null }]);
    // Then the folder is shared, and this tab's try goes on, found made.
    await sharing.shareFolder(ctx, {
      preview: await sharing.previewShare(ctx, { spaceId, rootId: folder }),
      people: [],
    });
    release();
    await sending;
    expect(await queue.send(ctx)).toBe('sent');
    // Its file stays, as the page was made before the folder was shared.
    expect(await queue.entries()).toMatchObject([{ failure: { kind: 'refused' } }]);
    expect((await draft(at)).attachments).toEqual([]);
  });

  it('send an offline page’s files where another tab’s creation, answered after this tab’s duplicate, made it (#1220)', async () => {
    const { person, store, ctx, queue, spaceId, draft } = await device();
    // Another tab, which without Web Locks sends on its own.
    const other = await openSession(person.api, person.vault, {
      content: { ...store, sending: async (work) => (await work(), true) },
    });
    const made = await queue.newPage({
      spaceId,
      parentId: null,
      payload: newPayload({ title: 'Shot', markdown: 'Look at this' }),
    });
    const at = { spaceId, pageId: made.id };
    const ref = await queue.attach(at, {
      name: 'shot.png',
      mediaType: 'text/plain',
      bytes: utf8('pixels'),
    });
    await queue.saveDraft({
      page: at,
      basedOn: made.newPage!.revisionId,
      region: null,
      payload: { ...made.payload, attachments: [ref] },
      seen: made.version,
    });
    const target = structureRoutes.target.path.replace(':spaceId', spaceId);
    const createPath = pageRoutes.createPage.path.replace(':spaceId', spaceId);
    // This tab records the creation, then waits before sealing it.
    let paused!: () => void;
    const pausing = new Promise<void>((resolve) => (paused = resolve));
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let gated = false;
    const waiting: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          if (!gated && new URL(url, 'http://app').pathname === target) {
            gated = true;
            paused();
            await released;
          }
          return person.browser.fetch(url, init);
        },
      }),
    };
    const sending = queue.send(waiting);
    await pausing;
    // The other tab picks up that try, with no region kept yet, and makes
    // the page; its answer is slow.
    let answered!: () => void;
    const answering = new Promise<void>((resolve) => (answered = resolve));
    let give!: () => void;
    const given = new Promise<void>((resolve) => (give = resolve));
    const slow: ClientContext = {
      ...other,
      api: createApiClient({
        fetch: async (url, init) => {
          const answer = await person.browser.fetch(url, init);
          if (init?.method === 'POST' && new URL(url, 'http://app').pathname === createPath) {
            answered();
            await given;
          }
          return answer;
        },
      }),
    };
    const otherSending = other.keptContent!.queue.send(slow);
    await answering;
    // This tab's try goes on, is answered `duplicate`, and takes the page as
    // made: no region is known, so its file stops.
    release();
    await sending;
    await queue.send(ctx);
    expect(await queue.entries()).toMatchObject([
      { newPage: null, failure: { message: expect.stringContaining('first saved in') } },
    ]);
    // The other tab's answer comes: the page was made where it sealed it.
    // Its stop goes, and its file goes there, sent by whichever tab sends next.
    give();
    await otherSending;
    await queue.send(ctx);
    expect(await queue.entries()).toEqual([]);
    expect((await draft(at)).attachments.map((a) => a.name)).toEqual(['shot.png']);
  });

  it('send no creation another tab let go of as never sent while this tab was about to seal it (#1170)', async () => {
    const { person, store, ctx, queue, spaceId } = await device();
    const other = await openSession(person.api, person.vault, {
      content: { ...store, sending: async (work) => (await work(), true) },
    });
    const made = await queue.newPage({
      spaceId,
      parentId: null,
      payload: newPayload({ title: 'Shot', markdown: 'Look at this' }),
    });
    const target = structureRoutes.target.path.replace(':spaceId', spaceId);
    const createPath = pageRoutes.createPage.path.replace(':spaceId', spaceId);
    // A tab whose first read of where the page goes waits for `go`, then
    // answers, or fails as the connection drops; and the creations it sends
    // with no try recorded or no region kept for it.
    const tab = (session: ClientContext, fails: boolean) => {
      let reached!: () => void;
      const waiting = new Promise<void>((resolve) => (reached = resolve));
      let go!: () => void;
      const gate = new Promise<void>((resolve) => (go = resolve));
      let gated = false;
      const sent = { unkept: 0 };
      const at: ClientContext = {
        ...session,
        api: createApiClient({
          fetch: async (url, init) => {
            const path = new URL(url, 'http://app').pathname;
            if (!gated && path === target) {
              gated = true;
              reached();
              await gate;
              if (fails) throw new TypeError('Dropped');
            }
            if (init?.method === 'POST' && path === createPath) {
              const [entry] = (await queue.entries()) as QueuedPage[];
              const kept = (await store.queue.list()).some((item) => item.name.startsWith('r'));
              if (!entry?.sending || !kept) sent.unkept += 1;
            }
            return person.browser.fetch(url, init);
          },
        }),
      };
      return { at, waiting, go, sent };
    };
    // This tab records the creation; the other picks up that try. Then this
    // tab's read fails before its request went: its try goes, as never sent.
    const first = tab(ctx, true);
    const firstSend = queue.send(first.at);
    await first.waiting;
    const second = tab(other, false);
    const secondSend = other.keptContent!.queue.send(second.at);
    await second.waiting;
    first.go();
    expect(await firstSend).toBe('offline');
    expect(await queue.entries()).toMatchObject([{ id: made.id, sending: null }]);
    // The other tab's try, let go of, goes no more: what it sends next it
    // records afresh, its region kept, and makes the page so.
    second.go();
    await secondSend;
    expect(second.sent.unkept).toBe(0);
    await queue.send(ctx);
    expect(await queue.entries()).toEqual([]);
    const tree = await ctx.api.call(structureRoutes.tree, { params: { spaceId } });
    expect(tree.pages.map((p) => p.id)).toContain(made.id);
  });

  it('keep the region a creation sent again is made in, not one an earlier try that never got there was sealed in (#1170)', async () => {
    const { person, ctx, queue, spaceId, draft } = await device();
    const folder = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Trips' });
    const made = await queue.newPage({
      spaceId,
      parentId: folder,
      payload: newPayload({ title: 'Shot', markdown: 'Look at this' }),
    });
    const at = { spaceId, pageId: made.id };
    const ref = await queue.attach(at, {
      name: 'shot.png',
      mediaType: 'text/plain',
      bytes: utf8('pixels'),
    });
    await queue.saveDraft({
      page: at,
      basedOn: made.newPage!.revisionId,
      region: null,
      payload: { ...made.payload, attachments: [ref] },
      seen: made.version,
    });
    // Its creation, sealed where the folder is, gets no answer and never
    // got there; then the folder is shared, and sent again, it is made in the share.
    const createPath = pageRoutes.createPage.path.replace(':spaceId', spaceId);
    const dropping: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) =>
          init?.method === 'POST' && new URL(url, 'http://app').pathname === createPath
            ? Promise.reject(new TypeError('Dropped'))
            : person.browser.fetch(url, init),
      }),
    };
    expect(await queue.send(dropping)).toBe('offline');
    await sharing.shareFolder(ctx, {
      preview: await sharing.previewShare(ctx, { spaceId, rootId: folder }),
      people: [],
    });
    // Its file goes where it was made, as it is still there.
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect((await draft(at)).attachments.map((a) => a.name)).toEqual(['shot.png']);
  });

  it('make an offline page whose creation’s answer was lost though the region kept for it is damaged (#1170)', async () => {
    const d = await device();
    const { ctx, store, queue, losing } = d;
    const { at, createPath } = await offlinePage(d);
    expect(await queue.send(losing(createPath))).toBe('offline');
    const [kept] = (await store.queue.list()).filter((item) => item.name.startsWith('r'));
    const sealed = (await store.queue.read(kept!.name))!;
    sealed[sealed.length - 1]! ^= 1;
    await store.queue.write(kept!.name, sealed);
    // The page goes all the same: only files would need the region.
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect((await pages.loadPage(ctx, at.pageId)).heads.draftHead).not.toBeNull();
  });

  it('keep a file added while an offline page’s creation is under way where it was made (#1171)', async () => {
    const d = await device();
    const { person, ctx, queue, draft } = d;
    const { at, file, move, createPath } = await offlinePage(d);
    // As the page, made without files, is being made, a file is added in
    // another window; once made, another device moves it into a share.
    const adding: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          if (init?.method !== 'POST' || new URL(url, 'http://app').pathname !== createPath) {
            return person.browser.fetch(url, init);
          }
          await file();
          const answer = await person.browser.fetch(url, init);
          await move();
          return answer;
        },
      }),
    };
    expect(await queue.send(adding)).toBe('sent');
    expect(await queue.entries()).toMatchObject([
      {
        newPage: null,
        failure: { kind: 'refused', message: expect.stringContaining('while its files waited') },
      },
    ]);
    expect((await draft(at)).attachments).toEqual([]);
  });

  // A page made offline with a file, made on the server but for its file:
  // its upload gets no answer, so its draft never goes (`'dropped'`), its
  // draft's request gets none, so it may have gone (`'tried'`), or its draft
  // lands with its answer lost (`'lost'`). Then moved into a shared folder.
  async function madeThenMoved(answer: 'dropped' | 'tried' | 'lost') {
    const d = await device();
    const { person, ctx, queue, spaceId } = d;
    const made = await queue.newPage({
      spaceId,
      parentId: null,
      payload: newPayload({ title: 'Shot', markdown: 'Look at this' }),
    });
    if (!made.newPage) throw new Error('Not a new page');
    const at = { spaceId, pageId: made.id };
    const ref = await queue.attach(at, {
      name: 'shot.png',
      mediaType: 'text/plain',
      bytes: utf8('pixels'),
    });
    await queue.saveDraft({
      page: at,
      basedOn: made.newPage.revisionId,
      region: null,
      payload: { ...made.payload, attachments: [ref] },
      seen: made.version,
    });
    const path = `/api/pages/${made.id}/drafts`;
    const dropping: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) =>
          init?.method === 'PUT' && new URL(url, 'http://app').pathname.endsWith('/blobs')
            ? Promise.reject(new TypeError('Dropped'))
            : person.browser.fetch(url, init),
      }),
    };
    const trying: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) =>
          init?.method === 'POST' && new URL(url, 'http://app').pathname === path
            ? Promise.reject(new TypeError('Dropped'))
            : person.browser.fetch(url, init),
      }),
    };
    const sending = { dropped: dropping, tried: trying, lost: d.losing(path) }[answer];
    expect(await queue.send(sending)).toBe('offline');
    const move = async () => {
      const shared = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Shared' });
      await sharing.shareFolder(ctx, {
        preview: await sharing.previewShare(ctx, { spaceId, rootId: shared }),
        people: [],
      });
      const preview = await moves.previewMove(ctx, { spaceId, nodeId: made.id, parentId: shared });
      await moves.moveNode(ctx, { preview });
    };
    return { ...d, made, at, move };
  }

  // The region kept beside an offline page's entry, damaged on this device,
  // and a session that counts what it uploads and what the queue says.
  async function damagedRegion(d: Awaited<ReturnType<typeof madeThenMoved>>) {
    const { person, ctx, store, queue } = d;
    const [kept] = (await store.queue.list()).filter((item) => item.name.startsWith('r'));
    const sealed = (await store.queue.read(kept!.name))!;
    sealed[sealed.length - 1]! ^= 1;
    await store.queue.write(kept!.name, sealed);
    const seen = { uploads: 0, events: [] as string[] };
    queue.subscribe((event) => void seen.events.push(event.kind));
    const counting: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          if (init?.method === 'PUT' && new URL(url, 'http://app').pathname.endsWith('/blobs')) {
            seen.uploads += 1;
          }
          return person.browser.fetch(url, init);
        },
      }),
    };
    return { counting, seen };
  }

  it('wait, uploading no file, while the region kept for an offline page can’t be read (#1133)', async () => {
    const d = await madeThenMoved('dropped');
    const { queue, at, move, draft } = d;
    const { counting, seen } = await damagedRegion(d);
    await move();
    expect(await queue.send(counting)).toBe('offline');
    expect((await draft(at)).attachments).toEqual([]);
    expect(await queue.entries()).toMatchObject([{ failure: null }]);
    // Not a byte of its file goes up while its draft waits.
    expect(seen.uploads).toBe(0);
  });

  it('wait, unrecorded and unannounced, with an offline page’s publish while its region can’t be read (#1133)', async () => {
    const d = await madeThenMoved('dropped');
    const { queue, at, made, move, draft } = d;
    const [waiting] = (await queue.entries()) as QueuedPage[];
    // Published with its file, then typed into: the publish's draft goes first.
    await queue.publish({ page: at, title: 'Shot', draftHead: made.newPage!.revisionId });
    await queue.saveDraft({
      page: at,
      basedOn: waiting!.basedOn!,
      region: null,
      payload: { ...waiting!.payload, markdown: 'Look at this, again' },
      seen: waiting!.version,
    });
    const { counting, seen } = await damagedRegion(d);
    await move();
    expect(await queue.send(counting)).toBe('offline');
    // It waits as it was: no try recorded, no file sent, and no `changed`,
    // which would ask for another send a second later, without end.
    expect(seen.events).toEqual([]);
    expect(seen.uploads).toBe(0);
    expect(await queue.entries()).toMatchObject([
      { kind: 'page', failure: null },
      { kind: 'publish', failure: null, sending: null },
    ]);
    expect((await draft(at)).attachments).toEqual([]);
  });

  for (const [damaged, interrupted] of [
    [false, false],
    [true, false],
    [false, true],
  ]) {
    it(`keep an offline page’s files where it was made${damaged ? ', as none known when what kept it is damaged,' : ''} across a key rotation${interrupted ? ' sealed again in two runs' : ''} (#1221)`, async () => {
      const d = await madeThenMoved('dropped');
      const { person, store, spaceId, made, at } = d;
      if (damaged) await damagedRegion(d);
      // The person's identity key is replaced on another device, and this
      // one's next session seals what is queued again under the new key.
      const prepared = await replaceKeys.prepareRotation(d.ctx, {
        vault: person.vault,
        crypto: inlineVaultCrypto,
        passphrase: 'a brand new vault passphrase',
        kdf: FAST_KDF,
        keep: [],
      });
      await person.api.call(identityRoutes.rotate, { body: prepared.request });
      d.ctx.keptContent?.close();
      if (interrupted) {
        // The first run stops once the change is under the new key, before
        // the old copy goes: the next session's run finds both.
        const remove = store.queue.remove.bind(store.queue);
        store.queue.remove = async (names) => {
          if (names.some((name) => name.startsWith('e'))) throw new Error('No luck');
          return remove(names);
        };
        const first = await openSession(person.api, prepared.vault, { content: store });
        expect(first.keptContent).toBeUndefined();
        store.queue.remove = remove;
      }
      const ctx = await openSession(person.api, prepared.vault, { content: store });
      const queue = ctx.keptContent!.queue;
      const names = (await store.queue.list()).map((item) => item.name);
      expect(names.filter((name) => name.startsWith('r'))).toHaveLength(1);
      expect(await queue.entries()).toMatchObject([{ id: made.id, newPage: null }]);
      // Another device moves the page into a shared folder.
      const shared = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Shared' });
      await sharing.shareFolder(ctx, {
        preview: await sharing.previewShare(ctx, { spaceId, rootId: shared }),
        people: [],
      });
      const preview = await moves.previewMove(ctx, { spaceId, nodeId: made.id, parentId: shared });
      await moves.moveNode(ctx, { preview });
      // Its file stays here rather than following the move.
      expect(await queue.send(ctx)).toBe('sent');
      expect(await queue.entries()).toMatchObject([
        {
          failure: {
            kind: 'refused',
            message: expect.stringContaining(damaged ? 'first saved in' : 'shared folder'),
          },
        },
      ]);
      // Read by the session under the new key, which knows the share.
      const head = (await pages.loadPage(ctx, made.id)).heads.draftHead!;
      const opened = await pages.openRevisionOf(ctx, at, 'draft', head, { fresh: true });
      if (opened.opened.kind !== 'current') throw new Error('Not readable');
      expect(opened.opened.payload.attachments).toEqual([]);
    });
  }

  it('land a lost file draft of an offline page as itself though the page moved since (#1133)', async () => {
    const { ctx, queue, at, move, draft } = await madeThenMoved('lost');
    await move();
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect((await draft(at)).attachments.map((a) => a.name)).toEqual(['shot.png']);
  });

  it('wait to land a lost file draft of an offline page while the check of it fails (#1133)', async () => {
    const { ctx, queue, at, move, draft, failing, unreadable } = await madeThenMoved('lost');
    await move();
    // The check whether it landed is rate limited, or its answer can't be
    // read: only its answer decides, so it waits as it is.
    const check = '/api/revisions/batch';
    // The app may be online still, so the send asks to go again (#1584).
    const refusals = [
      failing(check, 'rate-limited', 429),
      unreadable(check),
      failing(check, 'forbidden', 403),
    ];
    for (const [n, refusing] of refusals.entries()) {
      const undo = clockAhead(n * 31_000);
      expect(await queue.send(refusing).finally(undo), String(n)).toEqual({ later: 30_000 });
      expect(await queue.entries()).toMatchObject([{ failure: null }]);
    }
    const undo = clockAhead(refusals.length * 31_000);
    expect(await queue.send(ctx).finally(undo)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect((await draft(at)).attachments.map((a) => a.name)).toEqual(['shot.png']);
  });

  it('hold an offline page’s publish to its region too, so Try again publishes no file removed since a move (#1133)', async () => {
    const { ctx, queue, at, made, move, draft } = await madeThenMoved('tried');
    await queue.publish({ page: at, title: 'Shot', draftHead: made.newPage!.revisionId });
    const [waiting] = (await queue.entries()) as QueuedPage[];
    // The person takes the file out again.
    await queue.saveDraft({
      page: at,
      basedOn: waiting!.basedOn!,
      region: null,
      payload: { ...waiting!.payload, attachments: [] },
      seen: waiting!.version,
    });
    await move();
    expect(await queue.send(ctx)).toBe('sent');
    // The page's draft stops; the publish waits behind it, held to the page's region in turn.
    const stopped = await queue.entries();
    expect(stopped.map((entry) => [entry.kind, entry.failure?.kind ?? null])).toEqual([
      ['page', 'refused'],
      ['publish', null],
    ]);
    // Its file taken out, Try again sends the rest where the page is now,
    // and the publish of the draft that held it stops, publishing nothing.
    await queue.retry({ kind: 'page', id: made.id });
    expect(await queue.send(ctx)).toBe('sent');
    expect((await draft(at)).attachments).toEqual([]);
    expect(await queue.entries()).toMatchObject([
      { kind: 'publish', failure: { kind: 'refused' } },
    ]);
    expect((await pages.loadPage(ctx, made.id)).heads.publishedHead).toBeNull();
  });

  it('land an offline page’s publish draft whose answer was lost though it moved since, holding what came after (#1133)', async () => {
    const { ctx, queue, at, made, move, draft, losing, failing } = await madeThenMoved('dropped');
    const [waiting] = (await queue.entries()) as QueuedPage[];
    await queue.publish({ page: at, title: 'Shot', draftHead: made.newPage!.revisionId });
    await queue.saveDraft({
      page: at,
      basedOn: waiting!.basedOn!,
      region: null,
      payload: { ...waiting!.payload, markdown: 'Look at this, again' },
      seen: waiting!.version,
    });
    expect(await queue.send(losing(`/api/pages/${made.id}/drafts`))).toBe('offline');
    await move();
    // The check whether it landed is refused for now, or for good: it waits
    // as it is, and the send asks to go again, as the app may be online (#1584).
    const check = pageRoutes.fetchRevisions.path;
    const refusals = [failing(check, 'rate-limited', 429), failing(check, 'forbidden', 403)];
    for (const [n, refusing] of refusals.entries()) {
      const undo = clockAhead(n * 31_000);
      expect(await queue.send(refusing).finally(undo), String(n)).toEqual({ later: 30_000 });
      expect((await queue.entries()).map((entry) => entry.failure)).toEqual([null, null]);
    }
    const undo = clockAhead(refusals.length * 31_000);
    expect(await queue.send(ctx).finally(undo)).toBe('sent');
    // The publish's draft landed before the move, as itself, and publishes.
    // What was typed after, holding the file still, stops: held to the
    // region the page was made in for as long as its change waits.
    const now = await draft(at);
    expect(now.markdown).toBe('Look at this');
    expect(now.attachments.map((a) => a.name)).toEqual(['shot.png']);
    expect((await queue.entries()).map((entry) => [entry.kind, entry.failure?.kind])).toEqual([
      ['page', 'refused'],
    ]);
  });

  it('stop an offline page’s publish, and its file, both, once it moved before its file went (#1133)', async () => {
    const { ctx, queue, at, made, move, draft } = await madeThenMoved('dropped');
    const [waiting] = (await queue.entries()) as QueuedPage[];
    await queue.publish({ page: at, title: 'Shot', draftHead: made.newPage!.revisionId });
    await queue.saveDraft({
      page: at,
      basedOn: waiting!.basedOn!,
      region: null,
      payload: { ...waiting!.payload, markdown: 'Look at this, again' },
      seen: waiting!.version,
    });
    await move();
    expect(await queue.send(ctx)).toBe('sent');
    const stopped = await queue.entries();
    expect(stopped.map((entry) => [entry.kind, entry.failure])).toEqual([
      ['page', expect.objectContaining({ message: expect.stringContaining('shared folder') })],
      ['publish', expect.objectContaining({ message: expect.stringContaining('Publish') })],
    ]);
    expect((await draft(at)).attachments).toEqual([]);
  });

  it('leave a publish made again meanwhile alone when an offline page’s publish draft is sent stale (#1133)', async () => {
    const { ctx, queue, at, made, payload } = await madeThenMoved('dropped');
    const [waiting] = (await queue.entries()) as QueuedPage[];
    await queue.publish({ page: at, title: 'Shot', draftHead: made.newPage!.revisionId });
    await queue.saveDraft({
      page: at,
      basedOn: waiting!.basedOn!,
      region: null,
      payload: { ...waiting!.payload, markdown: 'Look at this, again' },
      seen: waiting!.version,
    });
    // As its publish's draft is picked to send, the person discards the
    // change, types anew and publishes that.
    let again = false;
    const held = async () => {
      if (!again) {
        again = true;
        await queue.discard({ kind: 'page', id: made.id });
        await queue.saveDraft({
          page: at,
          basedOn: waiting!.basedOn!,
          region: null,
          payload: payload('anew'),
          seen: null,
        });
        await queue.publish({ page: at, title: 'Plan', draftHead: waiting!.basedOn! });
      }
      return false;
    };
    expect(await queue.send(ctx, { held })).toBe('sent');
    expect(again).toBe(true);
    // The stale send stops nothing of what was made again: that publishes.
    expect(await queue.entries()).toEqual([]);
    const { heads } = await pages.loadPage(ctx, made.id);
    expect(heads.publishedHead).not.toBeNull();
  });

  it('leave a publish made again while a moved one’s draft is being sent alone, to publish once its page goes (#1133)', async () => {
    const { ctx, person, queue, at, made, move, draft } = await madeThenMoved('dropped');
    const [waiting] = (await queue.entries()) as QueuedPage[];
    await queue.publish({ page: at, title: 'Shot', draftHead: made.newPage!.revisionId });
    // The person takes the file out again.
    await queue.saveDraft({
      page: at,
      basedOn: waiting!.basedOn!,
      region: null,
      payload: { ...waiting!.payload, attachments: [] },
      seen: waiting!.version,
    });
    await move();
    // While the publish's draft, holding the file, is being sent, its file
    // up and the share's keys read for it, the person publishes again, what
    // they have now, without it.
    let uploaded = false;
    let again = false;
    const publishing: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          const { pathname } = new URL(url, 'http://app');
          if (init?.method === 'PUT' && pathname.endsWith('/blobs')) uploaded = true;
          if (uploaded && !again && pathname === `/api/spaces/${at.spaceId}/target`) {
            again = true;
            await queue.publish({ page: at, title: 'Shot', draftHead: waiting!.basedOn! });
          }
          return person.browser.fetch(url, init);
        },
      }),
    };
    expect(await queue.send(publishing)).toBe('sent');
    expect(again).toBe(true);
    // The stale publish stops nothing of the new one; the page's change,
    // which took on the stale try with its file, stops for it.
    expect(
      (await queue.entries()).map((entry) => [entry.kind, entry.failure?.kind ?? null]),
    ).toEqual([
      ['page', 'refused'],
      ['publish', null],
    ]);
    // Try again sends what the person has, without the file, and the new publish goes.
    await queue.retry({ kind: 'page', id: made.id });
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect((await draft(at)).attachments).toEqual([]);
    expect((await pages.loadPage(ctx, made.id)).heads.publishedHead).not.toBeNull();
  });

  for (const served of ['no answer', 'another record'] as const) {
    it(`${served === 'no answer' ? 'wait' : 'stop'} when reading back the contacts record, as a space’s keys first load, gets ${served} (#1718)`, async () => {
      const alice = await personWithVault(t);
      const bob = await personWithVault(t);
      const { lib } = await shareLibrary(alice, [[bob, 'editor']]);
      // Bob's session loads the space's keys for the first time as it sends, pinning Alice.
      const ctx = await openSession(bob.api, bob.vault, { content: memoryKeptStore() });
      const queue = ctx.keptContent!.queue;
      const { page } = lib;
      const { heads } = await pages.loadPage(alice.ctx, page.pageId);
      await queue.saveDraft({
        page,
        basedOn: heads.draftHead!,
        region: null,
        payload: newPayload({ title: 'Plan', markdown: 'Typed offline' }),
        seen: null,
      });
      let wrote = false;
      const call = async (...args: Parameters<typeof ctx.api.call>) => {
        if (args[0] === contactsRoutes.getContacts && wrote) {
          if (served === 'no answer') throw new ApiError(0, 'network', 'Dropped');
          return { record: null, chain: [] };
        }
        const answer = await ctx.api.call(...args);
        if (args[0] === contactsRoutes.putContacts) wrote = true;
        return answer;
      };
      const dropping = { ...ctx, api: { ...ctx.api, call } } as ClientContext;
      const outcome = await queue.send(dropping);
      expect(wrote).toBe(true);
      const [entry] = await queue.entries();
      if (served === 'another record') {
        expect(entry?.failure).toMatchObject({ kind: 'refused' });
        return;
      }
      expect(outcome).toBe('offline');
      expect(entry?.failure).toBeNull();
      // Connected again, it goes.
      expect(await queue.send(ctx)).toBe('sent');
      expect(await queue.entries()).toEqual([]);
      expect((await pages.loadPage(ctx, page.pageId)).heads.draftHead).not.toBe(heads.draftHead);
      expect(ctx.trust.check(alice.vault.identity.public).kind).toBe('pinned');
    });
  }

  it('wait out the upload rate limit and go on sending, rather than stop (#1068)', async () => {
    const { ctx, person, queue, page, based, draft, payload, attach } = await device();
    const files = [await attach('one.txt'), await attach('two.txt')];
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: { ...payload('with files'), attachments: files },
      seen: null,
    });
    await queue.publish({ page, title: 'Plan', draftHead: based });
    // The draft's files, sent again before it, are over the server's limit
    // for the minute.
    let limited = 0;
    const busy: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          const at = new URL(url, 'http://app');
          const draftUpload =
            at.pathname.endsWith('/blobs') && at.searchParams.get('audience') === 'draft';
          if (init?.method === 'PUT' && draftUpload && limited < 3) {
            limited += 1;
            return Response.json(
              { error: { code: 'rate-limited', message: 'Too many requests' } },
              { status: 429, headers: { 'retry-after': '0' } },
            );
          }
          return person.browser.fetch(url, init);
        },
      }),
    };
    expect(await queue.send(busy)).toBe('sent');
    expect(limited).toBe(3);
    expect(await queue.entries()).toEqual([]);
    const now = await draft();
    expect(now.attachments.map((a) => a.name)).toEqual(['one.txt', 'two.txt']);
    expect((await pages.loadPage(ctx, page.pageId)).heads.publishedCount).toBe(1);
  });

  it('send nothing of a draft discarded while its files wait out the upload limit', async () => {
    const { ctx, person, queue, page, based, payload, attach } = await device();
    const files = [await attach('one.txt')];
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: { ...payload('with a file'), attachments: files },
      seen: null,
    });
    const asked: string[] = [];
    // The first upload of `audience` is over the limit, and the person takes
    // its change back while it waits.
    const limiting = (audience: string, withdraw: () => Promise<void>): ClientContext => {
      let once = false;
      return {
        ...ctx,
        api: createApiClient({
          fetch: async (url, init) => {
            const at = new URL(url, 'http://app');
            asked.push(`${init?.method ?? 'GET'} ${at.pathname}`);
            if (init?.method === 'PUT' && at.searchParams.get('audience') === audience && !once) {
              once = true;
              setTimeout(() => void withdraw(), 10);
              return Response.json(
                { error: { code: 'rate-limited', message: 'Too many requests' } },
                { status: 429, headers: { 'retry-after': '1' } },
              );
            }
            return person.browser.fetch(url, init);
          },
        }),
      };
    };
    const saves = () =>
      asked.filter((request) => request.startsWith('POST') && request.endsWith('/drafts'));
    // A draft discarded while its file waits: it isn't saved.
    const [change] = await queue.entries();
    expect(await queue.send(limiting('draft', () => queue.discard(change!)))).toBe('sent');
    expect(saves()).toEqual([]);
    // Nor are its files sent again: only the upload refused went.
    expect(asked.filter((request) => request.startsWith('PUT'))).toHaveLength(1);
    expect(await queue.entries()).toEqual([]);
    expect((await pages.loadPage(ctx, page.pageId)).heads.draftHead).toBe(based);
  });

  it('publish once the upload limit its files passed has gone, from the top, as each case asks (#1111)', async () => {
    const cases = ['waited', 'withdrawn', 'given a link'] as const;
    for (const when of cases) {
      const { ctx, person, queue, page, based, payload, attach } = await device();
      const files = [await attach('one.txt'), await attach('two.txt')];
      await queue.saveDraft({
        page,
        basedOn: based,
        region: null,
        payload: { ...payload('with files'), attachments: files },
        seen: null,
      });
      await queue.publish({ page, title: 'Plan', draftHead: based });
      // The publish's files, sealed again for readers, pass the server's
      // limit for the minute, from the second on.
      const asked: string[] = [];
      let limiting = true;
      const busy: ClientContext = {
        ...ctx,
        api: createApiClient({
          fetch: async (url, init) => {
            const at = new URL(url, 'http://app');
            const published =
              init?.method === 'PUT' &&
              at.pathname.endsWith('/blobs') &&
              at.searchParams.get('audience') === 'published';
            if (published) asked.push(at.pathname);
            if (published && limiting && asked.length > 1) {
              return Response.json(
                { error: { code: 'rate-limited', message: 'Too many requests' } },
                { status: 429, headers: { 'retry-after': '42' } },
              );
            }
            return person.browser.fetch(url, init);
          },
        }),
      };
      // The send ends, asking to go again once the limit has passed: not stopped.
      expect(await queue.send(busy), when).toEqual({ later: 42_000 });
      expect(asked, when).toHaveLength(2);
      const [publish, ...rest] = await queue.entries();
      expect(rest, when).toEqual([]);
      expect(publish, when).toMatchObject({ kind: 'publish', failure: null });
      // Its request never went, so it holds no try, and can be cancelled (#1310).
      expect(publish, when).toMatchObject({ sending: null });
      expect((await pages.loadPage(ctx, page.pageId)).heads.publishedHead, when).toBeNull();

      // Meanwhile, the person withdraws it, or the page is published online
      // and given a public link.
      if (when === 'withdrawn') await queue.discard(publish!);
      if (when === 'given a link') {
        await pages.publishPage(ctx, page);
        await links.turnOn(ctx, page.pageId);
      }
      // The limit has passed.
      limiting = false;
      asked.length = 0;
      const undo = clockAhead(43_000);
      try {
        expect(await queue.send(busy), when).toBe('sent');
      } finally {
        undo();
      }
      const { heads } = await pages.loadPage(ctx, page.pageId);
      if (when === 'waited') {
        // Its files sealed again.
        expect(heads.publishedCount, when).toBe(1);
        expect(asked, when).toHaveLength(2);
        expect(await queue.entries(), when).toEqual([]);
        const opened = await pages.openRevisionOf(ctx, page, 'published', heads.publishedHead!);
        if (opened.opened.kind !== 'current') throw new Error('Not readable');
        expect(opened.opened.payload.attachments.map((a) => a.name)).toEqual([
          'one.txt',
          'two.txt',
        ]);
      }
      // Nothing of it goes up again.
      if (when !== 'waited') expect(asked, when).toEqual([]);
      if (when === 'withdrawn') {
        expect(await queue.entries(), when).toEqual([]);
        expect(heads.publishedHead, when).toBeNull();
      }
      if (when === 'given a link') {
        expect((await queue.entries())[0]?.failure, when).toMatchObject({
          message: expect.stringContaining('public link'),
        });
        expect(heads.publishedCount, when).toBe(1);
      }
    }
  });

  it('send nothing from another tab before the upload limit its publish passed has gone, then send from there (#1134)', async () => {
    const { ctx, person, store, queue, page, based, payload, attach } = await device();
    const files = [await attach('one.txt'), await attach('two.txt')];
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: { ...payload('with files'), attachments: files },
      seen: null,
    });
    await queue.publish({ page, title: 'Plan', draftHead: based });
    // Another tab, over the same store.
    const other = await openSession(person.api, person.vault, { content: store });
    const otherQueue = other.keptContent?.queue;
    if (!otherQueue) throw new Error('The session keeps nothing');
    // Its files pass the server's limit for the minute, from the second on.
    let uploads = 0;
    const limited: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          const at = new URL(url, 'http://app');
          if (init?.method === 'PUT' && at.searchParams.get('audience') === 'published') {
            uploads += 1;
            if (uploads > 1) {
              return Response.json(
                { error: { code: 'rate-limited', message: 'Too many requests' } },
                { status: 429, headers: { 'retry-after': '42' } },
              );
            }
          }
          return person.browser.fetch(url, init);
        },
      }),
    };
    expect(await queue.send(limited)).toEqual({ later: 42_000 });
    // The other tab, asked to send, as when it was busy then, or something
    // was saved there: nothing goes, nor is asked, before then, and it is
    // told how long is left, to send then.
    const asked: string[] = [];
    const watched: ClientContext = {
      ...other,
      api: createApiClient({
        fetch: async (url, init) => {
          asked.push(new URL(url, 'http://app').pathname);
          return person.browser.fetch(url, init);
        },
      }),
    };
    const early = await otherQueue.send(watched);
    expect(early).toEqual({ later: expect.any(Number) });
    const left = typeof early === 'object' ? early.later : 0;
    expect(left).toBeGreaterThan(30_000);
    expect(left).toBeLessThanOrEqual(42_000);
    expect(asked).toEqual([]);
    // So is the tab that was told, asked again.
    expect(await queue.send(ctx)).toEqual({ later: expect.any(Number) });

    // Once it has passed, the other tab sends it, the first tab long closed.
    queue.close();
    const undo = clockAhead(43_000);
    try {
      expect(await otherQueue.send(watched)).toBe('sent');
      expect(await otherQueue.entries()).toEqual([]);
      expect((await pages.loadPage(other, page.pageId)).heads.publishedHead).not.toBeNull();
      // And the deadline went with it: the next send goes at once.
      asked.length = 0;
      expect(await otherQueue.send(watched)).toBe('sent');
    } finally {
      undo();
    }
    expect(await otherQueue.send(watched)).toBe('sent');
  });

  // Without Web Locks, a tab that stalls past its lease loses the queue's
  // sending to another (`KeptStore.sending`'s `Sender`).
  describe('from a tab another may take over from (#1597)', () => {
    /**
     * A device's session taken over from once it asked `asks` times in a
     * send, a read in one of its queue turns counting too, noting what it
     * sends, and writes that aren't refused, after.
     */
    async function takenOver() {
      const at = await device();
      const late: string[] = [];
      let left = Infinity;
      let taken = false;
      const note = (what: string) => {
        if (taken) late.push(what);
      };
      const ask = () => {
        taken ||= left-- <= 0;
        return !taken;
      };
      let sendersTurn = false;
      // As the browser's store refuses a write in a sender's turn.
      const refuse = () => {
        if (sendersTurn && taken) throw new Error('Another tab took this one’s turn meanwhile');
      };
      const { queue: items } = at.store;
      const ctx = await openSession(at.person.api, at.person.vault, {
        content: {
          ...at.store,
          queue: {
            ...items,
            read: async (name) => {
              if (sendersTurn) ask();
              return items.read(name);
            },
            write: async (name, sealed) => {
              refuse();
              note(`write ${name[0]}`);
              return items.write(name, sealed);
            },
            remove: async (names) => {
              refuse();
              note('remove');
              return items.remove(names);
            },
          },
          sending: async (work) => {
            await work({
              still: async () => ask(),
              online: () => true,
              queueExclusive: (turn) =>
                at.store.queueExclusive(async () => {
                  sendersTurn = true;
                  try {
                    return await turn();
                  } finally {
                    sendersTurn = false;
                  }
                }),
            });
            taken = false;
            return true;
          },
        },
      });
      const queue = ctx.keptContent!.queue;
      const watched: ClientContext = {
        ...ctx,
        api: createApiClient({
          fetch: async (url, init) => {
            note(`${init?.method ?? 'GET'} ${new URL(url, 'http://app').pathname}`);
            return at.person.browser.fetch(url, init);
          },
        }),
      };
      const send = (asks = Infinity) => {
        left = asks;
        return queue.send(watched);
      };
      return { ...at, ctx, queue, late, send, take: () => (taken = true) };
    }

    it('send and record nothing more once taken over, whatever they were at, and all go in the end', async () => {
      const { ctx, queue, spaceId, page, based, payload, attach, late, send } = await takenOver();
      const old = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Old' });
      const trips = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Trips' });
      const inner = await spaces.createFolder(ctx, { spaceId, parentId: old, name: 'Inner' });
      const { folders } = await spaces.loadTree(ctx, spaceId);
      const current = folders.find((folder) => folder.id === trips)!.metadata!;
      // One change of each kind.
      await queue.saveDraft({
        page,
        basedOn: based,
        region: null,
        payload: { ...payload('with a file'), attachments: [await attach('one.txt')] },
        seen: null,
      });
      await queue.publish({ page, title: 'Plan', draftHead: based });
      await queue.rename({ spaceId, folderId: trips, current, changes: { name: 'Holidays' } });
      await queue.move({ spaceId, id: inner, node: 'folder', name: 'Inner', parentId: trips });
      await queue.delete({ spaceId, id: old, node: 'folder', name: 'Old' });
      const folder = await queue.newFolder({
        spaceId,
        parentId: null,
        metadata: newFolderMetadata('New'),
      });
      const made = await queue.newPage({
        spaceId,
        parentId: folder.id,
        payload: newPayload({ title: 'Packing', markdown: 'socks' }),
      });
      await queue.order({
        spaceId,
        parentId: null,
        name: 'Notes',
        positions: [{ nodeId: trips, position: positionBetween(null, null) }],
      });
      // Each change taken over a step later each time, until it goes.
      let sends = 0;
      for (let asks = 0, left = 0; ; sends += 1) {
        const outcome = await send(asks);
        const { length } = await queue.entries();
        asks = length < left ? 0 : asks + 1;
        left = length;
        if (outcome !== 'offline') break;
      }
      expect(late).toEqual([]);
      expect(sends).toBeGreaterThan(20);
      expect(await queue.entries()).toEqual([]);
      const tree = await spaces.loadTree(ctx, spaceId);
      expect(new Map(tree.folders.map((f) => [f.id, f.parentId]))).toEqual(
        new Map([
          [trips, null],
          [inner, trips],
          [folder.id, null],
        ]),
      );
      expect(tree.pages.find((p) => p.id === made.id)?.parentId).toBe(folder.id);
      const { heads } = await pages.loadPage(ctx, page.pageId);
      expect(heads.publishedHead).not.toBeNull();
      expect(heads.publishedCount).toBe(1);
    });

    it('send nothing asked for beside what failed, once the send has ended', async () => {
      const { person, store, spaceId, page, ctx: before } = await device();
      const to = await spaces.createFolder(before, { spaceId, parentId: null, name: 'Trips' });
      // Of two requests asked for at once, the second hears later that it may go.
      let asking = false;
      const slow: PromiseWithResolvers<void>[] = [];
      const ctx = await openSession(person.api, person.vault, {
        content: {
          ...store,
          sending: async (work) => {
            await work({
              still: async () => {
                if (asking) {
                  const later = Promise.withResolvers<void>();
                  slow.push(later);
                  await later.promise;
                  return true;
                }
                asking = true;
                await new Promise((resolve) => setImmediate(resolve));
                asking = false;
                return true;
              },
              online: () => true,
              queueExclusive: (turn) => store.queueExclusive(turn),
            });
            return true;
          },
        },
      });
      // A session that hasn't asked for the space's keys yet, so asks beside its tree.
      const queue = ctx.keptContent!.queue;
      await queue.move({ spaceId, id: page.pageId, node: 'page', name: 'Plan', parentId: to });
      const asked: string[] = [];
      const dropping: ClientContext = {
        ...ctx,
        api: createApiClient({
          fetch: async (url) => {
            asked.push(url);
            throw new TypeError('Dropped');
          },
        }),
      };
      expect(await queue.send(dropping)).toBe('offline');
      expect(slow.length).toBeGreaterThan(0);
      const then = [...asked];
      for (const later of slow) later.resolve();
      await new Promise((resolve) => setImmediate(resolve));
      expect(asked).toEqual(then);
    });

    it('ask nothing while the app is offline, rather than wait for the connection, and go on once it is back', async () => {
      const { person, store, spaceId, page } = await device();
      let online = true;
      const ctx = await openSession(person.api, person.vault, {
        content: {
          ...store,
          sending: async (work) => {
            await work({
              // Lost as the tab makes sure it is still the one sending.
              still: async () => {
                online = false;
                return true;
              },
              online: () => online,
              queueExclusive: (turn) => store.queueExclusive(turn),
            });
            return true;
          },
        },
      });
      const queue = ctx.keptContent!.queue;
      await queue.delete({ spaceId, id: page.pageId, node: 'page', name: 'Plan' });
      const asked: string[] = [];
      const watched: ClientContext = {
        ...ctx,
        api: createApiClient({
          fetch: async (url, init) => {
            asked.push(url);
            return person.browser.fetch(url, init);
          },
        }),
      };
      expect(await queue.send(watched)).toBe('offline');
      expect(asked).toEqual([]);
      expect(await queue.entries()).toMatchObject([{ kind: 'delete', failure: null }]);
      const other = await openSession(person.api, person.vault, { content: store });
      expect(await other.keptContent!.queue.send(other)).toBe('sent');
      expect(await queue.entries()).toEqual([]);
    });

    it('send nothing once the vault locked as they made sure they still send', async () => {
      const { person, store, spaceId, page } = await device();
      let lock = () => {};
      let turn = false;
      const ctx = await openSession(person.api, person.vault, {
        content: {
          ...store,
          sending: async (work) => {
            await work({
              still: async () => {
                if (!turn) lock();
                return true;
              },
              online: () => true,
              queueExclusive: (work) =>
                store.queueExclusive(async () => {
                  turn = true;
                  return work().finally(() => (turn = false));
                }),
            });
            return true;
          },
        },
      });
      const queue = ctx.keptContent!.queue;
      await queue.delete({ spaceId, id: page.pageId, node: 'page', name: 'Plan' });
      lock = () => queue.close();
      const asked: string[] = [];
      const watched: ClientContext = {
        ...ctx,
        api: createApiClient({
          fetch: async (url, init) => {
            asked.push(url);
            return person.browser.fetch(url, init);
          },
        }),
      };
      expect(await queue.send(watched)).toBe('offline');
      expect(asked).toEqual([]);
    });

    it('leave what the person does on the same load of a space’s keys as one with no answer, which is kept here', async () => {
      const { person, store, spaceId, page, ctx: before } = await device();
      const to = await spaces.createFolder(before, { spaceId, parentId: null, name: 'Trips' });
      let shared: Promise<unknown> | undefined;
      const ctx = await openSession(person.api, person.vault, {
        content: {
          ...store,
          sending: async (work) => {
            await work({
              still: async () => {
                // Once the load that asks has been noted as the space's.
                await new Promise((resolve) => setImmediate(resolve));
                if (!ctx.spaces.has(spaceId)) return true;
                // Taken over as the send loads the keys, which a save made here waits on too.
                shared ??= spaceKeys(ctx, spaceId).catch((error: unknown) => error);
                return false;
              },
              online: () => true,
              queueExclusive: (turn) => store.queueExclusive(turn),
            });
            return true;
          },
        },
      });
      // A session that hasn't asked for the space's keys yet.
      const queue = ctx.keptContent!.queue;
      await queue.move({ spaceId, id: page.pageId, node: 'page', name: 'Plan', parentId: to });
      expect(await queue.send(ctx)).toBe('offline');
      // As the page writer keeps a save on this device for.
      expect(noAnswer(await shared)).toBe(true);
      expect(await queue.entries()).toMatchObject([{ kind: 'move', failure: null }]);
    });

    it('keep what is typed meanwhile, and leave a save under way to the tab that took over', async () => {
      const { person, ctx, store, queue, page, based, payload, draft, late, take } =
        await takenOver();
      const seen = await queue.saveDraft({
        page,
        basedOn: based,
        region: null,
        payload: payload('typed first'),
        seen: null,
      });
      const savePath = pageRoutes.saveDraft.path
        .replace(':spaceId', page.spaceId)
        .replace(':pageId', page.pageId);
      let saved = false;
      const stalling: ClientContext = {
        ...ctx,
        api: createApiClient({
          fetch: async (url, init) => {
            const answer = await person.browser.fetch(url, init);
            if (init?.method === 'POST' && new URL(url, 'http://app').pathname === savePath) {
              // The tab stalls as its save lands, and another takes over; the
              // person types on in this one.
              await queue.saveDraft({
                page,
                basedOn: based,
                region: null,
                payload: payload('typed since'),
                seen,
              });
              saved = true;
              take();
            }
            return answer;
          },
        }),
      };
      expect(await queue.send(stalling)).toBe('offline');
      expect(saved).toBe(true);
      expect(late).toEqual([]);
      const [waiting] = (await queue.entries()) as QueuedPage[];
      expect(waiting).toMatchObject({
        payload: { markdown: 'typed since' },
        sending: { payload: { markdown: 'typed first' } },
        failure: null,
      });
      // The other tab finds it landed, under its ID, and sends the rest on top.
      const other = await openSession(person.api, person.vault, { content: store });
      expect(await other.keptContent!.queue.send(other)).toBe('sent');
      expect(await queue.entries()).toEqual([]);
      expect(await draft()).toMatchObject({
        markdown: 'typed since',
        basedOn: waiting!.sending!.revisionId,
      });
    });
  });

  it('take a send-later deadline set by a clock since set back for none (#1134)', async () => {
    const { ctx, person, queue, page, based, payload, attach } = await device();
    const files = [await attach('one.txt'), await attach('two.txt')];
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: { ...payload('with files'), attachments: files },
      seen: null,
    });
    await queue.publish({ page, title: 'Plan', draftHead: based });
    let uploads = 0;
    let limiting = true;
    const limited: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          const at = new URL(url, 'http://app');
          if (init?.method === 'PUT' && at.searchParams.get('audience') === 'published') {
            uploads += 1;
            if (limiting && uploads > 1) {
              return Response.json(
                { error: { code: 'rate-limited', message: 'Too many requests' } },
                { status: 429, headers: { 'retry-after': '42' } },
              );
            }
          }
          return person.browser.fetch(url, init);
        },
      }),
    };
    // Set while the clock was an hour ahead, then put right.
    const undo = clockAhead(60 * 60 * 1000);
    try {
      expect(await queue.send(limited)).toEqual({ later: 42_000 });
    } finally {
      undo();
    }
    limiting = false;
    expect(await queue.send(limited)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
  });

  it('stop waiting out the upload limit when the vault locks, sending nothing more', async () => {
    const { ctx, person, queue, page, based, payload, attach } = await device();
    const files = [await attach('one.txt'), await attach('two.txt')];
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: { ...payload('with files'), attachments: files },
      seen: null,
    });
    // Every upload is over the limit for a minute; the vault locks meanwhile.
    const asked: string[] = [];
    const busy: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          const at = new URL(url, 'http://app').pathname;
          asked.push(`${init?.method ?? 'GET'} ${at}`);
          if (init?.method === 'PUT' && at.endsWith('/blobs')) {
            setTimeout(() => queue.close(), 10);
            return Response.json(
              { error: { code: 'rate-limited', message: 'Too many requests' } },
              { status: 429, headers: { 'retry-after': '60' } },
            );
          }
          return person.browser.fetch(url, init);
        },
      }),
    };
    expect(await queue.send(busy)).toBe('offline');
    // One upload, then nothing: no other file, and no draft without them.
    expect(asked.filter((request) => !request.startsWith('GET'))).toHaveLength(1);
  });

  it('send a file uploaded online again with a draft queued after, once the server let go of it (#1048)', async () => {
    const { ctx, queue, page, based, draft, payload } = await device();
    let online = true;
    const writer = createPageWriter({ queue, server: serverWrites(ctx), isOnline: () => online });
    const ref = await writer.attach(page, {
      name: 'map.txt',
      mediaType: 'text/plain',
      bytes: utf8('north'),
    });
    // Offline before the draft naming it is saved: it waits in the queue.
    online = false;
    await writer
      .draft(page, { seen: null })
      .save({ basedOn: based, payload: { ...payload('with a map'), attachments: [ref] } });
    // A day on, the server lets go of the upload no version lists.
    await sweepBlobs(t.db, fileBlobStore(t.blobDir), { graceMs: 0 });
    const row = () => t.db.select().from(schema.blobs).where(eq(schema.blobs.hash, ref.blobHash));
    expect(await row()).toEqual([]);

    online = true;
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    const sent = await draft();
    expect(sent.markdown).toBe('with a map');
    expect(sent.attachments.map((a) => a.name)).toEqual(['map.txt']);
    // Let go of here once it landed: read from the server.
    expect(await queue.held([ref])).toEqual([]);
    const file = await pages.readAttachment(ctx, page, 'draft', sent.attachments[0]!);
    expect(new TextDecoder().decode(file)).toBe('north');
  });

  it('resend a version whose answer was lost under its recorded ID, and land it once', async () => {
    const { ctx, queue, page, based, head, draft, losing, payload } = await device();
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('offline words'),
      seen: null,
    });
    const path = pageRoutes.saveDraft.path.replace(':pageId', page.pageId);

    expect(await queue.send(losing(path))).toBe('offline');
    const [waiting] = await queue.entries();
    const recorded = waiting?.kind === 'page' ? waiting.sending?.revisionId : undefined;
    // It landed; only its answer was lost.
    expect(await head()).toBe(recorded);

    // Typed into since: the recorded version goes again, `duplicate` says it
    // landed, and what was typed since goes on top of it.
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('and more'),
      seen: waiting?.kind === 'page' ? waiting.version : null,
    });
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    const now = await draft();
    expect(now.markdown).toBe('and more');
    expect(now.basedOn).toBe(recorded);
  });

  it('ask whether a recorded try landed when its file is refused before its draft goes', async () => {
    const { queue, page, based, head, draft, losing, refusing, oldServer, payload, attach } =
      await device();
    // Recorded just now and refused at its file: it never went, so nothing stays recorded.
    const unsent = await attach('unsent.txt');
    const fresh = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: { ...payload('never sent'), attachments: [unsent] },
      seen: null,
    });
    expect(await queue.send(refusing)).toBe('sent');
    const [refused] = await queue.entries();
    expect(refused?.failure?.kind).toBe('refused');
    expect(refused?.kind === 'page' && refused.sending).toBeNull();
    await queue.discard(refused!, { version: fresh });
    const ref = await attach('map.txt');
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: { ...payload('with a map'), attachments: [ref] },
      seen: null,
    });
    const path = pageRoutes.saveDraft.path.replace(':pageId', page.pageId);
    expect(await queue.send(losing(path))).toBe('offline');
    const [waiting] = await queue.entries();
    const recorded = waiting?.kind === 'page' ? waiting.sending?.revisionId : undefined;
    expect(await head()).toBe(recorded);

    // Sent again, its file is refused before the draft goes, as by a server
    // that takes no hash with a full account: it landed, which the server
    // says, so it goes as landed.
    expect(await queue.send(oldServer())).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(await head()).toBe(recorded);
    expect((await draft()).attachments.map((a) => a.name)).toEqual(['map.txt']);

    // One recorded that never landed, refused so: it goes, and the change as
    // the person puts it right, without the file, is sent in its place.
    const big = await attach('big.txt');
    const kept = await queue.lost({
      page,
      basedOn: recorded!,
      region: null,
      payload: { ...payload('with a big file'), attachments: [big] },
      revisionId: newId(RevisionId),
    });
    expect(await queue.send(refusing)).toBe('sent');
    const [stopped] = await queue.entries();
    expect(stopped?.failure?.kind).toBe('refused');
    expect(stopped?.kind === 'page' && stopped.sending).toBeNull();
    await queue.saveDraft({
      page,
      basedOn: recorded!,
      region: null,
      payload: payload('without it'),
      seen: kept,
    });
    await queue.retry(stopped!);
    expect(await queue.send(refusing)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    const now = await draft();
    expect(now.markdown).toBe('without it');
    expect(now.attachments).toEqual([]);
  });

  it('meet a change saved elsewhere as one when a recorded try’s file is refused', async () => {
    const { ctx, queue, page, based, refusing, payload, attach } = await device();
    const big = await attach('big.txt');
    const revisionId = newId(RevisionId);
    await queue.lost({
      page,
      basedOn: based,
      region: null,
      payload: { ...payload('with a big file'), attachments: [big] },
      revisionId,
    });
    // Saved over elsewhere since: its own request, sent without the file,
    // is refused as a conflict, so the person sorts it out, the file left behind.
    await pages.saveDraft(ctx, { page, basedOn: based, payload: payload('elsewhere') });
    expect(await queue.send(refusing)).toBe('sent');
    const [stopped] = await queue.entries();
    expect(stopped?.failure).toEqual({ kind: 'conflict' });
    expect(stopped?.kind === 'page' && stopped.sending).toBeNull();
  });

  it('keep the files of a publish’s landed draft that what is typed after names, to save as a new page', async () => {
    const { ctx, person, queue, spaceId, page, based, draft, payload, attach } = await device();
    const ref = await attach('map.txt');
    const first = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: { ...payload('ready'), attachments: [ref] },
      seen: null,
    });
    await queue.publish({ page, title: 'Plan', draftHead: based });
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: { ...payload('typed after'), attachments: [ref] },
      seen: first,
    });
    // The publish's draft lands; the page is out of reach for what goes after.
    const savePath = pageRoutes.saveDraft.path.replace(':pageId', page.pageId);
    let saves = 0;
    const cut: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          const at = new URL(url, 'http://app');
          const sending = init?.method !== undefined && init.method !== 'GET';
          if (sending && at.pathname === savePath && ++saves > 1) {
            return Response.json({ error: { code: 'forbidden', message: 'No' } }, { status: 403 });
          }
          if (sending && at.pathname.endsWith('/publications')) {
            return Response.json({ error: { code: 'forbidden', message: 'No' } }, { status: 403 });
          }
          return person.browser.fetch(url, init);
        },
      }),
    };
    await queue.send(cut);
    expect((await draft()).markdown).toBe('ready');
    // The change typed after still names the file, so it stays here, and a
    // copy saved as a new page keeps it.
    expect(await queue.held([ref])).toEqual([ref]);
    const copy = await queue.saveAsNewPage(ctx, page.pageId, spaceId);
    expect(await queue.send(ctx)).toBe('sent');
    const saved = await draft({ spaceId, pageId: copy });
    expect(saved.markdown).toBe('typed after');
    expect(saved.attachments.map((a) => a.name)).toEqual(['map.txt']);
  });

  it('keep the files of a landed try that what is typed after names, while it can’t land', async () => {
    const { ctx, person, queue, page, based, head, losing, payload, attach } = await device();
    const ref = await attach('map.txt');
    const first = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: { ...payload('with a map'), attachments: [ref] },
      seen: null,
    });
    const savePath = pageRoutes.saveDraft.path.replace(':pageId', page.pageId);
    expect(await queue.send(losing(savePath))).toBe('offline');
    const landed = await head();
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: { ...payload('typed after'), attachments: [ref] },
      seen: first,
    });
    // The try is found landed; what goes on top of it is refused.
    let saves = 0;
    const cut: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          const sending = init?.method !== undefined && init.method !== 'GET';
          if (sending && new URL(url, 'http://app').pathname === savePath && ++saves > 1) {
            return Response.json({ error: { code: 'forbidden', message: 'No' } }, { status: 403 });
          }
          return person.browser.fetch(url, init);
        },
      }),
    };
    await queue.send(cut);
    const [stopped] = await queue.entries();
    expect(stopped?.kind === 'page' && stopped.basedOn).toBe(landed);
    expect(await queue.held([ref])).toEqual([ref]);
  });

  it('send what was typed after a landed try though its files fail to go from here', async () => {
    const { ctx, store, queue, page, based, draft, losing, payload, attach } = await device();
    const ref = await attach('map.txt');
    const first = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: { ...payload('with a map'), attachments: [ref] },
      seen: null,
    });
    const savePath = pageRoutes.saveDraft.path.replace(':pageId', page.pageId);
    expect(await queue.send(losing(savePath))).toBe('offline');
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('without it'),
      seen: first,
    });
    // The device fails to delete files for now.
    const remove = store.queue.remove.bind(store.queue);
    store.queue.remove = async (names) => {
      if (names.some((name) => name.startsWith('b'))) throw new Error('Busy for now');
      return remove(names);
    };

    expect(await queue.send(ctx)).toBe('sent');

    store.queue.remove = remove;
    expect(await queue.entries()).toEqual([]);
    expect((await draft()).markdown).toBe('without it');
  });

  it('send again the files of a landed draft that what is typed after names, and then let go of them', async () => {
    const { ctx, queue, page, based, draft, payload, attach } = await device();
    const ref = await attach('map.txt');
    const first = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: { ...payload('ready'), attachments: [ref] },
      seen: null,
    });
    await queue.publish({ page, title: 'Plan', draftHead: based });
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: { ...payload('typed after'), attachments: [ref] },
      seen: first,
    });
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    const now = await draft();
    expect(now.markdown).toBe('typed after');
    expect(now.attachments.map((a) => a.name)).toEqual(['map.txt']);
    expect(await queue.held([ref])).toEqual([]);
  });

  it('record afresh a change whose file got no answer, its draft never sent', async () => {
    const { ctx, person, queue, page, based, draft, payload, attach } = await device();
    const removed = await attach('removed.txt');
    const version = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: { ...payload('with a file'), attachments: [removed] },
      seen: null,
    });
    const unanswered: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          if (init?.method === 'PUT' && new URL(url, 'http://app').pathname.endsWith('/blobs')) {
            throw new TypeError('No answer');
          }
          return person.browser.fetch(url, init);
        },
      }),
    };
    expect(await queue.send(unanswered)).toBe('offline');
    expect((await queue.entryNow(page.pageId))?.sending).toBeNull();

    // The file taken out meanwhile goes with nothing.
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('without it'),
      seen: version,
    });
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    const now = await draft();
    expect(now.markdown).toBe('without it');
    expect(now.attachments).toEqual([]);
  });

  it('let go of a file only a landed version named once what came after lands', async () => {
    const { ctx, queue, page, based, losing, payload, attach } = await device();
    const ref = await attach('first.txt');
    const version = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: { ...payload('with it'), attachments: [ref] },
      seen: null,
    });
    const path = pageRoutes.saveDraft.path.replace(':pageId', page.pageId);
    expect(await queue.send(losing(path))).toBe('offline');
    const [waiting] = await queue.entries();
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('without it'),
      seen: waiting?.kind === 'page' ? waiting.version : version,
    });

    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(await queue.held([ref])).toEqual([]);
  });

  it('wait on its own base when a file gets no answer while another window’s change lands', async () => {
    const { ctx, queue, page, based, head, payload, attach } = await device();
    const ref = await attach('mine.txt');
    const server: ServerWrites = {
      ...serverWrites(ctx),
      // While the file goes up, another window's change on the same base
      // goes into the queue and lands; then the upload's answer is lost.
      uploadBlob: async () => {
        await queue.saveDraft({
          page,
          basedOn: based,
          region: null,
          payload: payload('theirs'),
          seen: null,
        });
        await queue.send(ctx);
        throw new ApiError(0, 'network', 'No answer');
      },
    };
    const writer = createPageWriter({ queue, server, isOnline: () => true });
    await writer
      .draft(page, { seen: null })
      .save({ basedOn: based, payload: { ...payload('mine'), attachments: [ref] } });
    const theirs = await head();

    // Mine waits on the base it was typed on, so it meets theirs as a conflict.
    expect((await queue.entryNow(page.pageId))?.basedOn).toBe(based);
    expect(await queue.send(ctx)).toBe('sent');
    expect((await queue.entryNow(page.pageId))?.failure).toEqual({ kind: 'conflict' });
    expect(await head()).toBe(theirs);
  });

  it('send a publish’s draft refused at its file under its ID, to learn it landed', async () => {
    const { ctx, queue, page, based, head, draft, losing, oldServer, payload, attach } =
      await device();
    const ref = await attach('map.txt');
    const first = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: { ...payload('ready'), attachments: [ref] },
      seen: null,
    });
    await queue.publish({ page, title: 'Plan', draftHead: based });
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: { ...payload('half typed'), attachments: [ref] },
      seen: first,
    });
    // The publish's draft lands, its answer lost.
    const path = pageRoutes.saveDraft.path.replace(':pageId', page.pageId);
    expect(await queue.send(losing(path))).toBe('offline');
    const publish = (await queue.entries()).find((entry) => entry.kind === 'publish');
    const recorded = publish?.kind === 'publish' ? publish.sending?.revisionId : undefined;
    expect(recorded).toBeDefined();
    expect(await head()).toBe(recorded);

    // Refused at its file once, as by a server that takes no hash, the
    // publish's draft goes all the same under its ID, and the server says it
    // landed: the publish goes, and what was typed after goes on top of it.
    expect(await queue.send(oldServer(1))).toBe('sent');
    expect(await queue.entryNow(page.pageId)).toBeNull();
    const now = await draft();
    expect(now.markdown).toBe('half typed');
    expect(now.basedOn).toBe(recorded);
    expect(now.attachments.map((a) => a.name)).toEqual(['map.txt']);
    expect(await queue.entries()).toEqual([]);
    expect((await pages.loadPage(ctx, page.pageId)).heads.publishedHead).not.toBeNull();
  });

  it('send a change whose file uploaded online a server that takes no hash refuses again', async () => {
    const { ctx, person, queue, page, based, draft, payload, attach } = await device();
    const writer = createPageWriter({ queue, server: serverWrites(ctx), isOnline: () => true });
    const ref = await writer.attach(page, {
      name: 'map.txt',
      mediaType: 'text/plain',
      bytes: utf8('north'),
    });
    // Saved offline with a file added offline too: the first is held, and
    // the server has it; the second only this device has.
    const added = await attach('added.txt');
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: { ...payload('with a map'), attachments: [ref, added] },
      seen: null,
    });
    // A server that takes no hash, with no room for the first again.
    const old: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          const at = new URL(url, 'http://app');
          if (init?.method === 'PUT' && at.searchParams.get('hash') === ref.blobHash) {
            return Response.json(
              { error: { code: 'storage-full', message: 'Full' } },
              { status: 413 },
            );
          }
          return person.browser.fetch(url, init);
        },
      }),
    };
    expect(await queue.send(old)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    const now = await draft();
    expect(now.markdown).toBe('with a map');
    expect(now.attachments.map((a) => a.name)).toEqual(['map.txt', 'added.txt']);
  });

  it('send a save sent before under its ID from the queue as landed, never as a conflict with itself (#1049)', async () => {
    const { ctx, queue, page, based, head, draft, payload } = await device();
    const revisionId = newId(RevisionId);
    // Sent online, it landed, and its answer couldn't be read.
    await pages.saveDraft(ctx, { page, basedOn: based, payload: payload('mine'), revisionId });
    // Sent again offline, as the editor does, under its ID.
    let online = false;
    const writer = createPageWriter({ queue, server: serverWrites(ctx), isOnline: () => online });
    await writer
      .draft(page, { seen: null })
      .save({ basedOn: based, payload: payload('mine'), revisionId, sent: true });

    online = true;
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(await head()).toBe(revisionId);
    expect((await draft()).markdown).toBe('mine');
  });

  it('keep a recorded try’s ID when it fails before its request goes, and land it as itself (#1061)', async () => {
    const { ctx, queue, page, based, head, draft, losing, busyReading, payload } = await device();
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('mine'),
      seen: null,
    });
    const path = pageRoutes.saveDraft.path.replace(':pageId', page.pageId);
    expect(await queue.send(losing(path))).toBe('offline');
    const [waiting] = await queue.entries();
    const recorded = waiting?.kind === 'page' ? waiting.sending?.revisionId : undefined;
    expect(await head()).toBe(recorded);

    // Sent again, opening its base is refused for now, before its request
    // goes: it stops, its ID still recorded.
    expect(await queue.send(busyReading)).toBe('sent');
    const [stopped] = await queue.entries();
    expect(stopped?.failure?.kind).toBe('refused');
    expect(stopped?.kind === 'page' && stopped.sending?.revisionId).toBe(recorded);

    // Tried again, it goes under that ID, and the server says it landed.
    await queue.retry(stopped!);
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(await head()).toBe(recorded);
    expect((await draft()).markdown).toBe('mine');
  });

  it('let go of a recorded try’s ID once the server said it didn’t land, whatever fails after', async () => {
    const { ctx, person, queue, page, based, head, draft, payload } = await device();
    // Recorded as sent before, it never landed.
    const kept = await queue.lost({
      page,
      basedOn: based,
      region: null,
      payload: payload('first words, wrong'),
      revisionId: newId(RevisionId),
    });
    const path = pageRoutes.saveDraft.path.replace(':pageId', page.pageId);
    // Its request is refused for a key version moved on, after the server
    // checked it hadn't landed; the keys read again are then refused for now.
    let refused = false;
    const keysMoved: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          const at = new URL(url, 'http://app').pathname;
          if (init?.method === 'POST' && at === path) {
            refused = true;
            return Response.json(
              { error: { code: 'key-version', message: 'Moved on' } },
              { status: 409 },
            );
          }
          if (refused && (init?.method ?? 'GET') === 'GET') {
            return Response.json(
              { error: { code: 'rate-limited', message: 'Too many requests' } },
              { status: 429 },
            );
          }
          return person.browser.fetch(url, init);
        },
      }),
    };
    expect(await queue.send(keysMoved)).toBe('sent');
    expect(refused).toBe(true);
    const [stopped] = await queue.entries();
    expect(stopped?.failure?.kind).toBe('refused');
    // So the person's fix goes on its own, never the text it replaced.
    expect(stopped?.kind === 'page' && stopped.sending).toBeNull();
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('first words, right'),
      seen: kept,
    });
    await queue.retry(stopped!);
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    const now = await draft();
    expect(now.markdown).toBe('first words, right');
    expect(now.basedOn).toBe(based);
    expect(await head()).not.toBeNull();
  });

  it('let go of a recorded try’s ID the server said didn’t land, though no answer came after', async () => {
    const { ctx, person, queue, page, based, draft, busyReading, payload } = await device();
    const kept = await queue.lost({
      page,
      basedOn: based,
      region: null,
      payload: payload('first words, wrong'),
      revisionId: newId(RevisionId),
    });
    const path = pageRoutes.saveDraft.path.replace(':pageId', page.pageId);
    // Refused for a key version moved on, after the server checked it
    // hadn't landed; reading the keys again then gets no answer.
    let refused = false;
    const keysMoved: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          const at = new URL(url, 'http://app').pathname;
          if (init?.method === 'POST' && at === path) {
            refused = true;
            return Response.json(
              { error: { code: 'key-version', message: 'Moved on' } },
              { status: 409 },
            );
          }
          if (refused && (init?.method ?? 'GET') === 'GET') throw new TypeError('Offline');
          return person.browser.fetch(url, init);
        },
      }),
    };
    expect(await queue.send(keysMoved)).toBe('offline');
    expect(refused).toBe(true);
    const [waiting] = await queue.entries();
    expect(waiting?.kind === 'page' && waiting.sending).toBeNull();

    // The next round, refused for now before its request goes, takes it for
    // no earlier try, and the person's fix goes on its own.
    expect(await queue.send(busyReading)).toBe('sent');
    const [stopped] = await queue.entries();
    expect(stopped?.kind === 'page' && stopped.sending).toBeNull();
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('first words, right'),
      seen: kept,
    });
    await queue.retry(stopped!);
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    const now = await draft();
    expect(now.markdown).toBe('first words, right');
    expect(now.basedOn).toBe(based);
  });

  it('keep the ID of a try another window recorded as it was picked to send', async () => {
    const { ctx, queue, page, based, head, draft, busyReading, payload } = await device();
    const first = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('mine'),
      seen: null,
    });
    // As it is picked, another window saves into it under its own ID, as
    // one whose save online got no answer does.
    const theirs = newId(RevisionId);
    let saved = false;
    const held = async () => {
      if (!saved) {
        saved = true;
        await queue.saveDraft({
          page,
          basedOn: based,
          region: null,
          payload: payload('mine, sent'),
          seen: first,
          revisionId: theirs,
        });
      }
      return false;
    };
    // Opening its base is refused for now: that window's try may have
    // landed, so its ID stays.
    expect(await queue.send(busyReading, { held })).toBe('sent');
    const [stopped] = await queue.entries();
    expect(stopped?.failure?.kind).toBe('refused');
    expect(stopped?.kind === 'page' && stopped.sending?.revisionId).toBe(theirs);
    await queue.retry(stopped!);
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(await head()).toBe(theirs);
    expect((await draft()).markdown).toBe('mine, sent');
  });

  it('keep a recorded try’s ID when the page was out of reach for a while, and land it as itself', async () => {
    const { ctx, queue, page, based, head, losing, failing, payload } = await device();
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('mine'),
      seen: null,
    });
    const path = pageRoutes.saveDraft.path.replace(':pageId', page.pageId);
    expect(await queue.send(losing(path))).toBe('offline');
    const [waiting] = await queue.entries();
    const recorded = waiting?.kind === 'page' ? waiting.sending?.revisionId : undefined;

    // Refused as out of reach, which the server checks before whether it
    // landed: it stops as gone, its ID kept for when the page is back.
    expect(await queue.send(failing(path, 'not-found', 404))).toBe('sent');
    const [stopped] = await queue.entries();
    expect(stopped?.failure).toEqual({ kind: 'gone' });
    expect(stopped?.kind === 'page' && stopped.sending?.revisionId).toBe(recorded);
    await queue.retry(stopped!);
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(await head()).toBe(recorded);
  });

  it('leave a change recorded meanwhile alone when a send of one discarded fails after (#1091)', async () => {
    const { ctx, person, queue, page, based, head, draft, payload } = await device();
    const mine = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('mine'),
      seen: null,
    });
    const path = pageRoutes.saveDraft.path.replace(':pageId', page.pageId);
    // As its request is under way, the person discards it, and another
    // window keeps its own save, whose answer was lost, on the same base.
    // Then the server refuses the first, for now.
    const theirs = newId(RevisionId);
    let once = false;
    const discarding: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          if (!once && init?.method === 'POST' && new URL(url, 'http://app').pathname === path) {
            once = true;
            await queue.discard({ kind: 'page', id: page.pageId }, { version: mine });
            await queue.lost({
              page,
              basedOn: based,
              region: null,
              payload: payload('theirs'),
              revisionId: theirs,
            });
            return Response.json(
              { error: { code: 'rate-limited', message: 'Too many requests' } },
              { status: 429 },
            );
          }
          return person.browser.fetch(url, init);
        },
      }),
    };
    // Theirs goes next, untouched by that refusal, under its own ID.
    expect(await queue.send(discarding)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(await head()).toBe(theirs);
    expect((await draft()).markdown).toBe('theirs');
  });

  it('send a change recorded as the one picked was discarded under its own ID, once (#1091)', async () => {
    const { ctx, person, queue, page, based, head, draft, payload } = await device();
    const mine = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('mine'),
      seen: null,
    });
    // As it is picked, the person discards it, and another window keeps
    // its own save, whose answer was lost, on the same base.
    const theirs = newId(RevisionId);
    let discarded = false;
    const held = async () => {
      if (!discarded) {
        discarded = true;
        await queue.discard({ kind: 'page', id: page.pageId }, { version: mine });
        await queue.lost({
          page,
          basedOn: based,
          region: null,
          payload: payload('theirs'),
          revisionId: theirs,
        });
      }
      return false;
    };
    const path = pageRoutes.saveDraft.path.replace(':pageId', page.pageId);
    let saves = 0;
    const counting: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          if (init?.method === 'POST' && new URL(url, 'http://app').pathname === path) saves += 1;
          return person.browser.fetch(url, init);
        },
      }),
    };
    expect(await queue.send(counting, { held })).toBe('sent');
    expect(discarded).toBe(true);
    // Theirs goes as itself, and lands once: never sent again as one that
    // didn't land.
    expect(await queue.entries()).toEqual([]);
    expect(saves).toBe(1);
    expect(await head()).toBe(theirs);
    expect((await draft()).markdown).toBe('theirs');
  });

  it('leave a change recorded meanwhile alone when one discarded lands after (#1091)', async () => {
    const { ctx, person, queue, page, based, head, payload } = await device();
    const mine = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('mine'),
      seen: null,
    });
    const path = pageRoutes.saveDraft.path.replace(':pageId', page.pageId);
    // Discarded as its request is under way, which lands all the same, while
    // another window keeps its own save, never sent, on the same base.
    const theirs = newId(RevisionId);
    let once = false;
    const discarding: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          if (!once && init?.method === 'POST' && new URL(url, 'http://app').pathname === path) {
            once = true;
            await queue.discard({ kind: 'page', id: page.pageId }, { version: mine });
            await queue.lost({
              page,
              basedOn: based,
              region: null,
              payload: payload('theirs'),
              revisionId: theirs,
            });
          }
          return person.browser.fetch(url, init);
        },
      }),
    };
    // What the draft sessions open on the page hear.
    const heard: string[] = [];
    queue.subscribe((event) => {
      if (event.kind === 'landed') heard.push(event.revisionId);
    });
    expect(await queue.send(discarding)).toBe('sent');
    const landed = await head();
    expect(landed).not.toBe(based);
    // Theirs still goes under its own ID, on its own base, so it meets
    // what landed as the conflict it is, never on top of it unseen.
    const [stopped] = await queue.entries();
    expect(stopped?.failure).toEqual({ kind: 'conflict' });
    expect(stopped?.kind === 'page' && stopped.basedOn).toBe(based);
    expect(await head()).toBe(landed);
    // Nor does a session open on theirs take what landed as its base (#1125).
    expect(heard).toEqual([]);
  });

  it('hold a recorded try as the page’s own no more once it was discarded and another waits in its place (#1155)', async () => {
    const { ctx, person, store, queue, page, based, head, payload } = await device();
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('A'),
      seen: null,
    });
    const path = pageRoutes.saveDraft.path.replace(':pageId', page.pageId);
    // Its request goes, but the server is still saving it as the answer is lost.
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let late: Promise<Response> | undefined;
    const slow: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          if (init?.method === 'POST' && new URL(url, 'http://app').pathname === path && !late) {
            late = gate.then(() => person.browser.fetch(url, init));
            throw new TypeError('Lost');
          }
          return person.browser.fetch(url, init);
        },
      }),
    };
    expect(await queue.send(slow)).toBe('offline');
    const [waiting] = await queue.entries();
    const recorded = waiting?.kind === 'page' ? waiting.sending?.revisionId : undefined;
    if (!recorded) throw new Error('Not recorded');
    const holds = () => queue.holdsTry(page.pageId, recorded);
    expect(await holds()).toBe(true);
    // A read that fails throws, never counting what it couldn't read as none.
    const read = store.queue.read.bind(store.queue);
    store.queue.read = async () => {
      throw new Error('Not now');
    };
    await expect(holds()).rejects.toThrow();
    store.queue.read = read;
    // Discarded, then another window's change waits on the old base in its place.
    await queue.discard({ kind: 'page', id: page.pageId });
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('B'),
      seen: null,
    });
    release();
    expect((await late)?.ok).toBe(true);
    expect(await head()).toBe(recorded);
    // It landed, but is the page's own no more: a session meets it as a conflict.
    expect(await holds()).toBe(false);
    // Once nothing waits, as once a try landed and went, it counts as held.
    await queue.discard({ kind: 'page', id: page.pageId });
    expect(await holds()).toBe(true);
  });

  it('leave a change made anew alone when a publish’s draft sent before the one discarded lands (#1131)', async () => {
    const { ctx, person, queue, page, based, draft, payload } = await device();
    const ready = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('ready'),
      seen: null,
    });
    await queue.publish({ page, title: 'Plan', draftHead: based });
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('more'),
      seen: ready,
    });
    // As the publish's draft goes, the person discards what was typed after
    // and writes anew on the same base. The draft lands all the same.
    const path = pageRoutes.saveDraft.path.replace(':pageId', page.pageId);
    let once = false;
    const discarding: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          if (!once && init?.method === 'POST' && new URL(url, 'http://app').pathname === path) {
            once = true;
            await queue.discard({ kind: 'page', id: page.pageId });
            await queue.saveDraft({
              page,
              basedOn: based,
              region: null,
              payload: payload('anew'),
              seen: null,
            });
          }
          return person.browser.fetch(url, init);
        },
      }),
    };
    expect(await queue.send(discarding)).toBe('sent');
    expect(once).toBe(true);
    expect((await draft()).markdown).toBe('ready');
    // What was written anew stays on its own base, and meets the draft that
    // landed as the conflict it is, never sent on top of it unseen.
    const change = (await queue.entries()).find((entry) => entry.kind === 'page');
    expect(change).toMatchObject({ basedOn: based, failure: { kind: 'conflict' } });
    expect(change?.kind === 'page' && change.payload.markdown).toBe('anew');
  });

  it('send a change put on another base after it was listed on that base, once (#1141)', async () => {
    const { ctx, person, queue, page, based, head, draft, payload } = await device();
    const mine = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('mine'),
      seen: null,
    });
    // As the sender picks it, someone saves over the base, and the person
    // puts theirs on top of that (Save mine on top).
    let theirs: RevisionId | null = null;
    const held = async () => {
      if (!theirs) {
        await pages.saveDraft(ctx, { page, basedOn: based, payload: payload('theirs') });
        theirs = await head();
        await queue.saveDraft({
          page,
          basedOn: theirs!,
          region: null,
          payload: payload('mine on top'),
          seen: mine,
          onTop: true,
        });
      }
      return false;
    };
    const path = pageRoutes.saveDraft.path.replace(':pageId', page.pageId);
    let saves = 0;
    const counting: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          if (init?.method === 'POST' && new URL(url, 'http://app').pathname === path) saves += 1;
          return person.browser.fetch(url, init);
        },
      }),
    };
    expect(await queue.send(counting, { held })).toBe('sent');
    expect(theirs).not.toBeNull();
    // It goes once, on the base it was put on, never first on the old one.
    expect(saves).toBe(1);
    expect(await queue.entries()).toEqual([]);
    const now = await draft();
    expect(now.markdown).toBe('mine on top');
    expect(now.basedOn).toBe(theirs);
  });

  it('send a change with the link choices of the payload it records (#1130)', async () => {
    const { ctx, queue, page, spaceId, based, draft, payload } = await device();
    const notes = () => pages.createPage(ctx, { spaceId, parentId: null, title: 'Notes' });
    const first = await notes();
    const second = await notes();
    const key = linkKey({ target: 'Notes' });
    const linking = payload('See [[Notes]].\n');
    const mine = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: linking,
      seen: null,
      linkChoices: new Map([[key, first]]),
    });
    // As the sender picks it, another window saves into it, pointing the
    // link at the other page.
    let chose = false;
    const held = async () => {
      if (!chose) {
        chose = true;
        await queue.saveDraft({
          page,
          basedOn: based,
          region: null,
          payload: linking,
          seen: mine,
          linkChoices: new Map([[key, second]]),
        });
      }
      return false;
    };
    expect(await queue.send(ctx, { held })).toBe('sent');
    expect(chose).toBe(true);
    expect(await queue.entries()).toEqual([]);
    // What landed links where the payload it recorded chose.
    expect(linkTableOf(await draft()).get(key)).toBe(second);
  });

  it('send a try recorded before with the link choices it was listed with, though typed into after (#1130)', async () => {
    const { ctx, person, store, queue, page, spaceId, based, payload } = await device();
    const notes = () => pages.createPage(ctx, { spaceId, parentId: null, title: 'Notes' });
    const first = await notes();
    const second = await notes();
    const key = linkKey({ target: 'Notes' });
    const before = new Set((await store.queue.list()).map((item) => item.name));
    const mine = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('See [[Notes]].\n'),
      seen: null,
      linkChoices: new Map([[key, first]]),
    });
    const [name] = (await store.queue.list())
      .map((item) => item.name)
      .filter((listed) => !before.has(listed));
    // Its request is lost before it reaches the server: recorded, it may have landed.
    const path = pageRoutes.saveDraft.path.replace(':pageId', page.pageId);
    const lostOnTheWay: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          if (init?.method === 'POST' && new URL(url, 'http://app').pathname === path) {
            throw new TypeError('Lost');
          }
          return person.browser.fetch(url, init);
        },
      }),
    };
    expect(await queue.send(lostOnTheWay)).toBe('offline');
    const [waiting] = await queue.entries();
    const tried = waiting?.kind === 'page' ? waiting.sending?.revisionId : undefined;
    expect(tried).toBeDefined();
    // Typed into, keeping the link's choice.
    const typedOnce = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('See [[Notes]].\nMore.\n'),
      seen: mine,
      linkChoices: new Map([[key, first]]),
    });
    // As the sender lists it, another window types into it again and points
    // the link at the other page.
    const read = store.queue.read.bind(store.queue);
    let typed = false;
    store.queue.read = async (at) => {
      const sealed = await read(at);
      if (at === name && !typed) {
        typed = true;
        await queue.saveDraft({
          page,
          basedOn: based,
          region: null,
          payload: payload('See [[Notes]].\nMore, and more.\n'),
          seen: typedOnce,
          linkChoices: new Map([[key, second]]),
        });
      }
      return sealed;
    };
    expect(await queue.send(ctx)).toBe('sent');
    store.queue.read = read;
    expect(typed).toBe(true);
    expect(await queue.entries()).toEqual([]);
    // The try went as the change chose when listed; what was typed after, on top, as it chose.
    const opened = await pages.openRevisionOf(ctx, page, 'draft', tried!, { fresh: true });
    if (opened.opened.kind !== 'current') throw new Error('Not readable');
    expect(opened.opened.payload.markdown).toBe('See [[Notes]].\n');
    expect(linkTableOf(opened.opened.payload).get(key)).toBe(first);
  });

  it('land a recorded try whose base draft retention removed as itself, never as a conflict (#1060)', async () => {
    const { ctx, queue, page, based, head, draft, losing, payload } = await device();
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('mine'),
      seen: null,
    });
    const path = pageRoutes.saveDraft.path.replace(':pageId', page.pageId);
    expect(await queue.send(losing(path))).toBe('offline');
    const [waiting] = await queue.entries();
    const recorded = waiting?.kind === 'page' ? waiting.sending?.revisionId : undefined;
    expect(await head()).toBe(recorded);

    // Retention removes its base, saved over by it.
    await sweepDrafts(t.db, { retentionMs: 0 });
    const kept = await t.db.select().from(schema.revisions).where(eq(schema.revisions.id, based));
    expect(kept).toEqual([]);

    // Sent again, it meets a conflict opening its base, before its request
    // goes: the page's draft head is its own save, so it landed.
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(await head()).toBe(recorded);
    expect((await draft()).markdown).toBe('mine');
  });

  it('land a recorded try whose base is gone though saved over since, then meet that save', async () => {
    const { ctx, queue, page, based, head, losing, payload } = await device();
    const first = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('mine'),
      seen: null,
    });
    const path = pageRoutes.saveDraft.path.replace(':pageId', page.pageId);
    expect(await queue.send(losing(path))).toBe('offline');
    const [waiting] = await queue.entries();
    const recorded = waiting?.kind === 'page' ? waiting.sending?.revisionId : undefined;
    // Typed on here, while retention removes its base and someone saves on top of it.
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('and more'),
      seen: first,
    });
    await sweepDrafts(t.db, { retentionMs: 0 });
    const kept = await t.db.select().from(schema.revisions).where(eq(schema.revisions.id, based));
    expect(kept).toEqual([]);
    await pages.saveDraft(ctx, { page, basedOn: recorded!, payload: payload('theirs') });
    const theirs = await head();

    // Its own save is on the server, so it landed; what was typed after
    // goes on top of it, and meets theirs as the conflict it is.
    expect(await queue.send(ctx)).toBe('sent');
    const [stopped] = await queue.entries();
    expect(stopped?.failure).toEqual({ kind: 'conflict' });
    expect(stopped?.kind === 'page' && stopped.basedOn).toBe(recorded);
    expect(stopped?.kind === 'page' && stopped.sending).toBeNull();
    expect(await head()).toBe(theirs);
  });

  it('stop a recorded try whose base is gone as a conflict when the server has no such version', async () => {
    const { ctx, queue, page, spaceId, based, payload } = await device();
    // Recorded as sent before, it never landed, under an ID another page's
    // draft has; someone saved over its base, which retention then removed.
    const other = await pages.createPage(ctx, { spaceId, parentId: null, title: 'Other' });
    const revisionId = (await pages.loadPage(ctx, other)).heads.draftHead!;
    await queue.lost({ page, basedOn: based, region: null, payload: payload('mine'), revisionId });
    await pages.saveDraft(ctx, { page, basedOn: based, payload: payload('theirs') });
    await sweepDrafts(t.db, { retentionMs: 0 });
    const kept = await t.db.select().from(schema.revisions).where(eq(schema.revisions.id, based));
    expect(kept).toEqual([]);

    // Its version is nowhere: a conflict, kept for the person, its ID too.
    expect(await queue.send(ctx)).toBe('sent');
    const [stopped] = await queue.entries();
    expect(stopped?.failure).toEqual({ kind: 'conflict' });
    expect(stopped?.kind === 'page' && stopped.sending?.revisionId).toBe(revisionId);
  });

  it('keep the ID of a try whose answer couldn’t be read, and land it as itself (#1075)', async () => {
    const { ctx, queue, page, based, head, draft, losing, unreadable, payload } = await device();
    const path = pageRoutes.saveDraft.path.replace(':pageId', page.pageId);
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('mine'),
      seen: null,
    });
    expect(await queue.send(losing(path))).toBe('offline');
    const [waiting] = await queue.entries();
    const recorded = waiting?.kind === 'page' ? waiting.sending?.revisionId : undefined;

    // Sent again, it lands, and its answer can't be read: it stops as
    // refused, its ID kept, as it may have landed.
    expect(await queue.send(unreadable(path))).toBe('sent');
    const [stopped] = await queue.entries();
    expect(stopped?.failure?.kind).toBe('refused');
    expect(stopped?.kind === 'page' && stopped.sending?.revisionId).toBe(recorded);
    await queue.retry(stopped!);
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(await head()).toBe(recorded);

    // A first try whose answer can't be read is kept the same way.
    await queue.saveDraft({
      page,
      basedOn: recorded!,
      region: null,
      payload: payload('more'),
      seen: null,
    });
    expect(await queue.send(unreadable(path))).toBe('sent');
    const [again] = await queue.entries();
    const tried = again?.kind === 'page' ? again.sending?.revisionId : undefined;
    expect(tried).toBeDefined();
    expect(await head()).toBe(tried);
    await queue.retry(again!);
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(await head()).toBe(tried);
    expect((await draft()).markdown).toBe('more');
  });

  it('make a page whose answer was lost only once', async () => {
    const { ctx, queue, spaceId, losing, draft } = await device();
    const made = await queue.newPage({
      spaceId,
      parentId: null,
      payload: newPayload({ title: 'Once', markdown: 'only once' }),
    });
    const path = pageRoutes.createPage.path.replace(':spaceId', spaceId);
    expect(await queue.send(losing(path))).toBe('offline');
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    const at = { spaceId, pageId: made.id };
    expect((await draft(at)).markdown).toBe('only once');
    const tree = await ctx.api.call(structureRoutes.tree, { params: { spaceId } });
    expect(tree.pages.filter((p) => p.id === made.id)).toHaveLength(1);

    // The app's own create got no answer (`PageWriter.newPage`): the page is queued
    // under the IDs it sent, and what is typed into it later goes on top.
    const pageId = newId(PageId);
    const revisionId = newId(RevisionId);
    await pages.createPage(ctx, { spaceId, parentId: null, title: 'Typed', pageId, revisionId });
    const lost = await queue.newPage({
      spaceId,
      parentId: null,
      payload: newPayload({ title: 'Typed', markdown: '' }),
      pageId,
      revisionId,
    });
    const typed = { spaceId, pageId };
    await queue.saveDraft({
      page: typed,
      basedOn: revisionId,
      region: null,
      payload: { ...lost.payload, markdown: 'typed offline' },
      seen: lost.version,
    });
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    const sent = await draft(typed);
    expect(sent.markdown).toBe('typed offline');
    expect(sent.basedOn).toBe(revisionId);
  });

  it('make a page whose answer was lost, typed into, as made though access moved before its replay (#1084)', async () => {
    const { ctx, person, queue, spaceId, head, draft, losing } = await device();
    const made = await queue.newPage({
      spaceId,
      parentId: null,
      payload: newPayload({ title: 'Moved', markdown: 'first' }),
    });
    const at = { spaceId, pageId: made.id };
    const path = pageRoutes.createPage.path.replace(':spaceId', spaceId);
    expect(await queue.send(losing(path))).toBe('offline');
    const [waiting] = await queue.entries();
    expect(waiting?.kind === 'page' && waiting.sending?.revisionId).toBe(made.newPage?.revisionId);
    await queue.saveDraft({
      page: at,
      basedOn: made.newPage!.revisionId,
      region: null,
      payload: newPayload({ title: 'Moved', markdown: 'first, and typed after' }),
      seen: waiting?.kind === 'page' ? waiting.version : null,
    });

    // Its replay goes as the space's permission version moves on, after
    // the app read it: the server answers the replay all the same.
    let moved = false;
    const moving: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          if (!moved && init?.method === 'POST' && new URL(url, 'http://app').pathname === path) {
            moved = true;
            await t.db
              .update(schema.spaces)
              .set({ permissionVersion: sql`${schema.spaces.permissionVersion} + 1` })
              .where(eq(schema.spaces.id, spaceId));
          }
          return person.browser.fetch(url, init);
        },
      }),
    };
    expect(await queue.send(moving)).toBe('sent');
    expect(moved).toBe(true);
    expect(await queue.entries()).toEqual([]);
    const now = await draft(at);
    expect(now.markdown).toBe('first, and typed after');
    expect(now.basedOn).toBe(made.newPage!.revisionId);
    expect(await head(at)).not.toBe(made.newPage!.revisionId);
  });

  it('keep a page’s creation recorded when its replay is refused before the server checks it, and land it as made (#1084)', async () => {
    const { ctx, queue, spaceId, losing, failing, draft } = await device();
    const made = await queue.newPage({
      spaceId,
      parentId: null,
      payload: newPayload({ title: 'Kept', markdown: 'first' }),
    });
    const at = { spaceId, pageId: made.id };
    const path = pageRoutes.createPage.path.replace(':spaceId', spaceId);
    expect(await queue.send(losing(path))).toBe('offline');
    const [waiting] = await queue.entries();
    await queue.saveDraft({
      page: at,
      basedOn: made.newPage!.revisionId,
      region: null,
      payload: newPayload({ title: 'Kept', markdown: 'first, and typed after' }),
      seen: waiting?.kind === 'page' ? waiting.version : null,
    });

    // Refused as out of reach, which the server checks before whether it
    // landed, as is the space's tree, which would say it is there (#1961): it
    // stops as gone, still recorded as that first draft.
    const { api, ...refusing } = failing(path, 'not-found', 404);
    const call = ((route, input) =>
      (route as unknown) === structureRoutes.tree
        ? Promise.reject(new ApiError(404, 'not-found', 'Refused'))
        : api.call(route, input as never)) as typeof api.call;
    expect(await queue.send({ ...refusing, api: { ...api, call } })).toBe('sent');
    const [stopped] = await queue.entries();
    expect(stopped?.failure).toEqual({ kind: 'gone' });
    expect(stopped?.kind === 'page' && stopped.sending?.payload.markdown).toBe('first');
    await queue.retry(stopped!);
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    const now = await draft(at);
    expect(now.markdown).toBe('first, and typed after');
    expect(now.basedOn).toBe(made.newPage!.revisionId);
  });

  it('keep the creation recorded of a page whose folder stops as gone, and land it as made once tried again (#1129)', async () => {
    const { ctx, queue, spaceId, losing, draft } = await device();
    const folder = await queue.newFolder({
      spaceId,
      parentId: null,
      metadata: newFolderMetadata('Trips'),
    });
    const folders = structureRoutes.createFolder.path.replace(':spaceId', spaceId);
    // The folder lands, its answer lost: it waits, tried.
    expect(await queue.send(losing(folders))).toBe('offline');
    // So does a page made in it, kept as sent under the IDs it went with.
    const pageId = newId(PageId);
    const revisionId = newId(RevisionId);
    await pages.createPage(ctx, {
      spaceId,
      parentId: folder.id,
      title: 'Lisbon',
      markdown: 'first',
      pageId,
      revisionId,
    });
    const made = await queue.newPage({
      spaceId,
      parentId: folder.id,
      payload: newPayload({ title: 'Lisbon', markdown: 'first' }),
      pageId,
      revisionId,
      sent: true,
    });
    const at = { spaceId, pageId };
    await queue.saveDraft({
      page: at,
      basedOn: revisionId,
      region: null,
      payload: newPayload({ title: 'Lisbon', markdown: 'first, and typed after' }),
      seen: made.version,
    });

    // The folder's replay is refused as out of reach, as is the space's
    // tree, which would say it is there (#1759): the page stops with it, its
    // creation still recorded.
    const refused: unknown[] = [structureRoutes.createFolder, structureRoutes.tree];
    const call = ((route, input) =>
      refused.includes(route)
        ? Promise.reject(new ApiError(404, 'not-found', 'Refused'))
        : ctx.api.call(route, input as never)) as typeof ctx.api.call;
    expect(await queue.send({ ...ctx, api: { ...ctx.api, call } })).toBe('sent');
    const stopped = await queue.entry(pageId);
    expect(stopped?.failure).toEqual({ kind: 'gone' });
    expect(stopped?.kind === 'page' && stopped.sending?.revisionId).toBe(revisionId);

    // Tried again once access is back, it lands as made, the typing on top.
    for (const entry of await queue.entries()) await queue.retry(entry);
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    const now = await draft(at);
    expect(now.markdown).toBe('first, and typed after');
    expect(now.basedOn).toBe(revisionId);
  });

  it('keep what was typed into a page made offline whose first draft retention removed before its replay (#1120)', async () => {
    const { ctx, person, queue, spaceId, losing, draft } = await device();
    const made = await queue.newPage({
      spaceId,
      parentId: null,
      payload: newPayload({ title: 'Swept', markdown: 'first' }),
    });
    const at = { spaceId, pageId: made.id };
    const first = made.newPage!.revisionId;
    const path = pageRoutes.createPage.path.replace(':spaceId', spaceId);
    expect(await queue.send(losing(path))).toBe('offline');
    const [waiting] = await queue.entries();
    await queue.saveDraft({
      page: at,
      basedOn: first,
      region: null,
      payload: newPayload({ title: 'Swept', markdown: 'first, and typed after' }),
      seen: waiting?.kind === 'page' ? waiting.version : null,
    });
    // Someone saves over its first draft, which retention then removes.
    await pages.saveDraft(ctx, {
      page: at,
      basedOn: first,
      payload: newPayload({ title: 'Swept', markdown: 'theirs' }),
    });
    await sweepDrafts(t.db, { retentionMs: 0 });
    const kept = await t.db.select().from(schema.revisions).where(eq(schema.revisions.id, first));
    expect(kept).toEqual([]);

    // Its replay goes as the space's permission version moves on: the server
    // answers that the page is there, before refusing it for that.
    let moved = false;
    const moving: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          if (!moved && init?.method === 'POST' && new URL(url, 'http://app').pathname === path) {
            moved = true;
            await t.db
              .update(schema.spaces)
              .set({ permissionVersion: sql`${schema.spaces.permissionVersion} + 1` })
              .where(eq(schema.spaces.id, spaceId));
          }
          return person.browser.fetch(url, init);
        },
      }),
    };
    expect(await queue.send(moving)).toBe('sent');
    expect(moved).toBe(true);
    // Made, what was typed after waits on it, meeting the other save as the
    // conflict it is.
    const [stopped] = await queue.entries();
    expect(stopped).toMatchObject({
      kind: 'page',
      newPage: null,
      basedOn: first,
      failure: { kind: 'conflict' },
      payload: { markdown: 'first, and typed after' },
    });
    expect((await draft(at)).markdown).toBe('theirs');
  });

  it('make a page made offline where it was moved as the sender listed it (#1126)', async () => {
    const { ctx, store, queue, spaceId } = await device();
    const from = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'From' });
    const to = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'To' });
    const before = new Set((await store.queue.list()).map((item) => item.name));
    const made = await queue.newPage({
      spaceId,
      parentId: from,
      payload: newPayload({ title: 'Moved', markdown: 'first' }),
    });
    const [name] = (await store.queue.list())
      .map((item) => item.name)
      .filter((listed) => !before.has(listed));
    // As the sender lists it, another tab moves it, which folds into it.
    const read = store.queue.read.bind(store.queue);
    let moved = false;
    store.queue.read = async (at) => {
      const sealed = await read(at);
      if (at === name && !moved) {
        moved = true;
        await queue.move({ spaceId, id: made.id, node: 'page', name: 'Moved', parentId: to });
      }
      return sealed;
    };
    expect(await queue.send(ctx)).toBe('sent');
    store.queue.read = read;
    expect(moved).toBe(true);
    expect(await queue.entries()).toEqual([]);
    const [node] = await t.db
      .select({ parentId: schema.nodes.parentId })
      .from(schema.nodes)
      .where(eq(schema.nodes.id, made.id));
    expect(node?.parentId).toBe(to);
  });

  it('make a page moved out of a folder made offline as that folder stopped as gone (#1129)', async () => {
    const { ctx, store, queue, spaceId, failing } = await device();
    const to = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'To' });
    const folder = await queue.newFolder({
      spaceId,
      parentId: null,
      metadata: newFolderMetadata('Gone'),
    });
    const before = new Set((await store.queue.list()).map((item) => item.name));
    const made = await queue.newPage({
      spaceId,
      parentId: folder.id,
      payload: newPayload({ title: 'Moved', markdown: 'first' }),
    });
    const [name] = (await store.queue.list())
      .map((item) => item.name)
      .filter((listed) => !before.has(listed));
    // The folder is refused as out of reach. As the round after lists the
    // page in it, to stop it with the folder, another tab moves it out.
    const read = store.queue.read.bind(store.queue);
    let reads = 0;
    store.queue.read = async (at) => {
      const sealed = await read(at);
      if (at === name && ++reads === 2) {
        await queue.move({ spaceId, id: made.id, node: 'page', name: 'Moved', parentId: to });
      }
      return sealed;
    };
    const folders = structureRoutes.createFolder.path.replace(':spaceId', spaceId);
    expect(await queue.send(failing(folders, 'not-found', 404))).toBe('sent');
    store.queue.read = read;
    expect(reads).toBeGreaterThanOrEqual(2);
    // Moved out, it never takes the folder's failure: it is made where it
    // went, by the send its move asks for.
    const moved = (await queue.entries()).find((entry) => entry.id === made.id);
    expect(moved?.failure).toBeNull();
    expect(await queue.send(ctx)).toBe('sent');
    expect((await queue.entries()).map((entry) => entry.id)).toEqual([folder.id]);
    const [node] = await t.db
      .select({ parentId: schema.nodes.parentId })
      .from(schema.nodes)
      .where(eq(schema.nodes.id, made.id));
    expect(node?.parentId).toBe(to);
  });

  // A folder made offline, `Gone`, which the server refuses as out of
  // reach, and `what` waiting on it: as the round after lists `what` there,
  // to stop it with that folder, another tab moves it out, to `to`. Unless
  // it `holds` a page made offline too, the folder, empty, just goes, and a
  // move into it is sent there, and refused.
  async function movedOutOfGone(what: 'folder' | 'move', holds = true) {
    const d = await device();
    const { ctx, person, store, queue, spaceId, page } = d;
    const to = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'To' });
    const gone = await queue.newFolder({
      spaceId,
      parentId: null,
      metadata: newFolderMetadata('Gone'),
    });
    const inside = holds
      ? await queue.newPage({
          spaceId,
          parentId: gone.id,
          payload: newPayload({ title: 'Inside', markdown: '' }),
        })
      : null;
    const before = new Set((await store.queue.list()).map((item) => item.name));
    const id =
      what === 'folder'
        ? (
            await queue.newFolder({
              spaceId,
              parentId: gone.id,
              metadata: newFolderMetadata('Inside'),
            })
          ).id
        : page.pageId;
    const node = what === 'folder' ? 'folder' : 'page';
    if (what === 'move') {
      await queue.move({ spaceId, id, node, name: 'Plan', parentId: gone.id });
    }
    const [name] = (await store.queue.list())
      .map((item) => item.name)
      .filter((listed) => !before.has(listed));
    const read = store.queue.read.bind(store.queue);
    let reads = 0;
    store.queue.read = async (at) => {
      const sealed = await read(at);
      if (at === name && ++reads === 2) {
        await queue.move({ spaceId, id, node, name: 'Moved', parentId: to });
      }
      return sealed;
    };
    const folders = structureRoutes.createFolder.path.replace(':spaceId', spaceId);
    const refusingGone: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) =>
          init?.method === 'POST' &&
          new URL(url, 'http://app').pathname === folders &&
          typeof init.body === 'string' &&
          JSON.parse(init.body).folderId === gone.id
            ? Response.json({ error: { code: 'not-found', message: 'Gone' } }, { status: 404 })
            : person.browser.fetch(url, init),
      }),
    };
    expect(await queue.send(refusingGone)).toBe('sent');
    store.queue.read = read;
    expect(reads).toBeGreaterThanOrEqual(2);
    // Moved out, it never takes the folder's failure: it goes where it
    // went, in a later round, or by the send its move asks for.
    const moved = (await queue.entries()).find((entry) => entry.id === id);
    expect(moved === undefined || moved.failure === null).toBe(true);
    expect(await queue.send(refusingGone)).toBe('sent');
    expect((await queue.entries()).map((entry) => entry.id)).toEqual(
      holds ? [gone.id, inside!.id] : [],
    );
    const [placed] = await t.db
      .select({ parentId: schema.nodes.parentId })
      .from(schema.nodes)
      .where(eq(schema.nodes.id, id));
    expect(placed?.parentId).toBe(to);
  }

  it('make a folder made offline moved out of a folder that stopped as gone where it went (#1183)', async () => {
    await movedOutOfGone('folder');
  });

  it('send a move made again away from a folder that stopped as gone where it goes now (#1183)', async () => {
    await movedOutOfGone('move');
  });

  it('send a move made again away from an empty folder made offline found gone where it goes now (#1183)', async () => {
    await movedOutOfGone('move', false);
  });

  it('let go of a page creation’s try that never went, so deleting the page drops it (#1084)', async () => {
    const { ctx, queue, spaceId } = await device();
    const made = await queue.newPage({
      spaceId,
      parentId: null,
      payload: newPayload({ title: 'Never sent', markdown: 'first' }),
    });
    // Everything it reads before its request gets no answer, so it never goes.
    let posted = false;
    const offline: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (_url, init) => {
          if ((init?.method ?? 'GET') !== 'GET') posted = true;
          throw new TypeError('Offline');
        },
      }),
    };
    expect(await queue.send(offline)).toBe('offline');
    const [waiting] = await queue.entries();
    expect(waiting?.kind === 'page' && waiting.sending).toBeNull();
    expect(posted).toBe(false);
    const writer = createPageWriter({ queue, server: serverWrites(ctx), isOnline: () => false });
    expect(
      await writer.deleteNode({
        spaceId,
        nodeId: made.id,
        node: 'page',
        name: 'Never sent',
      }),
    ).toBe('dropped');
    expect(await queue.entries()).toEqual([]);
  });

  it('never queue a page whose answer was lost over another window’s change to it (#1089)', async () => {
    const { ctx, person, queue, spaceId, draft } = await device();
    // The server makes the page; as its answer is on its way back, another
    // window sees it and queues a change to it, and then the answer is lost.
    let theirs: number | null = null;
    const losingCreate: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          const answer = await person.browser.fetch(url, init);
          const at = new URL(url, 'http://app').pathname;
          if (
            init?.method === 'POST' &&
            at === pageRoutes.createPage.path.replace(':spaceId', spaceId)
          ) {
            const { pageId } = JSON.parse(init.body as string) as { pageId: PageId };
            const basedOn = (await pages.loadPage(ctx, pageId)).heads.draftHead!;
            theirs = await queue.saveDraft({
              page: { spaceId, pageId },
              basedOn,
              region: null,
              payload: newPayload({ title: 'Theirs', markdown: 'typed elsewhere' }),
              seen: null,
            });
            throw new TypeError('Lost');
          }
          return answer;
        },
      }),
    };
    const writer = createPageWriter({
      queue,
      server: serverWrites(losingCreate),
      isOnline: () => true,
    });
    const made = await writer.newPageDraft({
      spaceId,
      parentId: null,
      title: 'Mine',
      markdown: '',
    });
    // It's there, made by the server, and their change waits as it was.
    expect(made.version).toBeNull();
    const kept = await queue.entryNow(made.pageId);
    expect(kept?.version).toBe(theirs);
    expect(kept?.newPage).toBeNull();
    expect(kept?.payload.markdown).toBe('typed elsewhere');
    expect(await queue.send(ctx)).toBe('sent');
    expect((await draft({ spaceId, pageId: made.pageId })).markdown).toBe('typed elsewhere');

    // Under IDs the caller gave, it is refused as taken, as the server would.
    const ids = { pageId: newId(PageId), revisionId: newId(RevisionId), sent: false };
    await expect(
      writer.newPageDraft({ spaceId, parentId: null, title: 'Mine', markdown: '', ids }),
    ).rejects.toMatchObject({ code: 'duplicate' });
    expect((await queue.entryNow(ids.pageId))?.payload.markdown).toBe('typed elsewhere');
  });

  it('make a page typed into before it went under its first draft, and refuse a save on that draft that lacks what was typed (#1059, #1817)', async () => {
    const { ctx, queue, spaceId, head, draft } = await device();
    const server = serverWrites(ctx);
    const offline = createPageWriter({ queue, server, isOnline: () => false });
    // A clip's page, made offline under the IDs it chose.
    const ids = { pageId: newId(PageId), revisionId: newId(RevisionId), sent: false };
    const made = await offline.newPageDraft({
      spaceId,
      parentId: null,
      title: 'Clip',
      markdown: 'clipped',
      ids,
    });
    const at = { spaceId, pageId: made.pageId };
    // Another window types into it before it goes: its first draft holds
    // their text, so a clip sent since reads it before saving on it.
    const theirs = offline.draft(at, { seen: null });
    await theirs.save({
      basedOn: (await theirs.waitingHead())!,
      payload: newPayload({ title: 'Clip', markdown: 'typed' }),
    });
    expect(await queue.send(ctx)).toBe('sent');
    expect(await head(at)).toBe(made.revisionId);
    expect((await draft(at)).markdown).toBe('typed');
    // Their next change lands from the queue on that draft.
    await theirs.save({
      basedOn: made.revisionId,
      payload: newPayload({ title: 'Clip', markdown: 'typed more' }),
    });
    expect(await queue.send(ctx)).toBe('sent');
    const typedHead = await head(at);
    expect(typedHead).not.toBe(made.revisionId);
    // The clip's save on its first draft, just after, is refused as it is
    // made, neither moved onto what just landed nor kept to go later.
    const clips = offline.draft(at, { seen: made.version }).save({
      basedOn: made.revisionId,
      payload: newPayload({ title: 'Clip', markdown: 'clipped with images' }),
      asBased: true,
    });
    await expect(clips).rejects.toMatchObject({ code: 'stale-head' });
    expect(await queue.entryNow(made.pageId)).toBeNull();
    expect(await head(at)).toBe(typedHead);
    expect((await draft(at)).markdown).toBe('typed more');
  });

  it.each([
    { online: true, where: 'online' },
    { online: false, where: 'offline' },
  ])(
    'refuse a save on a page’s first draft by a window that lacks what it was made with, $where (#1817)',
    async ({ online }) => {
      const { person, ctx, queue, store, spaceId, head, draft } = await device();
      // Another window's session, with a queue of its own over the same store.
      const window = await openSession(person.api, person.vault, { content: store });
      const other = window.keptContent!.queue;
      const server = serverWrites(ctx);
      const mine = createPageWriter({ queue, server, isOnline: () => false });
      const theirs = createPageWriter({ queue: other, server, isOnline: () => online });
      const made = await mine.newPageDraft({
        spaceId,
        parentId: null,
        title: 'New',
        markdown: 'a',
      });
      const at = { spaceId, pageId: made.pageId };
      const basedOn = made.revisionId;
      const [a, b] = [
        mine.draft(at, { seen: made.version }),
        theirs.draft(at, { seen: made.version }),
      ];
      const text = (markdown: string) => newPayload({ title: 'New', markdown });
      await a.save({ basedOn, payload: text('a, typed') });
      expect(await b.lacksFirst(basedOn)).toBe(false);
      expect(await queue.send(ctx)).toBe('sent');
      expect(await head(at)).toBe(basedOn);

      await expect(b.save({ basedOn, payload: text('a, and b') })).rejects.toMatchObject({
        code: 'stale-head',
      });
      expect([b.conflictWithDevice(), await b.lacksFirst(basedOn)]).toEqual([true, true]);
      expect(await queue.entryNow(at.pageId)).toBeNull();
      expect((await draft(at)).markdown).toBe('a, typed');

      // The window whose text it was made with saves on, and so does one that opened the draft itself.
      expect(await a.lacksFirst(basedOn)).toBe(false);
      expect(await theirs.draft(at, { seen: null }).lacksFirst(basedOn)).toBe(false);
      // Merged with it, theirs goes on top.
      b.onTopOf(basedOn);
      await b.save({ basedOn, payload: text('a, typed, and b') });
      if (!online) expect(await other.send(window)).toBe('sent');
      expect((await draft(at)).markdown).toBe('a, typed, and b');
    },
  );

  it('wait as a conflict when someone saved since, and go on top once the person chooses', async () => {
    const { ctx, queue, page, based, head, draft, payload } = await device();
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('mine'),
      seen: null,
    });
    // Meanwhile, from another device.
    await pages.editDraft(ctx, page, { markdown: 'theirs' });
    const theirs = await head();

    expect(await queue.send(ctx)).toBe('sent');
    const [stopped] = await queue.entries();
    expect(stopped?.failure).toEqual({ kind: 'conflict' });
    expect((await draft()).markdown).toBe('theirs');

    // Save mine on top: the entry is based on theirs now, and goes.
    if (!theirs) throw new Error('No draft');
    await queue.saveDraft({
      page,
      basedOn: theirs,
      region: null,
      payload: payload('mine'),
      seen: stopped?.kind === 'page' ? stopped.version : null,
    });
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    const now = await draft();
    expect(now.markdown).toBe('mine');
    expect(now.basedOn).toBe(theirs);
  });

  it('go on top of theirs when the person chose so before the change was sent', async () => {
    const { ctx, queue, page, based, head, draft, payload } = await device();
    const first = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('mine'),
      seen: null,
    });
    await pages.editDraft(ctx, page, { markdown: 'theirs' });
    const theirs = await head();
    if (!theirs) throw new Error('No draft');
    // The draft view saw their draft first, and the person chose Save mine on top.
    await queue.saveDraft({
      page,
      basedOn: theirs,
      region: null,
      payload: payload('mine'),
      seen: first,
      onTop: true,
    });
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect((await draft()).basedOn).toBe(theirs);
  });

  it('wait as gone for a page put in the trash, sent once restored, or saved as a new page', async () => {
    const { ctx, queue, spaceId, page, based, draft, payload } = await device();
    const ref = await queue.attach(page, {
      name: 'photo.txt',
      mediaType: 'text/plain',
      bytes: utf8('a photo'),
    });
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: { ...payload('kept words'), attachments: [ref] },
      seen: null,
    });
    await pages.deleteNode(ctx, { spaceId, nodeId: page.pageId });

    expect(await queue.send(ctx)).toBe('sent');
    expect((await queue.entry(page.pageId))?.failure).toEqual({ kind: 'gone' });

    // An owner restores it: Try again sends it.
    await trash.restoreDeleted(ctx, page.pageId);
    await queue.retry({ kind: 'page', id: page.pageId });
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect((await draft()).markdown).toBe('kept words');

    // Gone again with a change waiting: saved as a new page in the home space
    // instead, with the file added offline. The one sent before isn't on this
    // device (nothing kept it), so it is left out.
    const later = await pages.loadPage(ctx, page.pageId);
    if (!later.heads.draftHead) throw new Error('No draft');
    const another = await queue.attach(page, {
      name: 'another.txt',
      mediaType: 'text/plain',
      bytes: utf8('another photo'),
    });
    await queue.saveDraft({
      page,
      basedOn: later.heads.draftHead,
      region: null,
      payload: { ...payload('rescued words'), attachments: [ref, another] },
      seen: null,
    });
    const entry = await queue.entry(page.pageId);
    if (entry?.kind !== 'page') throw new Error('No change');
    expect((await queue.filesHere(ctx, entry)).missing.map((a) => a.name)).toEqual(['photo.txt']);
    await pages.deleteNode(ctx, { spaceId, nodeId: page.pageId });
    expect(await queue.send(ctx)).toBe('sent');
    const home = await spaces.createSpace(ctx, { name: 'Home' });
    const rescued = await queue.saveAsNewPage(ctx, page.pageId, home);
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    const copy = await draft({ spaceId: home, pageId: rescued });
    expect(copy.markdown).toBe('rescued words');
    expect(copy.attachments.map((a) => a.name)).toEqual(['another.txt']);
    const file = await pages.readAttachment(
      ctx,
      { spaceId: home, pageId: rescued },
      'draft',
      copy.attachments[0]!,
    );
    expect(new TextDecoder().decode(file)).toBe('another photo');
  });
});

/** The folder's metadata as the server has it now, or null once it's gone. */
async function folderNow(ctx: ClientContext, spaceId: SpaceId, folderId: FolderId) {
  const { folders } = await spaces.loadStructure(ctx, spaceId);
  return folders.find((folder) => folder.id === folderId)?.metadata ?? null;
}

const nameOf = (metadata: Awaited<ReturnType<typeof folderNow>>) =>
  metadata?.opened.kind === 'current' ? metadata.opened.metadata.name : null;

// Folder renames and deletes made offline (#330): sent in order with the
// rest, refused as gone when the folder or page is, and a rename over
// someone else's as a conflict, with both names to choose from.
describe('changes waiting for a page in a live session', () => {
  const live = (base: ReturnType<typeof newPayload>, typed: ReturnType<typeof newPayload>) => ({
    base,
    typed,
    sessionId: LiveSessionId.parse('session-1'),
    joinId: JoinId.parse('join-1'),
    baseSeq: 1,
    seq: 4,
    putIn: null,
  });

  it('are held back while a tab is in the session, then sent as any other', async () => {
    const { ctx, queue, page, based, draft, payload } = await device();
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('mine'),
      seen: null,
      live: live(payload('first words'), payload('mine')),
    });
    expect(await queue.send(ctx, { held: async (id) => id === page.pageId })).toBe('sent');
    const [waiting] = await queue.entries();
    expect(waiting).toMatchObject({ kind: 'page', sending: null, failure: null });
    expect(waiting?.kind === 'page' && waiting.live?.base.markdown).toBe('first words');
    expect((await draft()).markdown).toBe('first words');

    expect(await queue.send(ctx, { held: async () => false })).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect((await draft()).markdown).toBe('mine');
  });

  it('hold back a publish waiting with the change, and what was typed after it', async () => {
    const { ctx, queue, page, based, draft, payload } = await device();
    const version = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('abc'),
      seen: null,
      live: live(payload('first words'), payload('abc')),
    });
    await queue.publish({ page, title: 'Plan', draftHead: based });
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('abc def'),
      seen: version,
    });
    expect(await queue.send(ctx, { held: async (id) => id === page.pageId })).toBe('sent');
    expect((await queue.entries()).map((entry) => entry.kind).sort()).toEqual(['page', 'publish']);
    expect((await draft()).markdown).toBe('first words');
  });

  it('keep a change stopped, to be merged, when asked to', async () => {
    const { ctx, queue, page, based, draft, payload } = await device();
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('whole document'),
      seen: null,
      live: live(payload('first words'), payload('whole document')),
      stopped: true,
    });
    expect(await queue.send(ctx)).toBe('sent');
    const [kept] = await queue.entries();
    expect(kept?.failure).toEqual({ kind: 'conflict' });
    expect((await draft()).markdown).toBe('first words');
  });

  it('are withdrawn once in a session draft, unless saved into since, and put in once, the mark becoming the base', async () => {
    const { queue, page, based, payload } = await device();
    const version = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('mine'),
      seen: null,
      live: live(payload('first words'), payload('mine')),
    });
    const putIn = {
      sessionId: LiveSessionId.parse('session-2'),
      joinId: JoinId.parse('j2'),
      seq: 12,
    };
    await queue.markPutIn(page.pageId, version, {
      ...live(payload('first words'), payload('mine')),
      putIn,
    });
    const marked = await queue.entryNow(page.pageId);
    // Recorded without a new version, so the draft view can still save into it.
    expect(marked?.version).toBe(version);
    expect(marked?.live?.putIn).toEqual(putIn);
    const next = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('mine, more'),
      seen: version,
    });
    // What came after isn't in the session: the change as it went in is its base now.
    const saved = await queue.entryNow(page.pageId);
    expect(saved?.live).toMatchObject({ putIn: null, joinId: 'j2', baseSeq: 12, seq: 12 });
    expect(saved?.live?.base.markdown).toBe('mine');
    expect(await queue.withdraw(page.pageId, version)).toBe(false);
    expect(await queue.withdraw(page.pageId, next)).toBe(true);
    expect(await queue.entries()).toEqual([]);
  });
});

describe('renames and deletes made offline', () => {
  /** `device()` with a folder on the server, and its metadata as the tree shows it. */
  async function withFolder() {
    const made = await device();
    const folderId = await spaces.createFolder(made.ctx, {
      spaceId: made.spaceId,
      parentId: null,
      name: 'Trips',
    });
    const current = await folderNow(made.ctx, made.spaceId, folderId);
    if (!current) throw new Error('No folder');
    return { ...made, folderId, current };
  }

  it('rename a folder once, with the renames since folded in, and fold one made offline into its entry', async () => {
    const { ctx, queue, spaceId, folderId, current } = await withFolder();
    await queue.rename({ spaceId, folderId, current, changes: { name: 'Holidays' } });
    await queue.rename({ spaceId, folderId, current, changes: { emoji: '🏖️' } });
    expect(await queue.entries()).toHaveLength(1);
    // A folder made offline takes its rename into its own entry.
    const made = await queue.newFolder({
      spaceId,
      parentId: null,
      metadata: newFolderMetadata('Draft'),
    });
    await queue.rename({ spaceId, folderId: made.id, current, changes: { name: 'Ideas' } });
    expect((await queue.entries()).map((entry) => entry.kind)).toEqual(['rename', 'folder']);

    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    const now = await folderNow(ctx, spaceId, folderId);
    expect(now?.opened.kind === 'current' && now.opened.metadata).toMatchObject({
      name: 'Holidays',
      emoji: '🏖️',
    });
    expect(nameOf(await folderNow(ctx, spaceId, made.id))).toBe('Ideas');
  });

  it('land a rename whose answer was lost once', async () => {
    const { ctx, queue, spaceId, folderId, current, losing } = await withFolder();
    await queue.rename({ spaceId, folderId, current, changes: { name: 'Holidays' } });
    const path = structureRoutes.updateMetadata.path.replace(':spaceId', spaceId);
    expect(await queue.send(losing(path))).toBe('offline');
    // Sent again, `stale-head` is its own landed version.
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(nameOf(await folderNow(ctx, spaceId, folderId))).toBe('Holidays');
  });

  it('wait as a conflict over someone else’s rename, and go on top of it once the person keeps their own', async () => {
    const { ctx, queue, spaceId, folderId, current } = await withFolder();
    await queue.rename({ spaceId, folderId, current, changes: { name: 'Mine' } });
    // Meanwhile, from another device.
    await spaces.updateMetadata(ctx, {
      spaceId,
      subject: { kind: 'folder', folderId },
      current,
      changes: { name: 'Theirs' },
    });

    expect(await queue.send(ctx)).toBe('sent');
    const [stopped] = await queue.entries();
    expect(stopped?.failure).toEqual({ kind: 'conflict' });
    expect(nameOf(await folderNow(ctx, spaceId, folderId))).toBe('Theirs');

    const theirs = await folderNow(ctx, spaceId, folderId);
    if (!theirs) throw new Error('No folder');
    await queue.renameOnTop(folderId, theirs);
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(nameOf(await folderNow(ctx, spaceId, folderId))).toBe('Mine');
  });

  it('seal a rename again for the region its folder moved to, into a share and out', async () => {
    const { ctx, queue, spaceId, folderId, current } = await withFolder();
    const shared = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Shared' });
    await sharing.shareFolder(ctx, {
      preview: await sharing.previewShare(ctx, { spaceId, rootId: shared }),
      people: [],
    });
    const moveTo = async (parentId: FolderId | null) =>
      moves.moveNode(ctx, {
        preview: await moves.previewMove(ctx, { spaceId, nodeId: folderId, parentId }),
      });

    // Renamed offline in the owner region, then moved into the share elsewhere.
    await queue.rename({ spaceId, folderId, current, changes: { name: 'Holidays' } });
    await moveTo(shared);
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    const inShare = await folderNow(ctx, spaceId, folderId);
    expect(nameOf(inShare)).toBe('Holidays');
    // Under the share's keys, as the tree puts it, never the owner region's it was queued in.
    expect(inShare?.region.kind).toBe('share');

    // And back out: renamed in the share, then moved to the top.
    if (!inShare) throw new Error('No folder');
    await queue.rename({ spaceId, folderId, current: inShare, changes: { name: 'Trips again' } });
    await moveTo(null);
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    const outside = await folderNow(ctx, spaceId, folderId);
    expect(nameOf(outside)).toBe('Trips again');
    expect(outside?.region.kind).toBe('owner');
  });

  it('stop a rename of a folder gone meanwhile as gone', async () => {
    const { ctx, queue, spaceId, folderId, current } = await withFolder();
    await queue.rename({ spaceId, folderId, current, changes: { name: 'Holidays' } });
    await pages.deleteNode(ctx, { spaceId, nodeId: folderId });
    expect(await queue.send(ctx)).toBe('sent');
    expect((await queue.entries())[0]?.failure).toEqual({ kind: 'gone' });
  });

  it('send a draft before the delete made after it, so it goes to the trash with the page', async () => {
    const { ctx, queue, spaceId, page, based, draft, payload } = await device();
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('last words'),
      seen: null,
    });
    await queue.delete({ spaceId, id: page.pageId, node: 'page', name: 'Plan' });
    expect((await queue.waiting(page.pageId)).map((entry) => entry.kind)).toEqual([
      'page',
      'delete',
    ]);

    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect((await trash.loadTrash(ctx)).map((item) => item.nodeId)).toEqual([page.pageId]);
    await trash.restoreDeleted(ctx, page.pageId);
    expect((await draft()).markdown).toBe('last words');
  });

  it('land a delete whose answer was lost once', async () => {
    const { ctx, queue, spaceId, page, losing } = await device();
    await queue.delete({ spaceId, id: page.pageId, node: 'page', name: 'Plan' });
    const path = pageRoutes.deleteNode.path
      .replace(':spaceId', spaceId)
      .replace(':nodeId', page.pageId);
    expect(await queue.send(losing(path))).toBe('offline');
    // Sent again, `not-found` is its own delete, landed.
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect((await trash.loadTrash(ctx)).map((item) => item.nodeId)).toEqual([page.pageId]);
  });

  it('stop a delete of what someone deleted meanwhile as gone', async () => {
    const { ctx, queue, spaceId, page } = await device();
    await queue.delete({ spaceId, id: page.pageId, node: 'page', name: 'Plan' });
    await pages.deleteNode(ctx, { spaceId, nodeId: page.pageId });
    expect(await queue.send(ctx)).toBe('sent');
    expect((await queue.entries())[0]).toMatchObject({ kind: 'delete', failure: { kind: 'gone' } });
  });

  it('rename, then trash, a folder whose request to make it lost its answer', async () => {
    const { ctx, queue, spaceId, current } = await withFolder();
    // The app's own create landed, but got no answer (`PageWriter.newFolder`).
    const folderId = newId(FolderIdSchema);
    const metadata = newFolderMetadata('New folder');
    await spaces.createFolderAs(ctx, { spaceId, parentId: null, folderId, metadata });
    await queue.newFolder({ spaceId, parentId: null, metadata, folderId, tried: true });
    await queue.rename({ spaceId, folderId, current, changes: { name: 'Recipes' } });
    expect(await queue.send(ctx)).toBe('sent');
    expect(nameOf(await folderNow(ctx, spaceId, folderId))).toBe('Recipes');

    // Made the same way, then deleted offline: it may be on the server, so it goes to the trash.
    const again = newId(FolderIdSchema);
    await spaces.createFolderAs(ctx, { spaceId, parentId: null, folderId: again, metadata });
    await queue.newFolder({ spaceId, parentId: null, metadata, folderId: again, tried: true });
    expect(await queue.delete({ spaceId, id: again, node: 'folder', name: 'New folder' })).toBe(
      'waiting',
    );
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect((await trash.loadTrash(ctx)).map((item) => item.nodeId)).toEqual([again]);
  });

  /** A folder made offline, on the server already, its answer lost: with `elsewhere`, changed there since. */
  async function madeBefore({ elsewhere }: { elsewhere?: { name?: string; tint?: string } } = {}) {
    const made = await device();
    const { ctx, queue, spaceId } = made;
    const folderId = newId(FolderIdSchema);
    const metadata = newFolderMetadata('Trip');
    await spaces.createFolderAs(ctx, { spaceId, parentId: null, folderId, metadata });
    await queue.newFolder({ spaceId, parentId: null, metadata, folderId, tried: true });
    const now = async () => (await folderNow(ctx, spaceId, folderId))!;
    if (elsewhere) {
      await spaces.updateMetadata(ctx, {
        spaceId,
        subject: { kind: 'folder', folderId },
        current: await now(),
        changes: elsewhere,
      });
    }
    return { ...made, folderId, now };
  }
  const updatePath = (spaceId: SpaceId) =>
    structureRoutes.updateMetadata.path.replace(':spaceId', spaceId);

  it('ask which name stays of a folder renamed elsewhere since, the answer to making it lost (#1726)', async () => {
    const { ctx, queue, spaceId, folderId, now } = await madeBefore({
      elsewhere: { name: 'Trip 2027' },
    });
    const inside = await queue.newPage({
      spaceId,
      parentId: folderId,
      payload: newPayload({ title: 'Tent', markdown: '' }),
    });
    expect(await queue.send(ctx)).toBe('sent');
    expect(nameOf(await now())).toBe('Trip 2027');
    // It asks as for one renamed on both sides, only of what differs, and holds nothing else.
    expect(await queue.entries()).toMatchObject([
      { kind: 'rename', id: folderId, changes: { name: 'Trip' }, failure: { kind: 'conflict' } },
    ]);
    const tree = await ctx.api.call(structureRoutes.tree, { params: { spaceId } });
    expect(tree.pages.find((page) => page.id === inside.id)?.parentId).toBe(folderId);
    // Theirs stays, or this one goes on top of it.
    await queue.renameOnTop(folderId, await now());
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(nameOf(await now())).toBe('Trip');
  });

  // Made on the server in a folder since deleted, its answer lost; moved out before that, or not.
  const outOfTravel = async ({ moved = true, deleted = true } = {}) => {
    const made = await device();
    const { ctx, queue, spaceId } = made;
    const parentId = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Travel' });
    const folderId = newId(FolderIdSchema);
    const metadata = newFolderMetadata('Trip');
    await spaces.createFolderAs(ctx, { spaceId, parentId, folderId, metadata });
    // Renamed here before it goes again, which keeps the entry a folder to make.
    await queue.newFolder({
      spaceId,
      parentId,
      metadata: newFolderMetadata('Rome'),
      folderId,
      tried: true,
    });
    if (moved) {
      const preview = await moves.previewMove(ctx, { spaceId, nodeId: folderId, parentId: null });
      await moves.moveNode(ctx, { preview });
    }
    if (deleted) await pages.deleteNode(ctx, { spaceId, nodeId: parentId });
    return { ...made, folderId, parentId };
  };
  const addTent = (
    queue: Awaited<ReturnType<typeof device>>['queue'],
    spaceId: SpaceId,
    parentId: FolderId,
  ) => queue.newPage({ spaceId, parentId, payload: newPayload({ title: 'Tent', markdown: '' }) });

  it.each([true, false])(
    'rename a folder made before, moved out of one deleted since, with a page made in it: %s (#1759)',
    async (page) => {
      const { ctx, queue, spaceId, folderId } = await outOfTravel();
      const inside = page ? await addTent(queue, spaceId, folderId) : null;
      expect(await queue.send(ctx)).toBe('sent');
      expect(await queue.entries()).toEqual([]);
      expect(nameOf(await folderNow(ctx, spaceId, folderId))).toBe('Rome');
      if (!inside) return;
      const tree = await ctx.api.call(structureRoutes.tree, { params: { spaceId } });
      expect(tree.pages.find(({ id }) => id === inside.id)?.parentId).toBe(folderId);
    },
  );

  it('wait where whether a folder made before is still there gets no answer (#1759)', async () => {
    const { ctx, queue, spaceId, folderId } = await outOfTravel();
    const call = ((route, input) =>
      (route as unknown) === structureRoutes.tree
        ? Promise.reject(new ApiError(0, 'network', 'No answer'))
        : ctx.api.call(route, input as never)) as typeof ctx.api.call;
    expect(await queue.send({ ...ctx, api: { ...ctx.api, call } })).toBe('offline');
    expect(await queue.entries()).toMatchObject([{ kind: 'folder', id: folderId, failure: null }]);
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(nameOf(await folderNow(ctx, spaceId, folderId))).toBe('Rome');
  });

  it('keep a folder made before to send where the device can’t write that it is there for a moment (#1759)', async () => {
    const { ctx, queue, store, spaceId, folderId } = await outOfTravel();
    vi.spyOn(store.queue, 'remove').mockRejectedValueOnce(new Error('EBUSY: storage'));
    await expect(queue.send(ctx)).rejects.toThrow(/EBUSY/);
    expect((await queue.entries()).map(({ failure }) => failure)).not.toContainEqual(
      expect.anything(),
    );
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(nameOf(await folderNow(ctx, spaceId, folderId))).toBe('Rome');
  });

  it('stop a folder made before, with what is in it, where its person may only read now (#1759)', async () => {
    // Refused so only while the folder it was made in is there: one deleted isn't found.
    const { ctx, queue, spaceId, folderId } = await outOfTravel({ deleted: false });
    const inner = await queue.newFolder({
      spaceId,
      parentId: folderId,
      metadata: newFolderMetadata('Inner'),
    });
    const call = ((route, input) =>
      (route as unknown) === structureRoutes.target
        ? Promise.reject(new ApiError(403, 'forbidden', 'Refused'))
        : ctx.api.call(route, input as never)) as typeof ctx.api.call;
    expect(await queue.send({ ...ctx, api: { ...ctx.api, call } })).toBe('sent');
    expect((await queue.entries()).map(({ id, failure }) => [id, failure?.kind])).toEqual([
      [folderId, 'gone'],
      [inner.id, 'gone'],
    ]);
  });

  it('still let go of a folder made before that went to the trash with its parent, or stop it for what is in it (#1759)', async () => {
    const empty = await outOfTravel({ moved: false });
    expect(await empty.queue.send(empty.ctx)).toBe('sent');
    expect(await empty.queue.entries()).toEqual([]);
    const { ctx, queue, spaceId, folderId } = await outOfTravel({ moved: false });
    await addTent(queue, spaceId, folderId);
    expect(await queue.send(ctx)).toBe('sent');
    expect((await queue.entries()).map(({ failure }) => failure?.kind)).toEqual(['gone', 'gone']);
  });

  const retryAll = async (queue: Awaited<ReturnType<typeof device>>['queue']) => {
    for (const { kind, id } of await queue.entries()) await queue.retry({ kind, id });
  };

  // One whose request to make it in "Travel" got no answer, and may never have
  // got there, with a page made in it or not. "Travel" was deleted elsewhere since.
  const neverMade = async ({ page = true } = {}) => {
    const made = await device();
    const { ctx, queue, spaceId } = made;
    const parentId = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Travel' });
    const metadata = newFolderMetadata('Trip');
    const { id: folderId } = await queue.newFolder({ spaceId, parentId, metadata, tried: true });
    const inside = page ? await addTent(queue, spaceId, folderId) : null;
    await pages.deleteNode(ctx, { spaceId, nodeId: parentId });
    const moveTo = (to: FolderId | null, position?: Position) =>
      queue.move({
        spaceId,
        id: folderId,
        node: 'folder',
        name: 'Trip',
        parentId: to,
        ...(position !== undefined && { position }),
      });
    const placeOf = async (id: string) => {
      const { folders, pages: listed } = await spaces.loadStructure(ctx, spaceId);
      return [...folders, ...listed].find((node) => node.id === id);
    };
    return { ...made, folderId, parentId, inside, moveTo, placeOf };
  };

  it.each([true, false])(
    'make a folder that may never have been made where it was moved, out of one deleted since, with a page in it: %s (#1951)',
    async (page) => {
      const { ctx, queue, spaceId, folderId, inside, moveTo, placeOf } = await neverMade({ page });
      await moveTo(null);
      expect(await queue.send(ctx)).toBe('sent');
      expect(await queue.entries()).toEqual([]);
      expect(nameOf(await folderNow(ctx, spaceId, folderId))).toBe('Trip');
      expect((await placeOf(folderId))?.parentId).toBeNull();
      if (inside) expect((await placeOf(inside.id))?.parentId).toBe(folderId);
    },
  );

  it('make a folder that may never have been made in one made offline after it, where it was moved (#1951)', async () => {
    const { ctx, queue, spaceId, folderId, inside, moveTo, placeOf } = await neverMade();
    const metadata = newFolderMetadata('Plans');
    const { id: plans } = await queue.newFolder({ spaceId, parentId: null, metadata });
    await moveTo(plans);
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect((await placeOf(folderId))?.parentId).toBe(plans);
    expect((await placeOf(inside!.id))?.parentId).toBe(folderId);
  });

  it('make a folder stopped as gone where it is moved then, in its place there, once tried again (#1951)', async () => {
    const { ctx, queue, folderId, inside, moveTo, placeOf } = await neverMade();
    expect(await queue.send(ctx)).toBe('sent');
    const position = positionsBetween(null, null, 1)[0]!;
    await moveTo(null, position);
    // The folder still stopped, the move finds nothing to move.
    expect(await queue.send(ctx)).toBe('sent');
    expect((await queue.entries()).map(({ kind, failure }) => [kind, failure?.kind])).toEqual([
      ['folder', 'gone'],
      ['page', 'gone'],
      ['move', 'gone'],
    ]);
    await queue.retry({ kind: 'folder', id: folderId });
    await queue.retry({ kind: 'page', id: inside!.id });
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(await placeOf(folderId)).toMatchObject({ parentId: null, position });
    expect((await placeOf(inside!.id))?.parentId).toBe(folderId);
  });

  it('stop a folder that may never have been made where the one it was moved into is gone too (#1951)', async () => {
    const { ctx, queue, spaceId, moveTo } = await neverMade();
    const to = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Plans' });
    await moveTo(to);
    await pages.deleteNode(ctx, { spaceId, nodeId: to });
    expect(await queue.send(ctx)).toBe('sent');
    expect((await queue.entries()).map(({ kind, failure }) => [kind, failure?.kind])).toEqual([
      ['folder', 'gone'],
      ['page', 'gone'],
      ['move', 'gone'],
    ]);
  });

  it('make it in the folder it was to be made in, once restored, where the one it was moved into is gone (#1951)', async () => {
    const { ctx, queue, spaceId, folderId, parentId, inside, moveTo, placeOf } = await neverMade();
    const to = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Plans' });
    await moveTo(to);
    await pages.deleteNode(ctx, { spaceId, nodeId: to });
    await queue.send(ctx);
    await trash.restoreDeleted(ctx, parentId);
    await retryAll(queue);
    expect(await queue.send(ctx)).toBe('sent');
    expect((await placeOf(folderId))?.parentId).toBe(parentId);
    expect((await placeOf(inside!.id))?.parentId).toBe(folderId);
    expect(await queue.entries()).toMatchObject([{ kind: 'move', failure: { kind: 'gone' } }]);
  });

  it('stop it with a folder made offline it was moved into, and make it where it is moved next (#1951)', async () => {
    const { ctx, queue, spaceId, folderId, inside, moveTo, placeOf } = await neverMade();
    const work = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Work' });
    const metadata = newFolderMetadata('Plans');
    const { id: plans } = await queue.newFolder({ spaceId, parentId: work, metadata });
    await addTent(queue, spaceId, plans);
    await moveTo(plans);
    await pages.deleteNode(ctx, { spaceId, nodeId: work });
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entry(folderId)).toMatchObject({ failure: { kind: 'gone' } });
    await moveTo(null);
    await retryAll(queue);
    expect(await queue.send(ctx)).toBe('sent');
    expect((await placeOf(folderId))?.parentId).toBeNull();
    expect((await placeOf(inside!.id))?.parentId).toBe(folderId);
    // What is left is Plans, and the page in it.
    expect((await queue.entries()).map(({ kind }) => kind)).toEqual(['folder', 'page']);
  });

  it('stop folders never made that were moved into each other, holding up no other delete (#1951)', async () => {
    const { ctx, queue, spaceId, folderId, parentId, moveTo, placeOf } = await neverMade();
    const metadata = newFolderMetadata('Plans');
    const { id: plans } = await queue.newFolder({ spaceId, parentId, metadata, tried: true });
    await addTent(queue, spaceId, plans);
    await queue.move({ spaceId, id: plans, node: 'folder', name: 'Plans', parentId: folderId });
    await queue.send(ctx);
    // Plans’ own move has stopped, so this one isn't refused.
    await moveTo(plans);
    await retryAll(queue);
    const old = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Old' });
    await queue.delete({ spaceId, id: old, node: 'folder', name: 'Old' });
    expect(await queue.send(ctx)).toBe('sent');
    // The delete goes once it finds the moves stopped, in the send their stop asks for.
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entry(folderId)).toMatchObject({ failure: { kind: 'gone' } });
    expect(await queue.entry(plans)).toMatchObject({ failure: { kind: 'gone' } });
    expect(await placeOf(old)).toBeUndefined();
    // One moved out of it, both are made.
    await moveTo(null);
    await retryAll(queue);
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect((await placeOf(folderId))?.parentId).toBeNull();
    expect((await placeOf(plans))?.parentId).toBe(folderId);
  });

  it('stop a folder moved into one to be made in it, never leaving them to wait unseen (#1951)', async () => {
    const { ctx, queue, spaceId, folderId, moveTo, placeOf } = await neverMade();
    const metadata = newFolderMetadata('Plans');
    const { id: plans } = await queue.newFolder({
      spaceId,
      parentId: folderId,
      metadata,
      tried: true,
    });
    await queue.move({ spaceId, id: plans, node: 'folder', name: 'Plans', parentId: null });
    await moveTo(plans);
    const old = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Old' });
    await queue.delete({ spaceId, id: old, node: 'folder', name: 'Old' });
    // Each stop asks for another send, which finds what waits on it: Plans, the move into it, Old.
    for (let sends = 0; sends < 3; sends += 1) expect(await queue.send(ctx)).toBe('sent');
    expect((await queue.entries()).map(({ failure }) => failure?.kind)).not.toContain(undefined);
    expect(await placeOf(old)).toBeUndefined();
  });

  it('make a folder in one the server has, though that one’s own move into it stopped (#1951)', async () => {
    const { ctx, queue, spaceId, folderId, moveTo, placeOf } = await neverMade();
    const plans = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Plans' });
    await queue.move({ spaceId, id: plans, node: 'folder', name: 'Plans', parentId: folderId });
    await queue.send(ctx);
    await moveTo(plans);
    await queue.retry({ kind: 'folder', id: folderId });
    expect(await queue.send(ctx)).toBe('sent');
    expect((await placeOf(folderId))?.parentId).toBe(plans);
  });

  it('make a folder where it was moved again while the place before it was refused (#1951)', async () => {
    const { ctx, queue, spaceId, moveTo, folderId, placeOf } = await neverMade({ page: false });
    const to = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Plans' });
    await moveTo(to);
    const call = (async (route, input) => {
      const { query } = input as { query?: { nodeId?: string } };
      if ((route as unknown) === structureRoutes.target && query?.nodeId === to) {
        await pages.deleteNode(ctx, { spaceId, nodeId: to });
        await moveTo(null);
      }
      return ctx.api.call(route, input as never);
    }) as typeof ctx.api.call;
    expect(await queue.send({ ...ctx, api: { ...ctx.api, call } })).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect((await placeOf(folderId))?.parentId).toBeNull();
  });

  it('keep the new name of an empty folder made before that is in the trash with its parent (#1951)', async () => {
    const { ctx, queue, spaceId, folderId, parentId } = await outOfTravel({ moved: false });
    await queue.move({ spaceId, id: folderId, node: 'folder', name: 'Rome', parentId: null });
    expect(await queue.send(ctx)).toBe('sent');
    await trash.restoreDeleted(ctx, parentId);
    await retryAll(queue);
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(nameOf(await folderNow(ctx, spaceId, folderId))).toBe('Rome');
  });

  it.each(['moved once', 'moved again', 'its move discarded'])(
    'keep the new name and pages of a folder made before that is in the trash with its parent, for once it is restored: %s (#1951)',
    async (then) => {
      const { ctx, queue, spaceId, folderId, parentId } = await outOfTravel({ moved: false });
      const inside = await addTent(queue, spaceId, folderId);
      const moveTo = (to: FolderId | null) =>
        queue.move({ spaceId, id: folderId, node: 'folder', name: 'Rome', parentId: to });
      await moveTo(null);
      expect(await queue.send(ctx)).toBe('sent');
      expect((await queue.entries()).map(({ kind, failure }) => [kind, failure?.kind])).toEqual([
        ['folder', 'gone'],
        ['page', 'gone'],
        ['move', 'gone'],
      ]);
      let end: FolderId | null = null;
      if (then === 'moved again') {
        end = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Plans' });
        await moveTo(end);
      } else if (then === 'its move discarded') {
        end = parentId;
        await queue.discard({ kind: 'move', id: folderId });
      }
      await retryAll(queue);
      expect(await queue.send(ctx)).toBe('sent');
      await trash.restoreDeleted(ctx, parentId);
      await retryAll(queue);
      expect(await queue.send(ctx)).toBe('sent');
      expect(await queue.entries()).toEqual([]);
      expect(nameOf(await folderNow(ctx, spaceId, folderId))).toBe('Rome');
      const { folders, pages: listed } = await spaces.loadStructure(ctx, spaceId);
      expect(folders.filter(({ id }) => id === folderId).map((f) => f.parentId)).toEqual([end]);
      expect(listed.find(({ id }) => id === inside.id)?.parentId).toBe(folderId);
    },
  );

  // A page whose request to make it in "Travel" got no answer, and either
  // never got there or did (`landed`), and was moved out then elsewhere
  // (`movedOut`). "Travel" was deleted elsewhere since.
  const pageMaybeMade = async ({ landed = false, movedOut = false } = {}) => {
    const made = await device();
    const { ctx, queue, spaceId } = made;
    const parentId = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Travel' });
    const pageId = newId(PageId);
    const revisionId = newId(RevisionId);
    const first = { title: 'Lisbon', markdown: 'first' };
    if (landed) await pages.createPage(ctx, { spaceId, parentId, ...first, pageId, revisionId });
    if (movedOut) {
      const preview = await moves.previewMove(ctx, { spaceId, nodeId: pageId, parentId: null });
      await moves.moveNode(ctx, { preview });
    }
    const payload = newPayload(first);
    const ids = { pageId, revisionId, sent: true, madeIn: { kind: 'owner' as const } };
    const entry = await queue.newPage({ spaceId, parentId, payload, ...ids });
    await pages.deleteNode(ctx, { spaceId, nodeId: parentId });
    const at = { spaceId, pageId };
    const ref = await queue.attach(at, {
      name: 'map.txt',
      mediaType: 'text/plain',
      bytes: utf8('map'),
    });
    await queue.saveDraft({
      page: at,
      basedOn: revisionId,
      region: null,
      payload: { ...payload, markdown: 'first, and typed after', attachments: [ref] },
      seen: entry.version,
    });
    const moveTo = (to: FolderId | null, position?: Position) =>
      queue.move({
        spaceId,
        id: pageId,
        node: 'page',
        name: 'Lisbon',
        parentId: to,
        ...(position !== undefined && { position }),
      });
    const placeOf = async (id: string) => {
      const { folders, pages: listed } = await spaces.loadStructure(ctx, spaceId);
      return [...folders, ...listed].find((node) => node.id === id);
    };
    const waiting = async () =>
      (await queue.entries()).map(({ kind, failure }) => [kind, failure?.kind]);
    // All of it on the server, in `to`, and nothing left here.
    const wentTo = async (to: FolderId | null) => {
      expect(await queue.entries()).toEqual([]);
      expect((await placeOf(pageId))?.parentId).toBe(to);
      const now = await made.draft(at);
      expect(now).toMatchObject({ markdown: 'first, and typed after', basedOn: revisionId });
      expect(now.attachments.map(({ name }) => name)).toEqual(['map.txt']);
    };
    return { ...made, at, pageId, revisionId, parentId, moveTo, placeOf, waiting, wentTo };
  };

  it('make a page that may never have been made where it was moved, in its place there, out of a folder deleted since (#1961)', async () => {
    const { ctx, queue, pageId, moveTo, placeOf, wentTo } = await pageMaybeMade();
    const position = positionsBetween(null, null, 1)[0]!;
    await moveTo(null, position);
    expect(await queue.send(ctx)).toBe('sent');
    await wentTo(null);
    expect((await placeOf(pageId))?.position).toBe(position);
  });

  it('make a page that may never have been made in a folder made offline after it, where it was moved (#1961)', async () => {
    const { ctx, queue, spaceId, moveTo, wentTo } = await pageMaybeMade();
    const metadata = newFolderMetadata('Plans');
    const { id: plans } = await queue.newFolder({ spaceId, parentId: null, metadata });
    await moveTo(plans);
    expect(await queue.send(ctx)).toBe('sent');
    await wentTo(plans);
  });

  it('stop a page with the folder made offline it was moved into, and make it where it is moved next (#1961)', async () => {
    const { ctx, queue, spaceId, pageId, moveTo, wentTo } = await pageMaybeMade();
    const work = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Work' });
    const metadata = newFolderMetadata('Plans');
    const { id: plans } = await queue.newFolder({ spaceId, parentId: work, metadata });
    await addTent(queue, spaceId, plans);
    await moveTo(plans);
    await pages.deleteNode(ctx, { spaceId, nodeId: work });
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entry(pageId)).toMatchObject({ failure: { kind: 'gone' } });
    for (const { kind, id } of await queue.entries()) {
      if (id === plans || (kind === 'page' && id !== pageId)) await queue.discard({ kind, id });
    }
    await moveTo(null);
    await retryAll(queue);
    expect(await queue.send(ctx)).toBe('sent');
    await wentTo(null);
  });

  it('make a page stopped as gone where it is moved then, once tried again (#1961)', async () => {
    const { ctx, queue, pageId, moveTo, waiting, wentTo } = await pageMaybeMade();
    expect(await queue.send(ctx)).toBe('sent');
    await moveTo(null);
    // The page still stopped, the move finds nothing to move.
    expect(await queue.send(ctx)).toBe('sent');
    expect(await waiting()).toEqual([
      ['page', 'gone'],
      ['move', 'gone'],
    ]);
    await queue.retry({ kind: 'page', id: pageId });
    expect(await queue.send(ctx)).toBe('sent');
    await wentTo(null);
  });

  it('make a page where it was moved once there is room, though refused there before (#1961)', async () => {
    const { ctx, queue, spaceId, pageId, moveTo, wentTo, failing } = await pageMaybeMade();
    await moveTo(null);
    const path = pageRoutes.createPage.path.replace(':spaceId', spaceId);
    expect(await queue.send(failing(path, 'page-limit', 409))).toBe('sent');
    expect(await queue.entry(pageId)).toMatchObject({ failure: { kind: 'refused' } });
    await queue.retry({ kind: 'page', id: pageId });
    expect(await queue.send(ctx)).toBe('sent');
    await wentTo(null);
  });

  it('make a page where it was moved last, though refused where it was moved before (#1961)', async () => {
    const { ctx, queue, spaceId, pageId, moveTo, wentTo, failing } = await pageMaybeMade();
    const to = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Plans' });
    await moveTo(null);
    const path = pageRoutes.createPage.path.replace(':spaceId', spaceId);
    expect(await queue.send(failing(path, 'page-limit', 409))).toBe('sent');
    await moveTo(to);
    await queue.retry({ kind: 'page', id: pageId });
    expect(await queue.send(ctx)).toBe('sent');
    await wentTo(to);
  });

  it('send what was typed in a page made before, moved out of a folder deleted since (#1961)', async () => {
    const { ctx, queue, wentTo } = await pageMaybeMade({ landed: true, movedOut: true });
    expect(await queue.send(ctx)).toBe('sent');
    await wentTo(null);
  });

  it('wait where whether a page made before is still there gets no answer (#1961)', async () => {
    const { ctx, queue, pageId, moveTo, wentTo } = await pageMaybeMade();
    await moveTo(null);
    const call = ((route, input) =>
      (route as unknown) === structureRoutes.tree
        ? Promise.reject(new ApiError(0, 'network', 'No answer'))
        : ctx.api.call(route, input as never)) as typeof ctx.api.call;
    expect(await queue.send({ ...ctx, api: { ...ctx.api, call } })).toBe('offline');
    expect(await queue.entry(pageId)).toMatchObject({ failure: null });
    expect(await queue.send(ctx)).toBe('sent');
    await wentTo(null);
  });

  it('keep a page that may never have been made where the folder it was moved into is gone too, for once the first is restored (#1961)', async () => {
    const { ctx, queue, spaceId, parentId, moveTo, waiting, placeOf, pageId } =
      await pageMaybeMade();
    const to = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Plans' });
    await moveTo(to);
    await pages.deleteNode(ctx, { spaceId, nodeId: to });
    expect(await queue.send(ctx)).toBe('sent');
    expect(await waiting()).toEqual([
      ['page', 'gone'],
      ['move', 'gone'],
    ]);
    await trash.restoreDeleted(ctx, parentId);
    await queue.retry({ kind: 'page', id: pageId });
    expect(await queue.send(ctx)).toBe('sent');
    expect((await placeOf(pageId))?.parentId).toBe(parentId);
    expect(await waiting()).toEqual([['move', 'gone']]);
  });

  it('keep what was typed in a page made before that is in the trash with its folder, for once that is restored (#1961)', async () => {
    const { ctx, queue, parentId, moveTo, waiting, wentTo } = await pageMaybeMade({ landed: true });
    await moveTo(null);
    expect(await queue.send(ctx)).toBe('sent');
    expect(await waiting()).toEqual([
      ['page', 'gone'],
      ['move', 'gone'],
    ]);
    await trash.restoreDeleted(ctx, parentId);
    await retryAll(queue);
    expect(await queue.send(ctx)).toBe('sent');
    await wentTo(null);
  });

  it('send the files of a page made before once its folder is restored, though where it was moved was shared since (#1961)', async () => {
    const { ctx, queue, spaceId, pageId, parentId, moveTo, draft, at } = await pageMaybeMade({
      landed: true,
    });
    const plans = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Plans' });
    await moveTo(plans);
    await sharing.shareFolder(ctx, {
      preview: await sharing.previewShare(ctx, { spaceId, rootId: plans }),
      people: [],
    });
    expect(await queue.send(ctx)).toBe('sent');
    await trash.restoreDeleted(ctx, parentId);
    await queue.retry({ kind: 'page', id: pageId });
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entry(pageId)).toBeNull();
    expect((await draft(at)).attachments.map(({ name }) => name)).toEqual(['map.txt']);
  });

  it.each(['read', 'write'] as const)(
    'keep what was typed in a page found in the trash while the device can’t %s for a moment (#1961)',
    async (fails) => {
      // Each time a send uses the device from when the server says the page
      // is there already fails in turn, a page of its own each time.
      for (let nth = 1, failed = true; failed; nth += 1) {
        failed = false;
        const { ctx, queue, store, spaceId, pageId, parentId, moveTo, draft, at } =
          await pageMaybeMade({ landed: true });
        const plans = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Plans' });
        await moveTo(plans);
        await sharing.shareFolder(ctx, {
          preview: await sharing.previewShare(ctx, { spaceId, rootId: plans }),
          people: [],
        });
        let used = 0;
        let answered = false;
        const before = store.queue[fails].bind(store.queue) as (...args: never[]) => unknown;
        const spy = vi.spyOn(store.queue, fails).mockImplementation((async (...args: never[]) => {
          if (!answered || ++used !== nth) return before(...args);
          failed = true;
          throw new Error('EBUSY: storage');
        }) as never);
        const call = (async (route, input) => {
          try {
            return await ctx.api.call(route, input as never);
          } catch (error) {
            answered ||= error instanceof ApiError && error.code === 'duplicate';
            throw error;
          }
        }) as typeof ctx.api.call;
        await queue.send({ ...ctx, api: { ...ctx.api, call } }).catch(() => {});
        spy.mockRestore();
        expect(answered).toBe(true);
        const waiting = await queue.entry(pageId);
        if (waiting?.kind !== 'page') throw new Error('The page is gone from the queue');
        expect(waiting).toMatchObject({
          sending: { payload: { markdown: 'first' } },
          payload: { markdown: 'first, and typed after' },
        });
        expect([undefined, 'gone']).toContain(waiting.failure?.kind);
        await trash.restoreDeleted(ctx, parentId);
        // With no file, which may have nowhere to go now, all of it goes.
        await queue.saveDraft({
          page: at,
          basedOn: waiting.newPage!.revisionId,
          region: null,
          payload: { ...waiting.payload, attachments: [] },
          seen: waiting.version,
        });
        await queue.retry({ kind: 'page', id: pageId });
        expect(await queue.send(ctx)).toBe('sent');
        expect(await queue.entry(pageId)).toBeNull();
        expect((await draft(at)).markdown).toBe('first, and typed after');
      }
    },
  );

  it.each(['folder', 'page'] as const)(
    'wait with a %s to make where it was moved while the device can’t write its move for a moment (#1961)',
    async (kind) => {
      const made = kind === 'folder' ? await neverMade() : await pageMaybeMade();
      const { ctx, queue, store, moveTo, placeOf } = made;
      const id = 'pageId' in made ? made.pageId : made.folderId;
      // It and its move stopped as gone, and only it is tried again.
      await queue.send(ctx);
      await moveTo(null);
      await queue.send(ctx);
      await queue.retry({ kind, id });
      vi.spyOn(store.queue, 'write').mockRejectedValueOnce(new Error('EBUSY: storage'));
      expect(await queue.send(ctx)).toBe('offline');
      expect(await queue.entry(id)).toMatchObject({ failure: null });
      await retryAll(queue);
      expect(await queue.send(ctx)).toBe('sent');
      expect(await queue.entries()).toEqual([]);
      expect((await placeOf(id))?.parentId).toBeNull();
    },
  );

  it('make a page where it was moved again while the place before it was refused (#1961)', async () => {
    const { ctx, queue, spaceId, moveTo, wentTo } = await pageMaybeMade();
    const to = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Plans' });
    await moveTo(to);
    const call = (async (route, input) => {
      const { query } = input as { query?: { nodeId?: string } };
      if ((route as unknown) === structureRoutes.target && query?.nodeId === to) {
        await pages.deleteNode(ctx, { spaceId, nodeId: to });
        await moveTo(null);
      }
      return ctx.api.call(route, input as never);
    }) as typeof ctx.api.call;
    expect(await queue.send({ ...ctx, api: { ...ctx.api, call } })).toBe('sent');
    await wentTo(null);
  });

  it('never ask about the person’s own rename of a folder made offline, though each answer is lost (#1726)', async () => {
    const { ctx, queue, spaceId, folderId, now, losing } = await madeBefore();
    const current = await now();
    await queue.rename({ spaceId, folderId, current, changes: { name: 'Rome' } });
    // The rename lands, its answer lost, then its colour changes here.
    expect(await queue.send(losing(updatePath(spaceId)))).toBe('offline');
    expect(nameOf(await now())).toBe('Rome');
    await queue.rename({ spaceId, folderId, current, changes: { tint: 'green' } });
    expect(await queue.send(losing(updatePath(spaceId)))).toBe('offline');
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    const { opened } = await now();
    expect(opened.kind === 'current' && opened.metadata).toMatchObject({
      name: 'Rome',
      tint: 'green',
    });
  });

  it('ask only about the look of a folder whose look alone changed elsewhere (#1726)', async () => {
    const { ctx, queue, folderId } = await madeBefore({ elsewhere: { tint: 'green' } });
    expect(await queue.send(ctx)).toBe('sent');
    const [entry, ...others] = await queue.entries();
    expect(others).toEqual([]);
    expect(entry).toMatchObject({ kind: 'rename', id: folderId, failure: { kind: 'conflict' } });
    expect(entry?.kind === 'rename' && Object.keys(entry.changes)).toEqual(['tint']);
  });

  it('put a folder made offline in the trash without asking, though it was renamed elsewhere (#1726)', async () => {
    const { ctx, queue, spaceId, folderId } = await madeBefore({
      elsewhere: { name: 'Trip 2027' },
    });
    await queue.delete({ spaceId, id: folderId, node: 'folder', name: 'Trip' });
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect((await trash.loadTrash(ctx)).map((item) => item.nodeId)).toEqual([folderId]);
  });

  for (const listed of ['as written', 'the other way round'] as const)
    it(`send a folder’s newest name once, from an app killed as its rename took its place, listed ${listed} (#1726)`, async () => {
      const { ctx, store, queue, spaceId, folderId, now } = await madeBefore();
      const current = await now();
      await queue.rename({ spaceId, folderId, current, changes: { name: 'Rome' } });
      // Killed once the rename is written: the folder's own entry stays, and nothing puts it back.
      const { write, remove } = { ...store.queue };
      const killed = async () => {
        throw new Error('Killed');
      };
      store.queue.remove = killed;
      await expect(queue.send(ctx)).rejects.toThrow('Killed');
      Object.assign(store.queue, { write, remove });
      // The two were made at once, so the store's own order says which comes first.
      const list = store.queue.list.bind(store.queue);
      if (listed !== 'as written') store.queue.list = async () => (await list()).toReversed();
      expect((await queue.entries()).map((entry) => entry.kind).toSorted()).toEqual([
        'folder',
        'rename',
      ]);
      await queue.rename({ spaceId, folderId, current, changes: { name: 'Rome 2027' } });
      expect(await queue.send(ctx)).toBe('sent');
      expect(await queue.entries()).toEqual([]);
      expect(nameOf(await now())).toBe('Rome 2027');
    });

  it('drop a folder made offline, and what was made in it, without sending anything', async () => {
    const { ctx, queue, spaceId } = await device();
    const folder = await queue.newFolder({
      spaceId,
      parentId: null,
      metadata: newFolderMetadata('Trips'),
    });
    const inner = await queue.newFolder({
      spaceId,
      parentId: folder.id,
      metadata: newFolderMetadata('Gear'),
    });
    await queue.newPage({
      spaceId,
      parentId: inner.id,
      payload: newPayload({ title: 'Tent', markdown: '' }),
    });
    expect(await queue.delete({ spaceId, id: folder.id, node: 'folder', name: 'Trips' })).toBe(
      'dropped',
    );
    expect(await queue.entries()).toEqual([]);
    expect(await queue.send(ctx)).toBe('sent');
    const tree = await ctx.api.call(structureRoutes.tree, { params: { spaceId } });
    expect(tree.folders).toEqual([]);
  });
});

// Moves within a space and publishing made offline (#331): sent in order
// after the changes they need, a lost answer told by where the item is, or
// by the publication's recorded ID, and a move across a share's edge, or a
// publish of a page that changed or got a public link, stopped with why.
describe('moves and publishes made offline', () => {
  const parentNow = async (ctx: ClientContext, spaceId: SpaceId, id: string) => {
    const tree = await ctx.api.call(structureRoutes.tree, { params: { spaceId } });
    return [...tree.folders, ...tree.pages].find((node) => node.id === id)?.parentId;
  };
  const published = async (ctx: ClientContext, page: pages.PageRef) => {
    const { heads } = await pages.loadPage(ctx, page.pageId);
    if (!heads.publishedHead) return null;
    const opened = await pages.openRevisionOf(ctx, page, 'published', heads.publishedHead);
    return opened.opened.kind === 'current'
      ? { markdown: opened.opened.payload.markdown, count: heads.publishedCount }
      : null;
  };

  it('send nothing of a publish’s draft replaced while its file went up unanswered', async () => {
    const { ctx, person, queue, page, based, payload, attach } = await device();
    const ref = await attach('removed.txt');
    const first = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: { ...payload('with a file'), attachments: [ref] },
      seen: null,
    });
    await queue.publish({ page, title: 'Plan', draftHead: based });
    // Typed after: the publish's own draft goes first.
    const typed = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: { ...payload('with a file, and more'), attachments: [ref] },
      seen: first,
    });
    // As the file goes up, the person takes it out and publishes again.
    const replacing: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          if (init?.method === 'PUT' && new URL(url, 'http://app').pathname.endsWith('/blobs')) {
            await queue.saveDraft({
              page,
              basedOn: based,
              region: null,
              payload: payload('without it'),
              seen: typed,
            });
            await queue.publish({ page, title: 'Plan', draftHead: based });
            throw new TypeError('No answer');
          }
          return person.browser.fetch(url, init);
        },
      }),
    };
    expect(await queue.send(replacing)).toBe('offline');
    // Handed to the page's change as the publish was replaced, it never went: nothing stays recorded.
    expect((await queue.entryNow(page.pageId))?.sending).toBeNull();

    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(await published(ctx, page)).toMatchObject({ markdown: 'without it' });
  });

  it('ask for no send at once when a publish is put back, its file unanswered (#1644)', async () => {
    const { ctx, person, queue, page, based, payload, attach } = await device();
    const saved = { ...payload('with a file'), attachments: [await attach('photo.txt')] };
    const save = { page, basedOn: based, region: null };
    const seen = await queue.saveDraft({ ...save, payload: saved, seen: null });
    await queue.publish({ page, title: 'Plan', draftHead: based });
    // Typed after: the publish's own draft goes first, its file before it.
    await queue.saveDraft({ ...save, payload: { ...saved, markdown: 'and more' }, seen });
    // A proxy whose server is down answers in JSON, so the app stays online.
    const down: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) =>
          init?.method === 'PUT' && new URL(url, 'http://app').pathname.endsWith('/blobs')
            ? Response.json({ message: 'Bad gateway' }, { status: 502 })
            : person.browser.fetch(url, init),
      }),
    };
    const told: object[] = [];
    const stop = queue.subscribe((event) => {
      if (event.kind === 'saved' || event.kind === 'changed') told.push(event);
    });
    expect(await queue.send(down)).toBe('offline');
    // Told, for the page's notice and other tabs, as no change to send.
    expect(told).toEqual([
      { kind: 'changed', spaceId: page.spaceId, id: page.pageId, putBack: true },
    ]);
    stop();
    expect((await queue.waitingNow(page.pageId)).map((entry) => entry.kind).toSorted()).toEqual([
      'page',
      'publish',
    ]);
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(await published(ctx, page)).toMatchObject({ markdown: 'with a file' });
  });

  it('move a page after its draft, into a folder made offline, landing a lost answer once', async () => {
    const { ctx, queue, spaceId, page, based, draft, losing, payload } = await device();
    const folder = await queue.newFolder({
      spaceId,
      parentId: null,
      metadata: newFolderMetadata('Trips'),
    });
    // A folder made offline moves in its own entry.
    const inner = await queue.newFolder({
      spaceId,
      parentId: null,
      metadata: newFolderMetadata('Gear'),
    });
    await queue.move({ spaceId, id: inner.id, node: 'folder', name: 'Gear', parentId: folder.id });
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('moved words'),
      seen: null,
    });
    await queue.move({ spaceId, id: page.pageId, node: 'page', name: 'Plan', parentId: inner.id });
    expect((await queue.entries()).map((entry) => entry.kind)).toEqual([
      'folder',
      'folder',
      'page',
      'move',
    ]);

    const path = sharingRoutes.move.path
      .replace(':spaceId', spaceId)
      .replace(':nodeId', page.pageId);
    expect(await queue.send(losing(path))).toBe('offline');
    expect(await parentNow(ctx, spaceId, page.pageId)).toBe(inner.id);
    // Sent again, it is where it was asked to go: landed.
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(await parentNow(ctx, spaceId, inner.id)).toBe(folder.id);
    expect((await draft()).markdown).toBe('moved words');
  });

  it('send a move made again before a delete of the folder it left', async () => {
    const { ctx, queue, spaceId, page } = await device();
    const old = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Old' });
    const archive = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Archive' });
    const preview = await moves.previewMove(ctx, { spaceId, nodeId: page.pageId, parentId: old });
    await moves.moveNode(ctx, { preview });
    await queue.move({ spaceId, id: page.pageId, node: 'page', name: 'Plan', parentId: null });
    await queue.delete({ spaceId, id: old, node: 'folder', name: 'Old' });
    await queue.move({ spaceId, id: page.pageId, node: 'page', name: 'Plan', parentId: archive });

    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(await parentNow(ctx, spaceId, page.pageId)).toBe(archive);
  });

  it('hold Sort by name of the folder a waiting move puts something in place in (#1656)', async () => {
    const { ctx, queue, spaceId, page } = await device();
    const folder = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Book' });
    const other = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Other' });
    const inside = await pages.createPage(ctx, { spaceId, parentId: folder, title: 'Apples' });
    const position = positionBetween(null, null);
    await order.arrange(ctx, {
      spaceId,
      parentId: folder,
      positions: [{ nodeId: inside, position }],
    });
    const move = { spaceId, id: page.pageId, node: 'page' as const, name: 'Plan' };
    await queue.move({ ...move, parentId: folder, position: positionBetween(position, null) });
    const sort = (parentId: FolderId | null) => order.sortByName(ctx, { spaceId, parentId });
    await expect(sort(folder)).rejects.toMatchObject({ name: 'SendsFirst' });
    // It goes to no place of theirs.
    await sort(other);
    await sort(null);
    expect(await queue.send(ctx)).toBe('sent');
    await sort(folder);
    const tree = await spaces.loadTree(ctx, spaceId);
    const there = [...tree.folders, ...tree.pages].filter((node) => node.parentId === folder);
    expect(there.map((node) => node.position)).toEqual([null, null]);

    // One that names no place lists by name there: nothing to wait for.
    await queue.move({ ...move, parentId: other });
    await sort(other);
    expect(await queue.send(ctx)).toBe('sent');
    const after = await spaces.loadTree(ctx, spaceId);
    expect(after.pages.find((node) => node.id === page.pageId)).toMatchObject({
      parentId: other,
      position: null,
    });
  });

  it('hold Publish to another space over a copy, or into a folder, a waiting delete takes (#1656)', async () => {
    const { ctx, queue, page } = await device();
    const { revisionId } = await pages.publishPage(ctx, page);
    const board = await spaces.createSpace(ctx, { name: 'Board' });
    const top = await spaces.createFolder(ctx, { spaceId: board, parentId: null, name: 'Top' });
    const folder = await spaces.createFolder(ctx, { spaceId: board, parentId: top, name: 'In' });
    const publish = async (parentId: FolderId | null) => {
      const preview = await publications.previewPublication(ctx, {
        source: page,
        revisionId,
        audience: 'published',
        spaceId: board,
        parentId,
      });
      return publications.publishToSpace(ctx, { preview, attachmentIds: new Set() });
    };
    const drop = async (id: FolderId | PageId) => {
      const [entry] = await queue.waitingNow(id);
      if (entry) await queue.discard(entry);
    };

    // A new copy, into a folder in one whose delete waits.
    await queue.delete({ spaceId: board, id: top, node: 'folder', name: 'Top' });
    await expect(publish(folder)).rejects.toMatchObject({ name: 'SendsFirst' });
    await drop(top);
    const { pageId } = await publish(folder);

    // Over the copy: its own delete, then that of a folder it is in.
    await queue.delete({ spaceId: board, id: pageId, node: 'page', name: 'Plan' });
    await expect(publish(folder)).rejects.toMatchObject({ name: 'SendsFirst' });
    await drop(pageId);
    await queue.delete({ spaceId: board, id: top, node: 'folder', name: 'Top' });
    await expect(publish(folder)).rejects.toMatchObject({ name: 'SendsFirst' });
    await drop(top);

    // Where a move waiting puts it, into a folder deleted after; not a folder it is nowhere in.
    const going = await spaces.createFolder(ctx, { spaceId: board, parentId: null, name: 'Bin' });
    await queue.delete({ spaceId: board, id: going, node: 'folder', name: 'Bin' });
    await publish(folder);
    const move = { spaceId: board, id: pageId, node: 'page' as const, name: 'Plan' };
    await queue.move({ ...move, parentId: going });
    await expect(publish(folder)).rejects.toMatchObject({ name: 'SendsFirst' });
    // In a folder the server leaves out of its tree, which may be in the one deleted.
    await drop(pageId);
    const preview = await publications.previewPublication(ctx, {
      source: page,
      revisionId,
      audience: 'published',
      spaceId: board,
      parentId: folder,
    });
    const { call } = ctx.api;
    const without = (async (route: unknown, ...rest: unknown[]) => {
      const answer = await (call as (...args: unknown[]) => Promise<unknown>)(route, ...rest);
      if (route !== structureRoutes.tree) return answer;
      const tree = answer as { folders: { id: string }[] };
      return { ...tree, folders: tree.folders.filter((each) => each.id !== folder) };
    }) as typeof call;
    const unlisted = () =>
      publications.publishToSpace(
        { ...ctx, api: { ...ctx.api, call: without } },
        { preview, attachmentIds: new Set() },
      );
    await expect(unlisted()).rejects.toMatchObject({ name: 'SendsFirst' });
    // A move of that folder waiting doesn't say where it is now, and may be refused.
    await queue.move({ spaceId: board, id: folder, node: 'folder', name: 'In', parentId: null });
    await expect(unlisted()).rejects.toMatchObject({ name: 'SendsFirst' });
    await drop(folder);
    // Into a folder made here, in the one deleted.
    const made = await queue.newFolder({
      spaceId: board,
      parentId: going,
      metadata: newFolderMetadata('Made here'),
    });
    await queue.move({ ...move, parentId: made.id });
    await expect(publish(folder)).rejects.toMatchObject({ name: 'SendsFirst' });
    // Into one made at the top, never sent, which nothing takes; then one
    // whose answer was lost, which may have been moved since.
    const making = (tried: boolean) =>
      queue.newFolder({
        spaceId: board,
        parentId: null,
        metadata: newFolderMetadata('At the top'),
        ...(tried && { tried }),
      });
    await queue.move({ ...move, parentId: (await making(false)).id });
    await publish(folder);
    await queue.move({ ...move, parentId: (await making(true)).id });
    await expect(publish(folder)).rejects.toMatchObject({ name: 'SendsFirst' });
  });

  it('hold a publication into another space sent again into a folder deleted since (#1656)', async () => {
    const { ctx, person, queue, page } = await device();
    const { revisionId } = await pages.publishPage(ctx, page);
    const board = await spaces.createSpace(ctx, { name: 'Board' });
    const folder = await spaces.createFolder(ctx, { spaceId: board, parentId: null, name: 'In' });
    const preview = () =>
      publications.previewPublication(ctx, {
        source: page,
        revisionId,
        audience: 'published',
        spaceId: board,
        parentId: folder,
      });
    // Opened there, its first version never sent.
    const send = publicationRoutes.send.path.split(':pageId')[1]!;
    const dropping: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          const at = new URL(url, 'http://app').pathname;
          if (at.startsWith('/api/publications/') && at.endsWith(send)) throw new TypeError('Lost');
          return person.browser.fetch(url, init);
        },
      }),
    };
    const first = { preview: await preview(), attachmentIds: new Set<string>() };
    await expect(publications.publishToSpace(dropping, first)).rejects.toThrow();
    const again = { ...first, preview: await preview() };
    expect(again.preview.destination.state).toBe('pending');
    await queue.delete({ spaceId: board, id: folder, node: 'folder', name: 'In' });
    await expect(publications.publishToSpace(ctx, again)).rejects.toMatchObject({
      name: 'SendsFirst',
    });
  });

  it('hold Restore while the delete of a folder in its space waits (#1656)', async () => {
    const { ctx, queue, spaceId } = await device();
    const folder = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Book' });
    const inside = await pages.createPage(ctx, { spaceId, parentId: folder, title: 'Apples' });
    const beside = await pages.createPage(ctx, { spaceId, parentId: null, title: 'Bread' });
    await pages.deleteNode(ctx, { spaceId, nodeId: inside });
    // A page's delete takes nothing else with it.
    await queue.delete({ spaceId, id: beside, node: 'page', name: 'Bread' });
    await trash.restoreDeleted(ctx, inside);
    await pages.deleteNode(ctx, { spaceId, nodeId: inside });

    await queue.delete({ spaceId, id: folder, node: 'folder', name: 'Book' });
    await expect(trash.restoreDeleted(ctx, inside)).rejects.toMatchObject({ name: 'SendsFirst' });
    // Another space's trash waits for nothing here.
    const elsewhere = await spaces.createSpace(ctx, { name: 'Elsewhere' });
    const there = await pages.createPage(ctx, {
      spaceId: elsewhere,
      parentId: null,
      title: 'Far',
    });
    await pages.deleteNode(ctx, { spaceId: elsewhere, nodeId: there });
    await trash.restoreDeleted(ctx, there);

    // Once it went, the page goes back to the top, its folder in the trash.
    expect(await queue.send(ctx)).toBe('sent');
    await trash.restoreDeleted(ctx, inside);
    expect(await parentNow(ctx, spaceId, inside)).toBeNull();
  });

  it('let go of an item’s own delete as it is restored, which would trash it again (#1656)', async () => {
    const { ctx, queue, spaceId, page, based, payload, draft } = await device();
    const queueDelete = () =>
      queue.delete({ spaceId, id: page.pageId, node: 'page', name: 'Plan' });
    const trashed = () => pages.deleteNode(ctx, { spaceId, nodeId: page.pageId });
    // Trashed by another device before this one's delete was sent.
    await queueDelete();
    await trashed();
    await trash.restoreDeleted(ctx, page.pageId);
    expect(await queue.entries()).toEqual([]);

    // Its draft, sent first, stops as the page is gone, and the delete waits behind it.
    const save = { page, basedOn: based, region: null, seen: null };
    await queue.saveDraft({ ...save, payload: payload('typed offline') });
    await queueDelete();
    await trashed();
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toMatchObject([
      { kind: 'page', failure: { kind: 'gone' } },
      { kind: 'delete', failure: null },
    ]);
    await trash.restoreDeleted(ctx, page.pageId);
    // Tried again, the draft goes, and nothing trashes the page after it.
    await queue.retry({ kind: 'page', id: page.pageId });
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect((await draft()).markdown).toBe('typed offline');

    // One made since the restore read the queue, as another tab's, stays.
    await queueDelete();
    await trashed();
    const { call } = ctx.api;
    const meanwhile = (async (route: unknown, ...rest: unknown[]) => {
      if (route === pageRoutes.listTrash) {
        await queue.discard({ kind: 'delete', id: page.pageId });
        await queueDelete();
      }
      return (call as (...args: unknown[]) => Promise<unknown>)(route, ...rest);
    }) as typeof call;
    const { trashId } = (await trash.loadTrash(ctx)).find((item) => item.nodeId === page.pageId)!;
    await trash.restoreTrash({ ...ctx, api: { ...ctx.api, call: meanwhile } }, trashId);
    expect(await queue.entries()).toMatchObject([{ kind: 'delete' }]);

    // Refused for a folder's delete, a restore leaves the item's own as it is.
    const folder = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Book' });
    await queueDelete();
    await queue.delete({ spaceId, id: folder, node: 'folder', name: 'Book' });
    await trashed();
    await expect(trash.restoreDeleted(ctx, page.pageId)).rejects.toMatchObject({
      name: 'SendsFirst',
    });
    expect(await queue.entries()).toHaveLength(2);
  });

  it('leave folders an older app put into each other to be moved out, into a folder shared with the person (#1547)', async () => {
    const alice = await personWithVault(t);
    const bob = await personWithVault(t);
    const { lib } = await shareLibrary(alice, [[bob, 'editor']]);
    const { spaceId, shared } = lib;
    const ctx = await openSession(bob.api, bob.vault, { content: memoryKeptStore() });
    const queue = ctx.keptContent!.queue;
    const [first, second] = [newId(FolderIdSchema), newId(FolderIdSchema)];
    const make = (name: string, folderId: FolderId, parentId: FolderId) =>
      queue.newFolder({ spaceId, parentId, folderId, metadata: newFolderMetadata(name) });
    await make('First', first, second);
    await make('Second', second, first);
    const payload = newPayload({ title: 'Inside', markdown: 'Typed in Second' });
    const { id: inside } = await queue.newPage({ spaceId, parentId: second, payload });
    // Beside them, and nothing to do with them.
    const beside = newId(FolderIdSchema);
    await make('Beside', beside, shared);

    expect(await queue.send(ctx)).toBe('sent');
    expect(await parentNow(ctx, spaceId, beside)).toBe(shared);
    // One of the two stops, once, and says so; what is in the loop waits.
    const stopped = (await queue.entries()).filter((entry) => entry.failure !== null);
    expect(stopped.map((entry) => entry.id)).toEqual([first]);
    expect(stoppedWhy(stopped[0]!)).toBe('inLoop');
    // Tried again as it is, it only stops again.
    await queue.retry({ kind: 'folder', id: first });
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toHaveLength(3);

    // Bob holds only the shared folder, never the top of the space.
    await queue.move({ spaceId, id: first, node: 'folder', name: 'First', parentId: shared });
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(await parentNow(ctx, spaceId, first)).toBe(shared);
    expect(await parentNow(ctx, spaceId, second)).toBe(first);
    expect(await parentNow(ctx, spaceId, inside)).toBe(second);
  });

  it('keep a page moved out of a folder deleted online before the move went (#1306)', async () => {
    const { ctx, queue, spaceId, page } = await device();
    const old = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Old' });
    const preview = await moves.previewMove(ctx, { spaceId, nodeId: page.pageId, parentId: old });
    await moves.moveNode(ctx, { preview });
    await queue.move({ spaceId, id: page.pageId, node: 'page', name: 'Plan', parentId: null });

    const writer = createPageWriter({ queue, server: serverWrites(ctx), isOnline: () => true });
    expect(await writer.deleteNode({ spaceId, nodeId: old, node: 'folder', name: 'Old' })).toBe(
      'waiting',
    );
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(await parentNow(ctx, spaceId, page.pageId)).toBeNull();
    // The folder went, on its own.
    expect(await parentNow(ctx, spaceId, old)).toBeUndefined();
  });

  it('keep a page moved out of a deleted folder while a live session holds the move back (#1543)', async () => {
    const { ctx, queue, spaceId, page, head, payload } = await device();
    const old = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Old' });
    const preview = await moves.previewMove(ctx, { spaceId, nodeId: page.pageId, parentId: old });
    await moves.moveNode(ctx, { preview });
    const other = await pages.createPage(ctx, { spaceId, parentId: null, title: 'Other' });
    const elsewhere = await spaces.createSpace(ctx, { name: 'Elsewhere' });
    const unrelated = await spaces.createFolder(ctx, {
      spaceId: elsewhere,
      parentId: null,
      name: 'Unrelated',
    });
    await queue.saveDraft({
      page,
      basedOn: (await head())!,
      region: null,
      payload: payload('typed offline'),
      seen: null,
    });
    await queue.move({ spaceId, id: page.pageId, node: 'page', name: 'Plan', parentId: null });
    await queue.delete({ spaceId, id: old, node: 'folder', name: 'Old' });
    await queue.delete({ spaceId, id: other, node: 'page', name: 'Other' });
    await queue.delete({ spaceId: elsewhere, id: unrelated, node: 'folder', name: 'Unrelated' });

    // The page is in a live session: its draft waits, its move behind it, and
    // so the delete of the folder it is still in. What it can't touch goes.
    expect(await queue.send(ctx, { held: async (id) => id === page.pageId })).toBe('sent');
    expect((await queue.entries()).map((entry) => entry.kind)).toEqual(['page', 'move', 'delete']);
    expect(await parentNow(ctx, spaceId, old)).toBeNull();
    expect(await parentNow(ctx, spaceId, page.pageId)).toBe(old);
    expect(await parentNow(ctx, spaceId, other)).toBeUndefined();
    expect(await parentNow(ctx, elsewhere, unrelated)).toBeUndefined();

    expect(await queue.send(ctx, { held: async () => false })).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(await parentNow(ctx, spaceId, page.pageId)).toBeNull();
    expect(await parentNow(ctx, spaceId, old)).toBeUndefined();
  });

  it('stop a move across a shared folder’s edge, or into a folder gone meanwhile', async () => {
    const { ctx, queue, spaceId, page } = await device();
    const shared = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Shared' });
    await sharing.shareFolder(ctx, {
      preview: await sharing.previewShare(ctx, { spaceId, rootId: shared }),
      people: [],
    });
    await queue.move({ spaceId, id: page.pageId, node: 'page', name: 'Plan', parentId: shared });
    expect(await queue.send(ctx)).toBe('sent');
    const [across] = await queue.entries();
    expect(across?.failure).toMatchObject({
      kind: 'refused',
      message: expect.stringContaining('who can read it'),
    });
    expect(await parentNow(ctx, spaceId, page.pageId)).toBeNull();

    await queue.discard({ kind: 'move', id: page.pageId });
    const gone = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Old' });
    await queue.move({ spaceId, id: page.pageId, node: 'page', name: 'Plan', parentId: gone });
    await pages.deleteNode(ctx, { spaceId, nodeId: gone });
    expect(await queue.send(ctx)).toBe('sent');
    expect((await queue.entries())[0]).toMatchObject({ kind: 'move', failure: { kind: 'gone' } });
  });

  it('publish the draft as it stood when Publish was pressed, before what was typed after', async () => {
    const { ctx, queue, page, based, draft, payload } = await device();
    const first = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('ready words'),
      seen: null,
    });
    await queue.publish({ page, title: 'Plan', draftHead: based });
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('half typed'),
      seen: first,
    });

    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(await published(ctx, page)).toEqual({ markdown: 'ready words', count: 1 });
    const now = await draft();
    expect(now.markdown).toBe('half typed');
    // On top of the draft it published, which went first.
    const { heads } = await pages.loadPage(ctx, page.pageId);
    const history = await pages.loadHistory(ctx, page);
    const publication = history.find((version) => version.revisionId === heads.publishedHead);
    expect(now.basedOn).toBe(publication?.basedOn);
  });

  it('keep what was typed after a stopped publish waiting for it, then send both in order, or the change alone once it is dismissed (#1117)', async () => {
    for (const then of ['tried again', 'dismissed'] as const) {
      const { ctx, queue, page, based, head, draft, failing, payload } = await device();
      const ready = await queue.saveDraft({
        page,
        basedOn: based,
        region: null,
        payload: payload('ready'),
        seen: null,
      });
      await queue.publish({ page, title: 'Plan', draftHead: based });
      await queue.saveDraft({
        page,
        basedOn: based,
        region: null,
        payload: payload('more'),
        seen: ready,
      });
      // The publish's own draft is refused for now, and it stops.
      const path = pageRoutes.saveDraft.path.replace(':pageId', page.pageId);
      expect(await queue.send(failing(path, 'rate-limited', 429)), then).toBe('sent');
      const stopped = (await queue.entries()).find((entry) => entry.kind === 'publish');
      expect(stopped?.failure, then).toMatchObject({ kind: 'refused' });
      // What was typed after waits for it, not sent on the draft's base.
      const change = (await queue.entries()).find((entry) => entry.kind === 'page');
      expect(change, then).toMatchObject({ failure: null, sending: null });
      expect(await queue.send(ctx), then).toBe('sent');
      expect(await head(), then).toBe(based);

      if (then === 'tried again') {
        // Tried again as shown, from a window that showed another draft too:
        // that changes nothing; this one's draft goes first, is published,
        // and what was typed after goes on top.
        expect(await queue.retryPublish(page.pageId, ready + 1), then).toBe(false);
        expect(
          (await queue.entries()).find((e) => e.kind === 'publish')?.failure,
          then,
        ).not.toBeNull();
        expect(await queue.retryPublish(page.pageId, ready), then).toBe(true);
        expect(await queue.send(ctx), then).toBe('sent');
        expect(await queue.entries(), then).toEqual([]);
        expect(await published(ctx, page), then).toEqual({ markdown: 'ready', count: 1 });
        const now = await draft();
        expect(now.markdown, then).toBe('more');
        expect(now.basedOn, then).not.toBe(based);
      } else {
        // Dismissed: what was typed after goes on its own, and nothing is published.
        await queue.discard(stopped!);
        expect(await queue.send(ctx), then).toBe('sent');
        expect(await queue.entries(), then).toEqual([]);
        expect((await pages.loadPage(ctx, page.pageId)).heads.publishedHead, then).toBeNull();
        const now = await draft();
        expect(now.markdown, then).toBe('more');
        expect(now.basedOn, then).toBe(based);
      }
    }
  });

  it('publish the draft after its change, and once when the answer was lost', async () => {
    const { ctx, queue, page, based, losing, payload } = await device();
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('all done'),
      seen: null,
    });
    await queue.publish({ page, title: 'Plan', draftHead: based });
    const path = pageRoutes.publish.path.replace(':pageId', page.pageId);
    expect(await queue.send(losing(path))).toBe('offline');
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(await published(ctx, page)).toEqual({ markdown: 'all done', count: 1 });
  });

  it('send the draft a publish saved first, whose answer was lost, as the page’s own when published again', async () => {
    const { ctx, queue, page, based, draft, losing, payload } = await device();
    const ready = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('ready'),
      seen: null,
    });
    await queue.publish({ page, title: 'Plan', draftHead: based });
    const more = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('more'),
      seen: ready,
    });
    const path = pageRoutes.saveDraft.path.replace(':pageId', page.pageId);
    // The draft as it stood lands, but its answer is lost.
    expect(await queue.send(losing(path))).toBe('offline');
    expect((await draft()).markdown).toBe('ready');

    // Typed on, and published again.
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('final'),
      seen: more,
    });
    await queue.publish({ page, title: 'Plan', draftHead: based });
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(await published(ctx, page)).toEqual({ markdown: 'final', count: 1 });
  });

  it('land a publish’s recorded draft as itself once opening its base was refused for now, and what was typed after on top (#1083)', async () => {
    const { ctx, person, queue, page, based, head, draft, losing, payload } = await device();
    const ready = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('ready'),
      seen: null,
    });
    await queue.publish({ page, title: 'Plan', draftHead: based });
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('more'),
      seen: ready,
    });
    // The draft as it stood lands, but its answer is lost.
    const path = pageRoutes.saveDraft.path.replace(':pageId', page.pageId);
    expect(await queue.send(losing(path))).toBe('offline');
    const landed = await head();
    expect(landed).not.toBe(based);

    // Tried again, opening its base is refused for now, once: the publish
    // waits, its ID kept, as one whose answer was lost.
    let refusals = 0;
    const opening = pageRoutes.fetchRevisions.path;
    const busyOnce: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) =>
          init?.method === 'POST' &&
          new URL(url, 'http://app').pathname === opening &&
          refusals++ === 0
            ? Response.json(
                { error: { code: 'rate-limited', message: 'Too many requests' } },
                { status: 429, headers: { 'retry-after': '7' } },
              )
            : person.browser.fetch(url, init),
      }),
    };
    // The app may be online still: only the send's own outcome starts the next (#1584).
    expect(await queue.send(busyOnce)).toEqual({ later: 7_000 });
    expect(refusals).toBe(1);
    const publish = (await queue.entries()).find((entry) => entry.kind === 'publish');
    expect(publish).toMatchObject({ failure: null, sending: { revisionId: landed } });

    // Tried again: its draft lands as itself, is published, and what was typed after goes on top.
    const undo = clockAhead(8_000);
    expect(await queue.send(ctx).finally(undo)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(await published(ctx, page)).toEqual({ markdown: 'ready', count: 1 });
    const now = await draft();
    expect(now.markdown).toBe('more');
    expect(now.basedOn).toBe(landed);
  });

  it('land a publish’s recorded draft whose base draft retention removed as itself, never as changed (#1227)', async () => {
    const { ctx, queue, page, based, head, draft, losing, payload } = await device();
    const ready = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('ready'),
      seen: null,
    });
    await queue.publish({ page, title: 'Plan', draftHead: based });
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('more'),
      seen: ready,
    });
    // The draft as it stood lands, but its answer is lost.
    const path = pageRoutes.saveDraft.path.replace(':pageId', page.pageId);
    expect(await queue.send(losing(path))).toBe('offline');
    const landed = await head();
    expect(landed).not.toBe(based);

    // Retention removes its base, saved over by it.
    await sweepDrafts(t.db, { retentionMs: 0 });
    const kept = await t.db.select().from(schema.revisions).where(eq(schema.revisions.id, based));
    expect(kept).toEqual([]);

    // Sent again, it meets a conflict opening its base, before its request
    // goes: the server lists its own save, so it landed, is published, and
    // what was typed after goes on top.
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(await published(ctx, page)).toEqual({ markdown: 'ready', count: 1 });
    const now = await draft();
    expect(now.markdown).toBe('more');
    expect(now.basedOn).toBe(landed);
  });

  it('say at a live join that a publish holds its draft’s try, stopped or not, until it is settled (#1226)', async () => {
    const { ctx, store, queue, page, based, losing, payload } = await device();
    const ready = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('ready'),
      seen: null,
    });
    await queue.publish({ page, title: 'Plan', draftHead: based });
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('more'),
      seen: ready,
    });
    // No try yet: the change goes in.
    expect(await queue.joinEntry(page.pageId)).toMatchObject({
      entry: { kind: 'page', sending: null },
      publishTry: false,
    });
    // Its draft lands, its answer lost: the publish holds the try, the change none yet.
    const path = pageRoutes.saveDraft.path.replace(':pageId', page.pageId);
    expect(await queue.send(losing(path))).toBe('offline');
    expect(await queue.joinEntry(page.pageId)).toMatchObject({
      entry: { kind: 'page', sending: null },
      publishTry: true,
    });
    // A publish that can't be read for now may hold one.
    const read = store.queue.read.bind(store.queue);
    const names: string[] = [];
    store.queue.read = async (name) => {
      names.push(name);
      // The page's own change is read first.
      if (names.length > 1) throw new Error('Not now');
      return read(name);
    };
    expect(await queue.joinEntry(page.pageId)).toMatchObject({
      entry: { kind: 'page', sending: null },
      publishTry: true,
    });
    expect(new Set(names).size).toBe(2);
    // The change itself unread is no answer at all: the join waits (#1233).
    store.queue.read = async () => {
      throw new Error('Not now');
    };
    await expect(queue.joinEntry(page.pageId)).rejects.toBeInstanceOf(QueueReadFailed);
    store.queue.read = read;
    // Settled: it lands as itself, and nothing holds the change back.
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.joinEntry(page.pageId)).toEqual({ entry: null, publishTry: false });
  });

  it('stop a publish’s draft try whose base is gone as changed when the server has no such version, keeping its ID (#1227)', async () => {
    const { ctx, person, queue, page, based, payload } = await device();
    const ready = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('ready'),
      seen: null,
    });
    await queue.publish({ page, title: 'Plan', draftHead: based });
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('more'),
      seen: ready,
    });
    // Its draft's request goes unanswered and never reaches the server.
    const path = pageRoutes.saveDraft.path.replace(':pageId', page.pageId);
    const unanswered: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          if (init?.method === 'POST' && new URL(url, 'http://app').pathname === path) {
            throw new TypeError('Lost');
          }
          return person.browser.fetch(url, init);
        },
      }),
    };
    expect(await queue.send(unanswered)).toBe('offline');
    const tried = (await queue.entries()).find((entry) => entry.kind === 'publish')?.sending;
    expect(tried).toBeTruthy();

    // Someone saves over its base, which retention then removes.
    await pages.saveDraft(ctx, { page, basedOn: based, payload: payload('theirs') });
    await sweepDrafts(t.db, { retentionMs: 0 });
    const kept = await t.db.select().from(schema.revisions).where(eq(schema.revisions.id, based));
    expect(kept).toEqual([]);

    // The server lists no such draft: it stops as changed, its ID kept, as
    // a save of it could still commit.
    await queue.send(ctx);
    const publish = (await queue.entries()).find((entry) => entry.kind === 'publish');
    expect(publish).toMatchObject({
      failure: {
        kind: 'refused',
        message: expect.stringContaining('changed after you pressed Publish'),
      },
      sending: tried,
    });
    // Stopped, it still holds the try: a live join waits (#1226).
    expect(await queue.joinEntry(page.pageId)).toMatchObject({ publishTry: true });
  });

  it('stop a publish’s draft refused unreadably, as by a proxy’s page, holding nothing else back (#1083, #1136)', async () => {
    // A proxy's page in place of the server's answer to the save, whose
    // listing the server answers.
    for (const status of [413, 302, 200]) {
      const { ctx, person, queue, page, based, head, payload } = await device();
      const ready = await queue.saveDraft({
        page,
        basedOn: based,
        region: null,
        payload: payload('ready'),
        seen: null,
      });
      await queue.publish({ page, title: 'Plan', draftHead: based });
      await queue.saveDraft({
        page,
        basedOn: based,
        region: null,
        payload: payload('more'),
        seen: ready,
      });
      const path = pageRoutes.saveDraft.path.replace(':pageId', page.pageId);
      const listing = pageRoutes.fetchRevisions.path;
      // The base is opened through the listing too, before each save goes:
      // only a listing of the publish's own try counts as the check.
      let saved = false;
      let attempt: string | undefined;
      let checks = 0;
      const proxied: ClientContext = {
        ...ctx,
        api: createApiClient({
          fetch: async (url, init) => {
            const at = new URL(url, 'http://app').pathname;
            if (init?.method === 'POST' && at === listing && attempt) {
              const { ids } = JSON.parse(init.body as string) as { ids: string[] };
              if (ids.includes(attempt)) checks += 1;
            }
            if (init?.method === 'POST' && at === path && !saved) {
              saved = true;
              const publish = (await queue.entries()).find((entry) => entry.kind === 'publish');
              attempt = publish?.kind === 'publish' ? publish.sending?.revisionId : undefined;
            }
            return init?.method === 'POST' && at === path
              ? new Response('<html>Not here</html>', {
                  status,
                  headers: { 'content-type': 'text/html' },
                })
              : person.browser.fetch(url, init);
          },
        }),
      };
      const label = `${status}`;
      expect(await queue.send(proxied), label).toBe('sent');
      expect(attempt, label).toBeDefined();
      expect(checks, label).toBe(1);
      const publish = (await queue.entries()).find((entry) => entry.kind === 'publish');
      expect(publish?.failure, label).toMatchObject({ kind: 'refused' });
      // Its ID kept, as an earlier save of it could still commit (#1165).
      expect(publish?.kind === 'publish' && publish.sending?.revisionId, label).toBe(attempt);
      // Nothing of it landed, and what was typed after waits behind it, unsent (#1117).
      expect(await head(), label).toBe(based);
      const change = (await queue.entries()).find((entry) => entry.kind === 'page');
      expect(change, label).toMatchObject({ failure: null, sending: null });
    }
  });

  it('keep a publish’s draft try that may have landed, stopped while its page is out of reach, to land as itself (#1178)', async () => {
    for (const then of ['tried again', 'dismissed'] as const) {
      const { ctx, queue, page, based, head, draft, losing, failing, payload } = await device();
      const ready = await queue.saveDraft({
        page,
        basedOn: based,
        region: null,
        payload: payload('ready'),
        seen: null,
      });
      await queue.publish({ page, title: 'Plan', draftHead: based });
      await queue.saveDraft({
        page,
        basedOn: based,
        region: null,
        payload: payload('more'),
        seen: ready,
      });
      // The draft as it stood lands, but its answer is lost.
      const path = pageRoutes.saveDraft.path.replace(':pageId', page.pageId);
      expect(await queue.send(losing(path)), then).toBe('offline');
      const landed = await head();
      expect(landed, then).not.toBe(based);
      // Tried again, the page is out of reach for a while, which the server
      // checks before whether it landed: it stops, its ID kept.
      expect(await queue.send(failing(path, 'not-found', 404)), then).toBe('sent');
      const publish = (await queue.entries()).find((entry) => entry.kind === 'publish');
      expect(publish, then).toMatchObject({
        failure: { kind: 'gone' },
        sending: { revisionId: landed },
      });
      if (then === 'tried again') {
        expect(await queue.retryPublish(page.pageId, ready), then).toBe(true);
      } else {
        await queue.discard({ kind: 'publish', id: page.pageId });
      }
      // Its draft lands as itself, never as a conflict with its own, and what was typed after goes on top.
      expect(await queue.send(ctx), then).toBe('sent');
      expect(await queue.entries(), then).toEqual([]);
      if (then === 'tried again') {
        expect(await published(ctx, page), then).toEqual({ markdown: 'ready', count: 1 });
      }
      const now = await draft();
      expect(now.markdown, then).toBe('more');
      expect(now.basedOn, then).toBe(landed);
    }
  });

  it('keep a publish’s draft try listed as not landed while an earlier save of it may still commit, to land as itself (#1165)', async () => {
    const { ctx, person, queue, page, based, head, draft, payload } = await device();
    const ready = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('ready'),
      seen: null,
    });
    await queue.publish({ page, title: 'Plan', draftHead: based });
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('more'),
      seen: ready,
    });
    const path = pageRoutes.saveDraft.path.replace(':pageId', page.pageId);
    // Its first save gets no answer while the server is still saving it.
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let late: Promise<Response> | undefined;
    const slow: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          if (init?.method === 'POST' && new URL(url, 'http://app').pathname === path && !late) {
            late = gate.then(() => person.browser.fetch(url, init));
            throw new TypeError('Lost');
          }
          return person.browser.fetch(url, init);
        },
      }),
    };
    expect(await queue.send(slow)).toBe('offline');
    const waiting = (await queue.entries()).find((entry) => entry.kind === 'publish');
    const attempt = waiting?.kind === 'publish' ? waiting.sending?.revisionId : undefined;
    expect(attempt).toBeDefined();
    // Tried again, a proxy's page answers it, and the listing, read before
    // the first save commits, doesn't have it: stopped, its ID kept.
    const proxied: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) =>
          init?.method === 'POST' && new URL(url, 'http://app').pathname === path
            ? new Response('<html>Too large</html>', {
                status: 413,
                headers: { 'content-type': 'text/html' },
              })
            : person.browser.fetch(url, init),
      }),
    };
    expect(await queue.send(proxied)).toBe('sent');
    const stopped = (await queue.entries()).find((entry) => entry.kind === 'publish');
    expect(stopped).toMatchObject({
      failure: { kind: 'refused' },
      sending: { revisionId: attempt },
    });
    // The first save commits after all.
    release();
    expect((await late)?.ok).toBe(true);
    expect(await head()).toBe(attempt);
    // Tried again: it lands as itself, is published, and what was typed after goes on top.
    expect(await queue.retryPublish(page.pageId, ready)).toBe(true);
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(await published(ctx, page)).toEqual({ markdown: 'ready', count: 1 });
    const now = await draft();
    expect(now.markdown).toBe('more');
    expect(now.basedOn).toBe(attempt);
  });

  it('leave a publish pressed again while its draft’s unreadable answer is checked as it is (#1136)', async () => {
    const { ctx, person, queue, page, based, payload } = await device();
    const ready = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('ready'),
      seen: null,
    });
    await queue.publish({ page, title: 'Plan', draftHead: based });
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('more'),
      seen: ready,
    });
    const path = pageRoutes.saveDraft.path.replace(':pageId', page.pageId);
    const listing = pageRoutes.fetchRevisions.path;
    // A proxy's page answers its draft, and while the server is asked
    // whether that landed, the person presses Publish again.
    let attempt: string | undefined;
    let pressed = false;
    const proxied: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          const at = new URL(url, 'http://app').pathname;
          if (init?.method === 'POST' && at === path && !attempt) {
            const publish = (await queue.entries()).find((entry) => entry.kind === 'publish');
            attempt = publish?.kind === 'publish' ? publish.sending?.revisionId : undefined;
            return new Response('<html>Too large</html>', {
              status: 413,
              headers: { 'content-type': 'text/html' },
            });
          }
          if (init?.method === 'POST' && at === listing && attempt && !pressed) {
            const { ids } = JSON.parse(init.body as string) as { ids: string[] };
            if (ids.includes(attempt)) {
              pressed = true;
              await queue.publish({ page, title: 'Plan', draftHead: based });
            }
          }
          return person.browser.fetch(url, init);
        },
      }),
    };
    await queue.send(proxied);
    expect(pressed).toBe(true);
    // The publish pressed again isn't stopped for the one it took the place of.
    const publish = (await queue.entries()).find((entry) => entry.kind === 'publish');
    expect(publish?.failure ?? null).toBeNull();
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(await published(ctx, page)).toMatchObject({ markdown: 'more' });
  });

  it('land a publish’s draft whose answer couldn’t be read as itself, once the server lists it (#1136)', async () => {
    for (const lost of [false, true]) {
      const { ctx, person, queue, page, based, draft, losing, payload } = await device();
      const ready = await queue.saveDraft({
        page,
        basedOn: based,
        region: null,
        payload: payload('ready'),
        seen: null,
      });
      await queue.publish({ page, title: 'Plan', draftHead: based });
      await queue.saveDraft({
        page,
        basedOn: based,
        region: null,
        payload: payload('more'),
        seen: ready,
      });
      const path = pageRoutes.saveDraft.path.replace(':pageId', page.pageId);
      const label = lost ? 'a proxy’s page after a lost answer' : 'a success it couldn’t read';
      // Its answer garbled, its request landed, once: what goes after is answered.
      let garbled = 0;
      let sending: ClientContext = {
        ...ctx,
        api: createApiClient({
          fetch: async (url, init) => {
            const answer = await person.browser.fetch(url, init);
            const at = new URL(url, 'http://app').pathname;
            if (init?.method === 'POST' && at === path && garbled++ === 0) {
              return new Response('{"half', { headers: { 'content-type': 'application/json' } });
            }
            return answer;
          },
        }),
      };
      if (lost) {
        // Landed, its answer lost, then tried again under its ID, a proxy
        // answers with a page of its own, once.
        expect(await queue.send(losing(path))).toBe('offline');
        let proxied = 0;
        sending = {
          ...ctx,
          api: createApiClient({
            fetch: async (url, init) =>
              init?.method === 'POST' &&
              new URL(url, 'http://app').pathname === path &&
              proxied++ === 0
                ? new Response('<html>Too large</html>', {
                    status: 413,
                    headers: { 'content-type': 'text/html' },
                  })
                : person.browser.fetch(url, init),
          }),
        };
      }
      // Landed: published as itself, and what was typed after on top, never
      // met as a conflict with its own draft.
      expect(await queue.send(sending), label).toBe('sent');
      expect(await queue.send(ctx), label).toBe('sent');
      expect(await queue.entries(), label).toEqual([]);
      expect(await published(ctx, page), label).toEqual({ markdown: 'ready', count: 1 });
      const now = await draft();
      expect(now.markdown, label).toBe('more');
      expect(now.basedOn, label).not.toBe(based);
    }
  });

  it('keep a publish’s draft whose answer couldn’t be read waiting under its ID while the server can’t be asked (#1136)', async () => {
    // The listing that would say whether it landed: unanswered, refused for
    // now, failing at the server, or answered by a proxy's login page.
    // Answered, the app may be online still, so the send asks to go again (#1584).
    const listings = [
      [
        () => {
          throw new TypeError('Lost');
        },
        'offline',
      ],
      [
        () =>
          Response.json(
            { error: { code: 'rate-limited', message: 'Too many requests' } },
            { status: 429, headers: { 'retry-after': '7' } },
          ),
        { later: 7_000 },
      ],
      [
        () => Response.json({ error: { code: 'internal', message: 'Failed' } }, { status: 500 }),
        { later: 30_000 },
      ],
      // A proxy's login page, which every request of the person's meets.
      [
        () => new Response('<html>Sign in</html>', { headers: { 'content-type': 'text/html' } }),
        { later: 30_000 },
      ],
    ] as const;
    for (const [n, [answer, ends]] of listings.entries()) {
      const label = String(n);
      const { ctx, person, queue, page, based, payload } = await device();
      const ready = await queue.saveDraft({
        page,
        basedOn: based,
        region: null,
        payload: payload('ready'),
        seen: null,
      });
      await queue.publish({ page, title: 'Plan', draftHead: based });
      await queue.saveDraft({
        page,
        basedOn: based,
        region: null,
        payload: payload('more'),
        seen: ready,
      });
      const path = pageRoutes.saveDraft.path.replace(':pageId', page.pageId);
      const listing = pageRoutes.fetchRevisions.path;
      // Its answer garbled, its request landed; the listing asked after it
      // answers as this case says (its base is opened through the listing
      // too, before).
      let garbled = false;
      let checks = 0;
      const waiting: ClientContext = {
        ...ctx,
        api: createApiClient({
          fetch: async (url, init) => {
            const at = new URL(url, 'http://app').pathname;
            if (init?.method === 'POST' && at === listing && garbled) {
              checks += 1;
              return answer();
            }
            const reply = await person.browser.fetch(url, init);
            if (init?.method === 'POST' && at === path) {
              garbled = true;
              return new Response('{"half', { headers: { 'content-type': 'application/json' } });
            }
            return reply;
          },
        }),
      };
      expect(await queue.send(waiting), label).toEqual(ends);
      expect(checks, label).toBe(1);
      const publish = (await queue.entries()).find((entry) => entry.kind === 'publish');
      expect(publish, label).toMatchObject({
        failure: null,
        sending: { revisionId: expect.any(String) },
      });
      // Tried again: the server answers it as a replay, and it is published.
      const undo = clockAhead(31_000);
      expect(await queue.send(ctx).finally(undo), label).toBe('sent');
      expect(await queue.entries(), label).toEqual([]);
      expect(await published(ctx, page), label).toEqual({ markdown: 'ready', count: 1 });
    }
  });

  it('send nothing of a publish’s draft whose change was discarded, before or after it failed, once the publish is dismissed (#1083)', async () => {
    const cases = [
      'after it failed',
      'while it went',
      'while its answer is lost',
      'while its answer is lost, sent again before it is dismissed',
      'by an older app, while its answer is lost',
    ] as const;
    for (const when of cases) {
      const { ctx, person, store, queue, page, based, draft, payload } = await device();
      const listed = new Set((await store.queue.list()).map((item) => item.name));
      const ready = await queue.saveDraft({
        page,
        basedOn: based,
        region: null,
        payload: payload('ready'),
        seen: null,
      });
      const change = (await store.queue.list())
        .map((item) => item.name)
        .filter((name) => !listed.has(name));
      await queue.publish({ page, title: 'Plan', draftHead: based });
      await queue.saveDraft({
        page,
        basedOn: based,
        region: null,
        payload: payload('more'),
        seen: ready,
      });
      // The person discards the change and writes anew; an older app's
      // discard leaves its publish as it was.
      const anew = async () => {
        if (when.startsWith('by an older app')) await store.queue.remove(change);
        else {
          await queue.discard({ kind: 'page', id: page.pageId });
          // The publish stops with it, nothing of its draft left.
          const publish = (await queue.entries()).find((entry) => entry.kind === 'publish');
          expect(publish, when).toMatchObject({ draft: null, draftHead: null, sending: null });
          expect(publish?.failure, when).toMatchObject({ kind: 'refused' });
        }
        await queue.saveDraft({
          page,
          basedOn: based,
          region: null,
          payload: payload('anew'),
          seen: null,
        });
      };
      // The publish's draft fails to save, as by a server failure (500) or
      // an answer lost before the server, so it may have landed for all the
      // device knows, though it didn't.
      const path = pageRoutes.saveDraft.path.replace(':pageId', page.pageId);
      let tries = 0;
      const failing: ClientContext = {
        ...ctx,
        api: createApiClient({
          fetch: async (url, init) => {
            if (init?.method !== 'POST' || new URL(url, 'http://app').pathname !== path) {
              return person.browser.fetch(url, init);
            }
            if (when === 'while it went' && tries++ === 0) await anew();
            if (when.includes('while its answer is lost') && tries++ === 0) {
              throw new TypeError('Lost');
            }
            return Response.json(
              { error: { code: 'internal', message: 'Failed' } },
              { status: 500 },
            );
          },
        }),
      };
      // Refused, the app may be online still, so the send asks to go again (#1584).
      const lost = when.includes('while its answer is lost');
      expect(await queue.send(failing), when).toEqual(lost ? 'offline' : { later: 30_000 });
      // Failed, it waits, its ID kept, for all it knows it may have landed.
      if (when === 'after it failed') {
        const publish = (await queue.entries()).find((entry) => entry.kind === 'publish');
        expect(publish, when).toMatchObject({
          failure: null,
          sending: { revisionId: expect.any(String) },
        });
      }
      if (when !== 'while it went') await anew();
      // Sent again, failing, before the person dismisses the publish.
      if (when.endsWith('dismissed')) await queue.send(failing);
      await queue.discard({ kind: 'publish', id: page.pageId });
      for (const entry of await queue.entries()) await queue.retry(entry);

      const undo = clockAhead(31_000);
      expect(await queue.send(ctx).finally(undo), when).toBe('sent');
      expect(await queue.entries(), when).toEqual([]);
      // Only what was written anew went, on the base it was written on.
      const now = await draft();
      expect(now.markdown, when).toBe('anew');
      expect(now.basedOn, when).toBe(based);
      expect(await published(ctx, page), when).toBeNull();
    }
  });

  it('send nothing of a publish’s draft withdrawn while its files went up (#1132)', async () => {
    const { ctx, person, queue, page, based, head, payload, attach } = await device();
    const ref = await attach('one.txt');
    const ready = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: { ...payload('with a file'), attachments: [ref] },
      seen: null,
    });
    await queue.publish({ page, title: 'Plan', draftHead: based });
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('more'),
      seen: ready,
    });
    // As its file goes up, answered, the person discards the change and dismisses the publish.
    let withdrawn = false;
    const withdrawing: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          const answer = await person.browser.fetch(url, init);
          const at = new URL(url, 'http://app');
          if (init?.method === 'PUT' && at.pathname.endsWith('/blobs') && !withdrawn) {
            withdrawn = true;
            await queue.discard({ kind: 'page', id: page.pageId });
            await queue.discard({ kind: 'publish', id: page.pageId });
          }
          return answer;
        },
      }),
    };
    expect(await queue.send(withdrawing)).toBe('sent');
    expect(withdrawn).toBe(true);
    expect(await queue.entries()).toEqual([]);
    // Nothing of it saved, nor published.
    expect(await head()).toBe(based);
    expect((await pages.loadPage(ctx, page.pageId)).heads.publishedHead).toBeNull();
  });

  it('send nothing of a publish’s fresh draft try dismissed while its files went up, the change alone after (#1132)', async () => {
    const { ctx, person, queue, page, based, draft, payload, attach } = await device();
    const ref = await attach('one.txt');
    const ready = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: { ...payload('with a file'), attachments: [ref] },
      seen: null,
    });
    await queue.publish({ page, title: 'Plan', draftHead: based });
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('more'),
      seen: ready,
    });
    // As its file goes up, answered, the person dismisses the publish only:
    // its try, recorded just now, goes onto the page's change.
    let dismissed = false;
    const dismissing: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          const answer = await person.browser.fetch(url, init);
          const at = new URL(url, 'http://app');
          if (init?.method === 'PUT' && at.pathname.endsWith('/blobs') && !dismissed) {
            dismissed = true;
            await queue.discard({ kind: 'publish', id: page.pageId });
          }
          return answer;
        },
      }),
    };
    expect(await queue.send(dismissing)).toBe('sent');
    expect(dismissed).toBe(true);
    expect(await queue.entries()).toEqual([]);
    // What was typed after went alone, on its base: nothing of the dismissed draft before it.
    const now = await draft();
    expect(now.markdown).toBe('more');
    expect(now.basedOn).toBe(based);
    expect((await pages.loadPage(ctx, page.pageId)).heads.publishedHead).toBeNull();
  });

  it('let go of a publish’s draft try refused as signed out on its first go, so a dismissal hands nothing on (#1122)', async () => {
    const { ctx, queue, page, based, draft, failing, payload } = await device();
    const ready = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('ready'),
      seen: null,
    });
    await queue.publish({ page, title: 'Plan', draftHead: based });
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('more'),
      seen: ready,
    });
    // Its first try is refused as signed out, which the server says before
    // it checks for a replay: it never landed.
    const path = pageRoutes.saveDraft.path.replace(':pageId', page.pageId);
    expect(await queue.send(failing(path, 'unauthenticated', 401))).toBe('offline');
    const publish = (await queue.entries()).find((entry) => entry.kind === 'publish');
    expect(publish).toMatchObject({ failure: null, sending: null });

    // Dismissed: what was typed after goes on its own, with no extra version before it.
    await queue.discard({ kind: 'publish', id: page.pageId });
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    const now = await draft();
    expect(now.markdown).toBe('more');
    expect(now.basedOn).toBe(based);
  });

  it('stop a publish of a page changed meanwhile, or given a public link, with why', async () => {
    const { ctx, queue, page, based } = await device();
    await queue.publish({ page, title: 'Plan', draftHead: based });
    // Meanwhile, from another device.
    await pages.editDraft(ctx, page, { markdown: 'someone else’s words' });
    expect(await queue.send(ctx)).toBe('sent');
    expect((await queue.entries())[0]?.failure).toMatchObject({
      kind: 'refused',
      message: expect.stringContaining('changed after you pressed Publish'),
    });
    expect(await published(ctx, page)).toBeNull();
    await queue.discard({ kind: 'publish', id: page.pageId });

    // Changed meanwhile, its draft comes back as a conflict, and the publish stops too.
    const head = (await pages.loadPage(ctx, page.pageId)).heads.draftHead;
    if (!head) throw new Error('No draft');
    await queue.saveDraft({
      page,
      basedOn: head,
      region: null,
      payload: newPayload({ title: 'Plan', markdown: 'mine' }),
      seen: null,
    });
    await queue.publish({ page, title: 'Plan', draftHead: head });
    await pages.editDraft(ctx, page, { markdown: 'theirs' });
    expect(await queue.send(ctx)).toBe('sent');
    expect((await queue.entries()).map((entry) => [entry.kind, entry.failure?.kind])).toEqual([
      ['page', 'conflict'],
      ['publish', 'refused'],
    ]);
    expect(await published(ctx, page)).toBeNull();
    await queue.discard({ kind: 'page', id: page.pageId });
    await queue.discard({ kind: 'publish', id: page.pageId });

    await pages.publishPage(ctx, page);
    await links.turnOn(ctx, page.pageId);
    const now = (await pages.loadPage(ctx, page.pageId)).heads.draftHead;
    if (!now) throw new Error('No draft');
    await queue.publish({ page, title: 'Plan', draftHead: now });
    expect(await queue.send(ctx)).toBe('sent');
    expect((await queue.entries())[0]?.failure).toMatchObject({
      kind: 'refused',
      message: expect.stringContaining('public link'),
    });
    expect((await published(ctx, page))?.count).toBe(1);
  });

  /** `ctx`, running `then` once, as its first request to `path` goes, answered as `answer` says. */
  const meeting = (
    { ctx, person }: Pick<Awaited<ReturnType<typeof device>>, 'ctx' | 'person'>,
    path: string,
    then: () => Promise<void>,
    answer: (real: () => Promise<Response>) => Promise<Response> = (real) => real(),
  ) => {
    const asked: string[] = [];
    let met = false;
    const meets: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          const at = new URL(url, 'http://app').pathname;
          asked.push(at);
          const real = () => person.browser.fetch(url, init);
          if (at !== path || met) return real();
          met = true;
          await then();
          return answer(real);
        },
      }),
    };
    return { ctx: meets, asked, met: () => met };
  };
  const publishPath = (page: pages.PageRef) =>
    pageRoutes.publish.path.replace(':pageId', page.pageId);
  const linksPath = (page: pages.PageRef) =>
    publicLinkRoutes.list.path.replace(':spaceId', page.spaceId);

  it('cancel a publish being got ready, sending nothing of it, and never one whose request went (#1310)', async () => {
    const cancel = (queue: Awaited<ReturnType<typeof device>>['queue'], page: pages.PageRef) =>
      queue.cancelPublish(page.pageId);
    const early = await device();
    await early.queue.publish({ page: early.page, title: 'Plan', draftHead: early.based });
    const ready = meeting(early, linksPath(early.page), () => cancel(early.queue, early.page));
    expect(await early.queue.send(ready.ctx)).toBe('sent');
    expect(ready.met()).toBe(true);
    expect(ready.asked).not.toContain(publishPath(early.page));
    expect(await early.queue.entries()).toEqual([]);

    const late = await device();
    await late.queue.publish({ page: late.page, title: 'Plan', draftHead: late.based });
    const going = meeting(late, publishPath(late.page), async () => {
      await expect(cancel(late.queue, late.page)).rejects.toBeInstanceOf(PublishSending);
    });
    expect(await late.queue.send(going.ctx)).toBe('sent');
    expect(going.met()).toBe(true);
    expect(await late.queue.entries()).toEqual([]);
    expect(await published(late.ctx, late.page)).toMatchObject({ count: 1 });
    // Pressed just after it went, as before the page shows that: not cancelled either.
    await expect(cancel(late.queue, late.page)).rejects.toBeInstanceOf(PublishSending);

    // Its answer lost, it may be on the server: only the next send says.
    const { ctx, queue, page, based, losing } = await device();
    await queue.publish({ page, title: 'Plan', draftHead: based });
    expect(await queue.send(losing(publishPath(page)))).toBe('offline');
    await expect(queue.discard({ kind: 'publish', id: page.pageId })).rejects.toBeInstanceOf(
      PublishSending,
    );
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(await published(ctx, page)).toMatchObject({ count: 1 });
  });

  it('let go of a publish whose request never went, or was refused as signed out (#1310)', async () => {
    const lost = () => Promise.reject(new TypeError('Lost'));
    const signedOut = async () =>
      Response.json({ error: { code: 'unauthenticated', message: 'Sign in' } }, { status: 401 });
    for (const [path, answer] of [
      [linksPath, lost],
      [publishPath, signedOut],
    ] as const) {
      const on = await device();
      const { ctx, queue, page, based } = on;
      await queue.publish({ page, title: 'Plan', draftHead: based });
      const failing = meeting(on, path(page), async () => {}, answer);
      expect(await queue.send(failing.ctx)).toBe('offline');
      expect(failing.met()).toBe(true);
      expect(await queue.entries()).toMatchObject([
        { kind: 'publish', failure: null, sending: null },
      ]);
      await queue.discard({ kind: 'publish', id: page.pageId });
      expect(await queue.send(ctx)).toBe('sent');
      expect(await published(ctx, page)).toBeNull();
    }
  });

  it('cancel a publish whose session locked as it was got ready (#1310)', async () => {
    const on = await device();
    const { person, store, ctx, queue, page, based } = on;
    await queue.publish({ page, title: 'Plan', draftHead: based });
    const locking = meeting(on, linksPath(page), async () => queue.close());
    expect(await queue.send(locking.ctx)).toBe('offline');
    expect(locking.asked).not.toContain(publishPath(page));
    // Unlocked again, still offline.
    const again = (await openSession(person.api, person.vault, { content: store })).keptContent;
    if (!again) throw new Error('The session keeps nothing');
    await again.queue.discard({ kind: 'publish', id: page.pageId });
    expect(await again.queue.entries()).toEqual([]);
    expect(await published(ctx, page)).toBeNull();
  });

  it('keep a publish whose try this device couldn’t record waiting, unsent, to go next (#1310)', async () => {
    const on = await device();
    const { store, ctx, queue, page, based } = on;
    await queue.publish({ page, title: 'Plan', draftHead: based });
    const write = store.queue.write;
    const failing = meeting(on, linksPath(page), async () => {
      store.queue.write = async () => {
        store.queue.write = write;
        throw new Error('Storage failed');
      };
    });
    expect(await queue.send(failing.ctx)).toBe('offline');
    expect(failing.asked).not.toContain(publishPath(page));
    expect(await queue.entries()).toMatchObject([
      { kind: 'publish', failure: null, sending: null },
    ]);
    expect(await queue.send(ctx)).toBe('sent');
    expect(await published(ctx, page)).toMatchObject({ count: 1 });
  });

  // Answers that don't say what was asked, and how a send ends with each. The
  // app stays online for all but the first, so nothing but the outcome starts
  // the next send.
  const refusal = (status: number, code: string, headers = {}) =>
    Response.json({ error: { code, message: 'Later' } }, { status, headers });
  const UNSAID = [
    [() => Promise.reject(new TypeError('No answer')), 'offline'],
    [async () => refusal(429, 'rate-limited', { 'retry-after': '7' }), { later: 7_000 }],
    [async () => refusal(503, 'internal'), { later: 30_000 }],
    // A proxy's: its page, its own JSON, and its limit on the whole site.
    [async () => new Response('<html>Sign in</html>'), { later: 30_000 }],
    [async () => Response.json({ message: 'Bad gateway' }, { status: 502 }), { later: 30_000 }],
    [
      async () =>
        new Response('<html>Slow down</html>', { status: 429, headers: { 'retry-after': '70' } }),
      { later: 70_000 },
    ],
  ] as const;

  // Answers in place of the server's to a publish it took, or never got.
  const rewritten = () =>
    new Response('{"half', { headers: { 'content-type': 'application/json' } });
  const failed = () =>
    Response.json({ error: { code: 'internal', message: 'It failed' } }, { status: 500 });

  it('take a publish whose answer couldn’t be read, or said the server failed, as done once the page has it (#1550)', async () => {
    for (const answer of [rewritten, failed]) {
      const on = await device();
      const { ctx, queue, page, based } = on;
      await queue.publish({ page, title: 'Plan', draftHead: based });
      const lost = meeting(
        on,
        publishPath(page),
        async () => {},
        async (real) => {
          await real();
          return answer();
        },
      );
      expect(await queue.send(lost.ctx)).toBe('sent');
      expect(lost.met()).toBe(true);
      expect(await queue.entries()).toEqual([]);
      expect(await published(ctx, page)).toMatchObject({ count: 1 });
    }
  });

  it('stop a publish the page doesn’t have, keeping its ID, so pressed again it never publishes twice (#1550)', async () => {
    for (const answer of [rewritten, failed]) {
      for (const late of [false, true]) {
        const on = await device();
        const { ctx, queue, page, based } = on;
        await queue.publish({ page, title: 'Plan', draftHead: based });
        // Its request goes on under way, landing only after the page is read.
        let land: () => Promise<unknown> = async () => {};
        const refused = meeting(
          on,
          publishPath(page),
          async () => {},
          async (real) => {
            land = real;
            return answer();
          },
        );
        expect(await queue.send(refused.ctx)).toBe('sent');
        const [stopped] = await queue.entries();
        expect(stopped).toMatchObject({ kind: 'publish', failure: { kind: 'refused' } });
        const tried = stopped?.kind === 'publish' && stopped.sending?.revisionId;
        expect(tried).toBeTruthy();
        expect(await published(ctx, page)).toBeNull();

        if (late) await land();
        await queue.publish({ page, title: 'Plan', draftHead: based });
        expect(await queue.send(ctx)).toBe('sent');
        expect(await queue.entries()).toEqual([]);
        expect(await published(ctx, page)).toMatchObject({ count: 1 });
        expect((await pages.loadPage(ctx, page.pageId)).heads.publishedHead).toBe(tried);
      }
    }
  });

  it('take a publish sent again as done where the first lands just before it, and say so if it was unpublished since (#1550)', async () => {
    for (const unpublished of [false, true]) {
      const on = await device();
      const { ctx, queue, page, based } = on;
      await queue.publish({ page, title: 'Plan', draftHead: based });
      let land: () => Promise<unknown> = async () => {};
      const first = meeting(
        on,
        publishPath(page),
        async () => {},
        async (real) => {
          land = real;
          throw new TypeError('Lost');
        },
      );
      expect(await queue.send(first.ctx)).toBe('offline');
      // Sent again under its ID, which the server has by then.
      const second = meeting(on, publishPath(page), async () => {
        await land();
        if (!unpublished) return;
        const { heads, permissionVersion } = await pages.loadPage(ctx, page.pageId);
        await pages.unpublishPage(ctx, page, {
          permissionVersion,
          publishedHead: heads.publishedHead!,
        });
      });
      expect(await queue.send(second.ctx)).toBe('sent');
      expect(second.met()).toBe(true);
      if (!unpublished) {
        expect(await queue.entries()).toEqual([]);
        expect(await published(ctx, page)).toMatchObject({ count: 1 });
        continue;
      }
      expect(await queue.entries()).toMatchObject([
        {
          kind: 'publish',
          sending: null,
          failure: {
            kind: 'refused',
            message: expect.stringContaining('changed after you pressed Publish'),
          },
        },
      ]);
      // Pressed again, it is a publish of its own.
      await queue.publish({ page, title: 'Plan', draftHead: based });
      expect(await queue.send(ctx)).toBe('sent');
      expect(await queue.entries()).toEqual([]);
      expect(await published(ctx, page)).not.toBeNull();
    }
  });

  it('keep a publish waiting under its ID while the server doesn’t say whether it landed, then ask again (#1550)', async () => {
    // Neither the listing of its version, read first, nor the page's heads.
    for (const asked of ['listing', 'heads'] as const) {
      for (const [check, outcome] of UNSAID) {
        const { ctx, person, queue, page, based } = await device();
        await queue.publish({ page, title: 'Plan', draftHead: based });
        const path =
          asked === 'listing'
            ? pageRoutes.fetchRevisions.path
            : pageRoutes.getPage.path.replace(':pageId', page.pageId);
        let went = false;
        let reads = 0;
        const blind: ClientContext = {
          ...ctx,
          api: createApiClient({
            fetch: async (url, init) => {
              const at = new URL(url, 'http://app').pathname;
              if (went && at === path) {
                reads += 1;
                return check();
              }
              const answer = await person.browser.fetch(url, init);
              if (at !== publishPath(page)) return answer;
              went = true;
              return rewritten();
            },
          }),
        };
        // Asked once each time, though the retry asks before it sends.
        for (const ahead of [0, 100_000]) {
          reads = 0;
          const back = clockAhead(ahead);
          expect(await queue.send(blind).finally(back)).toEqual(outcome);
          expect(reads).toBe(1);
          expect(await queue.entries()).toMatchObject([
            { kind: 'publish', failure: null, sending: { revisionId: expect.any(String) } },
          ]);
        }
        const back = clockAhead(200_000);
        expect(await queue.send(ctx).finally(back)).toBe('sent');
        expect(await queue.entries()).toEqual([]);
        expect(await published(ctx, page)).toMatchObject({ count: 1 });
      }
    }
  });

  it('take a publish as done once the page has it, reading its heads once (#1550)', async () => {
    const on = await device();
    const { ctx, person, queue, page, based } = on;
    await queue.publish({ page, title: 'Plan', draftHead: based });
    const lost = meeting(
      on,
      publishPath(page),
      async () => {},
      async (real) => {
        await real();
        throw new TypeError('Lost');
      },
    );
    expect(await queue.send(lost.ctx)).toBe('offline');
    // The connection goes right after the heads said so.
    let reads = 0;
    const dropping: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          if (reads > 0) throw new TypeError('No answer');
          const heads = pageRoutes.getPage.path.replace(':pageId', page.pageId);
          if (new URL(url, 'http://app').pathname === heads) reads += 1;
          return person.browser.fetch(url, init);
        },
      }),
    };
    expect(await queue.send(dropping)).toBe('sent');
    expect(reads).toBe(1);
    expect(await queue.entries()).toEqual([]);
    expect(await published(ctx, page)).toMatchObject({ count: 1 });
  });

  it('take a publish as done that lands between an empty listing and the page’s heads (#1550)', async () => {
    // After an answer that couldn't be read, and as a retry asks.
    for (const answer of [
      rewritten,
      () => {
        throw new TypeError('Lost');
      },
    ]) {
      const { ctx, person, queue, page, based } = await device();
      await queue.publish({ page, title: 'Plan', draftHead: based });
      let land: (() => Promise<unknown>) | null = null;
      let landed = false;
      const slow: ClientContext = {
        ...ctx,
        api: createApiClient({
          fetch: async (url, init) => {
            const at = new URL(url, 'http://app').pathname;
            if (at === publishPath(page)) {
              if (land) throw new Error('Sent twice');
              land = () => person.browser.fetch(url, init);
              return answer();
            }
            const said = await person.browser.fetch(url, init);
            if (land && !landed && at === pageRoutes.fetchRevisions.path) {
              landed = true;
              await land();
            }
            return said;
          },
        }),
      };
      if (answer !== rewritten) expect(await queue.send(slow)).toBe('offline');
      expect(await queue.send(slow)).toBe('sent');
      expect(landed).toBe(true);
      expect(await queue.entries()).toEqual([]);
      expect(await published(ctx, page)).toMatchObject({ count: 1 });
    }
  });

  it('settle a publish answered by a proxy for a server that is down as the page says, or send it again (#1550)', async () => {
    const down = () => Response.json({ message: 'Bad gateway' }, { status: 502 });
    for (const landed of [true, false]) {
      const on = await device();
      const { ctx, queue, page, based } = on;
      await queue.publish({ page, title: 'Plan', draftHead: based });
      const proxied = meeting(
        on,
        publishPath(page),
        async () => {},
        async (real) => {
          if (landed) await real();
          return down();
        },
      );
      expect(await queue.send(proxied.ctx)).toEqual(landed ? 'sent' : { later: 30_000 });
      if (!landed) {
        const back = clockAhead(100_000);
        expect(await queue.send(ctx).finally(back)).toBe('sent');
      }
      expect(await queue.entries()).toEqual([]);
      expect(await published(ctx, page)).toMatchObject({ count: 1 });
    }
  });

  it('take a publish as done that lands while its retry asks the server for it (#1550)', async () => {
    const on = await device();
    const { ctx, queue, page, based } = on;
    await queue.publish({ page, title: 'Plan', draftHead: based });
    let land: () => Promise<unknown> = async () => {};
    const lost = meeting(
      on,
      publishPath(page),
      async () => {},
      async (real) => {
        land = real;
        throw new TypeError('Lost');
      },
    );
    expect(await queue.send(lost.ctx)).toBe('offline');
    const landing = meeting(on, pageRoutes.fetchRevisions.path, async () => void (await land()));
    expect(await queue.send(landing.ctx)).toBe('sent');
    expect(landing.met()).toBe(true);
    expect(await queue.entries()).toEqual([]);
    expect(await published(ctx, page)).toMatchObject({ count: 1 });
  });

  it('let go of the ID of a publish unpublished before its unreadable answer came, so the next press publishes (#1550)', async () => {
    const on = await device();
    const { ctx, queue, page, based } = on;
    await queue.publish({ page, title: 'Plan', draftHead: based });
    const slow = meeting(
      on,
      publishPath(page),
      async () => {},
      async (real) => {
        await real();
        const { heads, permissionVersion } = await pages.loadPage(ctx, page.pageId);
        await pages.unpublishPage(ctx, page, {
          permissionVersion,
          publishedHead: heads.publishedHead!,
        });
        return rewritten();
      },
    );
    expect(await queue.send(slow.ctx)).toBe('sent');
    expect(await queue.entries()).toMatchObject([
      {
        kind: 'publish',
        sending: null,
        failure: { message: expect.stringContaining('changed after you pressed Publish') },
      },
    ]);
    await queue.publish({ page, title: 'Plan', draftHead: based });
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(await published(ctx, page)).not.toBeNull();
  });

  it('get nothing of a publish ready again that landed and was unpublished before it could tell (#1550)', async () => {
    const on = await device();
    const { ctx, queue, page, based } = on;
    await queue.publish({ page, title: 'Plan', draftHead: based });
    const lost = meeting(
      on,
      publishPath(page),
      async () => {},
      async (real) => {
        await real();
        throw new TypeError('Lost');
      },
    );
    expect(await queue.send(lost.ctx)).toBe('offline');
    const { heads, permissionVersion } = await pages.loadPage(ctx, page.pageId);
    await pages.unpublishPage(ctx, page, {
      permissionVersion,
      publishedHead: heads.publishedHead!,
    });
    const later = meeting(on, publishPath(page), async () => {});
    expect(await queue.send(later.ctx)).toBe('sent');
    expect(later.met()).toBe(false);
    expect(await queue.entries()).toMatchObject([
      {
        kind: 'publish',
        sending: null,
        failure: { message: expect.stringContaining('changed after you pressed Publish') },
      },
    ]);
    expect(await published(ctx, page)).toBeNull();
  });

  it('send no publish of a page deleted here while the publish was got ready (#1310)', async () => {
    const on = await device();
    const { queue, page, based, spaceId } = on;
    await queue.publish({ page, title: 'Plan', draftHead: based });
    const deleting = meeting(on, linksPath(page), async () => {
      await queue.delete({ spaceId, id: page.pageId, node: 'page', name: 'Plan' });
    });
    expect(await queue.send(deleting.ctx)).toBe('sent');
    expect(deleting.met()).toBe(true);
    expect(deleting.asked).not.toContain(publishPath(page));
    expect(await queue.entries()).toEqual([]);
  });

  it('leave a publish pressed again while the one it replaced is refused as it is, to publish next (#1156, #1195)', async () => {
    const { ctx, person, queue, page, based } = await device();
    await queue.publish({ page, title: 'Plan', draftHead: based });
    // While its publish request goes, someone saves over the page, and the
    // person, seeing that, presses Publish again: the server then refuses
    // the first, published on what was there before.
    const path = pageRoutes.publish.path.replace(':pageId', page.pageId);
    let again = false;
    const pressing: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          const at = new URL(url, 'http://app').pathname;
          if (init?.method === 'POST' && at === path && !again) {
            again = true;
            await pages.editDraft(ctx, page, { markdown: 'theirs' });
            const head = (await pages.loadPage(ctx, page.pageId)).heads.draftHead;
            if (!head) throw new Error('No draft');
            await queue.publish({ page, title: 'Plan', draftHead: head });
          }
          return person.browser.fetch(url, init);
        },
      }),
    };
    expect(await queue.send(pressing)).toBe('sent');
    expect(again).toBe(true);
    // The publish pressed again isn't stopped for the one it took the place of: it publishes.
    expect(await queue.entries()).toEqual([]);
    expect(await published(ctx, page)).toMatchObject({ markdown: 'theirs', count: 1 });
  });

  it('leave a publish pressed again while the one it replaced is checked for a public link as it is (#1195)', async () => {
    const { ctx, person, queue, page } = await device();
    await pages.publishPage(ctx, page);
    await links.turnOn(ctx, page.pageId);
    const head = (await pages.loadPage(ctx, page.pageId)).heads.draftHead;
    if (!head) throw new Error('No draft');
    await queue.publish({ page, title: 'Plan', draftHead: head });
    // As its public links are listed, the person turns the page's link off
    // and presses Publish again: the listing read still has the link.
    const listing = publicLinkRoutes.list.path.replace(':spaceId', page.spaceId);
    let again = false;
    const pressing: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          const at = new URL(url, 'http://app').pathname;
          const answer = await person.browser.fetch(url, init);
          if (at === listing && !again) {
            again = true;
            await links.turnOff(ctx, page.pageId);
            await queue.publish({ page, title: 'Plan', draftHead: head });
          }
          return answer;
        },
      }),
    };
    expect(await queue.send(pressing)).toBe('sent');
    expect(again).toBe(true);
    expect(await queue.entries()).toEqual([]);
    expect((await published(ctx, page))?.count).toBe(2);
  });

  it('leave a publish pressed again as its stale one is picked, its draft gone without it, as it is (#1195)', async () => {
    const { ctx, store, queue, page, based, payload } = await device();
    const listed = new Set((await store.queue.list()).map((item) => item.name));
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('ready'),
      seen: null,
    });
    const change = (await store.queue.list())
      .map((item) => item.name)
      .filter((name) => !listed.has(name));
    await queue.publish({ page, title: 'Plan', draftHead: based });
    // An older app sends the change without its publish, then, as the
    // publish is picked to send, the person presses Publish again, on what landed.
    await pages.saveDraft(ctx, { page, basedOn: based, payload: payload('ready') });
    await store.queue.remove(change);
    let again = false;
    const held = async () => {
      if (!again) {
        again = true;
        const head = (await pages.loadPage(ctx, page.pageId)).heads.draftHead;
        if (!head) throw new Error('No draft');
        await queue.publish({ page, title: 'Plan', draftHead: head });
      }
      return false;
    };
    expect(await queue.send(ctx, { held })).toBe('sent');
    expect(again).toBe(true);
    expect(await queue.entries()).toEqual([]);
    expect(await published(ctx, page)).toMatchObject({ markdown: 'ready' });
  });

  it('publish what was ticked only over the publication it was ticked on, and only as saved (#695)', async () => {
    const { ctx, queue, page, payload } = await device();
    await pages.publishPage(ctx, page);
    const { heads, permissionVersion } = await pages.loadPage(ctx, page.pageId);
    if (!heads.publishedHead || !heads.draftHead) throw new Error('Not published');
    const version = await queue.saveDraft({
      page,
      basedOn: heads.draftHead,
      region: null,
      payload: payload('- [x] milk'),
      seen: null,
    });
    // Saved into since, as by another tab: neither its publish nor its undo goes.
    const later = await queue.saveDraft({
      page,
      basedOn: heads.draftHead,
      region: null,
      payload: payload('- [x] milk\nmore'),
      seen: version,
    });
    const at = {
      page,
      title: 'Plan',
      draftHead: heads.draftHead,
      publishedOn: heads.publishedHead,
    };
    await expect(queue.publish({ ...at, version })).rejects.toThrow(/changed on this device/);
    await expect(queue.discard({ kind: 'page', id: page.pageId }, { version })).rejects.toThrow(
      /changed on this device/,
    );
    await queue.publish({ ...at, version: later });
    // Unpublished meanwhile: the draft goes, the publish stops rather than publish it again.
    await pages.unpublishPage(ctx, page, { publishedHead: heads.publishedHead, permissionVersion });
    expect(await queue.send(ctx)).toBe('sent');
    expect((await queue.entries()).map((entry) => [entry.kind, entry.failure?.kind])).toEqual([
      ['publish', 'refused'],
    ]);
    expect((await pages.loadPage(ctx, page.pageId)).heads.publishedHead).toBeNull();
  });

  it('save what was ticked with its publish at once, saying what it ticked, and undo both only as they were (#700)', async () => {
    const { ctx, queue, page, based, payload } = await device();
    await pages.saveDraft(ctx, {
      page,
      basedOn: based,
      payload: payload('- [ ] milk\n- [ ] bread'),
    });
    await pages.publishPage(ctx, page);
    const { heads } = await pages.loadPage(ctx, page.pageId);
    const { publishedHead, draftHead } = heads;
    if (!publishedHead || !draftHead) throw new Error('Not published');
    const save = (markdown: string, seen: number | null) => ({
      page,
      basedOn: draftHead,
      region: null,
      payload: payload(markdown),
      seen,
    });
    const order = {
      page,
      title: 'Plan',
      draftHead: draftHead,
      publishedOn: publishedHead,
      change: { ticked: 1, unticked: 0, properties: [] },
    };
    const version = await queue.saveTicked(save('- [x] milk\n- [ ] bread', null), order);
    const kinds = async () => (await queue.entries()).map((entry) => entry.kind).sort();
    expect(await kinds()).toEqual(['page', 'publish']);

    // Another tab saved into it since: refused, and nothing changes, the draft nor its publish.
    await expect(
      queue.saveTicked(save('- [x] milk\n- [x] bread', version - 1), order),
    ).rejects.toThrow(/another window/);
    // Undone only at the version shown, and only while its publish is the ticks' own.
    await expect(queue.undoTicked(page, version - 1)).rejects.toThrow(/changed on this device/);
    await queue.publish({ page, title: 'Plan', draftHead: draftHead });
    await expect(queue.undoTicked(page, version)).rejects.toThrow(/changed on this device/);
    // Nor are ticks saved over a Publish the person pressed, which they would take the place of.
    await expect(queue.saveTicked(save('- [x] milk\n- [x] bread', version), order)).rejects.toThrow(
      /another window/,
    );
    await queue.discard({ kind: 'publish', id: page.pageId });
    // Ticked again, its publish is theirs once more, and both go.
    await queue.undoTicked(
      page,
      await queue.saveTicked(save('- [x] milk\n- [ ] bread', version), order),
    );
    expect(await kinds()).toEqual([]);
    // Saved over an entry another tab dropped since: refused, so what it undid stays undone.
    await expect(queue.saveTicked(save('- [x] milk\n- [x] bread', version), order)).rejects.toThrow(
      /another window/,
    );
    expect(await kinds()).toEqual([]);

    // Sent, the publication says what was ticked, as one published online does.
    await queue.saveTicked(save('- [x] milk\n- [ ] bread', null), order);
    expect(await queue.send(ctx)).toBe('sent');
    expect(await kinds()).toEqual([]);
    const now = (await pages.loadPage(ctx, page.pageId)).heads.publishedHead;
    if (!now || now === publishedHead) throw new Error('Not published again');
    expect((await pages.versionChanges(ctx, page, [now])).get(now)).toEqual({
      ticked: 1,
      unticked: 0,
      properties: [],
    });
  });

  // Ticks whose save landed with its answer lost, as when the
  // phone gives the server up on leaving with a lock to follow, and more
  // ticked before the page showed it (#1910).
  const ticking = async () => {
    const it = await device();
    const { ctx, queue, page, based, losing, payload } = it;
    await pages.saveDraft(ctx, {
      page,
      basedOn: based,
      payload: payload('- [ ] milk\n- [ ] bread'),
    });
    await pages.publishPage(ctx, page);
    const { heads } = await pages.loadPage(ctx, page.pageId);
    const { publishedHead, draftHead } = heads;
    if (!publishedHead || !draftHead) throw new Error('Not published');
    const order = {
      page,
      title: 'Plan',
      publishedOn: publishedHead,
      change: { ticked: 1, unticked: 0, properties: [] },
    };
    const revisionId = newId(RevisionId);
    const ticked = { page, basedOn: draftHead, payload: payload('- [x] milk\n- [ ] bread') };
    const saveLost = async () => {
      const path = pageRoutes.saveDraft.path.replace(':pageId', page.pageId);
      await expect(pages.saveDraft(losing(path), { ...ticked, revisionId })).rejects.toThrow();
      const saved = await queue.saveTicked(
        { ...ticked, region: null, seen: null, revisionId },
        { ...order, draftHead },
      );
      reading.ownSaves(page.pageId).set(null, saved);
    };
    // Made on the page as it was shown before any of it, and saved offline.
    // `heard`: the change stream said what landed before the answer was given up.
    const more = (line: string, offset: number, { checked = true, heard = false } = {}) =>
      reading.ticksOnDevice(
        {
          page,
          title: () => 'Plan',
          queue,
          online: () => false,
          heads: () => ({
            draftHead: heard ? revisionId : draftHead,
            publishedHead,
            draftChanges: heard,
          }),
          openDraft: (at) => pages.openRevisionOf(ctx, page, 'draft', at),
          queueChanged: async () => {},
          words: {
            ...reading.ENGLISH,
            elsewhere: () => 'elsewhere',
            waiting: () => 'waiting',
            noPublication: () => 'none',
          },
        },
        [{ kind: 'task', offset, line, checked }],
        [{ version: null, publishedOn: publishedHead }],
      );
    return { ...it, saveLost, more };
  };

  it.each([false, true])(
    'publish more ticks on top of ones whose save landed with its answer lost, heard of by the change stream: %s (#1910)',
    async (heard) => {
      const { ctx, queue, page, saveLost, more } = await ticking();
      await saveLost();
      expect(await more('bread', 11, { heard })).toEqual({ outcome: 'on-device', dropped: [] });
      expect(await queue.send(ctx)).toBe('sent');
      expect(await queue.entries()).toEqual([]);
      expect(await published(ctx, page)).toEqual({
        markdown: '- [x] milk\n- [x] bread',
        count: 2,
      });
    },
  );

  it('publish a tick taken back after its save landed with its answer lost (#1910)', async () => {
    const { ctx, queue, page, saveLost, more } = await ticking();
    await saveLost();
    expect((await more('milk', 0, { checked: false }))?.outcome).toBe('on-device');
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(await published(ctx, page)).toMatchObject({ markdown: '- [ ] milk\n- [ ] bread' });
  });

  // Their publish sent, and its answer lost: it waits as sent, and rounds of
  // ticks made since go on top, each published once, whether it landed
  // before the next was sent, after, or never (#1913).
  it.each(['landed', 'landed late', 'never landed'])(
    'publish every round of ticks made after a publish of ticks that %s, its answer lost (#1913)',
    async (when) => {
      const { ctx, queue, page, losing, payload } = await device();
      const text = '- [ ] milk\n- [ ] bread\n- [ ] eggs';
      const { heads: before } = await pages.loadPage(ctx, page.pageId);
      const basedOn = before.draftHead!;
      await pages.saveDraft(ctx, { page, basedOn, payload: payload(text) });
      await pages.publishPage(ctx, page);
      const publishedOn = (await pages.loadPage(ctx, page.pageId)).heads.publishedHead!;
      const milk = payload(text.replace('[ ] milk', '[x] milk'));
      const { draftHead: on } = (await pages.loadPage(ctx, page.pageId)).heads;
      const saved = await pages.saveDraft(ctx, { page, basedOn: on!, payload: milk });
      const count = (await published(ctx, page))?.count ?? 0;
      const revisionId = newId(RevisionId);
      const change = { ticked: 1, unticked: 0, properties: [] };
      const expected = { draftHead: saved.revisionId, publishedHead: publishedOn };
      const send = (as: typeof ctx) =>
        pages.publishPage(as, page, { expected, change, revisionId });
      const path = pageRoutes.publish.path.replace(':pageId', page.pageId);
      if (when === 'landed') await expect(send(losing(path))).rejects.toThrow();
      const order = { page, title: 'Plan', draftHead: saved.revisionId, publishedOn, change };
      await queue.publish({ ...order, revisionId });
      // Refused over one waiting, which may be the person's own.
      await expect(queue.publish({ ...order, revisionId })).rejects.toThrow(/Another publish/);
      const tick = (line: string, made: RevisionId) =>
        reading.ticksOnDevice(
          {
            page,
            title: () => 'Plan',
            queue,
            online: () => false,
            // As the change stream says it: the save heard of, not the publish.
            heads: () => ({
              draftHead: saved.revisionId,
              publishedHead: publishedOn,
              draftChanges: true,
            }),
            openDraft: (at) => pages.openRevisionOf(ctx, page, 'draft', at),
            queueChanged: async () => {},
            words: {
              ...reading.ENGLISH,
              elsewhere: () => 'elsewhere',
              waiting: () => 'waiting',
              noPublication: () => 'none',
            },
          },
          [{ kind: 'task', offset: text.indexOf(`- [ ] ${line}`), line, checked: true }],
          [{ version: null, publishedOn: made }],
        );
      const kept = { outcome: 'on-device', dropped: [] };
      // On the page before the publish, and on the one it made.
      expect(await tick('bread', publishedOn)).toEqual(kept);
      expect(await tick('eggs', revisionId)).toEqual(kept);
      // Taken back whole, what the publish before may not have published would stay behind.
      const entry = await queue.entry(page.pageId);
      if (entry?.kind !== 'page') throw new Error('No change waits');
      await expect(queue.undoTicked(page, entry.version)).rejects.toThrow(/changed on this device/);
      if (when === 'landed late') await send(ctx);
      expect(await queue.send(ctx)).toBe('sent');
      expect(await queue.entries()).toEqual([]);
      expect(await published(ctx, page)).toEqual({
        markdown: text.replaceAll('[ ]', '[x]'),
        count: when === 'never landed' ? count + 1 : count + 2,
      });
      // The first can't land over it any more.
      if (when === 'never landed') await expect(send(ctx)).rejects.toThrow();
    },
  );

  /** A page with a draft of ticks the server has, their publish waiting, not sent; and ticks to make. */
  const landedTicks = async () => {
    const it = await device();
    const { ctx, queue, page, payload } = it;
    const text = '- [ ] milk\n- [ ] bread\n- [ ] eggs';
    const { draftHead: first } = (await pages.loadPage(ctx, page.pageId)).heads;
    await pages.saveDraft(ctx, { page, basedOn: first!, payload: payload(text) });
    await pages.publishPage(ctx, page);
    const { draftHead: basedOn, publishedHead } = (await pages.loadPage(ctx, page.pageId)).heads;
    const milk = payload(text.replace('[ ] milk', '[x] milk'));
    const saved = await pages.saveDraft(ctx, { page, basedOn: basedOn!, payload: milk });
    const publishedOn = publishedHead!;
    const change = { ticked: 1, unticked: 0, properties: [] };
    const order = { page, title: 'Plan', draftHead: saved.revisionId, publishedOn, change };
    await queue.publish(order);
    // `heads`: the page's as it heard of them last.
    const tick = (
      line: string,
      {
        checked = true,
        online = false,
        openDraft = (at: RevisionId) => pages.openRevisionOf(ctx, page, 'draft', at),
      } = {},
    ) =>
      reading.ticksOnDevice(
        {
          page,
          title: () => 'Plan',
          queue,
          online: () => online,
          heads: () => ({
            draftHead: saved.revisionId,
            publishedHead: publishedOn,
            draftChanges: true,
          }),
          openDraft,
          queueChanged: async () => {},
          words: {
            ...reading.ENGLISH,
            elsewhere: () => 'elsewhere',
            waiting: () => 'waiting',
            noPublication: () => 'none',
          },
        },
        [{ kind: 'task', offset: text.indexOf(`- [ ] ${line}`), line, checked }],
        [{ version: null, publishedOn }],
      );
    return { ...it, text, tick };
  };

  it('keep the ticks of a publish not sent yet when later ones are taken back (#1913)', async () => {
    const { ctx, queue, page, text, tick } = await landedTicks();
    await tick('bread');
    const entry = await queue.entry(page.pageId);
    if (entry?.kind !== 'page') throw new Error('No change waits');
    await expect(queue.undoTicked(page, entry.version)).rejects.toThrow(/changed on this device/);
    await tick('bread', { checked: false });
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect((await published(ctx, page))?.markdown).toBe(text.replace('[ ] milk', '[x] milk'));
  });

  it('publish a tick whose page heard only of the save before the last (#1913)', async () => {
    const { ctx, queue, losing, page, text, tick } = await landedTicks();
    await tick('bread');
    // Its draft lands, and its publish gets no answer.
    await queue.send(losing(pageRoutes.publish.path.replace(':pageId', page.pageId)));
    // Not cancelled: it may have reached readers.
    await expect(queue.cancelPublish(page.pageId)).rejects.toThrow(/may already be publishing/);
    expect(await tick('eggs')).toEqual({ outcome: 'on-device', dropped: [] });
    // Nor one that took its place.
    await expect(queue.cancelPublish(page.pageId)).rejects.toThrow(/may already be publishing/);
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect((await published(ctx, page))?.markdown).toBe(text.replaceAll('[ ]', '[x]'));
  });

  // The publish before sent with no answer before the tick reads the queue, or only since.
  it.each([true, false])(
    'publish a tick saved just as the publish before it is answered, sent before: %s (#1913)',
    async (sent) => {
      const { ctx, queue, losing, page, text, tick } = await landedTicks();
      if (sent) await queue.send(losing(pageRoutes.publish.path.replace(':pageId', page.pageId)));
      // Read while it waits, saved once it is gone.
      const openDraft = async (at: RevisionId) => {
        const draft = await pages.openRevisionOf(ctx, page, 'draft', at);
        expect(await queue.send(ctx)).toBe('sent');
        expect(await queue.entries()).toEqual([]);
        return draft;
      };
      const flushed = await tick('bread', { openDraft, online: !sent });
      const done = text.replace('[ ] milk', '[x] milk');
      if (!sent) {
        // The page's own flush sends it: nothing waits here to go before it.
        expect(flushed).toBeNull();
        expect((await published(ctx, page))?.markdown).toBe(done);
        return;
      }
      expect(flushed).toEqual({ outcome: 'on-device', dropped: [] });
      expect(await queue.send(ctx)).toBe('sent');
      expect(await queue.entries()).toEqual([]);
      const both = done.replace('[ ] bread', '[x] bread');
      expect((await published(ctx, page))?.markdown).toBe(both);
    },
  );

  it('publish a tick saved just as the draft before it lands (#1913)', async () => {
    const { ctx, queue, losing, page, text, tick } = await landedTicks();
    await tick('bread');
    let reads = 0;
    const openDraft = async (at: RevisionId) => {
      const draft = await pages.openRevisionOf(ctx, page, 'draft', at);
      reads += 1;
      // The queue saves what waited, whose publish then gets no answer.
      if (reads === 1)
        await queue.send(losing(pageRoutes.publish.path.replace(':pageId', page.pageId)));
      return draft;
    };
    expect(await tick('eggs', { openDraft })).toEqual({ outcome: 'on-device', dropped: [] });
    expect(reads).toBe(2);
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect((await published(ctx, page))?.markdown).toBe(text.replaceAll('[ ]', '[x]'));
  });

  it('send a tick on where the queue moves on each time it is about to be saved (#1913)', async () => {
    const { ctx, queue, page, text, tick } = await landedTicks();
    await tick('bread');
    // What is asked right before the publish is sent.
    const call = ((route, input) =>
      (route as unknown) === publicLinkRoutes.list
        ? Promise.reject(new ApiError(0, 'network', 'No answer'))
        : ctx.api.call(route, input as never)) as typeof ctx.api.call;
    const drafts = { ...ctx, api: { ...ctx.api, call } };
    let reads = 0;
    const openDraft = async (at: RevisionId) => {
      const draft = await pages.openRevisionOf(ctx, page, 'draft', at);
      reads += 1;
      // The draft before it lands first, then that draft's publish is answered.
      expect(await queue.send(reads === 1 ? drafts : ctx)).toBe(reads === 1 ? 'offline' : 'sent');
      return draft;
    };
    const flushed = await tick('eggs', { openDraft, online: true });
    expect(reads).toBe(2);
    // Nothing waits any more: the page's own flush sends it.
    expect(flushed).toBeNull();
    const rest = text.replace('[ ] milk', '[x] milk').replace('[ ] bread', '[x] bread');
    expect((await published(ctx, page))?.markdown).toBe(rest);
  });

  it('leave a tick out where another window took back what it was made on meanwhile (#1913)', async () => {
    const { ctx, queue, page, payload } = await device();
    const text = '- [ ] milk\n- [ ] bread';
    const { draftHead: first } = (await pages.loadPage(ctx, page.pageId)).heads;
    await pages.saveDraft(ctx, { page, basedOn: first!, payload: payload(text) });
    await pages.publishPage(ctx, page);
    const { heads } = await pages.loadPage(ctx, page.pageId);
    const basedOn = heads.draftHead!;
    const publishedOn = heads.publishedHead!;
    const change = { ticked: 1, unticked: 0, properties: [] };
    const version = await queue.saveTicked(
      { page, basedOn, region: null, seen: null, payload: payload('- [x] milk\n- [ ] bread') },
      { page, title: 'Plan', draftHead: basedOn, publishedOn, change },
    );
    const flushed = await reading.ticksOnDevice(
      {
        page,
        title: () => 'Plan',
        queue,
        online: () => true,
        heads: () => heads,
        openDraft: async (at) => {
          await queue.undoTicked(page, version);
          return pages.openRevisionOf(ctx, page, 'draft', at);
        },
        queueChanged: async () => {},
        words: {
          ...reading.ENGLISH,
          elsewhere: () => 'elsewhere',
          waiting: () => 'waiting',
          noPublication: () => 'none',
        },
      },
      [{ kind: 'task', offset: 11, line: 'bread', checked: true }],
      [{ version, publishedOn }],
    );
    expect(flushed?.dropped.map(({ reason }) => reason)).toEqual(['elsewhere']);
    expect(await queue.entries()).toEqual([]);
  });

  it('never publish ticks over someone else’s publication after a publish without an answer (#1913)', async () => {
    const { ctx, queue, page, payload } = await device();
    const text = '- [ ] milk\n- [ ] bread';
    const { draftHead: first } = (await pages.loadPage(ctx, page.pageId)).heads;
    await pages.saveDraft(ctx, { page, basedOn: first!, payload: payload(text) });
    await pages.publishPage(ctx, page);
    const { draftHead, publishedHead } = (await pages.loadPage(ctx, page.pageId)).heads;
    const change = { ticked: 1, unticked: 0, properties: [] };
    const publishedOn = publishedHead!;
    const order = { page, title: 'Plan', draftHead: draftHead!, publishedOn, change };
    await queue.publish({ ...order, revisionId: newId(RevisionId) });
    const save = { page, basedOn: draftHead!, region: null, seen: null };
    await queue.saveTicked(
      { ...save, payload: payload('- [ ] milk\n- [x] bread') },
      { ...order, orOn: [] },
    );
    // Someone publishes the same draft meanwhile.
    await pages.publishPage(ctx, page);
    const theirs = await published(ctx, page);
    await queue.send(ctx);
    expect(await published(ctx, page)).toEqual(theirs);
    // The tick is in the draft, and the publish says why it stopped.
    const heads = (await pages.loadPage(ctx, page.pageId)).heads;
    const draft = await pages.openRevisionOf(ctx, page, 'draft', heads.draftHead!);
    expect(draft.opened).toMatchObject({ payload: { markdown: '- [ ] milk\n- [x] bread' } });
    const [stopped] = await queue.entries();
    expect(stopped).toMatchObject({ kind: 'publish', failure: { kind: 'refused' } });
  });

  /** A task ticked offline, waiting with its publish, and more ticks made on the page as it showed then (#1920). */
  const queuedTick = async () => {
    const it = await device();
    const { ctx, queue, page, payload } = it;
    const text = '- [ ] milk\n- [ ] bread\n- [ ] eggs';
    const { draftHead: first } = (await pages.loadPage(ctx, page.pageId)).heads;
    await pages.saveDraft(ctx, { page, basedOn: first!, payload: payload(text) });
    await pages.publishPage(ctx, page);
    const { heads: before } = await pages.loadPage(ctx, page.pageId);
    const publishedOn = before.publishedHead!;
    const tick = (
      line: string,
      {
        version = null,
        heads = before,
        online = () => false,
        openDraft = (at: RevisionId) => pages.openRevisionOf(ctx, page, 'draft', at),
      }: {
        version?: number | null;
        heads?: Awaited<ReturnType<typeof pages.loadPage>>['heads'];
        online?: () => boolean;
        openDraft?: (at: RevisionId) => ReturnType<typeof pages.openRevisionOf>;
      } = {},
    ) =>
      reading.ticksOnDevice(
        {
          page,
          title: () => 'Plan',
          queue,
          online,
          heads: () => heads,
          openDraft,
          queueChanged: async () => {},
          words: {
            ...reading.ENGLISH,
            elsewhere: () => 'elsewhere',
            waiting: () => 'waiting',
            noPublication: () => 'none',
          },
        },
        [{ kind: 'task', offset: text.indexOf(`- [ ] ${line}`), line, checked: true }],
        [{ version, publishedOn }],
      );
    expect(await tick('milk')).toEqual({ outcome: 'on-device', dropped: [] });
    const entry = await queue.entry(page.pageId);
    if (entry?.kind !== 'page') throw new Error('No change waits');
    const { version } = entry;
    return { ...it, text, before, version, tick };
  };

  // The page as it was, as it heard of the draft alone, or as it is.
  it.each(['before', 'draft', 'now'] as const)(
    'publish ticks made just as the queue publishes the one before, the page’s heads as of: %s (#1920)',
    async (heard) => {
      const { ctx, queue, page, text, before, version, tick } = await queuedTick();
      expect(await queue.send(ctx)).toBe('sent');
      expect(await queue.entries()).toEqual([]);
      const { heads: now } = await pages.loadPage(ctx, page.pageId);
      const heads = {
        before,
        draft: { ...before, draftHead: now.draftHead, draftChanges: true },
        now,
      }[heard];
      // The connection drops: made on what the page showed, the first tick waiting or not yet.
      expect(await tick('bread', { version, heads })).toEqual({
        outcome: 'on-device',
        dropped: [],
      });
      expect(await tick('eggs', { version, heads })).toEqual({ outcome: 'on-device', dropped: [] });
      expect(await queue.send(ctx)).toBe('sent');
      expect(await queue.entries()).toEqual([]);
      expect((await published(ctx, page))?.markdown).toBe(text.replaceAll('[ ]', '[x]'));
    },
  );

  it.each([true, false])(
    'leave a tick out where another window’s change came and went as it was saved, online by then: %s (#1920)',
    async (online) => {
      const { ctx, queue, page, before, text, payload, tick } = await queuedTick();
      expect(await queue.send(ctx)).toBe('sent');
      const { heads } = await pages.loadPage(ctx, page.pageId);
      let on = false;
      const typed = { page, basedOn: heads.draftHead!, region: null, seen: null };
      const openDraft = async (at: RevisionId) => {
        const draft = await pages.openRevisionOf(ctx, page, 'draft', at);
        await queue.saveDraft({ ...typed, payload: payload(`flour\n${text}`) });
        // Sent, and gone, before the queue is read again.
        const { waiting } = queue;
        vi.spyOn(queue, 'waiting').mockImplementationOnce(async (id) => {
          expect(await queue.send(ctx)).toBe('sent');
          on = online;
          return waiting.call(queue, id);
        });
        return draft;
      };
      const flushed = await tick('bread', { heads: before, online: () => on, openDraft });
      expect(flushed?.dropped.map(({ reason }) => reason)).toEqual(['elsewhere']);
      expect(await queue.entries()).toEqual([]);
    },
  );

  it('go by the page as served once the server was restored from a backup (#1920)', async () => {
    const { ctx, queue, before } = await queuedTick();
    expect(await queue.send(ctx)).toBe('sent');
    expect(queue.ticksSent.headsSince(before)).not.toBe(before);
    await ctx.keptContent!.forgetLanded();
    expect(queue.ticksSent.headsSince(before)).toBe(before);
  });

  // The draft another tab saved, which this one can't open offline yet.
  it('keep a tick, or say it is left out, where another tab sent the one before (#1920)', async () => {
    const { ctx, queue, page, version, before, tick } = await queuedTick();
    expect(await queue.send(ctx)).toBe('sent');
    const openDraft = (at: RevisionId) =>
      at === before.draftHead
        ? pages.openRevisionOf(ctx, page, 'draft', at)
        : Promise.reject(new ApiError(0, 'network', 'No answer'));
    const flushed = await tick('bread', { version, openDraft });
    expect(flushed?.dropped.map(({ reason }) => reason)).toEqual(['elsewhere']);
    // Made before this tab showed the first: kept, and met as a conflict to merge.
    expect(await tick('bread', { openDraft })).toEqual({ outcome: 'on-device', dropped: [] });
  });

  it.each([true, false])(
    'keep a tick as the one before and its publish land just as it is saved, online: %s (#1920)',
    async (online) => {
      const { ctx, queue, page, text, version, tick } = await queuedTick();
      const openDraft = async (at: RevisionId) => {
        const draft = await pages.openRevisionOf(ctx, page, 'draft', at);
        expect(await queue.send(ctx)).toBe('sent');
        return draft;
      };
      const flushed = await tick('bread', { version, online: () => online, openDraft });
      // Online, the page's own flush sends it: nothing waits here to go before it.
      if (online) return expect(flushed).toBeNull();
      expect(flushed).toEqual({ outcome: 'on-device', dropped: [] });
      expect(await queue.send(ctx)).toBe('sent');
      const both = text.replace('[ ] milk', '[x] milk').replace('[ ] bread', '[x] bread');
      expect((await published(ctx, page))?.markdown).toBe(both);
    },
  );

  it.each(['after', 'instead of'] as const)(
    'leave out a tick made before someone else published %s the queue (#1920)',
    async (when) => {
      const { ctx, queue, page, text, version, tick, payload } = await queuedTick();
      if (when === 'after') expect(await queue.send(ctx)).toBe('sent');
      const { draftHead } = (await pages.loadPage(ctx, page.pageId)).heads;
      const theirs = payload(`- [ ] flour\n${text}`);
      await pages.saveDraft(ctx, { page, basedOn: draftHead!, payload: theirs });
      await pages.publishPage(ctx, page);
      if (when === 'instead of') {
        // Refused, and what it left let go by the person.
        await queue.send(ctx);
        for (const { kind } of await queue.entries())
          await queue.discard({ kind, id: page.pageId } as Parameters<typeof queue.discard>[0]);
      }
      expect(await queue.entries()).toEqual([]);
      const { heads } = await pages.loadPage(ctx, page.pageId);
      const flushed = await tick('bread', { version, heads });
      expect(flushed?.outcome).toBe('unchanged');
      expect(flushed?.dropped.map(({ reason }) => reason)).toEqual(['elsewhere']);
      expect(await queue.entries()).toEqual([]);
    },
  );

  it('move a save onto a change that just landed only where the caller saw it (#1235)', async () => {
    for (const saw of [true, false]) {
      const { ctx, queue, page, head, based, payload } = await device();
      const told: unknown[] = [];
      queue.subscribe((event) => told.push(event));
      const version = await queue.saveDraft({
        page,
        basedOn: based,
        region: null,
        payload: payload('landed'),
        seen: null,
      });
      expect(await queue.send(ctx)).toBe('sent');
      const landed = await head();
      expect(landed).not.toBe(based);
      // Said with the draft it went on, and the version that landed.
      expect(told).toContainEqual({
        kind: 'recorded',
        ...page,
        revisionId: landed,
        basedOn: based,
      });
      expect(told).toContainEqual({
        kind: 'landed',
        ...page,
        revisionId: landed,
        version,
        at: expect.any(Number) as number,
      });
      // Another window, which hasn't heard, saves on the draft before it.
      await queue.saveDraft({
        page,
        basedOn: based,
        region: null,
        payload: payload('typed after'),
        seen: saw ? version : null,
      });
      expect(await queue.entry(page.pageId)).toMatchObject({ basedOn: saw ? landed : based });
    }
  });

  it('never move a rename made from its base’s own text onto a change that just landed (#816)', async () => {
    const { ctx, queue, page, based, head, draft, payload } = await device();
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('offline words'),
      seen: null,
    });
    expect(await queue.send(ctx)).toBe('sent');
    const landed = await head();
    // Renamed from heads loaded before that landed: its text is the base's own.
    await queue.saveTicked(
      {
        page,
        basedOn: based,
        region: null,
        payload: { ...payload('first words'), title: 'Spring plan' },
        seen: null,
        asBased: true,
      },
      null,
    );
    const [entry] = await queue.entries();
    expect(entry?.kind === 'page' && entry.basedOn).toBe(based);
    // Sent on its own base, it meets the usual conflict, and the change that landed stays.
    await queue.send(ctx);
    const [stopped] = await queue.entries();
    expect(stopped?.kind === 'page' && stopped.failure?.kind).toBe('conflict');
    expect(await head()).toBe(landed);
    expect((await draft()).markdown).toBe('offline words');
  });

  it('send a folder put in order offline in one request, leaving out what moved away', async () => {
    const { ctx, queue, spaceId, page } = await device();
    const second = await pages.createPage(ctx, { spaceId, parentId: null, title: 'Agenda' });
    const third = await pages.createPage(ctx, { spaceId, parentId: null, title: 'Zebra' });
    const elsewhere = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Away' });
    const first = positionBetween(null, null);
    const at = (i: number) => positionsBetween(first, null, 3)[i] ?? null;
    await queue.order({
      spaceId,
      parentId: null,
      name: 'Notes',
      positions: [
        { nodeId: third, position: first },
        { nodeId: page.pageId, position: at(0) },
      ],
    });
    // A later reorder there adds to the same change.
    await queue.order({
      spaceId,
      parentId: null,
      name: 'Notes',
      positions: [{ nodeId: second, position: at(1) }],
    });
    expect((await queue.entries()).map((entry) => entry.kind)).toEqual(['order']);
    // Moved away meanwhile, by someone else: it keeps its place where it went.
    await moves.moveNode(ctx, {
      preview: await moves.previewMove(ctx, { spaceId, nodeId: second, parentId: elsewhere }),
    });

    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    const tree = await spaces.loadTree(ctx, spaceId);
    const position = (id: string) =>
      [...tree.folders, ...tree.pages].find((n) => n.id === id)?.position;
    expect(position(third)).toBe(first);
    expect(position(page.pageId)).toBe(at(0));
    expect(position(second)).toBeNull();
  });

  it('send a folder’s order with what is there without a place, last', async () => {
    const { ctx, queue, spaceId, page } = await device();
    // Made before the order, in a top listed by name: the server gave it no place.
    const second = await pages.createPage(ctx, { spaceId, parentId: null, title: 'Agenda' });
    await queue.order({
      spaceId,
      parentId: null,
      name: 'Notes',
      positions: [{ nodeId: second, position: positionBetween(null, null) }],
    });
    expect(await queue.send(ctx)).toBe('sent');
    const tree = await spaces.loadTree(ctx, spaceId);
    const position = (id: string) => tree.pages.find((p) => p.id === id)?.position ?? null;
    expect(position(second)).toBe(positionBetween(null, null));
    expect(position(page.pageId)! > position(second)!).toBe(true);
  });
});

/**
 * A page in folder Old, moved offline into To, then Old deleted, and To
 * deleted by someone meanwhile, so the move can't go; sent, both stopped.
 */
async function stoppedInOld() {
  const on = await device();
  const { ctx, queue, spaceId, page } = on;
  const old = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Old' });
  const to = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'To' });
  const preview = await moves.previewMove(ctx, { spaceId, nodeId: page.pageId, parentId: old });
  await moves.moveNode(ctx, { preview });
  const beside = await pages.createPage(ctx, { spaceId, parentId: old, title: 'Beside' });
  await queue.move({ spaceId, id: page.pageId, node: 'page', name: 'Plan', parentId: to });
  await queue.delete({ spaceId, id: old, node: 'folder', name: 'Old' });
  await pages.deleteNode(ctx, { spaceId, nodeId: to });
  expect(await queue.send(ctx)).toBe('sent');
  const [stopped] = await queue.waitingNow(old);
  expect(stoppedWhy(stopped!)).toBe('stillInside');
  /** Dismisses the move, then tries the delete again, as its reason then says. */
  const settle = async () => {
    await queue.discard({ kind: 'move', id: page.pageId });
    const [now] = await queue.waitingNow(old);
    expect(stoppedWhy(now!)).toBe('mayBeInside');
    await queue.retry({ kind: 'delete', id: old });
  };
  const type = async (pageId: PageId, markdown: string) =>
    queue.saveDraft({
      page: { spaceId, pageId },
      basedOn: (await on.head({ spaceId, pageId }))!,
      region: null,
      payload: newPayload({ title: 'Beside', markdown }),
      seen: null,
    });
  const tree = structureRoutes.tree.path.replace(':spaceId', spaceId);
  return { ...on, old, beside, type, settle, tree };
}

const refusal = (status: number, code: string, headers = {}) =>
  Response.json({ error: { code, message: 'Later' } }, { status, headers });

describe('a folder’s delete and what is still in it (#1535)', () => {
  const parentNow = async (ctx: ClientContext, spaceId: SpaceId, id: string) => {
    const tree = await ctx.api.call(structureRoutes.tree, { params: { spaceId } });
    return [...tree.folders, ...tree.pages].find((node) => node.id === id)?.parentId;
  };

  it('stop a folder’s delete too where a refused move leaves its page in it, until the person settles it (#1535)', async () => {
    for (const then of ['moved again', 'dismissed', 'deleted again'] as const) {
      const { ctx, queue, spaceId, page } = await device();
      const folder = (name: string, parentId: FolderId | null = null) =>
        spaces.createFolder(ctx, { spaceId, parentId, name });
      const old = await folder('Old');
      const inner = await folder('Inner', old);
      const to = await folder('To');
      const unrelated = await folder('Unrelated');
      const preview = await moves.previewMove(ctx, {
        spaceId,
        nodeId: page.pageId,
        parentId: inner,
      });
      await moves.moveNode(ctx, { preview });
      const toMove = { spaceId, id: page.pageId, node: 'page', name: 'Plan' } as const;
      const toDelete = { spaceId, id: old, node: 'folder', name: 'Old' } as const;
      await queue.move({ ...toMove, parentId: to });
      await queue.delete(toDelete);
      await queue.delete({ spaceId, id: unrelated, node: 'folder', name: 'Unrelated' });
      // Meanwhile someone deletes where it goes.
      await pages.deleteNode(ctx, { spaceId, nodeId: to });

      const shown = async () => {
        const tree = queueOperations.withQueued(
          await spaces.loadTree(ctx, spaceId),
          spaceId,
          await queue.entries(),
        );
        return [...tree.folders, ...tree.pages].map((node) => node.id);
      };
      // Tried again with nothing settled, it stops again.
      for (let again = 0; again < 2; again += 1) {
        expect(await queue.send(ctx)).toBe('sent');
        expect(await queue.waitingNow(old)).toMatchObject([
          {
            kind: 'delete',
            failure: { kind: 'refused', message: expect.stringContaining('still inside') },
          },
        ]);
        expect(await queue.waitingNow(page.pageId)).toMatchObject([
          { kind: 'move', failure: { kind: 'gone' } },
        ]);
        expect(await parentNow(ctx, spaceId, page.pageId)).toBe(inner);
        expect(await parentNow(ctx, spaceId, unrelated)).toBeUndefined();
        // Shown again, to be moved from where it is.
        expect(await shown()).toEqual(expect.arrayContaining([old, inner, page.pageId]));
        await queue.retry({ kind: 'delete', id: old });
      }

      if (then === 'moved again') await queue.move({ ...toMove, parentId: null });
      else if (then === 'dismissed') {
        // Nothing says any more that the page is in it: the person looks first.
        await queue.discard({ kind: 'move', id: page.pageId });
        expect((await queue.waitingNow(old)).map(stoppedWhy)).toEqual(['mayBeInside']);
        await queue.retry({ kind: 'delete', id: old });
      } else await queue.delete(toDelete);
      expect(await shown()).not.toContain(old);
      expect(await queue.send(ctx)).toBe('sent');
      expect(await queue.waitingNow(old)).toEqual([]);
      expect(await parentNow(ctx, spaceId, old)).toBeUndefined();
      expect(await parentNow(ctx, spaceId, page.pageId)).toBe(
        then === 'moved again' ? null : undefined,
      );
    }
  });

  it('hold no Restore for a folder’s delete that stopped, so where the move was to go can come back (#1535)', async () => {
    const { ctx, queue, spaceId, page } = await device();
    const old = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Old' });
    const to = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'To' });
    const preview = await moves.previewMove(ctx, { spaceId, nodeId: page.pageId, parentId: old });
    await moves.moveNode(ctx, { preview });
    const move = { spaceId, id: page.pageId, node: 'page', name: 'Plan', parentId: to } as const;
    await queue.move(move);
    await queue.delete({ spaceId, id: old, node: 'folder', name: 'Old' });
    await pages.deleteNode(ctx, { spaceId, nodeId: to });
    // Still on its way, the delete may take what is put back.
    await expect(trash.restoreDeleted(ctx, to)).rejects.toMatchObject({ name: 'SendsFirst' });
    expect(await queue.send(ctx)).toBe('sent');
    expect((await queue.waitingNow(old)).map(stoppedWhy)).toEqual(['stillInside']);

    await trash.restoreDeleted(ctx, to);
    await queue.move(move);
    // Tried again, it is on its way again, and holds the next one.
    await queue.retry({ kind: 'delete', id: old });
    const other = await pages.createPage(ctx, { spaceId, parentId: null, title: 'Other' });
    await pages.deleteNode(ctx, { spaceId, nodeId: other });
    await expect(trash.restoreDeleted(ctx, other)).rejects.toMatchObject({ name: 'SendsFirst' });
    expect(await queue.send(ctx)).toBe('sent');
    expect(await parentNow(ctx, spaceId, old)).toBeUndefined();
    expect(await parentNow(ctx, spaceId, page.pageId)).toBe(to);
  });

  it('never delete later what went into a folder once its delete stopped, and send its rename (#1535)', async () => {
    const { ctx, queue, spaceId, page } = await device();
    const old = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Old' });
    const to = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'To' });
    const preview = await moves.previewMove(ctx, { spaceId, nodeId: page.pageId, parentId: old });
    await moves.moveNode(ctx, { preview });
    const toMove = { spaceId, id: page.pageId, node: 'page', name: 'Plan' } as const;
    await queue.move({ ...toMove, parentId: to });
    await queue.delete({ spaceId, id: old, node: 'folder', name: 'Old' });
    await pages.deleteNode(ctx, { spaceId, nodeId: to });
    expect(await queue.send(ctx)).toBe('sent');

    const added = await pages.createPage(ctx, { spaceId, parentId: old, title: 'New' });
    const { folders } = await spaces.loadStructure(ctx, spaceId);
    const current = folders.find((folder) => folder.id === old)?.metadata;
    if (!current) throw new Error('No folder');
    await queue.rename({ spaceId, folderId: old, current, changes: { name: 'Kept' } });
    await queue.move({ ...toMove, parentId: null });
    expect(await queue.send(ctx)).toBe('sent');
    expect(await parentNow(ctx, spaceId, page.pageId)).toBeNull();
    expect(await parentNow(ctx, spaceId, added)).toBe(old);
    const now = (await spaces.loadStructure(ctx, spaceId)).folders.find(({ id }) => id === old);
    expect(now?.metadata?.opened).toMatchObject({ metadata: { name: 'Kept' } });
  });

  it('send a folder’s delete past a refused move that was to stay in it, or go into it (#1535)', async () => {
    const { ctx, queue, spaceId, page } = await device();
    const old = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Old' });
    const shared = await spaces.createFolder(ctx, { spaceId, parentId: old, name: 'Shared' });
    const within = await pages.createPage(ctx, { spaceId, parentId: old, title: 'Within' });
    await sharing.shareFolder(ctx, {
      preview: await sharing.previewShare(ctx, { spaceId, rootId: shared }),
      people: [],
    });
    for (const [id, name] of [
      [within, 'Within'],
      [page.pageId, 'Plan'],
    ] as const) {
      await queue.move({ spaceId, id, node: 'page', name, parentId: shared });
    }
    await queue.delete({ spaceId, id: old, node: 'folder', name: 'Old' });
    expect(await queue.send(ctx)).toBe('sent');
    expect((await queue.entries()).map((entry) => [entry.kind, entry.failure?.kind])).toEqual([
      ['move', 'refused'],
      ['move', 'refused'],
    ]);
    expect(await parentNow(ctx, spaceId, old)).toBeUndefined();
    expect(await parentNow(ctx, spaceId, page.pageId)).toBeNull();
  });

  it('stop a folder’s delete for a refused move whose page a live session holds back too (#1535)', async () => {
    const { ctx, queue, spaceId, page, head, payload } = await device();
    const old = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Old' });
    const to = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'To' });
    const preview = await moves.previewMove(ctx, { spaceId, nodeId: page.pageId, parentId: old });
    await moves.moveNode(ctx, { preview });
    await queue.move({ spaceId, id: page.pageId, node: 'page', name: 'Plan', parentId: to });
    // Typed after the move, so the move goes, and stops, before the page is held back.
    await queue.saveDraft({
      page,
      basedOn: (await head())!,
      region: null,
      payload: payload('typed offline'),
      seen: null,
    });
    await queue.delete({ spaceId, id: old, node: 'folder', name: 'Old' });
    await pages.deleteNode(ctx, { spaceId, nodeId: to });
    expect(await queue.send(ctx, { held: async (id) => id === page.pageId })).toBe('sent');
    expect((await queue.entries()).map((entry) => [entry.kind, entry.failure?.kind])).toEqual([
      ['page', undefined],
      ['delete', 'refused'],
      ['move', 'gone'],
    ]);
    expect(await parentNow(ctx, spaceId, page.pageId)).toBe(old);
  });

  it('tell a delete made before a move stopped from one pressed after, whatever the clock was set to (#1535)', async () => {
    const { person, store, ctx, queue, spaceId, page } = await device();
    const old = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Old' });
    const to = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'To' });
    const preview = await moves.previewMove(ctx, { spaceId, nodeId: page.pageId, parentId: old });
    await moves.moveNode(ctx, { preview });
    const toDelete = { spaceId, id: old, node: 'folder', name: 'Old' } as const;
    // Made with the clock an hour ahead, then set right as the app opens again.
    const back = clockAhead(60 * 60_000);
    await queue.move({ spaceId, id: page.pageId, node: 'page', name: 'Plan', parentId: to });
    await queue.delete(toDelete);
    back();
    await pages.deleteNode(ctx, { spaceId, nodeId: to });
    const reopened = async () => {
      const session = await openSession(person.api, person.vault, { content: store });
      if (!session.keptContent) throw new Error('The session keeps nothing');
      return { ctx: session, queue: session.keptContent.queue };
    };
    const sending = await reopened();
    expect(await sending.queue.send(sending.ctx)).toBe('sent');
    expect(await parentNow(ctx, spaceId, page.pageId)).toBe(old);
    const pressing = await reopened();
    await pressing.queue.delete(toDelete);
    expect(await pressing.queue.send(pressing.ctx)).toBe('sent');
    expect(await parentNow(ctx, spaceId, old)).toBeUndefined();
  });

  it('send a delete made as the folder made offline it went into is dropped, whatever the clock was set to (#1535)', async () => {
    const { person, store, ctx, queue, spaceId, page } = await device();
    const old = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Old' });
    const to = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'To' });
    const preview = await moves.previewMove(ctx, { spaceId, nodeId: page.pageId, parentId: old });
    await moves.moveNode(ctx, { preview });
    // The move stops with the clock an hour ahead, then set right as the app opens again.
    const back = clockAhead(60 * 60_000);
    await queue.move({ spaceId, id: page.pageId, node: 'page', name: 'Plan', parentId: to });
    await queue.delete({ spaceId, id: old, node: 'folder', name: 'Old' });
    await pages.deleteNode(ctx, { spaceId, nodeId: to });
    expect(await queue.send(ctx).finally(back)).toBe('sent');
    const session = await openSession(person.api, person.vault, { content: store });
    const reopened = session.keptContent?.queue;
    if (!reopened) throw new Error('The session keeps nothing');
    // Old, its own delete stopped, the page seen in it, goes into a folder
    // made offline, which is deleted.
    const made = await reopened.newFolder({
      spaceId,
      parentId: null,
      metadata: newFolderMetadata('Made'),
    });
    await reopened.move({ spaceId, id: old, node: 'folder', name: 'Old', parentId: made.id });
    await reopened.delete({ spaceId, id: made.id, node: 'folder', name: 'Made' });
    expect(await reopened.send(session)).toBe('sent');
    expect(await parentNow(ctx, spaceId, old)).toBeUndefined();
  });

  it('send a move made while a folder’s delete looked at the tree before that delete (#1535)', async () => {
    const { ctx, person, queue, spaceId, page } = await device();
    const old = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Old' });
    const to = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'To' });
    const other = await pages.createPage(ctx, { spaceId, parentId: null, title: 'Other' });
    const toMove = { spaceId, id: page.pageId, node: 'page', name: 'Plan' } as const;
    // A move that will be refused, so the delete looks at the tree.
    await queue.move({ spaceId, id: other, node: 'page', name: 'Other', parentId: to });
    await queue.move({ ...toMove, parentId: old });
    await queue.delete({ spaceId, id: old, node: 'folder', name: 'Old' });
    await pages.deleteNode(ctx, { spaceId, nodeId: to });
    const tree = structureRoutes.tree.path.replace(':spaceId', spaceId);
    let undone = false;
    const undoing: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          const answer = await person.browser.fetch(url, init);
          const going = (await queue.entries()).some(
            (entry) => entry.kind === 'move' && entry.failure === null,
          );
          // The delete's own look: every move went, or stopped.
          if (!undone && !going && new URL(url, 'http://app').pathname === tree) {
            undone = true;
            await queue.move({ ...toMove, parentId: null });
          }
          return answer;
        },
      }),
    };
    expect(await queue.send(undoing)).toBe('sent');
    expect(undone).toBe(true);
    expect(await parentNow(ctx, spaceId, page.pageId)).toBeNull();
    expect(await parentNow(ctx, spaceId, old)).toBeUndefined();
  });

  it('keep what a refused move never put in a folder made offline, as that is deleted (#1535)', async () => {
    const { ctx, queue, spaceId, page } = await device();
    const old = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Old' });
    const gone = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Gone' });
    const to = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'To' });
    const preview = await moves.previewMove(ctx, { spaceId, nodeId: page.pageId, parentId: old });
    await moves.moveNode(ctx, { preview });
    await queue.move({ spaceId, id: page.pageId, node: 'page', name: 'Plan', parentId: to });
    await queue.delete({ spaceId, id: old, node: 'folder', name: 'Old' });
    await pages.deleteNode(ctx, { spaceId, nodeId: to });
    expect(await queue.send(ctx)).toBe('sent');
    // Old, its delete stopped, goes into a folder made offline that can't be made.
    const outer = await queue.newFolder({
      spaceId,
      parentId: gone,
      metadata: newFolderMetadata('Outer'),
    });
    const made = await queue.newFolder({
      spaceId,
      parentId: outer.id,
      metadata: newFolderMetadata('Made'),
    });
    await queue.move({ spaceId, id: old, node: 'folder', name: 'Old', parentId: made.id });
    await pages.deleteNode(ctx, { spaceId, nodeId: gone });
    // What stops a folder stops what waits in it in the send that follows.
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.send(ctx)).toBe('sent');
    expect((await queue.waitingNow(old)).map((entry) => [entry.kind, entry.failure?.kind])).toEqual(
      expect.arrayContaining([
        ['move', 'gone'],
        ['delete', 'refused'],
      ]),
    );
    await queue.delete({ spaceId, id: made.id, node: 'folder', name: 'Made' });
    expect(await queue.send(ctx)).toBe('sent');
    expect(await parentNow(ctx, spaceId, old)).toBeNull();
    expect(await parentNow(ctx, spaceId, page.pageId)).toBe(old);
  });

  it('stop a folder’s delete as the move that may keep it is dismissed before it was decided (#1535)', async () => {
    const { ctx, person, queue, spaceId, page } = await device();
    const old = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Old' });
    const to = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'To' });
    const preview = await moves.previewMove(ctx, { spaceId, nodeId: page.pageId, parentId: old });
    await moves.moveNode(ctx, { preview });
    await queue.move({ spaceId, id: page.pageId, node: 'page', name: 'Plan', parentId: to });
    await queue.delete({ spaceId, id: old, node: 'folder', name: 'Old' });
    await pages.deleteNode(ctx, { spaceId, nodeId: to });
    const tree = structureRoutes.tree.path.replace(':spaceId', spaceId);
    const dismissing: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          const answer = await person.browser.fetch(url, init);
          const stopped = (await queue.entries()).some(
            (entry) => entry.kind === 'move' && entry.failure,
          );
          if (stopped && new URL(url, 'http://app').pathname === tree) {
            await queue.discard({ kind: 'move', id: page.pageId });
          }
          return answer;
        },
      }),
    };
    expect(await queue.send(dismissing)).toBe('sent');
    const left = await queue.entries();
    expect(left.map((entry) => [entry.id, stoppedWhy(entry)])).toEqual([[old, 'mayBeInside']]);
    expect(await parentNow(ctx, spaceId, page.pageId)).toBe(old);
    // Tried again, as the person looked, it goes with what is in it.
    await queue.retry({ kind: 'delete', id: old });
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(await parentNow(ctx, spaceId, old)).toBeUndefined();
  });

  it('send an undone move of a folder before the delete that looked at the tree meanwhile, stopping nothing (#1535)', async () => {
    const { ctx, person, queue, spaceId, page } = await device();
    const folder = (name: string) => spaces.createFolder(ctx, { spaceId, parentId: null, name });
    const [old, inner, to] = [await folder('Old'), await folder('Inner'), await folder('To')];
    const preview = await moves.previewMove(ctx, { spaceId, nodeId: page.pageId, parentId: inner });
    await moves.moveNode(ctx, { preview });
    const innerTo = (parentId: FolderId | null) =>
      queue.move({ spaceId, id: inner, node: 'folder', name: 'Inner', parentId });
    await queue.move({ spaceId, id: page.pageId, node: 'page', name: 'Plan', parentId: to });
    await innerTo(old);
    await queue.delete({ spaceId, id: old, node: 'folder', name: 'Old' });
    await pages.deleteNode(ctx, { spaceId, nodeId: to });
    const tree = structureRoutes.tree.path.replace(':spaceId', spaceId);
    let undone = false;
    const undoing: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          const answer = await person.browser.fetch(url, init);
          const going = (await queue.entries()).some(
            (entry) => entry.kind === 'move' && entry.failure === null,
          );
          if (!undone && !going && new URL(url, 'http://app').pathname === tree) {
            undone = true;
            await innerTo(null);
          }
          return answer;
        },
      }),
    };
    expect(await queue.send(undoing)).toBe('sent');
    expect(undone).toBe(true);
    expect((await queue.entries()).map((entry) => entry.kind)).toEqual(['move']);
    expect(await parentNow(ctx, spaceId, old)).toBeUndefined();
    expect(await parentNow(ctx, spaceId, page.pageId)).toBe(inner);
  });

  it('look at the tree again for a move another tab’s send stopped meanwhile, as without Web Locks (#1535)', async () => {
    const { ctx, person, store, queue, spaceId, page } = await device();
    const old = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Old' });
    const to = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'To' });
    const other = await pages.createPage(ctx, { spaceId, parentId: null, title: 'Other' });
    const toMove = { spaceId, id: page.pageId, node: 'page', name: 'Plan' } as const;
    await queue.move({ spaceId, id: other, node: 'page', name: 'Other', parentId: to });
    await queue.delete({ spaceId, id: old, node: 'folder', name: 'Old' });
    await pages.deleteNode(ctx, { spaceId, nodeId: to });
    // Another tab over the same store, sending whoever else does.
    const tab = await openSession(person.api, person.vault, {
      content: {
        ...store,
        sending: async (work) => {
          await work();
          return true;
        },
      },
    });
    const theirs = tab.keptContent?.queue;
    if (!theirs) throw new Error('The session keeps nothing');
    const at = (url: string) => new URL(url, 'http://app').pathname;
    const tree = structureRoutes.tree.path.replace(':spaceId', spaceId);
    const move = sharingRoutes.move.path
      .replace(':spaceId', spaceId)
      .replace(':nodeId', page.pageId);
    const stopped = async (id: string) =>
      (await queue.entries()).some(
        (entry) => entry.kind === 'move' && entry.id === id && entry.failure,
      );
    // There, the page's move back out is refused, then the connection goes.
    const refusing: ClientContext = {
      ...tab,
      api: createApiClient({
        fetch: async (url, init) => {
          if (await stopped(page.pageId)) throw new TypeError('No answer');
          return at(url) === move ? refusal(429, 'rate-limited') : person.browser.fetch(url, init);
        },
      }),
    };
    let undone = false;
    const undoing: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          const answer = await person.browser.fetch(url, init);
          const going = (await queue.entries()).some(
            (entry) => entry.kind === 'move' && entry.failure === null,
          );
          if (!undone && !going && at(url) === tree) {
            undone = true;
            // Into Old only after that tree was read, so it doesn't show it there.
            const preview = await moves.previewMove(tab, {
              spaceId,
              nodeId: page.pageId,
              parentId: old,
            });
            await moves.moveNode(tab, { preview });
            await theirs.move({ ...toMove, parentId: null });
            await theirs.send(refusing);
          }
          return answer;
        },
      }),
    };
    expect(await queue.send(undoing)).toBe('sent');
    expect(undone).toBe(true);
    expect(await stopped(page.pageId)).toBe(true);
    expect(await parentNow(ctx, spaceId, page.pageId)).toBe(old);
    expect((await queue.waitingNow(old))[0]).toMatchObject({
      kind: 'delete',
      failure: { message: expect.stringContaining('still inside') },
    });
  });

  it('stop a delete behind a rename that waits for a choice, as the refused move is dismissed first', async () => {
    const { ctx, queue, spaceId, page } = await device();
    const old = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Old' });
    const to = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'To' });
    const preview = await moves.previewMove(ctx, { spaceId, nodeId: page.pageId, parentId: old });
    await moves.moveNode(ctx, { preview });
    const metadata = async () => {
      const { folders } = await spaces.loadStructure(ctx, spaceId);
      return folders.find((folder) => folder.id === old)!.metadata!;
    };
    const current = await metadata();
    await queue.rename({ spaceId, folderId: old, current, changes: { name: 'Mine' } });
    await queue.move({ spaceId, id: page.pageId, node: 'page', name: 'Plan', parentId: to });
    await queue.delete({ spaceId, id: old, node: 'folder', name: 'Mine' });
    // Meanwhile someone renames Old, and deletes To.
    await spaces.updateMetadata(ctx, {
      spaceId,
      subject: { kind: 'folder', folderId: old },
      current,
      changes: { name: 'Theirs' },
    });
    await pages.deleteNode(ctx, { spaceId, nodeId: to });
    expect(await queue.send(ctx)).toBe('sent');
    expect((await queue.waitingNow(old)).map((entry) => [entry.kind, entry.failure?.kind])).toEqual(
      [
        ['rename', 'conflict'],
        ['delete', undefined],
      ],
    );
    await queue.discard({ kind: 'move', id: page.pageId });
    await queue.renameOnTop(old, await metadata());
    expect(await queue.send(ctx)).toBe('sent');
    expect(await parentNow(ctx, spaceId, page.pageId)).toBe(old);
    const [stopped] = await queue.waitingNow(old);
    expect(stoppedWhy(stopped!)).toBe('mayBeInside');
  });

  it('stop a folder’s delete as the folder made offline a refused move was to go into is dropped', async () => {
    const { ctx, queue, spaceId, page } = await device();
    const old = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Old' });
    const outer = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Outer' });
    const preview = await moves.previewMove(ctx, { spaceId, nodeId: page.pageId, parentId: old });
    await moves.moveNode(ctx, { preview });
    const metadata = newFolderMetadata('Made');
    const made = await queue.newFolder({ spaceId, parentId: outer, metadata });
    // Holding something, so it stops rather than goes as its folder is gone.
    await queue.newFolder({ spaceId, parentId: made.id, metadata });
    await queue.move({ spaceId, id: page.pageId, node: 'page', name: 'Plan', parentId: made.id });
    await queue.delete({ spaceId, id: old, node: 'folder', name: 'Old' });
    await pages.deleteNode(ctx, { spaceId, nodeId: outer });
    // What stops a folder stops what goes into it, and Old's delete waits for the next send.
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.waitingNow(page.pageId)).toMatchObject([{ failure: { kind: 'gone' } }]);
    expect(await queue.waitingNow(old)).toMatchObject([{ kind: 'delete', failure: null }]);
    await queue.discard({ kind: 'folder', id: made.id });
    await queue.newFolder({ spaceId, parentId: null, folderId: made.id, metadata });
    expect(await queue.delete({ spaceId, id: made.id, node: 'folder', name: 'Made' })).toBe(
      'dropped',
    );
    expect(await queue.waitingNow(page.pageId)).toEqual([]);
    expect(await queue.send(ctx)).toBe('sent');
    expect(await parentNow(ctx, spaceId, page.pageId)).toBe(old);
    expect((await queue.waitingNow(old)).map(stoppedWhy)).toEqual(['mayBeInside']);
  });

  it('send a folder’s delete once the folder’s own refused move is dismissed', async () => {
    const { ctx, queue, spaceId } = await device();
    const old = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Old' });
    const to = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'To' });
    await queue.move({ spaceId, id: old, node: 'folder', name: 'Old', parentId: to });
    await queue.delete({ spaceId, id: old, node: 'folder', name: 'Old' });
    await pages.deleteNode(ctx, { spaceId, nodeId: to });
    expect(await queue.send(ctx)).toBe('sent');
    await queue.discard({ kind: 'move', id: old });
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(await parentNow(ctx, spaceId, old)).toBeUndefined();
  });

  it('say what may be inside of a delete that stopped for another reason before the move did', async () => {
    const { ctx, queue, spaceId, page, failing } = await device();
    const old = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Old' });
    const to = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'To' });
    const preview = await moves.previewMove(ctx, { spaceId, nodeId: page.pageId, parentId: old });
    await moves.moveNode(ctx, { preview });
    const path = pageRoutes.deleteNode.path.replace(':spaceId', spaceId).replace(':nodeId', old);
    await queue.delete({ spaceId, id: old, node: 'folder', name: 'Old' });
    expect(await queue.send(failing(path, 'rate-limited', 429, 'DELETE'))).toBe('sent');
    expect(await queue.entries()).toMatchObject([{ kind: 'delete', failure: { kind: 'refused' } }]);
    await queue.move({ spaceId, id: page.pageId, node: 'page', name: 'Plan', parentId: to });
    await pages.deleteNode(ctx, { spaceId, nodeId: to });
    expect(await queue.send(ctx)).toBe('sent');
    await queue.discard({ kind: 'move', id: page.pageId });
    expect((await queue.waitingNow(old)).map(stoppedWhy)).toEqual(['mayBeInside']);
  });

  it('stop a folder’s delete for a folder taken out of it into one that is in that by now', async () => {
    const { ctx, queue, spaceId } = await device();
    const folder = (name: string, parentId: FolderId | null = null) =>
      spaces.createFolder(ctx, { spaceId, parentId, name });
    const old = await folder('Old');
    const inner = await folder('Inner', old);
    const to = await folder('To');
    await queue.move({ spaceId, id: inner, node: 'folder', name: 'Inner', parentId: to });
    await queue.delete({ spaceId, id: old, node: 'folder', name: 'Old' });
    const preview = await moves.previewMove(ctx, { spaceId, nodeId: to, parentId: inner });
    await moves.moveNode(ctx, { preview });
    expect(await queue.send(ctx)).toBe('sent');
    expect(await parentNow(ctx, spaceId, inner)).toBe(old);
    expect(stoppedWhy((await queue.waitingNow(old))[0]!)).toBe('stillInside');
  });

  it('send text typed behind a publish pressed since before a delete tried again', async () => {
    const { ctx, queue, spaceId, page, old, beside, type, head, draft } = await stoppedInOld();
    const at = { spaceId, pageId: beside };
    // The page's change is older than the delete made now, but published and typed into after.
    const seen = await type(beside, 'first');
    await queue.delete({ spaceId, id: old, node: 'folder', name: 'Old' });
    await queue.publish({ page: at, title: 'Beside', draftHead: (await head(at))! });
    await queue.saveDraft({
      page: at,
      basedOn: (await head(at))!,
      region: null,
      payload: newPayload({ title: 'Beside', markdown: 'typed after' }),
      seen,
    });
    await queue.discard({ kind: 'move', id: page.pageId });
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    await trash.restoreDeleted(ctx, old);
    expect((await draft(at)).markdown).toBe('typed after');
  });

  it('keep a folder’s delete waiting while the tree can’t be read to tell what is in it', async () => {
    const { ctx, person, queue, spaceId, page, old, tree } = await stoppedInOld();
    // Answers that don't say, and how the send ends with each, to go again.
    const UNSAID = [
      [() => Promise.reject(new TypeError('No answer')), 'offline'],
      [async () => refusal(429, 'rate-limited', { 'retry-after': '7' }), { later: 7_000 }],
      [async () => refusal(503, 'internal'), { later: 30_000 }],
      [async () => new Response('<html>Sign in</html>'), { later: 30_000 }],
    ] as const;
    await queue.retry({ kind: 'delete', id: old });
    let ahead = 0;
    for (const [answer, outcome] of UNSAID) {
      const blind: ClientContext = {
        ...ctx,
        api: createApiClient({
          fetch: async (url, init) =>
            new URL(url, 'http://app').pathname === tree
              ? answer()
              : person.browser.fetch(url, init),
        }),
      };
      ahead += 100_000;
      const back = clockAhead(ahead);
      expect(await queue.send(blind).finally(back)).toEqual(outcome);
      expect(await queue.waitingNow(old)).toMatchObject([{ kind: 'delete', failure: null }]);
      expect(await parentNow(ctx, spaceId, page.pageId)).toBe(old);
    }
  });

  it('send what was typed in the folder since before a delete tried again', async () => {
    const { ctx, queue, spaceId, settle, old, beside, type, draft } = await stoppedInOld();
    await type(beside, 'typed since');
    // One made here since, in a folder made here, goes first too.
    const made = await queue.newFolder({
      spaceId,
      parentId: old,
      metadata: newFolderMetadata('Made'),
    });
    const payload = newPayload({ title: 'New', markdown: 'made since' });
    const { id: added } = await queue.newPage({ spaceId, parentId: made.id, payload });
    await settle();
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(await parentNow(ctx, spaceId, old)).toBeUndefined();
    // All of it is in the trash with the folder.
    const [trashed] = (await trash.loadTrash(ctx)).filter((item) => item.nodeId === old);
    await trash.restoreTrash(ctx, trashed!.trashId);
    expect((await draft({ spaceId, pageId: beside })).markdown).toBe('typed since');
    expect((await draft({ spaceId, pageId: added })).markdown).toBe('made since');
  });

  it('send what was typed in a folder within before the delete of either', async () => {
    const { ctx, queue, spaceId, settle, old, type } = await stoppedInOld();
    const inner = await spaces.createFolder(ctx, { spaceId, parentId: old, name: 'Inner' });
    const within = await pages.createPage(ctx, { spaceId, parentId: inner, title: 'Within' });
    await queue.delete({ spaceId, id: inner, node: 'folder', name: 'Inner' });
    await type(within, 'typed since');
    await settle();
    expect(await queue.send(ctx)).toBe('sent');
    // The text went. The inner folder's own delete finds it in the trash already.
    expect(await queue.entries()).toMatchObject([{ kind: 'delete', id: inner }]);
    expect(await parentNow(ctx, spaceId, old)).toBeUndefined();
  });

  it('send what is typed in the folder while its delete looks at the tree before it', async () => {
    const { ctx, person, queue, spaceId, page, old, beside, type, draft, tree } =
      await stoppedInOld();
    await queue.retry({ kind: 'delete', id: old });
    let typed = false;
    const typing: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          const answer = await person.browser.fetch(url, init);
          if (!typed && new URL(url, 'http://app').pathname === tree) {
            typed = true;
            await type(beside, 'typed as it looked');
          }
          return answer;
        },
      }),
    };
    expect(await queue.send(typing)).toBe('sent');
    expect(typed).toBe(true);
    // The text went, then the delete was decided.
    expect((await draft({ spaceId, pageId: beside })).markdown).toBe('typed as it looked');
    expect((await queue.entries()).map((entry) => [entry.id, entry.kind])).toEqual([
      [old, 'delete'],
      [page.pageId, 'move'],
    ]);
  });

  it('keep its place before what was typed elsewhere since', async () => {
    const { ctx, person, queue, settle, spaceId, old, type } = await stoppedInOld();
    const elsewhere = await pages.createPage(ctx, { spaceId, parentId: null, title: 'Elsewhere' });
    await type(elsewhere, 'See [[Beside]].');
    await settle();
    const went: string[] = [];
    const deleted = pageRoutes.deleteNode.path.replace(':spaceId', spaceId).replace(':nodeId', old);
    const noting: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          const { pathname } = new URL(url, 'http://app');
          if (pathname === deleted) went.push('delete');
          else if (init?.method === 'POST' && pathname.includes(elsewhere)) went.push('draft');
          return person.browser.fetch(url, init);
        },
      }),
    };
    expect(await queue.send(noting)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(went[0]).toBe('delete');
    expect(went).toContain('draft');
  });

  // Text a live session holds back is waited for instead (#1997, below).
  it('go past what was typed in the folder since that waits for the person', async () => {
    const { ctx, queue, spaceId, settle, old, beside, type, head, failing } = await stoppedInOld();
    const at = { spaceId, pageId: beside };
    const seen = await type(beside, 'ready');
    await queue.publish({ page: at, title: 'Beside', draftHead: (await head(at))! });
    await queue.saveDraft({
      page: at,
      basedOn: (await head(at))!,
      region: null,
      payload: newPayload({ title: 'Beside', markdown: 'typed after' }),
      seen,
    });
    // The publish stops, and what was typed after waits behind it.
    const path = pageRoutes.saveDraft.path.replace(':pageId', beside);
    expect(await queue.send(failing(path, 'rate-limited', 429))).toBe('sent');
    await settle();
    expect(await queue.send(ctx)).toBe('sent');
    expect(await parentNow(ctx, spaceId, old)).toBeUndefined();
    // Its text stays here.
    const left = await queue.waitingNow(beside);
    expect(left.map(({ kind, failure }) => [kind, failure?.kind])).toEqual(
      expect.arrayContaining([
        ['page', undefined],
        ['publish', 'refused'],
      ]),
    );
  });

  it('send a page’s text typed since its delete stopped before that delete, and one pressed again', async () => {
    const { ctx, queue, spaceId, page, head, payload, failing, draft } = await device();
    const toDelete = { spaceId, id: page.pageId, node: 'page', name: 'Plan' } as const;
    const path = pageRoutes.deleteNode.path
      .replace(':spaceId', spaceId)
      .replace(':nodeId', page.pageId);
    for (const again of ['retried', 'pressed'] as const) {
      await queue.delete(toDelete);
      expect(await queue.send(failing(path, 'forbidden', 403, 'DELETE'))).toBe('sent');
      expect(await queue.entries()).toMatchObject([{ kind: 'delete', failure: { kind: 'gone' } }]);
      await queue.saveDraft({
        page,
        basedOn: (await head())!,
        region: null,
        payload: payload(`typed, then ${again}`),
        seen: null,
      });
      if (again === 'retried') await queue.retry({ kind: 'delete', id: page.pageId });
      else await queue.delete(toDelete);
      expect(await queue.send(ctx)).toBe('sent');
      expect(await queue.entries()).toEqual([]);
      const [trashed] = (await trash.loadTrash(ctx)).filter((item) => item.nodeId === page.pageId);
      await trash.restoreTrash(ctx, trashed!.trashId);
      expect((await draft()).markdown).toBe(`typed, then ${again}`);
    }
  });
});

describe('a folder’s delete and text held back in it (#1997)', () => {
  // `Plan` in `Inner`, in `Old`, typed in offline, then `Old` deleted.
  const heldInside = async () => {
    const on = await device();
    const { ctx, queue, spaceId, page, based, payload } = on;
    const old = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Old' });
    const inner = await spaces.createFolder(ctx, { spaceId, parentId: old, name: 'Inner' });
    const into = async (parentId: FolderId | null) => {
      const preview = await moves.previewMove(ctx, { spaceId, nodeId: page.pageId, parentId });
      await moves.moveNode(ctx, { preview });
    };
    await into(inner);
    const type = (markdown = 'typed offline') =>
      queue.saveDraft({
        page,
        basedOn: based,
        region: null,
        payload: payload(markdown),
        seen: null,
      });
    const remove = (id = old) => queue.delete({ spaceId, id, node: 'folder', name: 'Old' });
    const held = async (id: PageId) => id === page.pageId;
    // As the app, which looks again every 30 seconds while a page is held.
    const reads = { tree: 0 };
    const tree = structureRoutes.tree.path.replace(':spaceId', spaceId);
    const counting: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          if (new URL(url, 'http://app').pathname === tree) reads.tree += 1;
          return on.person.browser.fetch(url, init);
        },
      }),
    };
    const there = async (id: string = old) => {
      const { folders, pages: listed } = await spaces.loadStructure(ctx, spaceId);
      return [...folders, ...listed].some((node) => node.id === id);
    };
    /** What the page holds once put back from the trash with its folder. */
    const restored = async () => {
      const item = (await trash.loadTrash(ctx)).find((each) => each.nodeId === old);
      await trash.restoreTrash(ctx, item!.trashId);
      return (await on.draft()).markdown;
    };
    return { ...on, old, inner, into, type, remove, held, reads, counting, there, restored };
  };

  it('wait for it, however deep it is, and hold up nothing else', async () => {
    const { ctx, queue, spaceId, page, type, remove, held, there, restored, head } =
      await heldInside();
    const other = {
      spaceId,
      pageId: await pages.createPage(ctx, { spaceId, parentId: null, title: 'Other' }),
    };
    const unrelated = await spaces.createFolder(ctx, {
      spaceId,
      parentId: null,
      name: 'Unrelated',
    });
    await type();
    await remove();
    await remove(unrelated);
    await queue.saveDraft({
      page: other,
      basedOn: (await head(other))!,
      region: null,
      payload: newPayload({ title: 'Other', markdown: 'typed elsewhere' }),
      seen: null,
    });
    for (let again = 0; again < 2; again += 1) {
      expect(await queue.send(ctx, { held })).toBe('sent');
      expect((await queue.entries()).map(({ kind, failure }) => [kind, failure])).toEqual([
        ['page', null],
        ['delete', null],
      ]);
    }
    expect(await there()).toBe(true);
    expect(await there(unrelated)).toBe(false);
    expect((await queue.waitingNow(page.pageId)).length).toBe(1);

    expect(await queue.send(ctx, { held: async () => false })).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(await there()).toBe(false);
    expect(await restored()).toBe('typed offline');
  });

  it('wait for a page moved in before it was typed in, not for one moved out', async () => {
    for (const to of ['in', 'out'] as const) {
      const { ctx, queue, spaceId, page, inner, into, type, remove, held, there } =
        await heldInside();
      if (to === 'in') await into(null);
      const parentId = to === 'in' ? inner : null;
      await queue.move({ spaceId, id: page.pageId, node: 'page', name: 'Plan', parentId });
      await type();
      await remove();
      expect(await queue.send(ctx, { held })).toBe('sent');
      expect(await there()).toBe(to === 'in');
      expect(await queue.send(ctx, { held: async () => false })).toBe('sent');
      expect(await queue.entries()).toEqual([]);
      expect(await there()).toBe(false);
      expect(await there(page.pageId)).toBe(to === 'out');
    }
  });

  it('wait for what was typed in it since it was made too', async () => {
    const { ctx, queue, type, remove, held, there, restored } = await heldInside();
    await remove();
    await type('typed since');
    expect(await queue.send(ctx, { held })).toBe('sent');
    expect(await there()).toBe(true);
    expect(await queue.send(ctx, { held: async () => false })).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(await restored()).toBe('typed since');
  });

  it('go in the end where it is never let go, counting only the time the app sends', async () => {
    const { ctx, queue, page, type, remove, held, reads, counting, there } = await heldInside();
    await type();
    await remove();
    const send = () => queue.send(counting, { held });
    let ahead = 0;
    const later = async (ms: number) => {
      ahead += ms;
      const back = clockAhead(ahead);
      try {
        expect(await send()).toBe('sent');
      } finally {
        back();
      }
    };
    expect(await send()).toBe('sent');
    // Offline for hours, or the clock set back: the session has only just had its chance.
    await later(5 * 60 * 60_000);
    await later(-5 * 60 * 60_000);
    for (let looks = 0; looks < 7; looks += 1) await later(30_000);
    expect(await there()).toBe(true);
    // Where the page is was asked once, not at every look.
    expect(reads.tree).toBe(1);
    for (let looks = 0; looks < 2; looks += 1) await later(30_000);
    expect(await there()).toBe(false);
    // Its text stays here, to be sent once the folder is put back.
    expect(await queue.entries()).toMatchObject([{ kind: 'page', failure: null }]);
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.waitingNow(page.pageId)).toMatchObject([{ failure: { kind: 'gone' } }]);
  });

  it('wait afresh once Delete is pressed again', async () => {
    const { queue, type, remove, held, counting, there } = await heldInside();
    await type();
    await remove();
    const lookFor = async (minutes: number, from: number) => {
      for (let minute = 0; minute <= minutes; minute += 1) {
        const back = clockAhead((from + minute) * 60_000);
        await queue.send(counting, { held });
        back();
      }
    };
    await lookFor(4, 0);
    await remove();
    await lookFor(4, 4);
    expect(await there()).toBe(true);
    await lookFor(1, 8);
    expect(await there()).toBe(false);
  });

  it('wait afresh once it stopped and is tried again', async () => {
    const { ctx, queue, spaceId, old, type, remove, held, failing, there } = await heldInside();
    await type();
    await remove();
    const path = pageRoutes.deleteNode.path.replace(':spaceId', spaceId).replace(':nodeId', old);
    const refused = failing(path, 'forbidden', 403, 'DELETE');
    for (let minute = 0; minute <= 5; minute += 1) {
      const back = clockAhead(minute * 60_000);
      await queue.send(refused, { held });
      back();
    }
    expect((await queue.waitingNow(old))[0]?.failure).not.toBeNull();
    await queue.retry({ kind: 'delete', id: old });
    expect(await queue.send(ctx, { held })).toBe('sent');
    expect(await there()).toBe(true);
    expect(await queue.waitingNow(old)).toMatchObject([{ failure: null }]);
  });

  it('wait for text in a folder the server leaves out of the tree, which may be in it', async () => {
    const { ctx, person, queue, spaceId, inner, type, remove, held, there } = await heldInside();
    await type();
    await remove();
    const tree = structureRoutes.tree.path.replace(':spaceId', spaceId);
    const without: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          const answer = await person.browser.fetch(url, init);
          if (new URL(url, 'http://app').pathname !== tree) return answer;
          const listed = (await answer.json()) as { folders: { id: string }[] };
          return Response.json({
            ...listed,
            folders: listed.folders.filter((folder) => folder.id !== inner),
          });
        },
      }),
    };
    expect(await queue.send(without, { held })).toBe('sent');
    expect(await there()).toBe(true);
  });

  it('wait for text held back in it that is typed as its delete is decided', async () => {
    const { ctx, queue, type, remove, held, there } = await heldInside();
    // A change to the page that went to be held, and is gone as the queue is listed
    // for the delete, then typed again right before the turn that decides.
    await type();
    await remove();
    const [change] = (await queue.entries()).filter((entry) => entry.kind === 'page');
    const real = queue.entriesNow.bind(queue);
    let listings = 0;
    const spy = vi.spyOn(queue, 'entriesNow').mockImplementation(async () => {
      listings += 1;
      const entries = await real();
      return listings === 2 ? entries.filter((entry) => entry.id !== change!.id) : entries;
    });
    expect(await queue.send(ctx, { held })).toBe('sent');
    spy.mockRestore();
    expect(listings).toBeGreaterThan(2);
    expect(await there()).toBe(true);
  });

  it('wait for a move behind text held back for as long as it waits', async () => {
    const { queue, spaceId, page, type, remove, held, counting, there } = await heldInside();
    await type();
    await queue.move({ spaceId, id: page.pageId, node: 'page', name: 'Plan', parentId: null });
    await remove();
    for (let minute = 0; minute <= 8; minute += 1) {
      const back = clockAhead(minute * 60_000);
      expect(await queue.send(counting, { held })).toBe('sent');
      back();
    }
    // Gone past it, the page would be in the trash, not where it was moved.
    expect(await there()).toBe(true);
    expect((await queue.entries()).map(({ kind }) => kind)).toEqual(['page', 'move', 'delete']);
  });

  it('wait for text whose file can’t be read for now, for as long at most', async () => {
    const { ctx, store, queue, page, based, payload, attach, remove, there, restored } =
      await heldInside();
    const ref = await attach('map.txt');
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: { ...payload('with a map'), attachments: [ref] },
      seen: null,
    });
    await remove();
    const { read } = store.queue;
    store.queue.read = async (name) => {
      if (name.startsWith('b')) throw new Error('EBUSY');
      return read.call(store.queue, name);
    };
    expect(await queue.send(ctx)).toBe('offline');
    expect(await there()).toBe(true);
    store.queue.read = read;
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(await restored()).toBe('with a map');
    // One that never can be read holds it no longer than any other.
    const other = await heldInside();
    await other.queue.saveDraft({
      page: other.page,
      basedOn: other.based,
      region: null,
      payload: { ...other.payload('with a map'), attachments: [await other.attach('map.txt')] },
      seen: null,
    });
    await other.remove();
    const readable = other.store.queue.read;
    other.store.queue.read = async (name) => {
      if (name.startsWith('b')) throw new Error('EBUSY');
      return readable.call(other.store.queue, name);
    };
    for (let minute = 0; minute <= 5; minute += 1) {
      expect(await other.there()).toBe(true);
      const back = clockAhead(minute * 60_000);
      await other.queue.send(other.ctx);
      back();
    }
    expect(await other.there()).toBe(false);
  });

  it('wait behind it when pressed online too', async () => {
    const { ctx, queue, spaceId, old, type, held, there, restored } = await heldInside();
    await type();
    const writer = createPageWriter({ queue, server: serverWrites(ctx), isOnline: () => true });
    const deleted = { spaceId, nodeId: old, node: 'folder', name: 'Old' } as const;
    expect(await writer.deleteNode(deleted)).toBe('waiting');
    expect(await queue.send(ctx, { held })).toBe('sent');
    expect(await there()).toBe(true);
    expect(await queue.send(ctx)).toBe('sent');
    expect(await restored()).toBe('typed offline');
  });
});

describe('a device whose storage fails for now', () => {
  // The names kept since `before`: what was just written.
  const added = async (store: ReturnType<typeof memoryKeptStore>, before: Set<string>) =>
    (await store.queue.list()).map((item) => item.name).filter((name) => !before.has(name));
  const names = async (store: ReturnType<typeof memoryKeptStore>) =>
    new Set((await store.queue.list()).map((item) => item.name));
  // Reads of `failing` fail, as a storage error does, while it holds them.
  const failReads = (store: ReturnType<typeof memoryKeptStore>, failing: Set<string>) => {
    const read = store.queue.read.bind(store.queue);
    store.queue.read = async (name) => {
      if (failing.has(name)) throw new Error('I/O error');
      return read(name);
    };
  };

  // The queue can't be listed, as the desktop's folder for a moment, whose
  // `list` then answers as if it were empty, until the returned undo.
  const failListing = (store: ReturnType<typeof memoryKeptStore>): (() => void) => {
    const { queue } = store;
    const { list, listOrFail } = queue;
    queue.list = async () => [];
    queue.listOrFail = async () => {
      throw new Error('EBUSY');
    };
    return () => void Object.assign(queue, { list, listOrFail });
  };

  it('ends a send as one to try again when the queue can’t be listed (#1740)', async () => {
    const { ctx, store, queue, page, based, draft, payload } = await device();
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('typed offline'),
      seen: null,
    });
    const listed = failListing(store);
    expect(await queue.send(ctx)).toBe('offline');
    listed();
    expect(await queue.send(ctx)).toBe('sent');
    expect((await draft()).markdown).toBe('typed offline');
  });

  // Its files can't be read, or the queue listed, from as its next try is
  // recorded, right as they are about to go up, until the returned undo.
  const failFiles = (
    { store, queue }: Pick<Awaited<ReturnType<typeof device>>, 'store' | 'queue'>,
    fails: 'listing' | 'read',
    only: (name: string) => boolean = () => true,
  ) => {
    const { read } = store.queue;
    let listed = () => {};
    const stop = queue.subscribe((event) => {
      if (event.kind !== 'recorded') return;
      stop();
      if (fails === 'listing') listed = failListing(store);
      else {
        store.queue.read = async (name) => {
          if (name.startsWith('b') && only(name)) throw new Error('EBUSY');
          return read(name);
        };
      }
    });
    return () => {
      stop();
      listed();
      store.queue.read = read;
    };
  };

  for (const kind of ['page', 'publish'] as const) {
    for (const fails of ['listing', 'read'] as const) {
      it(`waits, unstopped, when a file’s ${fails} fails as a ${kind} goes (#1840)`, async () => {
        const made = await device();
        const { ctx, queue, page, based, draft, payload, attach } = made;
        const ref = await attach('map.txt');
        const version = await queue.saveDraft({
          page,
          basedOn: based,
          region: null,
          payload: { ...payload('with a map'), attachments: [ref] },
          seen: null,
        });
        if (kind === 'publish') {
          await queue.publish({ page, title: 'Plan', draftHead: based });
          await queue.saveDraft({
            page,
            basedOn: based,
            region: null,
            payload: { ...payload('typed after'), attachments: [ref] },
            seen: version,
          });
        }
        const undo = failFiles(made, fails);
        expect(await queue.send(ctx)).toBe('offline');
        undo();
        const entries = await queue.entries();
        expect(entries).toHaveLength(kind === 'publish' ? 2 : 1);
        expect(entries).toMatchObject(entries.map(() => ({ failure: null, sending: null })));
        expect((await draft()).markdown).toBe('first words');
        expect(await queue.send(ctx)).toBe('sent');
        expect(await queue.entries()).toEqual([]);
        expect((await draft()).attachments.map((file) => file.name)).toEqual(['map.txt']);
      });
    }
  }

  it('holds back no other change for a file that can’t be read, nor its own if the server has it (#1840)', async () => {
    const made = await device();
    const { ctx, store, queue, spaceId, page, based, head, draft, payload, attach } = made;
    const pageId = await pages.createPage(ctx, {
      spaceId,
      parentId: null,
      title: 'Other',
      markdown: 'theirs',
    });
    const other = { spaceId, pageId };
    const before = await names(store);
    const unread = await attach('map.txt');
    const damaged = new Set(await added(store, before));
    const readable = await attach('list.txt');
    const save = async (at: pages.PageRef, basedOn: RevisionId, markdown: string) =>
      queue.saveDraft({
        page: at,
        basedOn,
        region: null,
        payload: { ...payload(markdown), attachments: at === page ? [unread, readable] : [] },
        seen: null,
      });
    await save(page, based, 'with a map');
    await save(other, (await head(other))!, 'typed after');
    const undo = failFiles(made, 'read', (name) => damaged.has(name));

    // The server lacks the file: its change waits, and the one behind it goes.
    // Tried again meanwhile, its other file doesn't go up each time.
    let uploads = 0;
    const counting: ClientContext = {
      ...ctx,
      api: {
        ...ctx.api,
        upload: (...args) => {
          uploads += 1;
          return ctx.api.upload(...args);
        },
      },
    };
    for (let tries = 0; tries < 3; tries++) expect(await queue.send(counting)).toBe('offline');
    expect(uploads).toBe(1);
    expect((await draft(other)).markdown).toBe('typed after');
    expect(await queue.entries()).toMatchObject([{ id: page.pageId, failure: null }]);

    // The server has it, as one uploaded when it was added: the change goes.
    undo();
    await pages.uploadBlob(ctx, page, 'draft', (await queue.blob(unread.blobHash))!);
    store.queue.read = ((read) => async (name: string) => {
      if (damaged.has(name)) throw new Error('I/O error');
      return read(name);
    })(store.queue.read);
    expect(await queue.send(ctx)).toBe('sent');
    expect((await draft()).attachments.map((file) => file.name)).toEqual(['map.txt', 'list.txt']);
  });

  it('sends no folder’s delete while what waits beside it can’t be listed (#1740)', async () => {
    const { ctx, person, store, queue, spaceId, page, old, tree } = await stoppedInOld();
    await queue.retry({ kind: 'delete', id: old });
    // Listed as the send starts, but not once the server's tree was read.
    let listed = () => {};
    const unlisted: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          const answer = await person.browser.fetch(url, init);
          if (new URL(url, 'http://app').pathname === tree) listed = failListing(store);
          return answer;
        },
      }),
    };
    expect(await queue.send(unlisted)).toBe('offline');
    listed();
    // The page moved out of it, whose move was refused, is there still.
    const { folders, pages: there } = await ctx.api.call(structureRoutes.tree, {
      params: { spaceId },
    });
    expect(folders.map((folder) => folder.id)).toContain(old);
    expect(there.find((node) => node.id === page.pageId)?.parentId).toBe(old);
    expect(await queue.waitingNow(old)).toMatchObject([{ kind: 'delete', failure: null }]);
    expect(await queue.send(ctx)).toBe('sent');
    expect(stoppedWhy((await queue.waitingNow(old))[0]!)).toBe('stillInside');
  });

  it('sends a page made offline again, with its file, when noting where it goes failed (#1741)', async () => {
    const { ctx, store, queue, spaceId, attach, draft } = await device();
    const made = await queue.newPage({
      spaceId,
      parentId: null,
      payload: newPayload({ title: 'Packing', markdown: 'socks' }),
    });
    const at = { spaceId, pageId: made.id };
    await queue.saveDraft({
      page: at,
      basedOn: made.newPage!.revisionId,
      region: null,
      payload: { ...made.payload, attachments: [await attach('list.txt')] },
      seen: made.version,
    });
    // The region its page goes in, kept beside it before its request, fails once.
    const write = store.queue.write.bind(store.queue);
    let failed = 0;
    store.queue.write = async (name, sealed) => {
      if (name.startsWith('r') && failed++ === 0) throw new Error('I/O error');
      return write(name, sealed);
    };
    expect(await queue.send(ctx)).toBe('offline');
    expect(failed).toBe(1);
    // Never asked for, so it waits as if never tried.
    expect(await queue.entries()).toMatchObject([{ failure: null, sending: null }]);
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect((await draft(at)).attachments.map((file) => file.name)).toEqual(['list.txt']);
  });

  it('lands a queued draft though its file fails to go, and says so (#1070)', async () => {
    const { ctx, store, queue, page, based, head, draft, payload, attach } = await device();
    const before = await names(store);
    const ref = await attach('map.txt');
    const files = new Set(await added(store, before));
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: { ...payload('with a map'), attachments: [ref] },
      seen: null,
    });
    // Deleting the file fails, as on a phone whose storage refuses it.
    const remove = store.queue.remove.bind(store.queue);
    store.queue.remove = async (gone) => {
      if (gone.some((name) => files.has(name))) throw new Error('I/O error');
      return remove(gone);
    };
    const landed: string[] = [];
    queue.subscribe((event) => {
      if (event.kind === 'landed') landed.push(event.revisionId);
    });

    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    expect(landed).toEqual([await head()]);
    expect((await draft()).markdown).toBe('with a map');
    // Left behind, for reclaiming later.
    expect(await queue.held([ref])).toEqual([ref]);
  });

  it('keeps a publish’s recorded draft when the change it hands it to can’t be read (#1069)', async () => {
    const { store, queue, page, based, head, losing, payload } = await device();
    const before = await names(store);
    const ready = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('ready'),
      seen: null,
    });
    const change = new Set(await added(store, before));
    await queue.publish({ page, title: 'Plan', draftHead: based });
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('more'),
      seen: ready,
    });
    // The publish's draft lands, its answer lost: the publish holds its ID.
    const path = pageRoutes.saveDraft.path.replace(':pageId', page.pageId);
    expect(await queue.send(losing(path))).toBe('offline');
    const publish = (await queue.entries()).find((entry) => entry.kind === 'publish');
    const recorded = publish?.kind === 'publish' ? publish.sending?.revisionId : undefined;
    expect(await head()).toBe(recorded);

    // Dismissed while the page's change can't be read: nothing goes, as its
    // ID couldn't be handed over.
    failReads(store, change);
    await expect(queue.discard(publish!)).rejects.toBeInstanceOf(QueueReadFailed);
    change.clear();
    const still = (await queue.entries()).find((entry) => entry.kind === 'publish');
    expect(still?.kind === 'publish' && still.sending?.revisionId).toBe(recorded);
  });

  it('leaves the queue as it was when a delete can’t read what waits for the page', async () => {
    const { store, queue, page, spaceId, based } = await device();
    const before = await names(store);
    await queue.publish({ page, title: 'Plan', draftHead: based });
    const publish = new Set(await added(store, before));
    failReads(store, publish);
    // Its publish can't be read, so nothing is written: no delete waits half made.
    await expect(
      queue.delete({ spaceId, id: page.pageId, node: 'page', name: 'Plan' }),
    ).rejects.toBeInstanceOf(QueueReadFailed);
    publish.clear();
    expect((await queue.entries()).map((entry) => entry.kind)).toEqual(['publish']);
  });

  it('puts a publish back as it was when its change’s removal fails after it stopped, so its landed draft goes as itself (#1138)', async () => {
    const { ctx, store, queue, page, based, draft, losing, payload } = await device();
    const names = async () => new Set((await store.queue.list()).map((item) => item.name));
    const before = await names();
    const ready = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('ready'),
      seen: null,
    });
    // The change's own entry, its name read right after its save.
    const changeName = [...(await names())].find((name) => !before.has(name));
    if (!changeName) throw new Error('No entry');
    await queue.publish({ page, title: 'Plan', draftHead: based });
    const typed = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('more'),
      seen: ready,
    });
    // The publish's draft lands, its answer lost: it holds its try.
    const path = pageRoutes.saveDraft.path.replace(':pageId', page.pageId);
    expect(await queue.send(losing(path))).toBe('offline');
    const held = (await queue.entries()).find((entry) => entry.kind === 'publish');
    const landed = held?.kind === 'publish' ? held.sending?.revisionId : undefined;
    expect(landed).toBeDefined();

    // Discarded, the change's removal fails: the publish is as it was.
    const remove = store.queue.remove.bind(store.queue);
    store.queue.remove = async (gone) => {
      if (gone.includes(changeName)) throw new Error('Storage failed');
      return remove(gone);
    };
    await expect(
      queue.discard({ kind: 'page', id: page.pageId }, { version: typed }),
    ).rejects.toThrow('Storage failed');
    store.queue.remove = remove;
    const publish = (await queue.entries()).find((entry) => entry.kind === 'publish');
    expect(publish).toMatchObject({
      failure: null,
      draft: { version: ready },
      sending: { revisionId: landed },
    });

    // Sent: its draft lands as itself, is published, and what was typed after goes on top.
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    const { heads } = await pages.loadPage(ctx, page.pageId);
    expect(heads.publishedCount).toBe(1);
    const opened = await pages.openRevisionOf(ctx, page, 'published', heads.publishedHead!);
    expect(opened.opened.kind === 'current' && opened.opened.payload.markdown).toBe('ready');
    const now = await draft();
    expect(now.markdown).toBe('more');
    expect(now.basedOn).toBe(landed);
  });

  it('puts back a publish that ticks saved on another base stopped, when their change or their own publish fails to be written (#1135)', async () => {
    // The writes, in turn: the stop, the change, the ticks' own publish.
    for (const failing of [2, 3]) {
      const { ctx, store, queue, page, based, payload } = await device();
      await pages.publishPage(ctx, page);
      const { publishedHead } = (await pages.loadPage(ctx, page.pageId)).heads;
      if (!publishedHead) throw new Error('Not published');
      const order = {
        page,
        title: 'Plan',
        draftHead: based,
        publishedOn: publishedHead,
        change: { ticked: 1, unticked: 0, properties: [] },
      };
      const names = async () => new Set((await store.queue.list()).map((item) => item.name));
      const first = await queue.saveTicked(
        { page, basedOn: based, region: null, payload: payload('- [x] one'), seen: null },
        order,
      );
      const was = await queue.entries();
      // Someone saved meanwhile, and the ticks go on top of theirs, whose publish fails to be written.
      await pages.saveDraft(ctx, { page, basedOn: based, payload: payload('theirs') });
      const theirs = (await pages.loadPage(ctx, page.pageId)).heads.draftHead;
      if (!theirs) throw new Error('No draft');
      const listed = await names();
      const write = store.queue.write.bind(store.queue);
      let writes = 0;
      store.queue.write = async (name, sealed) => {
        writes += 1;
        if (listed.has(name) && writes === failing) throw new Error('Storage failed');
        return write(name, sealed);
      };
      await expect(
        queue.saveTicked(
          {
            page,
            basedOn: theirs,
            region: null,
            payload: payload('- [x] one, on theirs'),
            seen: first,
            onTop: true,
          },
          order,
        ),
      ).rejects.toThrow('Storage failed');
      store.queue.write = write;
      // Both as they were: the change on its base, its publish with its draft, not stopped.
      expect(await queue.entries(), String(failing)).toEqual(was);
    }
  });

  it('saves a change as a new page once, though the change can’t be read again after', async () => {
    const { ctx, store, queue, page, spaceId, based, payload } = await device();
    const before = await names(store);
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('mine'),
      seen: null,
    });
    const change = await added(store, before);
    await pages.deleteNode(ctx, { spaceId, nodeId: page.pageId });
    expect(await queue.send(ctx)).toBe('sent');
    // Read once to be saved as a new page, then it can't be read for now.
    let reads = 0;
    const read = store.queue.read.bind(store.queue);
    store.queue.read = async (name) => {
      if (change.includes(name) && ++reads > 1) throw new Error('I/O error');
      return read(name);
    };
    const copy = await queue.saveAsNewPage(ctx, page.pageId, spaceId);
    store.queue.read = read;
    // The new page is made, and the change it came from stays, to go later.
    const waiting = (await queue.entries()).map((entry) => entry.id);
    expect(waiting).toEqual([page.pageId, copy]);
  });

  it('saves what was ticked with its publish, reading nothing after it writes', async () => {
    const { store, queue, page, based, payload } = await device();
    const before = await names(store);
    const seen = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('- [ ] milk'),
      seen: null,
    });
    const change = await added(store, before);
    // Read before the ticks are written, then not for now.
    let reads = 0;
    const read = store.queue.read.bind(store.queue);
    store.queue.read = async (name) => {
      if (change.includes(name) && ++reads > 2) throw new Error('I/O error');
      return read(name);
    };
    await queue.saveTicked(
      { page, basedOn: based, region: null, payload: payload('- [x] milk'), seen },
      { page, title: 'Plan', draftHead: based, change: { ticked: 1, unticked: 0, properties: [] } },
    );
    store.queue.read = read;
    const kinds = (await queue.entries()).map((entry) => entry.kind).sort();
    expect(kinds).toEqual(['page', 'publish']);
  });

  it('waits to send while a change can’t be read, never deciding without it (#1069)', async () => {
    const { ctx, store, queue, page, based, draft, payload } = await device();
    const before = await names(store);
    const ready = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('ready'),
      seen: null,
    });
    const change = new Set(await added(store, before));
    await queue.publish({ page, title: 'Plan', draftHead: based });
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('more'),
      seen: ready,
    });
    failReads(store, change);
    // Without the change, the publish would stop as changed meanwhile.
    expect(await queue.send(ctx)).toBe('offline');
    change.clear();
    for (const entry of await queue.entries()) expect(entry.failure).toBeNull();
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    const { heads } = await pages.loadPage(ctx, page.pageId);
    expect(heads.publishedCount).toBe(1);
    expect((await draft()).markdown).toBe('more');
  });

  it('moves what was typed after a publish onto its landed draft, though it can’t be read just then (#1107)', async () => {
    const { ctx, person, store, queue, page, based, head, draft, payload } = await device();
    const before = await names(store);
    const ready = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('ready'),
      seen: null,
    });
    const change = await added(store, before);
    await queue.publish({ page, title: 'Plan', draftHead: based });
    await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('more'),
      seen: ready,
    });
    // The change can't be read from the moment the publish's draft lands.
    const failing = new Set<string>();
    failReads(store, failing);
    const path = pageRoutes.saveDraft.path.replace(':pageId', page.pageId);
    const landing: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          const answer = await person.browser.fetch(url, init);
          if (init?.method === 'POST' && new URL(url, 'http://app').pathname === path) {
            if (answer.ok) for (const name of change) failing.add(name);
          }
          return answer;
        },
      }),
    };
    expect(await queue.send(landing)).toBe('offline');
    const landed = await head();
    expect(landed).not.toBe(based);

    failing.clear();
    expect(await queue.send(ctx)).toBe('sent');
    expect(await queue.entries()).toEqual([]);
    const { heads } = await pages.loadPage(ctx, page.pageId);
    expect(heads.publishedCount).toBe(1);
    // What was typed after went on top of the landed draft, not as a conflict with it.
    const now = await draft();
    expect(now.markdown).toBe('more');
    expect(now.basedOn).toBe(landed);
  });
});

describe('a lock while changes made offline are sent', () => {
  it('stops sending without a failure, and the next session lands what went, once', async () => {
    const person = await personWithVault(t);
    const store = memoryKeptStore();
    const ctx = await openSession(person.api, person.vault, { content: store });
    const queue = ctx.keptContent?.queue;
    if (!queue) throw new Error('The session keeps nothing');
    const spaceId = await spaces.createSpace(ctx, { name: 'Notes' });
    const pageId = await pages.createPage(ctx, { spaceId, parentId: null, title: 'Plan' });
    const page: pages.PageRef = { spaceId, pageId };
    const head = async () => (await pages.loadPage(ctx, pageId)).heads.draftHead;
    const based = await head();
    if (!based) throw new Error('No draft');
    const payload = (markdown: string) => newPayload({ title: 'Plan', markdown });
    const first = await queue.saveDraft({
      page,
      basedOn: based,
      region: null,
      payload: payload('offline words'),
      seen: null,
    });
    // While the save is on its way, the person types more, and the vault
    // locks: the save lands, and its answer can't be recorded.
    const path = pageRoutes.saveDraft.path.replace(':pageId', pageId);
    const locking: ClientContext = {
      ...ctx,
      api: createApiClient({
        fetch: async (url, init) => {
          const answer = await person.browser.fetch(url, init);
          if (init?.method !== 'GET' && new URL(url, 'http://app').pathname === path) {
            const more = payload('and more');
            await queue.saveDraft({
              page,
              basedOn: based,
              region: null,
              payload: more,
              seen: first,
            });
            ctx.keptContent?.close();
          }
          return answer;
        },
      }),
    };

    expect(await queue.send(locking)).toBe('offline');
    const [waiting, ...others] = await queue.entries();
    expect(others).toEqual([]);
    const recorded = waiting?.kind === 'page' ? waiting.sending?.revisionId : undefined;
    expect(recorded).toBeDefined();
    expect(await head()).toBe(recorded);

    // Unlocked again: the recorded version goes again, `duplicate` says it
    // landed, and what was typed after goes on top of it.
    const next = await openSession(person.api, person.vault, { content: store });
    const again = next.keptContent?.queue;
    expect(await again?.send(next)).toBe('sent');
    expect(await again?.entries()).toEqual([]);
    const now = await head();
    if (!now) throw new Error('No draft');
    const opened = await pages.openRevisionOf(next, page, 'draft', now, { fresh: true });
    expect(opened.opened.kind === 'current' && opened.opened.payload.markdown).toBe('and more');
    expect(opened.record.basedOn).toBe(recorded);
  });
});
