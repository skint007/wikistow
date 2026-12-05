import { formatLocale } from '../i18n/format';
import { shellText } from './shell-text';

/**
 * Walking a space's folders by their parent links: the IDs above a node,
 * a folder's path of names, and the places and spaces move and publish
 * offer. The server keeps folders at most 256 deep (`MAX_DEPTH`) and
 * without loops, but the tree is the server's (A2), so every walk stops at
 * the first folder it meets again, and never earlier: a real path is never
 * cut, however deep.
 */

/** What a folder whose name this app couldn't open is called in a path, in the language shown. */
export const unreadableFolder = () => shellText('sidebar.unreadableFolder');

type Link = { id: string; parentId: string | null };
type Named = Link & { name: string | null };

/**
 * `id`, then each ID above it, nearest first, by `parentOf`, which gives
 * undefined for an ID it doesn't know: the walk ends after that ID. It
 * ends at the top (a null parent), and before an ID it has already passed.
 */
export function idsUp(
  parentOf: (id: string) => string | null | undefined,
  id: string | null,
): string[] {
  const chain: string[] = [];
  const seen = new Set<string>();
  for (let at = id; at !== null && !seen.has(at); at = parentOf(at) ?? null) {
    seen.add(at);
    chain.push(at);
  }
  return chain;
}

/** `folders` by ID, for the walks below. */
export const foldersById = <F extends Link>(folders: Iterable<F>): Map<string, F> =>
  new Map([...folders].map((f) => [f.id, f] as const));

/**
 * The folders from the top down to `folderId`, those in `folders`: a
 * parent missing from them ends the walk there, so the first one's
 * `parentId` is null only when the chain reaches the top of the space.
 */
export function folderChain<F extends Link>(
  folders: ReadonlyMap<string, F>,
  folderId: string | null,
): F[] {
  const chain: F[] = [];
  for (const id of idsUp((at) => folders.get(at)?.parentId, folderId)) {
    const folder = folders.get(id);
    if (!folder) break;
    chain.unshift(folder);
  }
  return chain;
}

/** The names of the folders down to `folderId`, outermost first; an unreadable one is `unreadableFolder()`. */
export const folderPath = (
  folders: ReadonlyMap<string, Named>,
  folderId: string | null,
): string[] => folderChain(folders, folderId).map((f) => f.name ?? unreadableFolder());

/** The folders above `folderId`, nearest first, those in `folders`. */
export function ancestorsOf<Id extends string>(
  folders: readonly { id: Id; parentId: string | null }[],
  folderId: Id | null,
): Id[] {
  return folderChain(foldersById(folders), folderId)
    .reverse()
    .slice(1)
    .map((f) => f.id);
}

/** A place a page or folder can go in a space: a folder, or the top of the space for null, with its names from the top. */
export type FolderPlace<F extends string = string> = { parentId: F | null; path: string[] };

/**
 * The places in a space that `allows` lets through, in path order: the
 * top of the space when this app opened its own name (one in a newer
 * format opened), and every folder whose name it opened, never one it
 * can't name. Nothing can be written under a name that failed its checks.
 */
export function folderPlaces<F extends string>(
  tree: {
    space: { opened: boolean } | null;
    folders: readonly (Named & { id: F; parentId: F | null })[];
  },
  allows: (parentId: F | null) => boolean,
): FolderPlace<F>[] {
  const folders = foldersById(tree.folders);
  const candidates: (F | null)[] = [
    ...(tree.space?.opened ? [null] : []),
    ...tree.folders.filter((f) => f.name !== null).map((f) => f.id),
  ];
  return candidates
    .filter(allows)
    .map((parentId) => ({ parentId, path: folderPath(folders, parentId) }))
    .sort((a, b) => a.path.join('\u0000').localeCompare(b.path.join('\u0000')));
}

export type SpaceRole = 'reader' | 'editor' | 'owner';
const RANK: Record<SpaceRole, number> = { reader: 0, editor: 1, owner: 2 };

/** A space a copy, move or publication can go to, by the name the person sees. */
export type OfferedSpace<S extends string = string> = {
  spaceId: S;
  name: string;
  /** Held only through a folder shared with the person. */
  folderOnly: boolean;
};

/**
 * The spaces to offer from `sourceSpaceId`: that space first, whatever
 * the person's role there (where in it they can go is the place picker's
 * to say), then every other space where they hold at least `needs`, by
 * name: those they hold whole by their own names, then those they hold
 * only folders of by the shared folder's name. Each once.
 */
export function spacesToOffer<S extends string>(
  {
    spaces,
    shared,
  }: {
    spaces: readonly { id: S; name: string | null; role: SpaceRole }[];
    shared: readonly { spaceId: S; rootName: string | null; role: SpaceRole }[];
  },
  sourceSpaceId: S,
  needs: SpaceRole,
): OfferedSpace<S>[] {
  const offered = (spaceId: S, role: SpaceRole) =>
    spaceId === sourceSpaceId || RANK[role] >= RANK[needs];
  const out = new Map<S, OfferedSpace<S>>();
  for (const space of spaces) {
    if (space.name === null || !offered(space.id, space.role)) continue;
    out.set(space.id, { spaceId: space.id, name: space.name, folderOnly: false });
  }
  for (const item of shared) {
    if (item.rootName === null || out.has(item.spaceId)) continue;
    if (!offered(item.spaceId, item.role)) continue;
    out.set(item.spaceId, { spaceId: item.spaceId, name: item.rootName, folderOnly: true });
  }
  const source = out.get(sourceSpaceId) ?? {
    spaceId: sourceSpaceId,
    name: shellText('folderPaths.thisSpace'),
    folderOnly: false,
  };
  out.delete(sourceSpaceId);
  return [
    source,
    ...[...out.values()].sort((a, b) => a.name.localeCompare(b.name, formatLocale())),
  ];
}
