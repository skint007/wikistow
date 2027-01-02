// A session that couldn't take up the changes waiting on its device, as after
// the person's keys were replaced (#1549): what would go ahead of one is
// refused, by what it is for, and nothing reaches the server.
import { describe, expect, it } from 'vite-plus/test';
import { pageRoutes, structureRoutes, type Position } from '@wikistow/contracts';
import {
  AccountId,
  AttachmentId,
  type AttachmentRef,
  ChangesHeld,
  copyOperations,
  createApiClient,
  FolderId,
  generateIdentity,
  IdentityId,
  InstallationId,
  keptOperations,
  memoryKeptStore,
  moveOperations,
  newId,
  newPayload,
  openSession,
  orderOperations,
  PageId,
  pageOperations,
  publicLinkOperations,
  publicationOperations,
  RevisionId,
  SpaceId,
  spaceOperations,
  trashOperations,
} from '../src/index.ts';

const installationId = newId(InstallationId);
const spaceId = newId(SpaceId);
const folderId = newId(FolderId);
const other = newId(FolderId);
// A folder whose delete waits, and one in it.
const going = newId(FolderId);
const inside = newId(FolderId);
// A folder whose move waits, into the one whose delete does.
const movedIn = newId(FolderId);
const [queued, moved, free] = [newId(PageId), newId(PageId), newId(PageId)];
// A page in the folder whose delete waits, one in a folder the server leaves
// out of its tree, and one in the trash.
const [goes, astray, trashed] = [newId(PageId), newId(PageId), newId(PageId)];
// A page in a folder that is in another.
const deep = newId(PageId);

/** A move of a folder the server has not listed yet, to a place in `parentId`. */
const unseenMove = (parentId: FolderId) => ({
  ...{ spaceId, id: newId(FolderId), node: 'folder' as const, name: 'New' },
  ...{ parentId, position: 'a0' as Position },
});

type Queue = keptOperations.KeptContent['queue'];

/**
 * A Publish of `queued`, a move of `moved`, an order of `folderId`, a move of
 * `movedIn` into `going` and a delete of `going`.
 */
async function usual(queue: Queue) {
  const page = { spaceId, pageId: queued };
  await queue.publish({ page, title: 'Plan', draftHead: newId(RevisionId) });
  await queue.move({ spaceId, id: moved, node: 'page', name: 'Moved', parentId: null });
  await queue.order({
    spaceId,
    parentId: folderId,
    name: 'Folder',
    positions: [{ nodeId: free, position: 'a0' as Position }],
  });
  await queue.move({ spaceId, id: movedIn, node: 'folder', name: 'In', parentId: going });
  await queue.delete({ spaceId, id: going, node: 'folder', name: 'Going' });
}

/**
 * A session under a second key, whose device keeps what `waiting` queued
 * under the first. With `held`, its storage fails as they are sealed again.
 */
async function opened({
  held = true,
  unlisted = false,
  waiting = usual,
}: {
  held?: boolean;
  unlisted?: boolean;
  waiting?: (queue: Queue) => Promise<unknown>;
} = {}) {
  const id = newId(IdentityId);
  const first = generateIdentity({ kind: 'human', id });
  const second = generateIdentity({ kind: 'human', id, keyVersion: 2 });
  const store = memoryKeptStore();
  const before = await keptOperations.KeptContent.open(store, { identity: first, installationId });
  // An index under the first key: with none, nothing kept is lost, and the session goes on.
  await before.keepList({ spaces: [], order: { homeId: null, spaceIds: [] }, shared: [] });
  await waiting(before.queue);
  const read = store.queue.read.bind(store.queue);
  if (held) {
    store.queue.read = async () => {
      throw new Error('Held by another program');
    };
  }
  if (unlisted) {
    store.queue.listOrFail = async () => {
      throw new Error('The folder is held');
    };
  }
  const asked: string[] = [];
  // Only what a delete reads of the space's tree, given as parsed.
  const tree = {
    folders: [
      ...[folderId, other, going, movedIn].map((id) => ({ id, parentId: null })),
      { id: inside, parentId: going },
    ],
    pages: [
      ...[queued, moved, free].map((id) => ({ id, parentId: folderId })),
      { id: goes, parentId: going },
      { id: deep, parentId: inside },
      { id: astray, parentId: newId(FolderId) },
    ],
  };
  const ctx = await openSession(
    createApiClient({
      fetch: async (url, init) => {
        const { pathname } = new URL(url, 'http://app');
        if (pathname === '/api/installation') {
          return Response.json({ installationId, publicRegistration: false, restore: null });
        }
        if (pathname === '/api/me/contacts') return Response.json({ record: null, chain: [] });
        asked.push(`${init.method} ${pathname}`);
        return Response.json({ error: { code: 'not-found', message: 'No' } }, { status: 404 });
      },
    }),
    {
      accountId: AccountId.parse('held-account'),
      identity: second,
      retired: [first],
      vaultKey: new Uint8Array(32),
    },
    { content: store },
  );
  const { call } = ctx.api;
  // Only what a restore reads of the trash.
  const items = [{ trashId: 'trash-1', spaceId, nodeId: trashed, kind: 'page' }];
  ctx.api.call = ((route: unknown, ...rest: unknown[]) =>
    route === structureRoutes.tree
      ? Promise.resolve(tree)
      : route === pageRoutes.listTrash
        ? Promise.resolve({ items })
        : (call as (...args: unknown[]) => unknown)(route, ...rest)) as typeof call;
  return { ctx, asked, store, read };
}

type Opened = Awaited<ReturnType<typeof opened>>;

/** How `run` failed: `held`, with nothing sent, or `sent`, as the server was asked. */
async function outcome({ asked }: Opened, run: Promise<unknown>) {
  const error = await run.then(
    () => null,
    (caught: unknown) => caught,
  );
  const sent = asked.splice(0).length > 0;
  return error instanceof ChangesHeld && !sent ? 'held' : sent ? 'sent' : error;
}

const seen = { publishedHead: newId(RevisionId), permissionVersion: 1 };
const draft = { draftHead: newId(RevisionId), publishedHead: null };

const copyInto = (ctx: Opened['ctx'], parentId: FolderId | null, sourceIds: readonly string[]) =>
  copyOperations.makeCopy(ctx, {
    copyId: 'copy-1',
    source: { spaceId, nodeId: sourceIds[0] },
    destination: { spaceId, parentId },
    nodes: sourceIds.map((sourceId) => ({ sourceId })),
  } as unknown as copyOperations.CopyPreview);

const actions: Record<string, (ctx: Opened['ctx'], pageId: PageId) => Promise<unknown>> = {
  Publish: (ctx, pageId) =>
    pageOperations.publishPage(ctx, { spaceId, pageId }, { expected: draft }),
  Delete: (ctx, pageId) => pageOperations.deleteNode(ctx, { spaceId, nodeId: pageId }),
  Restore: (ctx, pageId) =>
    pageOperations.restorePublished(ctx, { spaceId, pageId }, newId(RevisionId)),
  Move: (ctx, nodeId) =>
    moveOperations.moveNode(ctx, {
      preview: { spaceId, nodeId, crossing: false } as unknown as moveOperations.MovePreview,
    }),
  'Publish to another space': (ctx, pageId) =>
    publicationOperations.publishToSpace(ctx, {
      preview: {
        source: { spaceId, pageId },
        destination: { spaceId, pageId: newId(PageId), parentId: null, state: 'new' },
        opened: {
          opened: { kind: 'current', payload: newPayload({ title: 'Plan', markdown: 'ready' }) },
        },
      } as unknown as publicationOperations.PublicationPreview,
      attachmentIds: new Set(),
    }),
  Copy: (ctx, sourceId) => copyInto(ctx, other, [sourceId]),
};

describe('a session that couldn’t take up the changes waiting on its device (#1549)', () => {
  it('says how many wait, and leaves them for the next session', async () => {
    const { ctx, store, read } = await opened();
    expect(ctx.keptContent).toBeUndefined();
    expect(await ctx.heldChanges?.count()).toBe(5);
    store.queue.read = read;
    expect((await store.queue.list()).length).toBe(5);
  });

  for (const [name, act] of Object.entries(actions)) {
    it(`refuses ${name} for a page with a change waiting, and for no other`, async () => {
      const session = await opened();
      expect(await outcome(session, act(session.ctx, queued))).toBe('held');
      expect(await outcome(session, act(session.ctx, moved))).toBe('held');
      expect(await outcome(session, act(session.ctx, free))).toBe('sent');
    });
  }

  it('refuses Unpublish only while a Publish waits, which would undo it', async () => {
    const session = await opened();
    const unpublish = (pageId: PageId) =>
      pageOperations.unpublishPage(session.ctx, { spaceId, pageId }, seen);
    expect(await outcome(session, unpublish(queued))).toBe('held');
    expect(await outcome(session, unpublish(moved))).toBe('sent');
  });

  it('refuses Sort by name while any change waits, as one may move something into place there', async () => {
    const session = await opened();
    const sort = (parentId: FolderId | null) =>
      orderOperations.sortByName(session.ctx, { spaceId, parentId });
    expect(await outcome(session, sort(folderId))).toBe('held');
    expect(await outcome(session, sort(null))).toBe('held');
    await session.store.queue.remove((await session.store.queue.list()).map((item) => item.name));
    expect(await outcome(session, sort(folderId))).toBe('sent');
    // One of a folder no tree lists, its creation not landed yet.
    const unseen = await opened({ waiting: (queue) => queue.move(unseenMove(folderId)) });
    const sorting = orderOperations.sortByName(unseen.ctx, { spaceId, parentId: folderId });
    expect(await outcome(unseen, sorting)).toBe('held');
  });

  it('refuses Restore while any change waits, as one may take what it brings back (#1656)', async () => {
    const restore = ({ ctx }: Opened) => trashOperations.restoreTrash(ctx, 'trash-1');
    const session = await opened();
    expect(await outcome(session, restore(session))).toBe('held');
    await session.store.queue.remove((await session.store.queue.list()).map((item) => item.name));
    expect(await outcome(session, restore(session))).toBe('sent');
  });

  it('refuses Publish to another space over a copy a waiting delete takes (#1656)', async () => {
    const session = await opened();
    // With a file, whose download is what first reaches the server.
    const photo = {
      ...{ id: newId(AttachmentId), name: 'photo.jpg', mediaType: 'image/jpeg', size: 1 },
      ...{ blobHash: 'hash', key: 'key' },
    } as unknown as AttachmentRef;
    const publish = (destination: object, { ctx } = session) =>
      publicationOperations.publishToSpace(ctx, {
        preview: {
          source: { spaceId, pageId: free },
          sourceAudience: 'published',
          destination: { spaceId, ...destination },
          opened: {
            opened: {
              kind: 'current',
              payload: { ...newPayload({ title: 'Plan', markdown: '' }), attachments: [photo] },
            },
          },
        } as unknown as publicationOperations.PublicationPreview,
        attachmentIds: new Set([photo.id]),
      });
    const over = (pageId: PageId) => publish({ state: 'existing', pageId });
    // One in the folder whose delete waits, and one a move waiting may put there.
    expect(await outcome(session, over(goes))).toBe('held');
    expect(await outcome(session, over(moved))).toBe('held');
    expect(await outcome(session, over(free))).toBe('sent');
    // Moved into a folder made here, whose delete no tree gives a name to ask by.
    const into = { spaceId, node: 'page' as const, name: 'Plan', parentId: newId(FolderId) };
    const moving = await opened({ waiting: (queue) => queue.move({ ...into, id: free }) });
    const copy = publish({ state: 'existing', pageId: free }, moving);
    expect(await outcome(moving, copy)).toBe('held');
    // One in a folder the server can't list, which may be in the one deleted.
    expect(await outcome(session, over(astray))).toBe('held');
    // One opened there whose first version never arrived, which no tree lists.
    const pending = (parentId: FolderId) =>
      publish({ state: 'pending', pageId: newId(PageId), parentId });
    expect(await outcome(session, pending(going))).toBe('held');
    expect(await outcome(session, pending(other))).toBe('sent');
  });

  it('refuses a reorder of the folder whose order waits, or of a page whose move does', async () => {
    const session = await opened();
    const place = (parentId: FolderId | null, nodeId: PageId) =>
      orderOperations.arrange(session.ctx, {
        spaceId,
        parentId,
        positions: [{ nodeId, position: null }],
      });
    expect(await outcome(session, place(folderId, free))).toBe('held');
    expect(await outcome(session, place(null, moved))).toBe('held');
    // Its Publish goes wherever the page is.
    expect(await outcome(session, place(null, queued))).toBe('sent');
  });

  const into: Record<string, (ctx: Opened['ctx'], parentId: FolderId | null) => Promise<unknown>> =
    {
      'New page': (ctx, parentId) =>
        pageOperations.createPage(ctx, { spaceId, parentId, title: 'New' }),
      'New folder': (ctx, parentId) =>
        spaceOperations.createFolder(ctx, { spaceId, parentId, name: 'New' }),
      'a move': (ctx, parentId) =>
        moveOperations.moveNode(ctx, {
          preview: {
            spaceId,
            nodeId: free,
            parentId,
            crossing: false,
          } as unknown as moveOperations.MovePreview,
        }),
      'a copy': (ctx, parentId) => copyInto(ctx, parentId, [free]),
    };
  for (const [name, act] of Object.entries(into)) {
    it(`refuses ${name} into a folder whose delete waits, or one in it`, async () => {
      const session = await opened();
      expect(await outcome(session, act(session.ctx, going))).toBe('held');
      expect(await outcome(session, act(session.ctx, inside))).toBe('held');
      expect(await outcome(session, act(session.ctx, movedIn))).toBe('held');
      expect(await outcome(session, act(session.ctx, other))).toBe('sent');
    });
  }

  it('refuses a move to a place among what an order waiting there would move', async () => {
    const session = await opened();
    const place = (parentId: FolderId, position?: string | null) =>
      moveOperations.moveNode(session.ctx, {
        preview: {
          spaceId,
          nodeId: free,
          parentId,
          crossing: false,
          ...(position !== undefined && { position }),
        } as unknown as moveOperations.MovePreview,
      });
    expect(await outcome(session, place(folderId, 'a1'))).toBe('held');
    expect(await outcome(session, place(folderId))).toBe('sent');
    expect(await outcome(session, place(other, 'a1'))).toBe('sent');
  });

  it('refuses a copy before it is made where placing it would be refused', async () => {
    const session = await opened();
    expect(await outcome(session, copyInto(session.ctx, folderId, [free]))).toBe('held');
  });

  it('shows a space without what a waiting delete takes, as a queue it could read would', async () => {
    const { ctx, store } = await opened();
    const node = (id: string, parentId: string | null) => ({ id, parentId });
    const tree = {
      folders: [node(other, null), node(going, null), node(inside, going)],
      pages: [node(free, inside), node(queued, going), node(moved, null)],
    } as unknown as Parameters<NonNullable<typeof ctx.heldChanges>['shown']>[0];
    const shown = await ctx.heldChanges!.shown(tree);
    expect(shown.folders.map(({ id }) => id)).toEqual([other]);
    expect(shown.pages.map(({ id }) => id)).toEqual([moved]);
    // As the server has it, where what waits can't be told.
    store.queue.list = () => Promise.reject(new Error('The folder is held'));
    expect(await ctx.heldChanges!.shown(tree)).toBe(tree);
  });

  it('refuses to turn on a public link while a Publish waits, which it would stop', async () => {
    const session = await opened();
    expect(await outcome(session, publicLinkOperations.turnOn(session.ctx, queued))).toBe('held');
    expect(await outcome(session, publicLinkOperations.turnOn(session.ctx, moved))).toBe('sent');
  });

  it('refuses to delete any folder while a move in its space waits', async () => {
    const session = await opened();
    const remove = () => pageOperations.deleteNode(session.ctx, { spaceId, nodeId: other });
    expect(await outcome(session, remove())).toBe('held');
    // Once another tab has sent what waited, nothing is held.
    await session.store.queue.remove((await session.store.queue.list()).map((item) => item.name));
    expect(await outcome(session, remove())).toBe('sent');
  });

  it('refuses to delete a folder while text waits for a page in it, however deep, and no other (#2003)', async () => {
    const typed = (pageId: PageId) =>
      opened({
        waiting: (queue) =>
          queue.saveDraft({
            page: { spaceId, pageId },
            basedOn: newId(RevisionId),
            region: null,
            payload: newPayload({ title: 'Plan', markdown: 'typed' }),
            seen: null,
          }),
      });
    const remove = (session: Opened, nodeId: FolderId | PageId) =>
      outcome(session, pageOperations.deleteNode(session.ctx, { spaceId, nodeId }));
    const near = await typed(free);
    expect(await remove(near, folderId)).toBe('held');
    expect(await remove(near, other)).toBe('sent');
    expect(await remove(near, moved)).toBe('sent');
    const below = await typed(deep);
    expect(await remove(below, going)).toBe('held');
    expect(await remove(below, inside)).toBe('held');
    expect(await remove(below, folderId)).toBe('sent');
    // In a folder the server leaves out, which may be in any.
    expect(await remove(await typed(astray), other)).toBe('held');
  });

  it('refuses for every page while the queue can’t be listed', async () => {
    const session = await opened({ unlisted: true });
    expect(await outcome(session, actions.Publish!(session.ctx, free))).toBe('held');
    // At the top too, so an import makes no folder before it is refused.
    expect(await outcome(session, into['New folder']!(session.ctx, null))).toBe('held');
  });

  it('holds nothing once the changes were taken up', async () => {
    const { ctx } = await opened({ held: false });
    expect(ctx.heldChanges).toBeUndefined();
    expect(await ctx.keptContent?.queue.waitingNow(queued)).toHaveLength(1);
  });
});
