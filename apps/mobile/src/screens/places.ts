// Where a page or folder can be made: every place the person can make
// pages, from the server or as kept, for the share sheet and the New tab.
import type { FolderId, SpaceId } from '@wikistow/contracts';
import { noWord } from '../connection';
import { openedName, shown } from '../pages';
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
  /**
   * Folders made on this phone and not sent yet offered too, as the web's
   * tree shows them, for what the page writer makes, which goes after them.
   */
  { made = false }: { made?: boolean } = {},
): Promise<{ places: SharePlace[]; home: SpaceId | null }> {
  const { ctx, library } = tools;
  // Not one the server refused, which stopped, nor one made in it: what goes
  // there would wait behind it for good.
  const folders = made
    ? ((await ctx.keptContent?.queue.entries().catch(() => [])) ?? []).flatMap((entry) =>
        entry.kind === 'folder' ? [entry] : [],
      )
    : [];
  const stopped = new Set<string>(folders.flatMap((entry) => (entry.failure ? [entry.id] : [])));
  for (let grew = true; grew;) {
    grew = false;
    for (const entry of folders) {
      if (!stopped.has(entry.id) && entry.parentId !== null && stopped.has(entry.parentId)) {
        stopped.add(entry.id);
        grew = true;
      }
    }
  }
  const madeHere = folders.filter((entry) => !stopped.has(entry.id));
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
  const lists = await Promise.all(
    ids.map(async (spaceId): Promise<SharePlace[]> => {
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
      const madeIn = (listed: readonly { id: string }[]) =>
        madeHere
          .filter(
            (entry) => entry.spaceId === spaceId && !listed.some((each) => each.id === entry.id),
          )
          .map((entry) => ({ id: entry.id, parentId: entry.parentId, name: entry.metadata.name }));
      if (!tree) {
        // Its top, if they write there, and what was made in it on this phone.
        const own = spaces.find((each) => each.id === spaceId);
        return own
          ? sharePlaces(spaceId, {
              space: { role: own.role, name: openedName(own.metadata) },
              shares: [],
              folders: madeIn([]),
            })
          : [];
      }
      const listed = tree.folders.map((folder) => ({
        id: folder.id as FolderId,
        parentId: folder.parentId as FolderId | null,
        name: openedName(folder.metadata),
      }));
      return sharePlaces(spaceId, {
        space: tree.space && { role: tree.space.role, name: openedName(tree.space.metadata) },
        shares: tree.shares,
        folders: [...listed, ...madeIn(listed)],
      });
    }),
  );
  return { places: lists.flat(), home };
}
