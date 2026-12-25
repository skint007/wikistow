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
 * `space` as the answers in `access` allow, and the answers a tree asked
 * for after them shows the server's word on, to let go of. An answer holds
 * against a tree from before it, as a keeper run already under way writes,
 * and against what's kept: a refused page goes from the tree and its pages,
 * a reader's page keeps no draft, and only the publication the server named.
 * The version a change waiting on this phone is based on (`bases`) stays,
 * with its files, out of the tree, as the keeper keeps it (ADR 0009,
 * decision 3): saved as a new page, the change takes them with it. For a
 * page whose change can't be read for now (`'unread'`), every version but
 * the publication `space` lists stays so, as a draft is based on a draft,
 * for a later run of the keeper to let go of (#1552).
 */
export function allowed(
  spaceId: SpaceId,
  space: KeptSpace,
  access: ReadonlyMap<PageId, Access>,
  bases: ReadonlyMap<PageId, string> = new Map(),
): { space: KeptSpace; superseded: PageId[] } {
  const listedAt = asked.get(space.tree) ?? Number.NEGATIVE_INFINITY;
  const superseded: PageId[] = [];
  const publications = new Set<string | null>(space.tree.pages.map((page) => page.publishedHead));
  const isBase = (pageId: PageId, versionId: string) =>
    bases.get(pageId) === 'unread' ? !publications.has(versionId) : bases.get(pageId) === versionId;
  const holding = new Map<PageId, Access>();
  for (const [pageId, each] of access) {
    if (each.spaceId !== spaceId) continue;
    if (each.at < listedAt) superseded.push(pageId);
    else holding.set(pageId, each);
  }
  if (holding.size === 0) return { space, superseded };
  const pages = new Map(space.pages);
  const tree = {
    ...space.tree,
    pages: space.tree.pages.flatMap((page) => {
      const held = holding.get(page.id);
      if (!held) return [page];
      const kept = pages.get(page.id);
      if (held.refused) {
        const based = kept?.versions.filter((version) => isBase(page.id, version.id)) ?? [];
        if (kept && based.length > 0) pages.set(page.id, { ...kept, versions: based });
        else pages.delete(page.id);
        return [];
      }
      const publishedHead = held.publishedHead as typeof page.publishedHead;
      if (kept) {
        const versions = kept.versions.filter(
          (version) => version.id === publishedHead || isBase(page.id, version.id),
        );
        pages.set(page.id, { ...kept, versions });
      }
      return [{ ...page, draftHead: null, draftChanges: false, publishedHead }];
    }),
  };
  // A refused page the tree no longer lists, kept for a change waiting
  // on it: only its base while the change waits, and nothing once it's resolved.
  for (const [pageId, held] of holding) {
    if (!held.refused || tree.pages.some((page) => page.id === pageId)) continue;
    const kept = pages.get(pageId);
    if (!kept) continue;
    const based = kept.versions.filter((version) => isBase(pageId, version.id));
    if (based.length > 0) pages.set(pageId, { ...kept, versions: based });
    else pages.delete(pageId);
  }
  return { space: { ...space, tree, pages }, superseded };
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
  /** Pages answered for as a write read the queue, which kept their drafts. */
  late: Set<PageId>;
  /** `work` on what's kept of the space, once its writes before are done. */
  inTurn: <T>(spaceId: SpaceId, work: () => Promise<T>) => Promise<T>;
  /** Write a space as the answers allow, keeping `bases` (`allowed`). Only from within `inTurn`. */
  write: (spaceId: SpaceId, space: KeptSpace, bases: Bases) => Promise<void>;
};
type Bases = Map<PageId, string>;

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
  const plain = kept.keepSpace.bind(kept);
  const last = new Map<SpaceId, Promise<unknown>>();
  const held: Held = {
    access,
    late: new Set(),
    inTurn: (spaceId, work) => {
      const done = (last.get(spaceId) ?? Promise.resolve()).then(work);
      const settled = done.catch(() => {});
      last.set(spaceId, settled);
      return done;
    },
    write: async (spaceId, space, bases) => {
      const listedAt = asked.get(space.tree) ?? Number.NEGATIVE_INFINITY;
      const shown = allowed(spaceId, space, access, bases);
      await plain(spaceId, shown.space);
      for (const pageId of shown.superseded) {
        // Unless answered again meanwhile.
        const each = access.get(pageId);
        if (each && each.spaceId === spaceId && each.at < listedAt) access.delete(pageId);
      }
    },
  };
  answered.set(kept, held);
  // Called in the queue's own turn (`KeptContent.keepSpace`), so what queued
  // changes are based on holds until the space is written.
  kept.keepSpace = (spaceId, space) =>
    held.inTurn(spaceId, async () => {
      // What changes waiting on this phone are based on, kept for them. A page
      // answered for as they are read wasn't asked about: any of its drafts may be.
      const known = [...access.keys()];
      const bases: Bases = new Map(known.length > 0 ? await kept.queue.bases(known) : []);
      for (const pageId of access.keys()) {
        if (known.includes(pageId)) continue;
        bases.set(pageId, 'unread');
        held.late.add(pageId);
      }
      await held.write(spaceId, space, bases);
    });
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
 * way doesn't write it back. Which version a change waiting here is based on
 * can be told only in the queue's turn, as one may be being saved, and that
 * may take a while to come: so the page's drafts stay, listed nowhere, for
 * the keeper's next run to let go of those no change needs (#1594). Held
 * until the keeper writes the space from a tree asked for after, or the
 * server opens the page to an editor again (`accessRestored`). `at` is when
 * the server answered. True if it left the page's drafts for that run, which
 * the caller asks for.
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
  const { access, late, inTurn, write } = heldOf(kept);
  const before = access.get(pageId);
  // An answer from before the one held changes nothing.
  if (before && before.at > at) return false;
  access.set(pageId, { ...change, spaceId, at });
  // After a write under way, which took what's kept before the answer: what
  // it commits is put right.
  return inTurn(spaceId, async () => {
    if (kept.closed) return false;
    const space = kept.space(spaceId);
    const listed = space?.tree.pages.find((page) => page.id === pageId);
    if (!space || !listed) return false;
    // One listed so already keeps, beside that publication, only drafts a change
    // may need: nothing to write, which another answer would wait behind.
    const relisted =
      change.refused ||
      listed.draftHead !== null ||
      listed.draftChanges ||
      listed.publishedHead !== change.publishedHead;
    if (!relisted) return late.delete(pageId);
    await write(spaceId, space, new Map([...access.keys()].map((id) => [id, 'unread'])));
    return true;
  });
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
