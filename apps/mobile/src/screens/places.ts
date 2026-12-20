// Where a page or folder can be made: every place the person can make
// pages, from the server or as kept, for the share sheet and the New tab
// (#1240).
import type { queueOperations } from '@wikistow/client';
import type { FolderId, SpaceId } from '@wikistow/contracts';
import { noWord } from '../connection';
import { madeAbove, madeState } from '../made-places';
import { openedName, shown, type Tree } from '../pages';
import { sharePlaces, type SharePlace } from '../share';
import { signedOutError } from '../share-save';
import type { Words } from '../words';
import { live, type PagesTools } from './PagesTab';
import { homeSpace } from './WaitingChanges';

export const placeKey = (place: { spaceId: string; folderId: string | null }) =>
  `${place.spaceId}/${place.folderId ?? ''}`;

/** A place's names as one line, each shown safely (`shown`). */
export const pathText = (place: SharePlace, words: Words) =>
  place.path.length > 0 ? place.path.map(shown).join(' / ') : words.pages.space;

/** A place, with the folders made on this phone and not sent yet that it is in, nearest first. */
export type Place = SharePlace & { made: FolderId[] };

/**
 * Every place the person can make pages, as the web's clipper offers them
 * (`sharePlaces`), the home space's first, then the other spaces' in the
 * Pages tab's order, then those shared with them. Online and confirmed,
 * from the server; else, or where it doesn't answer, as kept. A space of
 * their own whose tree the phone doesn't keep offers its top, if they
 * write there, and the server checks it once sent, as the clipper does.
 */
export async function loadPlaces(
  tools: PagesTools,
  {
    queued,
  }: {
    /**
     * The queue as read for this load, for the New tab: folders made on this
     * phone and not sent yet are places too, as the web's tree offers them
     * (#1292), each with what it is in (`made`). Without it, as for the share
     * sheet, they aren't.
     */
    queued?: Promise<queueOperations.QueueEntry[]>;
  } = {},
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
  // them: renamed, moved, or gone with a folder deleted here (#1241). With
  // folders made here only where asked (`queued`); never pages made here,
  // which aren't places.
  const read = queued
    ? await queued.catch(() => [])
    : ((await ctx.keptContent?.queue.entries().catch(() => [])) ?? []);
  const changes = read.filter(
    (entry) => !((!queued && entry.kind === 'folder') || (entry.kind === 'page' && entry.newPage)),
  );
  const made = madeState(changes);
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
      if (!tree) {
        const own = spaces.find((each) => each.id === spaceId);
        const name = own ? openedName(own.metadata) : null;
        if (!own || name === null || (own.role !== 'editor' && own.role !== 'owner')) return [];
        // Never kept, with folders made in it here: a tree of the space
        // alone, which the queue puts them in, as the Pages tab's `bareTree`.
        const madeIn = changes.some(
          (entry) => entry.kind === 'folder' && entry.spaceId === spaceId,
        );
        if (!madeIn) return [{ spaceId, folderId: null, path: [name], made: [] }];
        const { id, role, canPublish, permissionVersion, metadata } = own;
        tree = {
          space: { id, role, canPublish, permissionVersion, metadata },
          shares: [],
          folders: [],
          pages: [],
        } as unknown as Awaited<ReturnType<typeof library.loadStructure>>;
      }
      // Its folders only: the pages don't decide where a share can go.
      const listed = library.withQueued(
        { ...tree, pages: [] } as unknown as Tree,
        spaceId,
        changes,
      );
      const folders = listed.folders.map((folder) => ({
        id: folder.id as FolderId,
        parentId: folder.parentId as FolderId | null,
        name: openedName(folder.metadata),
      }));
      const above = madeAbove(folders, made);
      return sharePlaces(spaceId, {
        space: listed.space && { role: listed.space.role, name: openedName(listed.space.metadata) },
        shares: listed.shares,
        folders,
      }).map((place) => ({
        ...place,
        made: place.folderId === null ? [] : (above.get(place.folderId as FolderId) ?? []),
      }));
    }),
  );
  return { places: lists.flat(), home };
}
