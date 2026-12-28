// Pages and folders listed by ID across spaces, as favourites and the pages
// opened lately are (#1733), found in their spaces' trees as they are now.
// The web and the phone each load the trees; both list by this. Types only
// are imported: the phone's screens load it before libsodium is ready.
import type { Favourite } from './account-settings.ts';
import type { PageId, SpaceId } from './ids.ts';
import type { RecentPage } from './kept-recent.ts';

/** What is read of a space's tree. */
type AnyTree = {
  space: unknown;
  pages: readonly { id: string }[];
  folders: readonly { id: string }[];
};

/** A space's tree as it loaded for what lists from it. */
export type ListedTree<T extends AnyTree> = {
  /** Undefined while it loads, when it can't, and once the space isn't this person's to open. */
  tree: T | undefined;
  loading: boolean;
  /**
   * Whether what it doesn't have isn't there, rather than not known: the
   * server gave it, or said the space is gone or closed, and nothing newer
   * is on its way.
   */
  sure: boolean;
};

/** One listed: `loading` until its space's tree has. */
export type ListedNode<T extends AnyTree> = { spaceId: SpaceId; space: T['space'] | null } & (
  | { kind: 'loading'; id: string }
  | { kind: 'page'; id: T['pages'][number]['id']; page: T['pages'][number] }
  | { kind: 'folder'; id: T['folders'][number]['id']; folder: T['folders'][number] }
);

type Index = { page: Map<string, object>; folder: Map<string, object> };
const indexes = new WeakMap<object, Index>();
const byId = (nodes: readonly { id: string }[]) => new Map(nodes.map((node) => [node.id, node]));

// Each tree's nodes by ID, made once: lists are worked out again as anything they show changes.
function indexOf(tree: AnyTree): Index {
  let index = indexes.get(tree);
  if (!index) {
    index = { page: byId(tree.pages), folder: byId(tree.folders) };
    indexes.set(tree, index);
  }
  return index;
}

/**
 * `entries` as `trees` have them, in order. One its tree doesn't have,
 * deleted or no longer this person's to open, isn't listed: it is among
 * `missing` where that is sure, to ask whether a move took it into another
 * space (`movedTo`). One whose tree doesn't load is in neither.
 */
export function listedNodes<T extends AnyTree>(
  entries: readonly Favourite[],
  trees: ReadonlyMap<SpaceId, ListedTree<T>>,
): { nodes: ListedNode<T>[]; missing: Favourite[] } {
  const nodes: ListedNode<T>[] = [];
  const missing: Favourite[] = [];
  for (const entry of entries) {
    const { kind, id, spaceId } = entry;
    const { tree, loading = false, sure = false } = trees.get(spaceId) ?? {};
    const space = tree?.space ?? null;
    const node = tree && indexOf(tree)[kind].get(id);
    if (node) nodes.push({ kind, id, spaceId, space, [kind]: node } as unknown as ListedNode<T>);
    else if (loading) nodes.push({ kind: 'loading', id, spaceId, space });
    else if (sure) missing.push(entry);
  }
  return { nodes, missing };
}

/** The pages opened lately, as entries to list. */
export const recentEntries = (pages: readonly RecentPage[]): Favourite[] =>
  pages.map(({ spaceId, pageId }) => ({ kind: 'page', id: pageId as PageId, spaceId }));

/**
 * Which favourite `id` goes right after to be before `before`, or last for
 * null: what `favourite-move` takes. Among all of them, those not shown now
 * too, which keep their places.
 */
export function placeBefore(
  favourites: readonly Pick<Favourite, 'id'>[],
  id: string,
  before: string | null,
): Favourite['id'] | null {
  const others = favourites.filter((other) => other.id !== id);
  const at = before === null ? others.length : others.findIndex((other) => other.id === before);
  return others[(at === -1 ? others.length : at) - 1]?.id ?? null;
}

/**
 * Move up (-1) or Move down (1) for `id` among `shown`, the favourites a
 * list shows now: what it goes before (null for last), or undefined where
 * it can't go that way.
 */
export function stepBefore(
  shown: readonly { id: string }[],
  id: string,
  by: -1 | 1,
): string | null | undefined {
  const at = shown.findIndex((node) => node.id === id);
  if (at === -1 || !shown[at + by]) return undefined;
  return shown[by === -1 ? at - 1 : at + 2]?.id ?? null;
}
