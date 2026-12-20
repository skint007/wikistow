// Where a page or folder can be made: every place the person can make
// pages, from the server or as kept, for the share sheet and the New tab
// (#1240).
import type { SpaceId } from '@wikistow/contracts';
import { noWord } from '../connection';
import { placesOf, type PlacesTree } from '../made-places';
import { shown } from '../pages';
import type { SharePlace } from '../share';
import { signedOutError } from '../share-save';
import type { Words } from '../words';
import { live, type PagesTools } from './PagesTab';
import { homeSpace } from './WaitingChanges';

export const placeKey = (place: { spaceId: string; folderId: string | null }) =>
  `${place.spaceId}/${place.folderId ?? ''}`;

/** A place's names as one line, each shown safely (`shown`). */
export const pathText = (place: SharePlace, words: Words) =>
  place.path.length > 0 ? place.path.map(shown).join(' / ') : words.pages.space;

/**
 * The spaces' trees every place the person can make pages is in, for
 * `placesOf`, without the queue: the home space's first, then the other
 * spaces' in the Pages tab's order, then those shared with them. Online
 * and confirmed, from the server; else, or where it doesn't answer, as
 * kept. A space of their own whose tree the phone doesn't keep is a tree of
 * the space alone, as the space list has it, as the Pages tab's `bareTree`:
 * its top, if they write there, which the server checks once sent, as the
 * clipper does, and what was made in it on this phone (#1292).
 */
export async function loadTrees(
  tools: PagesTools,
): Promise<{ trees: PlacesTree[]; home: SpaceId | null }> {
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
  const ids = [
    ...new Set<SpaceId>([
      ...(home ? [home] : []),
      ...spaces.map((each) => each.id),
      ...shared.map((item) => item.share.spaceId),
    ]),
  ];
  const trees = await Promise.all(
    ids.map(async (spaceId): Promise<PlacesTree | null> => {
      // What the server says of the space stands: only with no answer from
      // it is what's kept read, whose roles may be older.
      let tree: PlacesTree['tree'] | null = null;
      let served = false;
      if (online) {
        try {
          tree = await library.loadStructure(ctx, spaceId);
          served = true;
        } catch (error) {
          if (signedOutError(error)) throw error;
          if (!noWord(error)) return null;
        }
      }
      tree ??= await library.keptTree(ctx, spaceId).catch(() => null);
      if (tree === null) {
        const own = spaces.find((each) => each.id === spaceId);
        if (!own) return null;
        const { id, role, canPublish, permissionVersion, metadata } = own;
        tree = {
          space: { id, role, canPublish, permissionVersion, metadata },
          shares: [],
          folders: [],
          agentActivity: null,
        };
      }
      return { spaceId, tree, served };
    }),
  );
  return { trees: trees.filter((each) => each !== null), home };
}

/**
 * Every place the person can make pages, as the web's clipper offers them
 * (`sharePlaces`), in `loadTrees`' order, with the changes waiting on this
 * phone, as the Pages tab's tree shows them: renamed, moved, or gone with a
 * folder deleted here (#1241). Not folders made here, for the share sheet.
 */
export async function loadPlaces(
  tools: PagesTools,
): Promise<{ places: SharePlace[]; home: SpaceId | null }> {
  const { trees, home } = await loadTrees(tools);
  const entries = (await tools.ctx.keptContent?.queue.entries().catch(() => [])) ?? [];
  return { places: placesOf(tools.library.withQueued, trees, entries, { made: false }), home };
}
