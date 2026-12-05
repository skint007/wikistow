// The extension's text, in the browser's language (#926): the browser's
// own extension i18n, which reads `_locales/<language>/messages.json` and
// falls back to English (`default_locale`). The extension has no language
// setting of its own. docs/translating.md says how to translate it.
import { api } from './api.ts';

type English = typeof import('./_locales/en/messages.json');
type Plural<K> = K extends `${infer Base}_other` ? Base : never;
/** A message's name. Those with plural forms are named by their base, with `counted`. */
export type Word = Exclude<keyof English, `${string}_${'one' | 'other'}`>;
export type CountedWord = Plural<keyof English>;

/**
 * The message `key` in the browser's language, with `values` in its
 * placeholders, in order (`$1`, `$2`…).
 */
export const words = (key: Word, ...values: string[]): string => api.i18n.getMessage(key, values);

/** The language the text is in: the catalog's own, which may not be the browser's. */
export const language = (): string => words('language') || 'en';

/**
 * The message `key` for `count` of something, in the plural form its
 * language takes for that count (`key_one`, `key_few`…, else `key_other`),
 * with the count first among its placeholders, written as English always
 * wrote it, without grouping (1000, not 1,000).
 */
export function counted(key: CountedWord, count: number, ...values: string[]): string {
  const form = new Intl.PluralRules(language()).select(count);
  const shown = String(count);
  return (
    api.i18n.getMessage(`${key}_${form}`, [shown, ...values]) ||
    api.i18n.getMessage(`${key}_other`, [shown, ...values])
  );
}

/**
 * Fill in the page's own text: an element's `data-i18n` names the message
 * for its text, `data-i18n-placeholder` and `data-i18n-label` for its
 * `placeholder` and `aria-label`. The page's English stays where a message
 * is missing.
 */
export function translatePage(root: ParentNode = document) {
  const fill = (attribute: string, apply: (element: HTMLElement, text: string) => void) => {
    for (const element of root.querySelectorAll<HTMLElement>(`[${attribute}]`)) {
      const text = words(element.getAttribute(attribute) as Word);
      if (text) apply(element, text);
    }
  };
  fill('data-i18n', (element, text) => (element.textContent = text));
  fill('data-i18n-placeholder', (element, text) => element.setAttribute('placeholder', text));
  fill('data-i18n-label', (element, text) => element.setAttribute('aria-label', text));
}
