import type { ClientContext } from '@wikistow/client';
import type { PageId, SpaceId } from '@wikistow/contracts';

type Kept = NonNullable<ClientContext['keptContent']>;
type KeptSpace = Parameters<Kept['keepSpace']>[1];

/**
 * What the server answered of a page since it was kept: refused, or opened
 * to a reader only, who reads the publication and no draft.
 */
export type Access = { spaceId: SpaceId; refused: boolean };

/**
 * `space` as `access` allows: a refused page out of its tree and its pages,
 * a reader's page without its draft, its kept versions only its
 * publication's.
 */
export function allowed(
  spaceId: SpaceId,
  space: KeptSpace,
  access: ReadonlyMap<PageId, Access>,
): KeptSpace {
  const here = [...access].filter(([, each]) => each.spaceId === spaceId);
  if (here.length === 0) return space;
  const refused = new Set(here.flatMap(([id, each]) => (each.refused ? [id] : [])));
  const readers = new Set(here.flatMap(([id, each]) => (each.refused ? [] : [id])));
  const pages = new Map(space.pages);
  const tree = {
    ...space.tree,
    pages: space.tree.pages
      .filter((page) => !refused.has(page.id))
      .map((page) => {
        if (!readers.has(page.id)) return page;
        const kept = pages.get(page.id);
        if (kept) {
          const versions = kept.versions.filter((version) => version.id === page.publishedHead);
          pages.set(page.id, { ...kept, versions });
        }
        return { ...page, draftHead: null, draftChanges: false };
      }),
  };
  for (const id of refused) pages.delete(id);
  return { ...space, tree, pages };
}

/** For each session's kept content, what the server answered of its pages. */
const answered = new WeakMap<Kept, Map<PageId, Access>>();

/**
 * What the server answered of the session's pages, applied to every write
 * of what's kept from now on: one under way when it answered, as the
 * keeper's from a tree listed before, writes what the server allows.
 */
function accessOf(kept: Kept): Map<PageId, Access> {
  let found = answered.get(kept);
  if (found) return found;
  const access = new Map<PageId, Access>();
  answered.set(kept, access);
  const write = kept.keepSpace.bind(kept);
  kept.keepSpace = (spaceId, space) => write(spaceId, allowed(spaceId, space, access));
  return access;
}

/**
 * Write a refusal or a downgrade into what's kept at once, as soon as the
 * server answered, not in the keeper's turn: a lock meanwhile would close
 * what's kept before the write. A refused page goes from its space; a
 * reader's page keeps only the publication the server names now. So a
 * later session, opened offline before the keeper runs, doesn't show what
 * the server took away; and every later write, the keeper's too, keeps to it
 * (`accessOf`), until the server opens the page again (`accessRestored`).
 */
export async function keepAccess(
  ctx: ClientContext,
  spaceId: SpaceId,
  pageId: PageId,
  change: { refused: true } | { refused: false; publishedHead: string | null },
): Promise<void> {
  const kept = ctx.keptContent;
  if (!kept || kept.closed) return;
  accessOf(kept).set(pageId, { spaceId, refused: change.refused });
  const space = kept.space(spaceId);
  if (!space?.tree.pages.some((page) => page.id === pageId)) return;
  const tree = change.refused
    ? space.tree
    : {
        ...space.tree,
        pages: space.tree.pages.map((page) =>
          page.id === pageId
            ? { ...page, publishedHead: change.publishedHead as typeof page.publishedHead }
            : page,
        ),
      };
  await kept.keepSpace(spaceId, { ...space, tree });
}

/** What the server last answered of the page, if it refused it or made this person a reader. */
export function accessOfPage(ctx: ClientContext, pageId: PageId): Access | undefined {
  const kept = ctx.keptContent;
  return kept ? answered.get(kept)?.get(pageId) : undefined;
}

/**
 * The server opened the page again, as an editor's: later writes keep what
 * it lists. False if nothing was held of it.
 */
export function accessRestored(ctx: ClientContext, pageId: PageId): boolean {
  const kept = ctx.keptContent;
  return (kept && answered.get(kept)?.delete(pageId)) ?? false;
}
