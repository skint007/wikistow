// The rows of a place in the tree as the Pages tab shows them (#1245): its
// folders and pages, or with **Filter pages** typed, the pages under it
// whose titles match, with the folders around them, as the web's sidebar
// lists them (`visibleRows` in `packages/ui/src/shell/sidebar.tsx`). Each
// row says whether a change to it waits on this phone, and a page whether
// it has changes readers don't see yet, as the web's tree marks them.
// Kept apart from the screens, so it runs in Node's tests.
import type { FolderId } from '@wikistow/contracts';
import { editsAt, waitingFor, type Entry } from './manage';
import { nodeRows, type NodeRow, type PagesLibrary, type Tree, type Unnamed } from './pages';

/** A row of the tree, with where it is and its marks. */
export type TreeRow = NodeRow & {
  /** The folder it is in, or null for the top of the space. */
  parentId: FolderId | null;
  /** How far under the place shown: 0 for what is directly in it. */
  level: number;
  /** A change to it is saved on this phone and not sent yet (the web's `OnDeviceMarker`). */
  onDevice: boolean;
  /** A page with changes readers don't see, marked for those who can edit it; never a folder. */
  unpublished: boolean;
};

/** The calls this needs, from the client library. */
export type TreeRowsLibrary = Pick<PagesLibrary, 'childrenInOrder' | 'showsDraftChanges'>;

/**
 * What the tree shows at `folderId`, or the top for null. With no filter,
 * what is directly there, in its order (`nodeRows`). With one, every page
 * under it whose title holds the filter, whatever its case, each folder
 * that holds one shown open around it, in the same order, and nothing else.
 * A page without a title matches by the word it shows instead. `entries`
 * are the changes waiting on this phone (its queue).
 */
export function treeRows(
  tree: Tree,
  folderId: FolderId | null,
  filter: string,
  library: TreeRowsLibrary,
  unnamed: Unnamed,
  entries: readonly Entry[],
): TreeRow[] {
  const needle = filter.trim().toLowerCase();
  const pages = new Map(tree.pages.map((page) => [page.id as string, page]));
  const matches = (pageId: string) => {
    const title = pages.get(pageId)?.title;
    return (title?.trim() ? title : unnamed.page).toLowerCase().includes(needle);
  };
  const unpublishedHere = (pageId: string, parentId: FolderId | null) => {
    const page = pages.get(pageId);
    if (!page || !editsAt(tree, parentId)) return false;
    // As the page itself shows it: not after a discard left the draft as the publication (#978).
    return library.showsDraftChanges(page) || page.publishedHead === null;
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
  const rows: TreeRow[] = [];
  const walk = (parentId: FolderId | null, level: number, seen: ReadonlySet<string>) => {
    for (const row of nodeRows(tree, parentId, library, unnamed)) {
      const marks = {
        parentId,
        level,
        onDevice: waitingFor(entries, row.id) !== 'none',
      };
      if (row.kind === 'folder') {
        if (!needle) {
          rows.push({ ...row, ...marks, unpublished: false });
        } else if (!seen.has(row.id) && holdsMatch(row.id, seen)) {
          rows.push({ ...row, ...marks, unpublished: false });
          walk(row.id, level + 1, new Set(seen).add(row.id));
        }
        continue;
      }
      if (needle && !matches(row.id)) continue;
      rows.push({ ...row, ...marks, unpublished: unpublishedHere(row.id, parentId) });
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
