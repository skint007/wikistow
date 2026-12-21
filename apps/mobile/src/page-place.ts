// Where a page is, as the page screen's header says it (#1502): its space,
// then each folder down to the page's own, as "Kitchen / Recipes". Pure,
// so Node's tests run it.
import type { FolderId } from '@wikistow/contracts';
import { placeName, type Tree, type Unnamed } from './pages';

/** What `placePath` reads of the space's tree. */
export type PlaceTree = Pick<Tree, 'space' | 'folders' | 'pages'>;

/**
 * The names of the places the page is in, outermost first: the space, as
 * far as this person sees it, then its folders. Empty while the tree doesn't
 * list the page. A folder the tree doesn't list ends the path there, above
 * it, as the person can't open what is above.
 */
export function placePath(tree: PlaceTree, pageId: string, unnamed: Unnamed): string[] {
  const page = tree.pages.find((each) => each.id === pageId);
  if (!page) return [];
  const folders: string[] = [];
  const seen = new Set<string>();
  let at = page.parentId;
  while (at !== null && !seen.has(at)) {
    seen.add(at);
    const folder = tree.folders.find((each) => each.id === at);
    if (!folder) break;
    folders.unshift(placeName(tree as Tree, folder.id as FolderId, unnamed) ?? unnamed.folder);
    at = folder.parentId;
  }
  // The space only where this person sees it whole: a share's folders start at the share.
  const space = at === null ? placeName(tree as Tree, null, unnamed) : null;
  return space === null ? folders : [space, ...folders];
}
