import type { SpaceId } from '@wikistow/client';
import type { TFunction } from 'i18next';
import { plainText } from '../components/name';
import type { ListedCopy } from '../data/queries';
import { textLocale } from '../i18n';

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

/**
 * Where each copy is, by the names this app can read, outermost first: the
 * space, then for a copy the person can publish at, the folders down to it.
 * A space whose name they can't read is named by the folders shared with
 * them there: a copy there from that folder down, and one they can't
 * publish at as the space holding those folders, since it is somewhere
 * else in it. A space they are in but whose name doesn't open is
 * "Unreadable space", and one they have no part in "Another space". Places
 * that would read the same are numbered by their space, so each reads
 * differently. The words are `t`'s, the `page` catalog's `places.*`.
 */
export function placesOf(
  copies: readonly ListedCopy[],
  held: Holdings,
  t: TFunction<'page'>,
): Map<SpaceId, Located> {
  const taken = new Set<string>();
  const number = (place: Step[], n: number): Step[] => {
    const [space = [], ...rest] = place;
    return n < 2 ? place : [[...space, ` (${n})`], ...rest];
  };
  return new Map(
    copies.map((published) => {
      const own = words(t, 'alone');
      const alone = placeOf(published, held, own, own);
      let n = 1;
      while (taken.has(readsAs(number(alone, n)))) n = n < 2 ? 2 : n + 1;
      taken.add(readsAs(number(alone, n)));
      const inSentence = number(placeOf(published, held, words(t, 'inSentence'), own), n);
      return [published.spaceId, { steps: number(alone, n), inSentence: readsAs(inSentence) }];
    }),
  );
}

/** What a place reads as on screen (`plainText` for each name), and in labels. */
export const readsAs = (place: Step[]) =>
  place
    .map((step) =>
      step.map((part) => (typeof part === 'string' ? part : plainText(part.name))).join(''),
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
function words(t: TFunction<'page'>, form: 'alone' | 'inSentence'): Words {
  return {
    unreadableFolder: () => [t(`places.${form}.unreadableFolder`)],
    unreadableSpace: () => [t(`places.${form}.unreadableSpace`)],
    anotherSpace: () => [t(`places.${form}.anotherSpace`)],
    sharedFolder: (folder) => fill(t(`places.${form}.sharedFolder`, marks('folder')), { folder }),
    holding: (folders) => {
      // Joined as the language lists things, with each name kept apart.
      const list = new Intl.ListFormat(textLocale(), { type: 'unit', style: 'short' });
      let next = 0;
      const joined = list
        .formatToParts(folders.map((_, i) => String(i)))
        .flatMap((part) => (part.type === 'element' ? (folders[next++] ?? []) : [part.value]));
      return fill(t(`places.${form}.holding`, { ...marks('folders'), count: folders.length }), {
        folders: joined,
      });
    },
  };
}

function placeOf(published: ListedCopy, held: Holdings, say: Words, alone: Words): Step[] {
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
