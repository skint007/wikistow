// What's new on the phone (#1275), as the web's page shows it
// (`packages/ui/src/routes/_app/whats-new.tsx`): every release's highlights,
// newest first, found by a version, a date or words in them. Kept apart
// from the screen, so it runs in Node's tests.
import {
  matchingHighlights,
  searchWords,
  type Category,
  type Release,
} from '@wikistow/client/whats-new';
import type { Words } from './words';

/** Each kind of highlight's heading, in the app's words; the highlights are the changelog's own English. */
export const categoryText = (words: Words, category: Category): string => {
  switch (category) {
    case 'Upgrade notes':
      return words.whatsNew.upgrade;
    case 'Features':
      return words.whatsNew.features;
    case 'Fixes':
      return words.whatsNew.fixes;
    case 'Optimizations':
      return words.whatsNew.optimizations;
    case 'UI polish':
      return words.whatsNew.polish;
    case 'Maintenance':
      return words.whatsNew.maintenance;
  }
};

/** The day a release was tagged, `YYYY-MM-DD` in UTC, as the phone writes dates. */
export function releaseDay(date: string, locale?: string): string {
  const at = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(at.getTime())) return date;
  try {
    return new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }).format(at);
  } catch {
    return date;
  }
}

/** A release as the list shows it for what was typed: open or not, and the words to mark. */
export type Listed = { release: Release; words: readonly string[] };

/**
 * The releases listed for `query`, as the web's finder narrows its list:
 * every one for none; else those whose version or date holds what was
 * typed, or with a highlight holding every word typed, whose words are
 * then marked. `day` writes a release's date as the screen shows it.
 */
export function listedFor(
  releases: readonly Release[],
  query: string,
  day: (date: string) => string,
): Listed[] {
  const typed = query.trim().toLowerCase();
  if (typed === '') return releases.map((release) => ({ release, words: [] }));
  const words = searchWords(typed);
  return releases.flatMap((release) => {
    const byText =
      release.version.toLowerCase().includes(typed) ||
      day(release.date).toLowerCase().includes(typed);
    if (byText) return [{ release, words: [] }];
    return matchingHighlights(release, words).length > 0 ? [{ release, words }] : [];
  });
}
