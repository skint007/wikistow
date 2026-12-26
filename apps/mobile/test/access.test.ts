import { describe, expect, it } from 'vite-plus/test';
import {
  generateIdentity,
  IdentityId,
  inTurn,
  InstallationId,
  keptOperations,
  memoryKeptStore,
  newId,
  newPayload,
  RevisionCache,
  type ClientContext,
} from '@wikistow/client';
import { PageId, RevisionId, SpaceId } from '@wikistow/contracts';
import {
  accessOf,
  accessOfPage,
  changeResolved,
  accessRestored,
  keepAnswered,
  keepAccess,
  listedNow,
  tick,
} from '../src/access.ts';

type Kept = NonNullable<ClientContext['keptContent']>;
type KeptSpace = Parameters<Kept['keepSpace']>[1];

const SPACE = 'space-one' as SpaceId;
const SHARED = 'page-shared' as PageId;
const OTHER = 'page-other' as PageId;

const version = (id: string) => ({ id, files: [], images: [], blobs: [] });
const entry = (id: PageId, draftHead: string | null, publishedHead: string | null) => ({
  id,
  draftHead,
  draftChanges: draftHead !== null,
  publishedHead,
});
/** A space as a keeper's run lists it: the shared page with its draft and publication. */
const listed = (published = 'pub-1'): KeptSpace =>
  ({
    listedAt: '2026-12-12T08:00:00.000Z',
    tree: { pages: [entry(SHARED, 'draft-1', published), entry(OTHER, null, 'pub-x')] },
    pages: new Map([
      [SHARED, { pageId: SHARED, versions: [version('draft-1'), version(published)] }],
      [OTHER, { pageId: OTHER, versions: [version('pub-x')] }],
    ]),
  }) as unknown as KeptSpace;

/** What's kept, in memory: the spaces as last written. */
function keptWith(space: KeptSpace, bases: Map<PageId, string> = new Map()) {
  const spaces = new Map<SpaceId, KeptSpace>([[SPACE, space]]);
  const kept = {
    closed: false,
    space: (id: SpaceId) => spaces.get(id),
    keepSpace: async (id: SpaceId, written: KeptSpace) => void spaces.set(id, written),
    // The versions changes waiting on this phone are based on.
    queue: { bases: async () => bases },
    store: { exclusive: inTurn(), queueExclusive: inTurn() },
    collect: async () => {},
  } as unknown as Kept;
  const ctx = { keptContent: kept } as unknown as ClientContext;
  const ids = () => spaces.get(SPACE)!.tree.pages.map((page) => page.id);
  return { kept, ctx, spaces, ids };
}

/** A space as the keeper lists it, marked with when it was asked for. */
const listedAfter = async (published = 'pub-1') => {
  const space = listed(published);
  const tree = await listedNow(async () => space.tree);
  return { ...space, tree: tree! };
};

describe('access the server took away', () => {
  it('stays away from what a keeper run already under way writes', async () => {
    const { kept, ctx, spaces, ids } = keptWith(listed());
    // The run listed the space before the refusal, and writes it after.
    const stale = await listedAfter();
    await keepAccess(ctx, SPACE, SHARED, { refused: true });
    expect(ids()).toEqual([OTHER]);
    // Its draft may be a change's base: it stays, listed nowhere, for the keeper's
    // run over a listing asked for since (#1594).
    const left = () =>
      spaces
        .get(SPACE)!
        .pages.get(SHARED)
        ?.versions.map((each) => each.id);
    expect(left()).toEqual(['draft-1']);
    await kept.keepSpace(SPACE, stale);
    expect(ids()).toEqual([OTHER]);
    expect(left()).toEqual(['draft-1']);
    expect(accessOfPage(ctx, SHARED)).toMatchObject({ spaceId: SPACE, refused: true });

    // A tree asked for after is the server's word: the page is back, as it lists it.
    await kept.keepSpace(SPACE, await listedAfter());
    expect(ids()).toEqual([SHARED, OTHER]);
    expect(accessOfPage(ctx, SHARED)).toBeUndefined();
  });

  it('keeps the version a waiting change is based on, out of the tree', async () => {
    // A change made offline on the draft, waiting to be sent.
    const { ctx, spaces, ids } = keptWith(listed(), new Map([[SHARED, 'draft-1']]));
    await keepAccess(ctx, SPACE, SHARED, { refused: true });
    expect(ids()).toEqual([OTHER]);
    // Its base stays, with its files, for the change to be saved as a new page.
    const kept = spaces.get(SPACE)!.pages.get(SHARED);
    expect(kept?.versions.map((each) => each.id)).toEqual(['draft-1']);

    // Moved to reader instead: the publication, and the change's base.
    const reader = keptWith(listed(), new Map([[SHARED, 'draft-1']]));
    await keepAccess(reader.ctx, SPACE, SHARED, { refused: false, publishedHead: 'pub-1' });
    const both = reader.spaces.get(SPACE)!.pages.get(SHARED);
    expect(both?.versions.map((each) => each.id).sort()).toEqual(['draft-1', 'pub-1']);
  });

  it('keeps no publication from before a reader’s, only the drafts (#1552)', async () => {
    const { ctx, spaces } = keptWith(listed());
    // Published again meanwhile: the publication before isn't a reader's to open.
    await keepAccess(ctx, SPACE, SHARED, { refused: false, publishedHead: 'pub-2' });
    expect(spaces.get(SPACE)!.tree.pages.find((page) => page.id === SHARED)).toMatchObject({
      draftHead: null,
      publishedHead: 'pub-2',
    });
    const kept = spaces.get(SPACE)!.pages.get(SHARED)?.versions;
    expect(kept?.map((each) => each.id)).toEqual(['draft-1']);
  });

  it('lets go of what it kept for a change once the change is resolved', async () => {
    const bases = new Map<PageId, string>([[SHARED, 'draft-1']]);
    const { ctx, spaces } = keptWith(listed(), bases);
    await keepAccess(ctx, SPACE, SHARED, { refused: true });
    expect(spaces.get(SPACE)!.pages.has(SHARED)).toBe(true);
    // Saved as a new page, or discarded: nothing waits on it now.
    bases.clear();
    await changeResolved(ctx, SPACE, SHARED);
    expect(spaces.get(SPACE)!.pages.has(SHARED)).toBe(false);
  });

  it('lets go once resolved without the answer held, as after the app starts again', async () => {
    // Kept for the change while the tree no longer lists the page; no answer remembered.
    const space = listed();
    const kept = {
      ...space,
      tree: { ...space.tree, pages: space.tree.pages.filter((page) => page.id !== SHARED) },
    } as KeptSpace;
    const { ctx, spaces } = keptWith(kept);
    await changeResolved(ctx, SPACE, SHARED);
    expect(spaces.get(SPACE)!.pages.has(SHARED)).toBe(false);
    // A page the tree lists keeps its heads.
    await changeResolved(ctx, SPACE, OTHER);
    expect(
      spaces
        .get(SPACE)!
        .pages.get(OTHER)
        ?.versions.map((each) => each.id),
    ).toEqual(['pub-x']);
  });

  it('lets go once the server opens the page to an editor again', async () => {
    const { kept, ctx, ids } = keptWith(listed());
    const stale = await listedAfter();
    await keepAccess(ctx, SPACE, SHARED, { refused: true });
    // An answer asked for before the refusal is older than it, and changes nothing.
    expect(accessRestored(ctx, SHARED, 0)).toBe(false);
    expect(accessRestored(ctx, SHARED)).toBe(true);
    expect(accessRestored(ctx, SHARED)).toBe(false);
    await kept.keepSpace(SPACE, stale);
    expect(ids()).toEqual([SHARED, OTHER]);
  });

  it('keeps a reader to the publication the server named, whatever an older run writes', async () => {
    const { kept, ctx, spaces } = keptWith(listed('pub-1'));
    const stale = await listedAfter('pub-1');
    await keepAccess(ctx, SPACE, SHARED, { refused: false, publishedHead: 'pub-2' });
    const shared = () => spaces.get(SPACE)!.tree.pages.find((page) => page.id === SHARED);
    const versions = () =>
      spaces
        .get(SPACE)!
        .pages.get(SHARED)!
        .versions.map((each) => each.id);
    expect(shared()).toMatchObject({
      draftHead: null,
      draftChanges: false,
      publishedHead: 'pub-2',
    });
    // The publication the server names now was not kept yet, and the one before
    // isn't a reader's. The draft waits, listed nowhere, for the keeper (#1594).
    expect(versions()).toEqual(['draft-1']);

    // A run from before writes the draft and the withdrawn publication back: neither is listed.
    await kept.keepSpace(SPACE, stale);
    expect(shared()).toMatchObject({
      draftHead: null,
      draftChanges: false,
      publishedHead: 'pub-2',
    });
    expect(versions()).toEqual(['draft-1']);
    // Another page of the space is written as listed.
    expect(spaces.get(SPACE)!.tree.pages.find((page) => page.id === OTHER)).toEqual(
      entry(OTHER, null, 'pub-x'),
    );

    // A run asked for after keeps what the server lists then.
    await kept.keepSpace(SPACE, await listedAfter('pub-3'));
    expect(shared()).toMatchObject({ publishedHead: 'pub-3' });
    expect(versions()).toEqual(['draft-1', 'pub-3']);
  });

  it('holds a reader’s page the keeper is still keeping for the first time', async () => {
    const empty = { ...listed(), tree: { pages: [] }, pages: new Map() } as unknown as KeptSpace;
    const { kept, ctx, spaces } = keptWith(empty);
    const first = await listedAfter();
    await keepAccess(ctx, SPACE, SHARED, { refused: false, publishedHead: 'pub-1' });
    await kept.keepSpace(SPACE, first);
    expect(spaces.get(SPACE)!.tree.pages.find((page) => page.id === SHARED)).toMatchObject({
      draftHead: null,
      publishedHead: 'pub-1',
    });
    expect(
      spaces
        .get(SPACE)!
        .pages.get(SHARED)!
        .versions.map((each) => each.id),
    ).toEqual(['draft-1', 'pub-1']);
  });

  it('puts right a first keeping already being written when the answer came', async () => {
    const empty = { ...listed(), tree: { pages: [] }, pages: new Map() } as unknown as KeptSpace;
    const { kept, ctx, spaces } = keptWith(empty);
    // The write takes a moment, as a file write does.
    const plain = kept.keepSpace.bind(kept);
    let finish = () => {};
    let began = () => {};
    const begun = new Promise<void>((resolve) => (began = resolve));
    let slow = true;
    kept.keepSpace = (id, written) =>
      slow
        ? new Promise<void>((resolve) => {
            slow = false;
            began();
            finish = () => void plain(id, written).then(resolve);
          })
        : plain(id, written);
    // Guarded before the keeper's run, as the phone's keeper source does.
    accessOf(kept);
    const listing = await listedAfter();
    // In the queue's turn, as the keeper writes every space.
    const writing = kept.store.queueExclusive(() => kept.keepSpace(SPACE, listing));
    // It took what the answer is against before the answer came.
    await begun;
    const answer = keepAccess(ctx, SPACE, SHARED, { refused: false, publishedHead: 'pub-1' });
    // The answer is held while the write is still under way.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(spaces.get(SPACE)!.tree.pages).toEqual([]);
    finish();
    await writing;
    await answer;
    expect(spaces.get(SPACE)!.tree.pages.find((page) => page.id === SHARED)).toMatchObject({
      draftHead: null,
      publishedHead: 'pub-1',
    });
    expect(
      spaces
        .get(SPACE)!
        .pages.get(SHARED)!
        .versions.map((each) => each.id),
    ).toEqual(['draft-1', 'pub-1']);
  });

  it('takes no answer older than the one it holds', async () => {
    const { ctx } = keptWith(listed());
    const older = tick();
    await keepAccess(ctx, SPACE, SHARED, { refused: true });
    await keepAccess(ctx, SPACE, SHARED, { refused: false, publishedHead: 'pub-1' }, older);
    expect(accessOfPage(ctx, SHARED)).toMatchObject({ refused: true });
  });

  it('writes nothing once what’s kept is closed', async () => {
    const { kept, ctx, ids } = keptWith(listed());
    (kept as { closed: boolean }).closed = true;
    await keepAccess(ctx, SPACE, SHARED, { refused: true });
    expect(ids()).toEqual([SHARED, OTHER]);
    expect(accessOfPage(ctx, SHARED)).toBeUndefined();
  });
});

describe('a change being saved as what’s kept is written (#1594)', () => {
  /** A page kept with its draft and publication, in a real store. */
  async function keptPage() {
    const store = memoryKeptStore();
    const identity = generateIdentity({ kind: 'human', id: IdentityId.parse('phone-person') });
    const installationId = newId(InstallationId);
    const kept = await keptOperations.KeptContent.open(store, { identity, installationId });
    const ctx = {
      keptContent: kept,
      identity,
      installationId,
      revisions: new RevisionCache(),
    } as unknown as ClientContext;
    const page = { spaceId: newId(SpaceId), pageId: newId(PageId) };
    const draft = newId(RevisionId);
    const published = newId(RevisionId);
    const tree = {
      space: null,
      shares: [],
      folders: [],
      pages: [
        {
          id: page.pageId,
          parentId: null,
          permissionVersion: 1,
          draftHead: draft,
          publishedHead: published,
          draftChanges: true,
          position: null,
        },
      ],
      agentActivity: null,
    };
    const versions = [draft, published].map((id) => ({
      id,
      files: ['a-file'],
      images: [],
      blobs: [],
    }));
    const write = (listedVersions = versions) =>
      store.queueExclusive(() =>
        kept.keepSpace(page.spaceId, {
          listedAt: '2026-12-25T08:00:00.000Z',
          tree,
          pages: new Map([
            [page.pageId, { pageId: page.pageId, opened: false, versions: listedVersions }],
          ]),
        }),
      );
    await write();
    const save = () =>
      kept.queue.saveDraft({
        page,
        basedOn: draft,
        region: null,
        payload: newPayload({ title: 'Mine', markdown: 'Mine' }),
        seen: null,
      });
    /** `meanwhile` runs, as far as it can, as the change is written into the queue. */
    const whileSaving = async (meanwhile: () => Promise<unknown>) => {
      const queued = store.queue.write.bind(store.queue);
      let land = () => {};
      const landing = new Promise<void>((resolve) => (land = resolve));
      const asked = new Promise<void>((resolve) => {
        store.queue.write = async (name, sealed) => {
          resolve();
          await landing;
          return queued(name, sealed);
        };
      });
      const saving = save();
      await asked;
      const done = meanwhile();
      // Long enough for a write that doesn't wait for the change.
      await new Promise((resolve) => setTimeout(resolve, 0));
      land();
      await Promise.all([saving, done]);
      store.queue.write = queued;
    };
    const versionsOf = () =>
      kept.page(page.spaceId, page.pageId)?.versions.map((version) => version.id);
    /** What a later session finds kept. */
    const reopened = () => keptOperations.KeptContent.open(store, { identity, installationId });
    return { kept, ctx, page, draft, published, tree, save, whileSaving, versionsOf, reopened };
  }

  it('keeps its base as the server refuses the page', async () => {
    const { kept, ctx, page, draft, whileSaving, versionsOf } = await keptPage();
    await whileSaving(() => keepAccess(ctx, page.spaceId, page.pageId, { refused: true }));
    expect(kept.space(page.spaceId)?.tree.pages).toEqual([]);
    expect(versionsOf()).toEqual([draft]);
  });

  it('hides a refused page though the queue is busy, for a lock meanwhile', async () => {
    const { kept, ctx, page, draft, versionsOf } = await keptPage();
    // Another change holds the queue's turn, as while a large file is written.
    let done = () => {};
    const busy = kept.store.queueExclusive(() => new Promise<void>((resolve) => (done = resolve)));
    await keepAccess(ctx, page.spaceId, page.pageId, { refused: true });
    // Whether a change needs its draft isn't known yet.
    expect(versionsOf()).toEqual([draft]);
    kept.close();
    done();
    await busy;
    // The next session, opened offline, doesn't list it.
    const next = await keptOperations.KeptContent.open(kept.store, {
      identity: ctx.identity,
      installationId: ctx.installationId,
    });
    expect(next.space(page.spaceId)?.tree.pages).toEqual([]);
  });

  it('keeps its base as the server makes the person a reader', async () => {
    const { ctx, page, draft, published, whileSaving, versionsOf } = await keptPage();
    const answer = { refused: false as const, publishedHead: published };
    await whileSaving(() => keepAccess(ctx, page.spaceId, page.pageId, answer));
    expect(versionsOf()).toEqual([draft, published]);
  });

  it('keeps its base as the page is marked opened, or a file of it kept', async () => {
    for (const how of ['marked', 'a file'] as const) {
      const { kept, ctx, page, draft, whileSaving, versionsOf } = await keptPage();
      await whileSaving(() =>
        Promise.all([
          keepAccess(ctx, page.spaceId, page.pageId, { refused: true }),
          how === 'marked'
            ? kept.markOpened(page)
            : kept.attachmentOpened(page, 'a-file', new Uint8Array([1])),
        ]),
      );
      expect(versionsOf()).toEqual([draft]);
    }
  });

  it('keeps its base as a change before it is resolved', async () => {
    const { kept, ctx, page, draft, save, whileSaving, versionsOf } = await keptPage();
    await save();
    await keepAccess(ctx, page.spaceId, page.pageId, { refused: true });
    await kept.queue.discard({ kind: 'page', id: page.pageId });
    await whileSaving(() => changeResolved(ctx, page.spaceId, page.pageId));
    expect(versionsOf()).toEqual([draft]);
  });

  it('the keeper’s next run keeps the base while the change waits, and lets go after', async () => {
    const { kept, ctx, page, draft, tree, save, versionsOf } = await keptPage();
    await save();
    await keepAccess(ctx, page.spaceId, page.pageId, { refused: true });
    // In the queue's turn already, which isn't reentrant.
    const run = () =>
      keptOperations.keep(ctx, {
        scope: 'every',
        spaces: [page.spaceId],
        source: {
          spaces: () => Promise.reject(new Error('Not asked')),
          tree: async () => ({ ...tree, pages: [] }),
          versions: async () => new Map(),
          blob: () => Promise.reject(new Error('Not asked')),
        },
      });
    await run();
    expect(kept.space(page.spaceId)?.tree.pages).toEqual([]);
    expect(versionsOf()).toEqual([draft]);
    await kept.queue.discard({ kind: 'page', id: page.pageId });
    await run();
    expect(versionsOf()).toBeUndefined();
  });

  it('keeps its base when the save waits behind other work, then the page is refused', async () => {
    for (const how of ['marked', 'a file', 'another page’s change resolved'] as const) {
      const { kept, ctx, page, draft, save, versionsOf } = await keptPage();
      let done = () => {};
      const busy = kept.store.queueExclusive(
        () => new Promise<void>((resolve) => (done = resolve)),
      );
      const work =
        how === 'marked'
          ? kept.markOpened(page)
          : how === 'a file'
            ? kept.attachmentOpened(page, 'a-file', new Uint8Array([1]))
            : changeResolved(ctx, page.spaceId, newId(PageId));
      const saving = save();
      await keepAccess(ctx, page.spaceId, page.pageId, { refused: true });
      done();
      await Promise.all([busy, work, saving]);
      expect(kept.space(page.spaceId)?.tree.pages).toEqual([]);
      expect(versionsOf()).toEqual([draft]);
    }
  });

  it('writes a reader’s page once, and says so, for the keeper to run', async () => {
    const { kept, ctx, page, draft, published, versionsOf } = await keptPage();
    const answer = { refused: false as const, publishedHead: published };
    expect(await keepAccess(ctx, page.spaceId, page.pageId, answer)).toBe(true);
    expect(versionsOf()).toEqual([draft, published]);
    // Its draft still waits for the keeper, but another answer finds nothing to
    // write, which a refusal of another page would wait behind.
    const write = kept.store.items.write.bind(kept.store.items);
    let writes = 0;
    kept.store.items.write = (name, sealed) => ((writes += 1), write(name, sealed));
    expect(await keepAccess(ctx, page.spaceId, page.pageId, answer)).toBe(false);
    expect(writes).toBe(0);
  });

  it('asks for the keeper’s run when a write under way kept a reader’s drafts', async () => {
    const { kept, ctx, page, published, tree } = await keptPage();
    const { pages } = kept.space(page.spaceId)!;
    const answer = { refused: false as const, publishedHead: published };
    accessOf(kept).set(page.pageId, { ...answer, spaceId: page.spaceId, at: tick() });
    // A write from before lists the page as a reader's, and keeps its draft.
    const write = kept.keepSpace(page.spaceId, {
      listedAt: '2026-12-25T09:00:00.000Z',
      tree,
      pages,
    });
    expect(await keepAccess(ctx, page.spaceId, page.pageId, answer)).toBe(true);
    await write;
    expect(await keepAccess(ctx, page.spaceId, page.pageId, answer)).toBe(false);
  });

  it('runs the keeper again, after any pass whose listing was from before an answer', async () => {
    const { kept, ctx, page, published, tree, versionsOf } = await keptPage();
    const answers = [
      { refused: false as const, publishedHead: published },
      { refused: true as const },
    ];
    const ran: unknown[] = [];
    const run = async (spaces: 'all' | readonly SpaceId[]) => {
      ran.push(spaces);
      // The first two runs' listings are from before an answer, which finds
      // nothing kept to put right yet.
      const answer = answers[ran.length - 1];
      const now = answer ? tree : { ...tree, pages: [] };
      await keptOperations.keep(ctx, {
        scope: 'every',
        spaces,
        source: {
          spaces: async () => ({
            list: { spaces: [], order: { homeId: null, spaceIds: [] }, shared: [] },
            ids: [page.spaceId],
          }),
          tree: () =>
            listedNow(async () => {
              if (answer) {
                accessOf(kept).set(page.pageId, { ...answer, spaceId: page.spaceId, at: tick() });
              }
              return { ...now };
            }),
          versions: async () => new Map(),
          blob: () => Promise.reject(new Error('Not asked')),
        },
      });
    };
    await keepAnswered(ctx, 'all', run);
    expect(ran).toEqual(['all', [page.spaceId], [page.spaceId]]);
    expect(versionsOf()).toBeUndefined();
    // With nothing left behind, one run is enough.
    await keepAnswered(ctx, [page.spaceId], run);
    expect(ran).toHaveLength(4);
  });

  it('never writes an older listing over the one the keeper writes meanwhile', async () => {
    const { kept, ctx, page, tree } = await keptPage();
    accessOf(kept);
    const other = { ...tree.pages[0]!, id: newId(PageId) };
    // The refusal's write is under way as the keeper writes a newer listing.
    const write = kept.store.items.write.bind(kept.store.items);
    let land = () => {};
    const landing = new Promise<void>((resolve) => (land = resolve));
    let first = true;
    kept.store.items.write = async (name, sealed) => {
      if (first) {
        first = false;
        await landing;
      }
      return write(name, sealed);
    };
    const refused = keepAccess(ctx, page.spaceId, page.pageId, { refused: true });
    const newer = kept.store.queueExclusive(() =>
      kept.keepSpace(page.spaceId, {
        listedAt: '2026-12-25T09:00:00.000Z',
        tree: { ...tree, pages: [...tree.pages, other] },
        pages: new Map(),
      }),
    );
    // Long enough for a write that doesn't wait for the one before.
    await new Promise((resolve) => setTimeout(resolve, 0));
    land();
    await Promise.all([refused, newer]);
    expect(kept.space(page.spaceId)?.tree.pages.map((each) => each.id)).toEqual([other.id]);
  });

  it.each([
    ['', false],
    [', though the vault locks before it lands', true],
  ])('brings no space back that the keeper lets go of meanwhile%s (#1608)', async (_, locks) => {
    const { kept, ctx, page, tree, reopened } = await keptPage();
    const listing = (listed: () => typeof tree | null) =>
      keptOperations.keep(ctx, {
        scope: 'every',
        spaces: [page.spaceId],
        source: {
          spaces: () => Promise.reject(new Error('Not asked')),
          tree: () => listedNow(async () => listed()),
          versions: async () => new Map(),
          blob: () => Promise.reject(new Error('Not asked')),
        },
      });
    // The refusal's write is under way as the keeper finds the space closed.
    const write = kept.store.items.write.bind(kept.store.items);
    let land = () => {};
    const landing = new Promise<void>((resolve) => (land = resolve));
    let first = true;
    kept.store.items.write = async (name, sealed) => {
      if (first) {
        first = false;
        await landing;
      }
      return write(name, sealed);
    };
    const refused = keepAccess(ctx, page.spaceId, page.pageId, { refused: true });
    const closed = listing(() => null);
    // Long enough for a drop that waits for nothing.
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (locks) kept.close();
    land();
    await Promise.allSettled([refused, closed]);
    expect(kept.spaceIds()).toEqual([]);
    expect((await reopened()).spaceIds()).toEqual([]);
    if (locks) return;
    // Nor does another answer after.
    await keepAccess(ctx, page.spaceId, page.pageId, { refused: true });
    expect(kept.spaceIds()).toEqual([]);
    expect((await reopened()).spaceIds()).toEqual([]);

    // Given back, it is kept again as listed.
    await listing(() => ({ ...tree }));
    expect((await reopened()).space(page.spaceId)?.tree.pages.map((each) => each.id)).toEqual([
      page.pageId,
    ]);
  });
});
