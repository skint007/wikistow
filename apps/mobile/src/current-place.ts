// The place the Pages tab shows (#1501): one space's tree, or the folder
// shared with the person, as the space switcher picks it. The app opens on
// the place used last, kept on this phone by a tag of the person, or else
// the first space, or else the first thing shared with them. Kept apart
// from the screens, so it runs in Node's tests.
import type { FolderId, SpaceId } from '@wikistow/contracts';
import type { PlaceRow } from './pages';
import type { PlainNote } from './session';

/** A place the tab can show: a space's top, or a folder shared with the person. */
export type Place = { spaceId: SpaceId; folderId: FolderId | null };

/** The most people whose last place the phone keeps; the oldest go first. */
export const MOST_KEPT = 20;

const samePlace = (row: Place, place: Place) =>
  row.spaceId === place.spaceId && row.folderId === place.folderId;

/**
 * The row the tab shows, of the spaces then what is shared, as the switcher
 * lists them: `remembered` where either list has it; else, once both lists
 * are known (`settled`, loaded or failed), the first space, or the first
 * thing shared. Undefined while it can't be told yet, so the tab never
 * shows one place and then jumps to the one used last; null for none.
 */
export function shownPlace(
  spaces: readonly PlaceRow[] | undefined,
  shared: readonly PlaceRow[] | undefined,
  remembered: Place | null,
  settled: boolean,
): PlaceRow | null | undefined {
  if (remembered) {
    const found =
      spaces?.find((row) => samePlace(row, remembered)) ??
      shared?.find((row) => samePlace(row, remembered));
    if (found) return found;
  }
  if (!settled) return undefined;
  return spaces?.[0] ?? shared?.[0] ?? null;
}

/** The place shown, and the place used last as it was when that was chosen. */
export type Shown = { remembered: Place | null; shown: Place };

/**
 * As `shownPlace`, but the place already shown (`before`) stays while the
 * lists still have it and the place used last is as it was then: a list
 * loading late, as after a failure, never takes the person from what they
 * are doing to the place used last. Only choosing another (a new
 * `remembered`, or `before` dropped) shows another.
 */
export function keptPlace(
  spaces: readonly PlaceRow[] | undefined,
  shared: readonly PlaceRow[] | undefined,
  remembered: Place | null,
  settled: boolean,
  before: Shown | null,
): PlaceRow | null | undefined {
  const same =
    before !== null &&
    (before.remembered === null
      ? remembered === null
      : remembered !== null && samePlace(before.remembered, remembered));
  if (before && same) {
    const kept =
      spaces?.find((row) => samePlace(row, before.shown)) ??
      shared?.find((row) => samePlace(row, before.shown));
    if (kept) return kept;
  }
  return shownPlace(spaces, shared, remembered, settled);
}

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
  readonly #listeners = new Set<() => void>();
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

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** The person's last place, or null. Stable while it stays. */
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
    try {
      this.#note.write(JSON.stringify(Object.fromEntries(all)));
    } catch {
      // Not kept: it holds for this session.
    }
    for (const listener of this.#listeners) listener();
  }
}
