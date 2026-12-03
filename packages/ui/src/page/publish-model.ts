import {
  folderPlaces,
  spacesToOffer,
  type FolderPlace,
  type OfferedSpace,
  type SpaceRole,
} from '../lib/folder-paths';
import { shareCovering } from '../sharing/model';

/** What choosing where a copy goes needs to know of a space's tree. Pure, so it is table-tested. */
export type PublishTree<F extends string = string> = {
  /**
   * The caller's standing in the space, and whether this app opened its
   * own name (false when it failed its checks; one in a newer format
   * opened), or null for someone who holds only folders.
   */
  space: { role: 'reader' | 'editor' | 'owner'; canPublish: boolean; opened: boolean } | null;
  shares: readonly {
    shareId: string;
    rootId: string | null;
    role: 'reader' | 'editor' | 'owner';
    canPublish: boolean;
  }[];
  folders: readonly { id: F; parentId: F | null; name: string | null }[];
};

/** A place a copy can go: a folder, or the top of the space for null, with its names from the top. */
export type PublishPlace<F extends string = string> = FolderPlace<F>;

/**
 * Where in a space the caller can publish a copy (section 13), in path
 * order: wherever they can edit and publish, by the share that covers it,
 * or by their standing in the space outside shares. Folders whose name
 * this app can't open aren't offered, nor is the top of a space whose own
 * name failed its checks: nothing can be written at its top.
 */
export function publishPlaces<F extends string>(tree: PublishTree<F>): PublishPlace<F>[] {
  return folderPlaces(tree, (parentId) => {
    const standing = shareCovering(tree, parentId) ?? tree.space;
    return standing !== null && standing.role !== 'reader' && standing.canPublish;
  });
}

/** A space a copy can go to, by the name the person sees. */
export type PublishSpace<S extends string = string> = OfferedSpace<S>;

/**
 * The spaces to offer, besides the source's own: those the person owns or
 * holds whole, by their names, then those they hold only folders of, by the
 * shared folder's name, whatever their role there (where they can publish
 * is `publishPlaces`'s to say). Each once, in name order.
 */
export const publishSpaces = <S extends string>(
  lists: {
    spaces: readonly { id: S; name: string | null; role: SpaceRole }[];
    shared: readonly { spaceId: S; rootName: string | null; role: SpaceRole }[];
  },
  sourceSpaceId: S,
): PublishSpace<S>[] => spacesToOffer(lists, sourceSpaceId, 'reader').slice(1);
