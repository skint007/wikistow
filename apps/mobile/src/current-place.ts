// The places the Pages tab opens (#1501, #1630): a space's tree, or a folder
// shared with the person. The app opens in the place used last, kept on this
// phone by a tag of the person, with the list of spaces under it, or on that
// list where there is none. Kept apart from the screens, so it runs in
// Node's tests.
import type { FolderId, SpaceId } from '@wikistow/contracts';
import type { PlaceRow } from './pages';
import type { PlainNote } from './session';

/** A place the tab can show: a space's top, or a folder shared with the person. */
export type Place = { spaceId: SpaceId; folderId: FolderId | null };

/** The most people whose last place the phone keeps; the oldest go first. */
export const MOST_KEPT = 20;

const samePlace = (row: Place, place: Place) =>
  row.spaceId === place.spaceId && row.folderId === place.folderId;

/** One of the two lists a place is in, as its query stands. */
export type PlaceList = {
  /** What it shows, or undefined with nothing to show. */
  rows: readonly PlaceRow[] | undefined;
  /** It is being loaded, the first time or again. */
  loading: boolean;
  /** Its last load failed, whatever it still shows. */
  failed: boolean;
};

/**
 * The row of `place`, of the spaces then what is shared: a whole space
 * shared is in both. Not in either, it is `'missing'` once both lists have
 * loaded without it, which doesn't say it is gone: they may be what the
 * phone kept a while ago, or from before a space was made. `isListed` asks.
 * While one loads it is `'loading'`, and where one failed, `'failed'`.
 */
export function placeNow(
  place: Place,
  spaces: PlaceList,
  shared: PlaceList,
): PlaceRow | 'loading' | 'failed' | 'missing' {
  const row =
    spaces.rows?.find((each) => samePlace(each, place)) ??
    shared.rows?.find((each) => samePlace(each, place));
  if (row) return row;
  if (spaces.loading || shared.loading) return 'loading';
  if (spaces.failed || shared.failed) return 'failed';
  return spaces.rows && shared.rows ? 'missing' : 'loading';
}

/**
 * Whether the server lists `place` now, asked afresh: never answered by a
 * request already under way, nor from what the phone kept. False only for a
 * space deleted or a share ended; throws where the server can't say.
 */
export async function isListed<Ctx>(
  place: Place,
  ctx: Ctx,
  library: {
    loadSpaces(ctx: Ctx): Promise<readonly { id: SpaceId }[]>;
    sharedWithMe(
      ctx: Ctx,
    ): Promise<readonly { share: { spaceId: SpaceId }; folderId: FolderId | null }[]>;
  },
): Promise<boolean> {
  const [spaces, shared] = await Promise.all([library.loadSpaces(ctx), library.sharedWithMe(ctx)]);
  return (
    (place.folderId === null && spaces.some((space) => space.id === place.spaceId)) ||
    shared.some(({ share, folderId }) => samePlace({ spaceId: share.spaceId, folderId }, place))
  );
}

/** The Pages tab's first screens as the app opens: the spaces, and over them the place used last. */
export const firstRoutes = (last: Place | null) => [
  { name: 'Places' as const },
  ...(last
    ? [{ name: 'Space' as const, params: { spaceId: last.spaceId, folderId: last.folderId } }]
    : []),
];

/** A place as kept, read so that anything else in the file reads as none. */
function placeOf(raw: unknown): Place | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { spaceId, folderId } = raw as { spaceId?: unknown; folderId?: unknown };
  if (typeof spaceId !== 'string' || spaceId === '') return null;
  if (folderId !== null && typeof folderId !== 'string') return null;
  return { spaceId: spaceId as SpaceId, folderId: folderId as FolderId | null };
}

/**
 * Each person's last place, kept on this phone in one file (`note`), by a
 * tag of the person (`deviceTag`), as folder views are kept
 * (`FolderChoices`). Read once; a place that can't be written stays for
 * this session.
 */
export class LastPlaces {
  #kept: Map<string, Place> | null = null;
  readonly #note: PlainNote;

  constructor(note: PlainNote) {
    this.#note = note;
  }

  #all(): Map<string, Place> {
    if (this.#kept) return this.#kept;
    const kept = new Map<string, Place>();
    try {
      const raw: unknown = JSON.parse(this.#note.read() ?? '{}');
      if (typeof raw === 'object' && raw !== null) {
        for (const [key, value] of Object.entries(raw)) {
          const place = placeOf(value);
          if (place) kept.set(key, place);
        }
      }
    } catch {
      // Unreadable: none kept, as on a fresh phone.
    }
    this.#kept = kept;
    return kept;
  }

  /** The person's last place, or null. */
  get(person: string): Place | null {
    return this.#all().get(person) ?? null;
  }

  set(person: string, place: Place): void {
    const all = this.#all();
    const before = all.get(person);
    if (before && samePlace(before, place)) return;
    // Last set, last in line: the oldest go first past the most kept.
    all.delete(person);
    all.set(person, { spaceId: place.spaceId, folderId: place.folderId });
    for (const old of all.keys()) {
      if (all.size <= MOST_KEPT) break;
      all.delete(old);
    }
    this.#write(all);
  }

  /** No place for the person, if their last is still `gone`: a place, or anywhere in a space. */
  forget(person: string, gone: Place | Pick<Place, 'spaceId'>): void {
    const all = this.#all();
    const last = all.get(person);
    if (!last || !('folderId' in gone ? samePlace(last, gone) : last.spaceId === gone.spaceId))
      return;
    all.delete(person);
    this.#write(all);
  }

  #write(all: ReadonlyMap<string, Place>): void {
    try {
      this.#note.write(JSON.stringify(Object.fromEntries(all)));
    } catch {
      // Not kept: it holds for this session.
    }
  }
}
