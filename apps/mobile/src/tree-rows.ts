// The rows of a place in the tree as the Pages tab shows them (#1245): its
// folders and pages, or with **Filter pages** typed, the pages under it
// whose titles match, with the folders around them, as the web's sidebar
// lists them (`visibleRows` in `packages/ui/src/shell/sidebar.tsx`). Each
// row says whether a change to it waits on this phone, and a page whether
// it has changes readers don't see yet, as the web's tree marks them.
// The space's own screen opens folders in place (#1501): those named open
// show what is in them under them, indented, and each folder says how many
// pages are under it. Kept apart from the screens, so it runs in Node's tests.
import type { FolderId } from '@wikistow/contracts';
import { editsAt, stoppedFor, waitingFor, type Entry } from './manage';
import { nodeRows, type NodeRow, type PagesLibrary, type Tree, type Unnamed } from './pages';

/** A row of the tree, with where it is and its marks. */
export type TreeRow = NodeRow & {
  /** The folder it is in, or null for the top of the space. */
  parentId: FolderId | null;
  /** How far under the place shown: 0 for what is directly in it. */
  level: number;
  /** A change to it is saved on this phone and not sent yet (the web's `OnDeviceMarker`). */
  onDevice: boolean;
  /** That change stopped: it isn't sent until the person chooses (#1728). */
  stopped: boolean;
  /** A page with changes readers don't see, marked for those who can edit it; never a folder. */
  unpublished: boolean;
  /** Of those, a page with no published version at all, which a Draft pill marks (#1501). */
  draft: boolean;
  /** A folder shown open, its rows under it: one named open, or one around a filter's match. */
  open: boolean;
  /** How many pages are under a folder, at any depth, as the tree has them; 0 for a page. */
  pages: number;
};

/** The calls this needs, from the client library. */
export type TreeRowsLibrary = Pick<PagesLibrary, 'childrenInOrder' | 'showsDraftChanges'>;

/**
 * What the tree shows at `folderId`, or the top for null. With no filter,
 * what is directly there, in its order (`nodeRows`). With one, every page
 * under it whose title holds the filter, whatever its case, each folder
 * that holds one shown open around it, in the same order, and nothing else.
 * A page without a title matches by the word it shows instead. `entries`
 * are the changes waiting on this phone (its queue). With no filter, a
 * folder in `open` shows what is directly in it under it, and so on down,
 * as the space's own screen opens folders in place (#1501).
 */
export function treeRows(
  tree: Tree,
  folderId: FolderId | null,
  filter: string,
  library: TreeRowsLibrary,
  unnamed: Unnamed,
  entries: readonly Entry[],
  open: ReadonlySet<string> = new Set(),
): TreeRow[] {
  const needle = filter.trim().toLowerCase();
  const pages = new Map(tree.pages.map((page) => [page.id as string, page]));
  const matches = (pageId: string) => {
    const title = pages.get(pageId)?.title;
    return (title?.trim() ? title : unnamed.page).toLowerCase().includes(needle);
  };
  const marksOf = (pageId: string, parentId: FolderId | null) => {
    const page = pages.get(pageId);
    if (!page || !editsAt(tree, parentId)) return { unpublished: false, draft: false };
    const draft = page.publishedHead === null;
    // As the page itself shows it: not after a discard left the draft as the publication (#978).
    return { unpublished: draft || library.showsDraftChanges(page), draft };
  };
  // Each folder's pages and folders, read once, so a filter's walk takes
  // time linear in the tree, however many folders it has.
  // (Not `Map.groupBy`, which Hermes may lack.)
  const pagesIn = byParent(tree.pages);
  const foldersIn = byParent(tree.folders);
  // Whether a folder holds a match, anywhere under it. A folder met again,
  // in a tree that lies about where its folders are, holds none.
  const held = new Map<string, boolean>();
  const holdsMatch = (id: FolderId, seen: ReadonlySet<string>): boolean => {
    const known = held.get(id);
    if (known !== undefined) return known;
    if (seen.has(id)) return false;
    const inner = new Set(seen).add(id);
    const found =
      (pagesIn.get(id) ?? []).some((page) => matches(page.id)) ||
      (foldersIn.get(id) ?? []).some((folder) => holdsMatch(folder.id, inner));
    held.set(id, found);
    return found;
  };
  // How many pages are under a folder, at any depth, counted once each.
  const counted = new Map<string, number>();
  const pagesUnder = (id: FolderId, seen: ReadonlySet<string>): number => {
    const known = counted.get(id);
    if (known !== undefined) return known;
    if (seen.has(id)) return 0;
    const inner = new Set(seen).add(id);
    const count =
      (pagesIn.get(id)?.length ?? 0) +
      (foldersIn.get(id) ?? []).reduce((sum, folder) => sum + pagesUnder(folder.id, inner), 0);
    counted.set(id, count);
    return count;
  };
  const rows: TreeRow[] = [];
  const walk = (parentId: FolderId | null, level: number, seen: ReadonlySet<string>) => {
    for (const row of nodeRows(tree, parentId, library, unnamed)) {
      const marks = {
        parentId,
        level,
        onDevice: waitingFor(entries, row.id) !== 'none',
        stopped: stoppedFor(entries, row.id),
      };
      if (row.kind === 'folder') {
        const folder = { ...row, ...marks, unpublished: false, draft: false };
        // A folder met again, in a tree that lies about where its folders are, never opens.
        const opens = needle
          ? !seen.has(row.id) && holdsMatch(row.id, seen)
          : open.has(row.id) && !seen.has(row.id);
        if (needle && !opens) continue;
        rows.push({ ...folder, open: opens, pages: pagesUnder(row.id, seen) });
        if (opens) walk(row.id, level + 1, new Set(seen).add(row.id));
        continue;
      }
      if (needle && !matches(row.id)) continue;
      rows.push({ ...row, ...marks, ...marksOf(row.id, parentId), open: false, pages: 0 });
    }
  };
  walk(folderId, 0, new Set(folderId === null ? [] : [folderId]));
  return rows;
}

/** `nodes` by the folder each is in. */
function byParent<N extends { parentId: string | null }>(
  nodes: readonly N[],
): Map<string | null, N[]> {
  const groups = new Map<string | null, N[]>();
  for (const node of nodes) {
    const group = groups.get(node.parentId);
    if (group) group.push(node);
    else groups.set(node.parentId, [node]);
  }
  return groups;
}
