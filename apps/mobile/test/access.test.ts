import { describe, expect, it } from 'vite-plus/test';
import type { ClientContext } from '@wikistow/client';
import type { PageId, SpaceId } from '@wikistow/contracts';
import { accessOfPage, accessRestored, keepAccess } from '../src/access.ts';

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
function keptWith(space: KeptSpace) {
  const spaces = new Map<SpaceId, KeptSpace>([[SPACE, space]]);
  const kept = {
    closed: false,
    space: (id: SpaceId) => spaces.get(id),
    keepSpace: async (id: SpaceId, written: KeptSpace) => void spaces.set(id, written),
  } as unknown as Kept;
  const ctx = { keptContent: kept } as unknown as ClientContext;
  const ids = () => spaces.get(SPACE)!.tree.pages.map((page) => page.id);
  return { kept, ctx, spaces, ids };
}

describe('access the server took away', () => {
  it('stays away from what a keeper run already under way writes', async () => {
    const { kept, ctx, spaces, ids } = keptWith(listed());
    await keepAccess(ctx, SPACE, SHARED, { refused: true });
    expect(ids()).toEqual([OTHER]);
    expect(spaces.get(SPACE)!.pages.has(SHARED)).toBe(false);

    // The run listed the space before the refusal, and writes it after.
    await kept.keepSpace(SPACE, listed());
    expect(ids()).toEqual([OTHER]);
    expect(spaces.get(SPACE)!.pages.has(SHARED)).toBe(false);
    expect(accessOfPage(ctx, SHARED)).toEqual({ spaceId: SPACE, refused: true });

    // Opened again by the server: what it lists is kept again.
    expect(accessRestored(ctx, SHARED)).toBe(true);
    expect(accessRestored(ctx, SHARED)).toBe(false);
    await kept.keepSpace(SPACE, listed());
    expect(ids()).toEqual([SHARED, OTHER]);
  });

  it('keeps a reader to the publication, whatever a run writes after', async () => {
    const { kept, ctx, spaces } = keptWith(listed('pub-1'));
    await keepAccess(ctx, SPACE, SHARED, { refused: false, publishedHead: 'pub-2' });
    const shared = () => spaces.get(SPACE)!.tree.pages.find((page) => page.id === SHARED);
    expect(shared()).toMatchObject({
      draftHead: null,
      draftChanges: false,
      publishedHead: 'pub-2',
    });
    // The publication the server names now was not kept yet: no version is.
    expect(spaces.get(SPACE)!.pages.get(SHARED)!.versions).toEqual([]);

    // A run from before writes the draft back: it goes, the publication stays.
    await kept.keepSpace(SPACE, listed('pub-1'));
    expect(shared()).toMatchObject({
      draftHead: null,
      draftChanges: false,
      publishedHead: 'pub-1',
    });
    expect(
      spaces
        .get(SPACE)!
        .pages.get(SHARED)!
        .versions.map((each) => each.id),
    ).toEqual(['pub-1']);
    // Another page of the space is written as listed.
    expect(spaces.get(SPACE)!.tree.pages.find((page) => page.id === OTHER)).toEqual(
      entry(OTHER, null, 'pub-x'),
    );
  });

  it('writes nothing once what’s kept is closed', async () => {
    const { kept, ctx, ids } = keptWith(listed());
    (kept as { closed: boolean }).closed = true;
    await keepAccess(ctx, SPACE, SHARED, { refused: true });
    expect(ids()).toEqual([SHARED, OTHER]);
    expect(accessOfPage(ctx, SHARED)).toBeUndefined();
  });
});
