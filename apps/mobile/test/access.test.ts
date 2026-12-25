import { describe, expect, it } from 'vite-plus/test';
import type { ClientContext } from '@wikistow/client';
import type { PageId, SpaceId } from '@wikistow/contracts';
import {
  accessOf,
  accessOfPage,
  changeResolved,
  accessRestored,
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
    store: { exclusive: async <T>(work: () => Promise<T>) => work() },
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
    expect(spaces.get(SPACE)!.pages.has(SHARED)).toBe(false);
    await kept.keepSpace(SPACE, stale);
    expect(ids()).toEqual([OTHER]);
    expect(spaces.get(SPACE)!.pages.has(SHARED)).toBe(false);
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

  it('hides what the server took away though its change waiting can’t be read (#1552)', async () => {
    const versionsOf = (spaces: Map<SpaceId, KeptSpace>) =>
      spaces
        .get(SPACE)!
        .pages.get(SHARED)
        ?.versions.map((each) => each.id);
    const unread = async () => new Map([[SHARED, 'unread' as const]]);
    const { kept, ctx, spaces, ids } = keptWith(listed());
    const bases = kept.queue.bases.bind(kept.queue);
    kept.queue.bases = unread;
    await keepAccess(ctx, SPACE, SHARED, { refused: true });
    expect(ids()).toEqual([OTHER]);
    // Which version its change needs isn't known: its drafts stay, listed nowhere.
    expect(versionsOf(spaces)).toEqual(['draft-1']);
    // Known again, those no change needs go.
    kept.queue.bases = bases;
    await kept.keepSpace(SPACE, spaces.get(SPACE)!);
    expect(versionsOf(spaces)).toBeUndefined();

    const reader = keptWith(listed());
    reader.kept.queue.bases = unread;
    // Published again meanwhile: the publication before isn't a reader's to open.
    await keepAccess(reader.ctx, SPACE, SHARED, { refused: false, publishedHead: 'pub-2' });
    expect(reader.spaces.get(SPACE)!.tree.pages.find((page) => page.id === SHARED)).toMatchObject({
      draftHead: null,
      publishedHead: 'pub-2',
    });
    expect(versionsOf(reader.spaces)).toEqual(['draft-1']);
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
    // The publication the server names now was not kept yet: no version is.
    expect(versions()).toEqual([]);

    // A run from before writes the draft and the withdrawn publication back: neither stays.
    await kept.keepSpace(SPACE, stale);
    expect(shared()).toMatchObject({
      draftHead: null,
      draftChanges: false,
      publishedHead: 'pub-2',
    });
    expect(versions()).toEqual([]);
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
    ).toEqual(['pub-1']);
  });

  it('puts right a first keeping already being written when the answer came', async () => {
    const empty = { ...listed(), tree: { pages: [] }, pages: new Map() } as unknown as KeptSpace;
    const { kept, ctx, spaces } = keptWith(empty);
    // The write takes a moment, as a file write does.
    const plain = kept.keepSpace.bind(kept);
    let finish = () => {};
    let slow = true;
    kept.keepSpace = (id, written) =>
      slow
        ? new Promise<void>((resolve) => {
            slow = false;
            finish = () => void plain(id, written).then(resolve);
          })
        : plain(id, written);
    // Guarded before the keeper's run, as the phone's keeper source does.
    accessOf(kept);
    const writing = kept.keepSpace(SPACE, await listedAfter());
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
    ).toEqual(['pub-1']);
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
