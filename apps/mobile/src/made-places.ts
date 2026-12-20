// Where a page or folder can be made, worked out from the spaces' trees as
// loaded and a read of the queue (#1292): the New tab keeps the trees, and
// draws its places again from them and each newer read of the queue, at
// once, so what was made, renamed, moved, deleted or stopped on this phone
// shows by that read alone, never from a list drawn before. Only a tree's
// reload needs the server. Kept apart from the screens, so it runs in
// Node's tests.
import type { queueOperations } from '@wikistow/client';
import type { FolderId, SpaceId } from '@wikistow/contracts';
import { openedName, type Tree } from './pages';
import { sharePlaces, type SharePlace } from './share';

type Entry = queueOperations.QueueEntry;
type WithQueued = typeof queueOperations.withQueued;

/**
 * A place; whether its folder is one made on this phone and not sent yet
 * (`made`); the folders it is in, from the top, itself last (`chain`); and
 * whether it is held back (`held`), as one a change just sent may have
 * moved, renamed or deleted, until trees loaded since say where it is.
 */
export type Place = SharePlace & { made: boolean; chain: string[]; held: boolean };

/**
 * A space's tree as loaded, without the queue: its folders, not its pages;
 * from the server this time (`served`), or as kept, which may be older than
 * a change sent since.
 */
export type PlacesTree = { spaceId: SpaceId; tree: Omit<Tree, 'pages'>; served: boolean };

/** Whether `entry` is a page or folder made on this phone, which the server may not have. */
const madeHere = (entry: Entry) =>
  entry.kind === 'folder' || (entry.kind === 'page' && entry.newPage !== null);

/** The changes in a read of the queue that decide where a folder is, or what it is called. */
export const placeChanges = (entries: readonly Entry[]): Set<string> =>
  new Set(
    entries.flatMap((entry) =>
      entry.kind === 'folder' ||
      entry.kind === 'rename' ||
      entry.kind === 'move' ||
      entry.kind === 'delete'
        ? [`${entry.kind}:${entry.id}`]
        : [],
    ),
  );

/**
 * The folders whose change in `before`, reads of the queue since the trees
 * started loading, is gone from `now`, the newest: sent, discarded or ended
 * since. The trees may not show what it did yet, so where such a folder is,
 * and what is in it, isn't known until trees loaded after that.
 */
export function goneSince(
  before: Iterable<ReadonlySet<string>>,
  now: ReadonlySet<string>,
): Set<string> {
  const gone = new Set<string>();
  for (const read of before) {
    for (const key of read) if (!now.has(key)) gone.add(key.slice(key.indexOf(':') + 1));
  }
  return gone;
}

/**
 * Every place in `trees` the person can make pages (`sharePlaces`), with
 * the changes waiting in `entries` applied as the Pages tab's tree applies
 * them (`withQueued`): folders renamed, moved or deleted here where they
 * are now, and, with `made`, folders made here and not sent yet, as the
 * web's tree offers them. Not a folder whose own entry stopped, made here
 * or on the server already, nor anything in it: what is made there waits
 * behind it. Without `made`, as for a copy the server makes, or a share,
 * none made here. One in a folder `held` for its space is marked so, as
 * is one moved here into a folder the tree doesn't have yet, as one made
 * here and sent since, which `withQueued` leaves where it was.
 */
export function placesOf(
  withQueued: WithQueued,
  trees: readonly PlacesTree[],
  entries: readonly Entry[],
  {
    made,
    held = () => new Set(),
  }: { made: boolean; held?: (spaceId: SpaceId) => ReadonlySet<string> },
): Place[] {
  const changes = made ? entries : entries.filter((entry) => !madeHere(entry));
  return trees.flatMap(({ spaceId, tree }) => {
    // Its folders only: the pages don't decide where a share can go.
    const queued = withQueued({ ...tree, pages: [] }, spaceId, changes);
    const listed = new Set<string>(tree.folders.map((folder) => folder.id));
    const own = changes.filter(
      (entry): entry is Extract<Entry, { kind: 'folder' }> =>
        entry.kind === 'folder' && entry.spaceId === spaceId,
    );
    const stopped = new Set<string>(
      own.flatMap((entry) => (entry.failure !== null ? [entry.id] : [])),
    );
    const ours = new Set<string>(
      own.flatMap((entry) => (entry.failure === null && !listed.has(entry.id) ? [entry.id] : [])),
    );
    const parents = new Map<string, string | null>(
      queued.folders.map((folder) => [folder.id, folder.parentId]),
    );
    const holding = new Set<string>(held(spaceId));
    for (const entry of changes) {
      if (entry.kind !== 'move' || entry.spaceId !== spaceId || entry.failure !== null) continue;
      if (entry.parentId !== null && !parents.has(entry.parentId)) holding.add(entry.id);
    }
    /** The folders `id` is in, from the top, itself last; null where they loop. */
    const chainOf = (id: string): string[] | null => {
      const up: string[] = [];
      for (let at: string | null = id; at !== null; at = parents.get(at) ?? null) {
        if (up.includes(at)) return null;
        up.push(at);
      }
      return up.reverse();
    };
    const chains = new Map<string, string[]>();
    for (const folder of queued.folders) {
      const chain = chainOf(folder.id);
      if (chain && !chain.some((id) => stopped.has(id))) chains.set(folder.id, chain);
    }
    return sharePlaces(spaceId, {
      space: queued.space && { role: queued.space.role, name: openedName(queued.space.metadata) },
      shares: queued.shares,
      folders: queued.folders
        .filter((folder) => chains.has(folder.id))
        .map((folder) => ({
          id: folder.id as FolderId,
          parentId: folder.parentId as FolderId | null,
          name: openedName(folder.metadata),
        })),
    }).map((place) => {
      const chain = place.folderId === null ? [] : (chains.get(place.folderId) ?? []);
      return {
        ...place,
        made: place.folderId !== null && ours.has(place.folderId),
        chain,
        held: chain.some((id) => holding.has(id)),
      };
    });
  });
}
