import { foldersUnder } from '@wikistow/client';
import {
  folderPlaces,
  spacesToOffer,
  type FolderPlace,
  type OfferedSpace,
  type SpaceRole,
} from '../lib/folder-paths';
import { shareCovering } from '../sharing/model';

/** What choosing where a page or folder goes needs to know of the tree. Pure, so it is table-tested. */
export type MoveTree<F extends string = string> = {
  /**
   * The caller's role in the space, and whether this app opened its own
   * name (false when it failed its checks; one in a newer format opened),
   * or null for someone who holds only folders.
   */
  space: { role: 'reader' | 'editor' | 'owner'; opened: boolean } | null;
  shares: readonly {
    shareId: string;
    rootId: string | null;
    role: 'reader' | 'editor' | 'owner';
  }[];
  folders: readonly { id: F; parentId: F | null; name: string | null }[];
};

/** A place a node can move to: a folder, or the top of the space for null, with its names from the top. */
export type Destination<F extends string = string> = FolderPlace<F>;

/**
 * Where `node` can move (section 10), in path order: anywhere the caller
 * can edit, but not into itself or anything under it, nor where it is
 * already. Someone who isn't an owner moves only within the share it is
 * in. A share root, or a folder holding one, never goes into a share.
 * Folders whose name this app can't open aren't offered, nor is the top of
 * a space whose own name failed its checks: nothing can be written under it.
 */
export function moveDestinations<F extends string>(
  tree: MoveTree<F>,
  node: { id: string; kind: 'folder' | 'page'; parentId: F | null },
  { owner }: { owner: boolean },
): Destination<F>[] {
  // A page holds nothing; a folder goes with everything under it.
  const under = node.kind === 'folder' ? foldersUnder(tree.folders, node.id) : new Set<string>();
  const holdsShare = tree.shares.some((s) => s.rootId !== null && under.has(s.rootId));
  const at = (parentId: string | null) => shareCovering(tree, parentId);
  const here = at(node.kind === 'folder' ? node.id : node.parentId);
  const roleAt = (parentId: string | null) => at(parentId)?.role ?? tree.space?.role;
  return folderPlaces(tree, (parentId) => {
    if (parentId === node.parentId || (parentId !== null && under.has(parentId))) return false;
    const role = roleAt(parentId);
    if (role !== 'editor' && role !== 'owner') return false;
    if (holdsShare && at(parentId) !== null) return false;
    return owner || (here !== null && at(parentId)?.shareId === here.shareId);
  });
}

/**
 * Whether moving `node` under `parentId` takes it across a shared folder's
 * edge, which changes who can read it (section 10): the share covering
 * where it is differs from the one where it goes. A shared folder itself
 * keeps its share wherever it goes, so only where it sits counts.
 */
export function crossesShare<F extends string>(
  tree: Pick<MoveTree<F>, 'shares' | 'folders'>,
  node: { parentId: F | null },
  parentId: F | null,
): boolean {
  return shareCovering(tree, node.parentId)?.shareId !== shareCovering(tree, parentId)?.shareId;
}

/**
 * Where a copy, or a move from another space, can go in `tree` (ADR 0007),
 * in path order: anywhere the caller can make pages, by the share that
 * covers it, or by their role in the space outside shares. Nothing in
 * `inside`, what is copied when it is in this space, is offered: nothing
 * copies into itself. Its own folder is: a copy can go beside it.
 */
export function copyDestinations<F extends string>(
  tree: MoveTree<F>,
  inside: ReadonlySet<string> = new Set(),
): Destination<F>[] {
  return folderPlaces(tree, (parentId) => {
    if (parentId !== null && inside.has(parentId)) return false;
    const role = (shareCovering(tree, parentId) ?? tree.space)?.role;
    return role === 'editor' || role === 'owner';
  });
}

/** A space a copy or move can go to, by the name the person sees. */
export type CopySpace<S extends string = string> = OfferedSpace<S>;

/**
 * The spaces to offer a copy or move from `sourceSpaceId`: that space
 * first, whatever the person's role (where in it they can make pages is the
 * folder picker's to say), then every other space where they can make
 * pages, by name: those they hold whole by their own names, then those
 * they hold only folders of by the shared folder's name. Each once.
 */
export const copySpaces = <S extends string>(
  lists: {
    spaces: readonly { id: S; name: string | null; role: SpaceRole }[];
    shared: readonly { spaceId: S; rootName: string | null; role: SpaceRole }[];
  },
  sourceSpaceId: S,
): CopySpace<S>[] => spacesToOffer(lists, sourceSpaceId, 'editor');
