import type { TFunction } from 'i18next';

/** What a version changed while reading (`changeOf`). */
export type Change = { ticked: number; unticked: number; properties: readonly string[] };

/** At most this many properties are named in a change; the rest are counted. */
const NAMED = 3;

/**
 * A change as history says it: "Checked 3, unchecked 1, changed servings".
 * Each clause has its own words for coming first, so no language's
 * capitals are made in code, and property names stay as written.
 */
export function changeText(t: TFunction<'page'>, { ticked, unticked, properties }: Change): string {
  // Each clause as it reads first in the label, or after another.
  const parts: string[] = [];
  const at = () => (parts.length === 0 ? 'first.' : '');
  if (ticked > 0) parts.push(t(`history.change.${at()}ticked`, { count: ticked }));
  if (unticked > 0) parts.push(t(`history.change.${at()}unticked`, { count: unticked }));
  if (properties.length > 0) {
    // Property names are the page's own words.
    const more = properties.length > NAMED;
    const named = more ? properties.slice(0, NAMED) : properties.slice(0, -1);
    const last = more
      ? t('history.change.more', { count: properties.length - NAMED })
      : (properties.at(-1) ?? '');
    const names =
      named.length > 0
        ? t('history.change.list', { items: named.join(t('history.change.comma')), last })
        : last;
    parts.push(t(`history.change.${at()}changed`, { names }));
  }
  if (parts.length === 0) return t('history.change.whileReading');
  return parts.join(t('history.change.comma'));
}
