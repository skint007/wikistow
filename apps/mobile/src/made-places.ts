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

/** A place, and whether its folder is one made on this phone and not sent yet. */
export type Place = SharePlace & { made: boolean };

/** A space's tree as loaded, from the server or as kept, without the queue: its folders, not its pages. */
export type PlacesTree = { spaceId: SpaceId; tree: Omit<Tree, 'pages'> };

/** Whether `entry` is a page or folder made on this phone, which the server may not have. */
const madeHere = (entry: Entry) =>
  entry.kind === 'folder' || (entry.kind === 'page' && entry.newPage !== null);

/**
 * Every place in `trees` the person can make pages (`sharePlaces`), with
 * the changes waiting in `entries` applied as the Pages tab's tree applies
 * them (`withQueued`): folders renamed, moved or deleted here where they
 * are now, and, with `made`, folders made here and not sent yet, as the
 * web's tree offers them. Not one whose creation stopped, nor anything in
 * it: what is made there would only wait behind it. Without `made`, as for
 * a copy the server makes, or a share, none made here.
 */
export function placesOf(
  withQueued: WithQueued,
  trees: readonly PlacesTree[],
  entries: readonly Entry[],
  { made }: { made: boolean },
): Place[] {
  const changes = made ? entries : entries.filter((entry) => !madeHere(entry));
  return trees.flatMap(({ spaceId, tree }) => {
    // Its folders only: the pages don't decide where a share can go.
    const queued = withQueued({ ...tree, pages: [] }, spaceId, changes);
    const listed = new Set<string>(tree.folders.map((folder) => folder.id));
    // Made here, and not on the server as the tree has it: each stopped or not.
    const ours = new Map(
      changes.flatMap((entry) =>
        entry.kind === 'folder' && entry.spaceId === spaceId && !listed.has(entry.id)
          ? [[entry.id as string, entry.failure !== null] as const]
          : [],
      ),
    );
    const parents = new Map<string, string | null>(
      queued.folders.map((folder) => [folder.id, folder.parentId]),
    );
    const held = new Map<string, boolean>();
    /** Whether a folder made here that stopped is `id` or above it. */
    const behindStopped = (id: string | null): boolean => {
      const seen: string[] = [];
      let at = id;
      let found = false;
      while (at !== null && !held.has(at) && !seen.includes(at)) {
        seen.push(at);
        if (ours.get(at) === true) {
          found = true;
          break;
        }
        at = parents.get(at) ?? null;
      }
      if (!found && at !== null) found = held.get(at) ?? false;
      for (const each of seen) held.set(each, found);
      return found;
    };
    return sharePlaces(spaceId, {
      space: queued.space && { role: queued.space.role, name: openedName(queued.space.metadata) },
      shares: queued.shares,
      folders: queued.folders
        .filter((folder) => !behindStopped(folder.id))
        .map((folder) => ({
          id: folder.id as FolderId,
          parentId: folder.parentId as FolderId | null,
          name: openedName(folder.metadata),
        })),
    }).map((place) => ({
      ...place,
      made: place.folderId !== null && ours.get(place.folderId) === false,
    }));
  });
}
