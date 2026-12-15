// Where a page's copies in other spaces are, named as far as this person's
// app can read (protocol section 13): what the web's published-copies dialog
// and unpublish dialog list, and the phone's. Pure, with the app's words
// given, so each app says it in its own catalog. A side-effect-free subpath
// (`@wikistow/client/copy-places`), which the phone imports before libsodium
// is ready.
import type { SpaceId } from '@wikistow/contracts';

/** A copy as the page lists it (`publishedCopies`, without the pending ones). */
export type PlacedCopy = {
  spaceId: SpaceId;
  spaceName: string | null;
  copy: { state: 'live'; path: readonly (string | null)[] } | { state: 'blocked' };
};

/** What the person holds in the spaces copies are in, to name those whose names they can't read. */
export type Holdings = {
  /** Spaces they are in as a whole, as owner or member. */
  spaces: ReadonlySet<string>;
  /** For each space where only folders are shared with them, those folders' names (null where unreadable). */
  folders: ReadonlyMap<string, readonly (string | null)[]>;
};

/**
 * One step of a place: the app's own words, and names someone chose, kept
 * apart so each name can be shown isolated from the words around it.
 */
export type Step = (string | { name: string })[];

/**
 * A copy's place, as shown on its own (`steps`), and as it reads within a
 * sentence (`inSentence`), where the app's own words read as part of it, as
 * "an unreadable space".
 */
export type Located = { steps: Step[]; inSentence: string };

/** The app's own words of a place, each key as the web's `page` catalog's `places.<form>.<key>`. */
export type PlaceKey =
  | 'unreadableFolder'
  | 'unreadableSpace'
  | 'anotherSpace'
  | 'sharedFolder'
  | 'holdingOne'
  | 'holdingMany';

/** How a place's words are shown: on their own, or within a sentence. */
export type PlaceForm = 'alone' | 'inSentence';

/**
 * The app's words for places: `say` gives the words for `key` in `form`,
 * with each placeholder (`{{folder}}`, `{{folders}}`) filled from `values`;
 * `separator` goes between folder names; `plain` is a name as it reads on
 * screen, its controls shown, which is what tells places apart; `inSentence`
 * is a name as `Located.inSentence` writes it, `plain`'s by default (the
 * phone isolates it there). Places are told apart only by how they read, so
 * nothing `inSentence` adds, as isolates, makes two that read alike differ.
 */
export type PlaceWords = {
  say: (form: PlaceForm, key: PlaceKey, values?: Record<string, string>) => string;
  separator: string;
  plain: (name: string) => string;
  inSentence?: (name: string) => string;
};

/**
 * Where each copy is, by the names this app can read, outermost first: the
 * space, then for a copy the person can publish at, the folders down to it.
 * A space whose name they can't read is named by the folders shared with
 * them there: a copy there from that folder down, and one they can't
 * publish at as the space holding those folders, since it is somewhere
 * else in it. A space they are in but whose name doesn't open is
 * "Unreadable space", and one they have no part in "Another space". Places
 * that would read the same are numbered by their space, so each reads
 * differently.
 */
export function placesOf(
  copies: readonly PlacedCopy[],
  held: Holdings,
  given: PlaceWords,
): Map<SpaceId, Located> {
  const taken = new Set<string>();
  const reads = (place: Step[]) => readsAs(place, given.plain);
  const number = (place: Step[], n: number): Step[] => {
    const [space = [], ...rest] = place;
    return n < 2 ? place : [[...space, ` (${n})`], ...rest];
  };
  return new Map(
    copies.map((published) => {
      const own = words(given, 'alone');
      const alone = placeOf(published, held, own, own);
      let n = 1;
      while (taken.has(reads(number(alone, n)))) n = n < 2 ? 2 : n + 1;
      taken.add(reads(number(alone, n)));
      const inSentence = number(placeOf(published, held, words(given, 'inSentence'), own), n);
      return [
        published.spaceId,
        {
          steps: number(alone, n),
          inSentence: readsAs(inSentence, given.inSentence ?? given.plain),
        },
      ];
    }),
  );
}

/** What a place reads as on screen (`plain` for each name), and in labels. */
export const readsAs = (place: Step[], plain: (name: string) => string) =>
  place
    .map((step) =>
      step.map((part) => (typeof part === 'string' ? part : plain(part.name))).join(''),
    )
    .join(' › ');

type Words = {
  unreadableFolder: () => Step;
  unreadableSpace: () => Step;
  anotherSpace: () => Step;
  sharedFolder: (folder: Step) => Step;
  holding: (folders: Step[]) => Step;
};

// Where a step's placeholders go, so the names in them stay apart from the words.
const MARK = '\u0001';

/** `text`, with each `{{key}}` written as `MARK key MARK`, as a step with `steps` in their places. */
function fill(text: string, steps: Record<string, Step>): Step {
  return text
    .split(MARK)
    .flatMap((piece, i) => (i % 2 === 1 ? (steps[piece] ?? []) : piece === '' ? [] : [piece]));
}

const marks = <K extends string>(...keys: K[]) =>
  Object.fromEntries(keys.map((key) => [key, `${MARK}${key}${MARK}`])) as Record<K, string>;

// The app's own words of a place, as it is shown on its own or within a sentence.
function words({ say, separator }: PlaceWords, form: PlaceForm): Words {
  return {
    unreadableFolder: () => [say(form, 'unreadableFolder')],
    unreadableSpace: () => [say(form, 'unreadableSpace')],
    anotherSpace: () => [say(form, 'anotherSpace')],
    sharedFolder: (folder) => fill(say(form, 'sharedFolder', marks('folder')), { folder }),
    holding: (folders) => {
      // Names apart, each kept whole, as the language separates them.
      const joined = folders.flatMap((step, i) => (i > 0 ? [separator, ...step] : step));
      // By how many, not a plural form: Russian's "one" form also takes 21.
      const key = folders.length === 1 ? 'holdingOne' : 'holdingMany';
      return fill(say(form, key, marks('folders')), { folders: joined });
    },
  };
}

function placeOf(published: PlacedCopy, held: Holdings, say: Words, alone: Words): Step[] {
  // A folder's name. Only the first step's words read as part of a sentence.
  const named = (name: string | null, form = alone): Step =>
    name === null ? form.unreadableFolder() : [{ name }];
  const path = published.copy.state === 'live' ? published.copy.path : [];
  const folders = path.map((name) => named(name));
  if (published.spaceName !== null) return [[{ name: published.spaceName }], ...folders];
  const roots = held.folders.get(published.spaceId) ?? [];
  if (roots.length > 0 && !held.spaces.has(published.spaceId)) {
    const [first] = path;
    if (first !== undefined) return [say.sharedFolder(named(first, say)), ...folders.slice(1)];
    return [say.holding(roots.map((root) => named(root)))];
  }
  if (published.copy.state === 'live' || held.spaces.has(published.spaceId)) {
    return [say.unreadableSpace(), ...folders];
  }
  return [say.anotherSpace()];
}
