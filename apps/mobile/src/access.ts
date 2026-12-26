import type { ClientContext } from '@wikistow/client';
import type { PageId, SpaceId } from '@wikistow/contracts';

type Kept = NonNullable<ClientContext['keptContent']>;
type KeptSpace = Parameters<Kept['keepSpace']>[1];

/**
 * What the server answered of a page since it was kept: refused, or opened
 * to a reader only, who reads the publication it named then and no draft;
 * with when (`at`, on `tick`'s clock).
 */
export type Access = { spaceId: SpaceId; at: number } & (
  | { refused: true }
  | { refused: false; publishedHead: string | null }
);

/** One clock for the server's answers and the trees the keeper asks for. */
let clock = 0;
export const tick = () => ++clock;

/** For each tree the keeper listed, when it was asked for. */
const asked = new WeakMap<object, number>();

/**
 * A tree, as the keeper lists it, marked with when it was asked for: one
 * asked for after an answer is the server's word on it (`allowed`).
 */
export async function listedNow<T extends object>(
  list: () => Promise<T | null>,
): Promise<T | null> {
  const at = tick();
  const tree = await list();
  if (tree) asked.set(tree, at);
  return tree;
}

/**
 * `space` as the answers in `access` allow, the pages listed otherwise than
 * their answer (`hidden`), and the answers a tree asked for after them shows
 * the server's word on, to let go of. An answer holds against a tree from
 * before it, as a keeper run already under way writes, and against what's
 * kept: a refused page goes from the tree, and of a reader's page the tree
 * lists only the publication the server named. The page's drafts stay, listed
 * nowhere: a change waiting on this phone, or being saved into the queue just
 * now, may be based on any of them (#1594), as a draft is based on a draft,
 * never a publication. The keeper's next run, over a listing asked for after,
 * lets go of those no change needs (ADR 0009, decision 3).
 */
export function allowed(
  spaceId: SpaceId,
  space: KeptSpace,
  access: ReadonlyMap<PageId, Access>,
): { space: KeptSpace; hidden: PageId[]; superseded: PageId[] } {
  const listedAt = asked.get(space.tree) ?? Number.NEGATIVE_INFINITY;
  const superseded: PageId[] = [];
  const hidden: PageId[] = [];
  const publications = new Set<string | null>(space.tree.pages.map((page) => page.publishedHead));
  const holding = new Map<PageId, Access>();
  for (const [pageId, each] of access) {
    if (each.spaceId !== spaceId) continue;
    if (each.at < listedAt) superseded.push(pageId);
    else holding.set(pageId, each);
  }
  if (holding.size === 0) return { space, hidden, superseded };
  const pages = new Map(space.pages);
  for (const [pageId, held] of holding) {
    const kept = pages.get(pageId);
    if (!kept) continue;
    const versions = kept.versions.filter(
      (version) =>
        !publications.has(version.id) || (!held.refused && version.id === held.publishedHead),
    );
    if (held.refused && versions.length === 0) pages.delete(pageId);
    else pages.set(pageId, { ...kept, versions });
  }
  const tree = {
    ...space.tree,
    pages: space.tree.pages.flatMap((page) => {
      const held = holding.get(page.id);
      if (!held) return [page];
      if (held.refused) {
        hidden.push(page.id);
        return [];
      }
      const publishedHead = held.publishedHead as typeof page.publishedHead;
      if (page.draftHead !== null || page.draftChanges || page.publishedHead !== publishedHead) {
        hidden.push(page.id);
      }
      return [{ ...page, draftHead: null, draftChanges: false, publishedHead }];
    }),
  };
  return { space: { ...space, tree, pages }, hidden, superseded };
}

/**
 * A change waiting on this phone for `pageId` was resolved (sent as a new
 * page, or discarded): what was kept for it out of what the server took
 * away (`allowed`) goes now, with the files nothing else keeps (decision
 * 3), not at the space's next listing, which may never come.
 */
export async function changeResolved(
  ctx: ClientContext,
  spaceId: SpaceId,
  pageId: PageId,
): Promise<void> {
  const kept = ctx.keptContent;
  if (!kept || kept.closed) return;
  // In the keeper's turn, from what's kept then: never over a listing it
  // wrote meanwhile. Whatever the phone remembers of the server's answers,
  // the page keeps only the versions its tree lists and those changes still
  // waiting are based on: read in the queue's own turn, held until the space
  // is written, so a change saved meanwhile counts (#1594).
  await kept.store.exclusive(async () => {
    const letGo = await kept.store.queueExclusive(async () => {
      if (kept.closed) return false;
      const space = kept.space(spaceId);
      const page = space?.pages.get(pageId);
      if (!space || !page) return false;
      const base = (await kept.queue.bases([pageId])).get(pageId);
      // Which version it needs isn't known for now: the keeper's to let go of.
      if (base === 'unread' || kept.closed) return false;
      const listed = space.tree.pages.find((each) => each.id === pageId);
      const needed = new Set<string>(
        [listed?.draftHead, listed?.publishedHead, base].filter(
          (id): id is NonNullable<typeof id> => !!id,
        ),
      );
      const versions = page.versions.filter((version) => needed.has(version.id));
      if (versions.length === page.versions.length) return false;
      const pages = new Map(space.pages);
      if (versions.length > 0) pages.set(pageId, { ...page, versions });
      else pages.delete(pageId);
      await kept.keepSpace(spaceId, { ...space, pages });
      return true;
    });
    if (letGo) await kept.collect();
  });
}

/** What this session holds of the server's answers, beside what's kept. */
type Held = {
  access: Map<PageId, Access>;
  /** Pages a write hid, with their space, whose drafts wait for the keeper's next run. */
  hidden: Map<PageId, SpaceId>;
  /** `work` on what's kept of the space, once its writes before are done. */
  inTurn: <T>(spaceId: SpaceId, work: () => Promise<T>) => Promise<T>;
  /** Write a space as the answers allow. Only from within `inTurn`. */
  write: (spaceId: SpaceId, space: KeptSpace) => Promise<void>;
};

/** For each session's kept content, what the server answered of its pages. */
const answered = new WeakMap<Kept, Held>();

/**
 * What the server answered of the session's pages, applied to every write
 * of what's kept from now on, until a tree asked for after it is written.
 * Called before the keeper's first run too, so a write it has under way is
 * known when an answer comes (`keepAccess`).
 */
export const accessOf = (kept: Kept): Map<PageId, Access> => heldOf(kept).access;

function heldOf(kept: Kept): Held {
  const found = answered.get(kept);
  if (found) return found;
  const access = new Map<PageId, Access>();
  const hidden = new Map<PageId, SpaceId>();
  const plain = kept.keepSpace.bind(kept);
  const drop = kept.dropSpace.bind(kept);
  const last = new Map<SpaceId, Promise<unknown>>();
  const held: Held = {
    access,
    hidden,
    inTurn: (spaceId, work) => {
      const done = (last.get(spaceId) ?? Promise.resolve()).then(work);
      last.set(
        spaceId,
        done.catch(() => {}),
      );
      return done;
    },
    write: async (spaceId, space) => {
      const listedAt = asked.get(space.tree) ?? Number.NEGATIVE_INFINITY;
      const shown = allowed(spaceId, space, access);
      await plain(spaceId, shown.space);
      for (const pageId of shown.hidden) hidden.set(pageId, spaceId);
      for (const pageId of shown.superseded) {
        // Unless answered again meanwhile.
        const each = access.get(pageId);
        if (each && each.spaceId === spaceId && each.at < listedAt) {
          access.delete(pageId);
          hidden.delete(pageId);
        }
      }
    },
  };
  answered.set(kept, held);
  kept.keepSpace = (spaceId, space) => held.inTurn(spaceId, () => held.write(spaceId, space));
  // After a write under way, which would put the space back (#1608).
  kept.dropSpace = (spaceId) => held.inTurn(spaceId, () => drop(spaceId));
  return held;
}

/**
 * Hold what the server answered of a page against every write of what's
 * kept (`accessOf`), and write it at once if what's kept shows otherwise,
 * as soon as the server answered, in no turn but the space's own: a lock
 * meanwhile would close what's kept before the write. A refused page goes
 * from its space; a reader's page keeps only the publication the server
 * names now. So a later session, opened offline before the keeper runs,
 * doesn't show what the server took away, and a keeper run already under
 * way doesn't write it back. Held until the keeper writes the space from a
 * tree asked for after, or the server opens the page to an editor again
 * (`accessRestored`). `at` is when the server answered. True if the page's
 * drafts were left, listed nowhere (`allowed`), for the keeper's next run to
 * let go of: the caller asks for one.
 */
export async function keepAccess(
  ctx: ClientContext,
  spaceId: SpaceId,
  pageId: PageId,
  change: { refused: true } | { refused: false; publishedHead: string | null },
  at: number = tick(),
): Promise<boolean> {
  const kept = ctx.keptContent;
  if (!kept || kept.closed) return false;
  const { access, hidden, inTurn, write } = heldOf(kept);
  const before = access.get(pageId);
  // An answer from before the one held changes nothing.
  if (before && before.at > at) return false;
  access.set(pageId, { ...change, spaceId, at });
  // After a write under way, which may have taken what's kept before the
  // answer: what it commits is put right.
  return inTurn(spaceId, async () => {
    if (kept.closed) return false;
    const space = kept.space(spaceId);
    // Nothing to write if it is listed so already: another page's answer
    // would wait behind it.
    if (space && allowed(spaceId, space, access).hidden.includes(pageId)) {
      await write(spaceId, space);
    }
    return hidden.delete(pageId);
  });
}

/**
 * A keeper's run over `spaces` (`run`), then over those where it left drafts
 * of a page the server answered for meanwhile (`allowed`), whose listing was
 * from before: once more each, to let go of those no change needs (#1594).
 * What waits is taken before each run, so a space gone since isn't asked for
 * again and again.
 */
export async function keepAnswered(
  ctx: ClientContext,
  spaces: 'all' | readonly SpaceId[],
  run: (spaces: 'all' | readonly SpaceId[]) => Promise<void>,
): Promise<void> {
  await run(spaces);
  const hidden = ctx.keptContent && answered.get(ctx.keptContent)?.hidden;
  while (hidden && hidden.size > 0) {
    const again = [...new Set(hidden.values())];
    hidden.clear();
    await run(again);
  }
}

/** What the server answered of the page, held against what's kept. */
export function accessOfPage(ctx: ClientContext, pageId: PageId): Access | undefined {
  const kept = ctx.keptContent;
  return kept ? answered.get(kept)?.access.get(pageId) : undefined;
}

/**
 * The server opened the page again, as an editor's, at `at`: later writes
 * keep what it lists. False if nothing newer was held of it.
 */
export function accessRestored(ctx: ClientContext, pageId: PageId, at: number = tick()): boolean {
  const kept = ctx.keptContent;
  const access = kept ? answered.get(kept)?.access : undefined;
  const held = access?.get(pageId);
  if (!access || !held || held.at > at) return false;
  return access.delete(pageId);
}
