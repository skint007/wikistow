import type { ResourceKey } from 'i18next';

const PLAIN = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
// One UTF-16 unit each, as PLAIN's letters are.
const ACCENTED = 'áƀçðéƒĝĥíĵķĺṁñóþǫŕšţúṽŵẋýžÁƁÇÐÉƑĜĤÍĴĶĹṀÑÓÞǪŔŠŢÚṼŴẊÝŽ';

/** What a translation must keep as it is: `{{placeholders}}`, `$t(nesting)` and `<tags>`. */
const KEPT = /(\{\{[^}]*\}\}|\$t\([^)]*\)|<[^>]*>)/;

/**
 * One English string as the pseudo-language shows it: its letters
 * accented, about a third longer, and bracketed, with its placeholders and
 * tags kept. German and Russian text often runs that much longer.
 */
export function pseudoText(text: string): string {
  const accented = text
    .split(KEPT)
    .map((part, index) =>
      index % 2 === 1
        ? part
        : part.replace(/[A-Za-z]/g, (letter) => ACCENTED[PLAIN.indexOf(letter)] ?? letter),
    )
    .join('');
  const letters = text.replace(new RegExp(KEPT, 'g'), '').length;
  return `⟦${accented}${'·'.repeat(Math.ceil(letters / 3))}⟧`;
}

/** A whole catalog in the pseudo-language. */
export function pseudo(catalog: ResourceKey): ResourceKey {
  if (typeof catalog === 'string') return pseudoText(catalog);
  if (typeof catalog !== 'object' || catalog === null) return catalog;
  return Object.fromEntries(
    Object.entries(catalog).map(([key, value]) => [key, pseudo(value as ResourceKey)]),
  );
}
