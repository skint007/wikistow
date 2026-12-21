// Which space the Search tab's scope chip offers (#1503): the space open in
// the Pages tab, read from the tabs' navigation state. Kept apart from the
// screen, so it runs in Node's tests.
import type { SpaceId } from '@wikistow/contracts';

/** A navigation state as far as this reads it: the tabs', with the Pages tab's stack in it. */
type State = {
  routes: readonly { name: string; params?: object | undefined; state?: State | undefined }[];
  index?: number | undefined;
};

/**
 * The space open in the Pages tab of the tabs' `state`: that of the topmost
 * screen in its stack that is in a space (its tree, a page, a page's
 * screens), or null where none is, as on the list of spaces.
 */
export function openSpace(state: State | undefined): SpaceId | null {
  const pages = state?.routes.find((route) => route.name === 'Pages')?.state;
  if (!pages) return null;
  // Only those up to the screen shown: a stack's state may keep none past it, but not promise so.
  const routes = pages.routes.slice(0, (pages.index ?? pages.routes.length - 1) + 1);
  for (let at = routes.length - 1; at >= 0; at--) {
    const params = routes[at]?.params;
    const spaceId = params && 'spaceId' in params ? params.spaceId : undefined;
    if (typeof spaceId === 'string' && spaceId !== '') return spaceId as SpaceId;
  }
  return null;
}

/**
 * The name of space `spaceId` as Search shows where a page is: the first
 * name of a page's place there (`SearchPage.path`), where this person
 * holds the space. Where they don't, as for a folder shared with them,
 * the place starts at a folder, which isn't the space's name. Null where
 * none of its pages says.
 */
export function spaceName(
  pages: Iterable<{
    doc: {
      spaceId: SpaceId;
      path: readonly (string | null)[];
      folderIds: readonly unknown[];
    };
  }>,
  spaceId: SpaceId,
): string | null {
  for (const { doc } of pages) {
    // A place naming the space has one name more than the folders it is in.
    if (doc.spaceId !== spaceId || doc.path.length <= doc.folderIds.length) continue;
    const name = doc.path[0];
    if (typeof name === 'string' && name.trim() !== '') return name;
  }
  return null;
}
