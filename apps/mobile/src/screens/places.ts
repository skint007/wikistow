// Where a page or folder can be made: every place the person can make
// pages, from the server or as kept, for the share sheet and the New tab
// (#1240).
import type { FolderId, SpaceId } from '@wikistow/contracts';
import { noWord } from '../connection';
import { heldFolders, stoppedFolders } from '../manage';
import { openedName, shown, type Tree } from '../pages';
import { sharePlaces, type SharePlace } from '../share';
import { signedOutError } from '../share-save';
import type { Words } from '../words';
import { bareTree, live, type PagesTools } from './PagesTab';
import { homeSpace } from './WaitingChanges';

/**
 * A place, with the folders it is in (`above`: its own, then those above
 * it, by ID), so a form can leave out one under a folder that stops later
 * without loading the places again.
 */
export type Place = SharePlace & { above: string[] };

export const placeKey = (place: { spaceId: string; folderId: string | null }) =>
  `${place.spaceId}/${place.folderId ?? ''}`;

/** A place's names as one line, each shown safely (`shown`). */
export const pathText = (place: SharePlace, words: Words) =>
  place.path.length > 0 ? place.path.map(shown).join(' / ') : words.pages.space;

/**
 * Every place the person can make pages, as the web's clipper offers them
 * (`sharePlaces`), the home space's first, then the other spaces' in the
 * Pages tab's order, then those shared with them. Online and confirmed,
 * from the server; else, or where it doesn't answer, as kept. A space of
 * their own whose tree the phone doesn't keep offers its top, if they
 * write there, and the server checks it once sent, as the clipper does.
 *
 * With `madeHere`, as the New tab's page and folder ask (#1292), folders
 * made on this phone and not sent yet are places too, as the web's sidebar
 * offers them: what is made there waits behind them (the page writer).
 * Not one whose creation stopped, nor anything in one, which would wait
 * behind it until the person tries it again or drops it under You.
 */
export async function loadPlaces(
  tools: PagesTools,
  { madeHere = false }: { madeHere?: boolean } = {},
): Promise<{ places: Place[]; home: SpaceId | null }> {
  const { ctx, library } = tools;
  const online = live(tools);
  const fromServer = async <T>(read: () => Promise<T>): Promise<T | null> =>
    online
      ? read().catch((error: unknown) => {
          if (signedOutError(error)) throw error;
          return null;
        })
      : null;
  let kept: ReturnType<typeof library.keptSpaceList> | null;
  try {
    kept = library.keptSpaceList(ctx);
  } catch {
    kept = null;
  }
  const spaces = (await fromServer(() => library.loadSpaces(ctx))) ?? kept?.spaces ?? [];
  const shared = (await fromServer(() => library.sharedWithMe(ctx))) ?? kept?.shared ?? [];
  const home = (await homeSpace(tools)) as SpaceId | null;
  // The changes waiting on this phone, applied as the Pages tab's tree
  // applies them (`withQueued`), so places are named and placed as it shows
  // them: renamed, moved, or gone with a folder deleted here (#1241). Folders
  // made here only with `madeHere`.
  const entries = (await ctx.keptContent?.queue.entries().catch(() => [])) ?? [];
  const changes = madeHere
    ? entries
    : entries.filter(
        (entry) => !(entry.kind === 'folder' || (entry.kind === 'page' && entry.newPage)),
      );
  const stopped = stoppedFolders(changes);
  const ids = [
    ...new Set<SpaceId>([
      ...(home ? [home] : []),
      ...spaces.map((each) => each.id),
      ...shared.map((item) => item.share.spaceId),
    ]),
  ];
  const lists = await Promise.all(
    ids.map(async (spaceId): Promise<Place[]> => {
      // What the server says of the space stands: only with no answer from
      // it is what's kept read, whose roles may be older.
      let tree: Awaited<ReturnType<typeof library.loadStructure>> | null = null;
      if (online) {
        try {
          tree = await library.loadStructure(ctx, spaceId);
        } catch (error) {
          if (signedOutError(error)) throw error;
          if (!noWord(error)) return [];
        }
      }
      tree ??= await library.keptTree(ctx, spaceId).catch(() => null);
      // Never kept, as a space listed just before the phone went offline:
      // what was made in it here is still a place, as Pages shows it.
      if (!tree && madeHere) tree = bareTree(tools, spaceId, changes);
      if (!tree) {
        const own = spaces.find((each) => each.id === spaceId);
        const name = own ? openedName(own.metadata) : null;
        return own && name !== null && (own.role === 'editor' || own.role === 'owner')
          ? [{ spaceId, folderId: null, path: [name], above: [] }]
          : [];
      }
      // Its folders only: the pages don't decide where a share can go. Not
      // in a folder made here that stopped, wherever it was put since.
      const queued = library.withQueued(
        { ...tree, pages: [] } as unknown as Tree,
        spaceId,
        changes,
      );
      const held = heldFolders(queued.folders, stopped);
      const parents = new Map<string, string | null>(
        queued.folders.map((folder) => [folder.id, folder.parentId]),
      );
      const above = (folderId: string | null): string[] => {
        const ids: string[] = [];
        for (let at = folderId; at !== null && !ids.includes(at); at = parents.get(at) ?? null) {
          ids.push(at);
        }
        return ids;
      };
      return sharePlaces(spaceId, {
        space: queued.space && { role: queued.space.role, name: openedName(queued.space.metadata) },
        shares: queued.shares,
        folders: queued.folders.map((folder) => ({
          id: folder.id as FolderId,
          parentId: folder.parentId as FolderId | null,
          name: openedName(folder.metadata),
        })),
      })
        .filter((place) => place.folderId === null || !held.has(place.folderId))
        .map((place) => ({ ...place, above: above(place.folderId) }));
    }),
  );
  return { places: lists.flat(), home };
}
