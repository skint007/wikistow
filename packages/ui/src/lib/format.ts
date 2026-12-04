import { createElement, Fragment, type ReactNode } from 'react';

// How the app writes dates, sizes, counts and lists (#872): one style for
// each, so the same thing reads the same on every screen. Dates follow the
// browser's language, as the rest of a person's system does; numbers and
// words are the app's English.

/** A time: a `Date`, milliseconds, or an ISO string. */
export type When = Date | number | string;

const at = (when: When) => (when instanceof Date ? when : new Date(when));

/** A day, as "Dec 4, 2026" in American English. */
export const day = (when: When): string =>
  at(when).toLocaleDateString(undefined, { dateStyle: 'medium' });

/** A day and time, as "Dec 4, 2026, 2:05 PM". */
export const dayTime = (when: When): string =>
  at(when).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** A time of day, as "2:05 PM". */
export const time = (when: When): string =>
  at(when).toLocaleTimeString(undefined, { timeStyle: 'short' });

const KB = 1024;

/**
 * A size, as "12 KB", "1.5 MB", "24 MB" or "1.2 GB": kilobytes rounded up,
 * so only an empty file is "0 KB", then megabytes and gigabytes to one
 * decimal place below 10 and whole from there.
 */
export function bytes(size: number): string {
  const kilobytes = Math.ceil(size / KB);
  if (kilobytes < KB) return `${kilobytes.toLocaleString('en')} KB`;
  let value = size / KB / KB;
  let unit = 'MB';
  if (Math.round(value) >= KB) {
    value /= KB;
    unit = 'GB';
  }
  const shown = value < 10 ? Math.round(value * 10) / 10 : Math.round(value);
  return `${shown.toLocaleString('en')} ${unit}`;
}

/** A count of something, as "1 plugin" or "1,204 pages": `many` is `one` with an s unless given. */
export const count = (n: number, one: string, many = `${one}s`): string =>
  `${n.toLocaleString('en')} ${n === 1 ? one : many}`;

const conjunction = new Intl.ListFormat('en', { type: 'conjunction' });

/** A list, as "a, b, and c". */
export const listed = (items: Iterable<string>): string => conjunction.format(items);

/** A list of things drawn, such as names in their own style, joined as `listed` joins words. */
export function listedNodes(items: readonly ReactNode[]): ReactNode[] {
  let next = 0;
  return conjunction
    .formatToParts(items.map((_, i) => String(i)))
    .map((part, i) =>
      createElement(Fragment, { key: i }, part.type === 'element' ? items[next++] : part.value),
    );
}
