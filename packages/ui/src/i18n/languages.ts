import type { accountRoutes } from '@wikistow/contracts';
import languages from '../locales/languages.json';

/** What the account keeps: a language, or `system` to follow the device's. */
export type LanguageChoice = (typeof accountRoutes.LANGUAGES)[number];
/** A language the app has text in. */
export type LanguageCode = Exclude<LanguageChoice, 'system'>;

/**
 * The pseudo-language for finding text left out of the catalogs: English
 * with every letter accented and every string longer and bracketed, so
 * untranslated text and text that gets cut off stand out. Only in
 * development builds, and kept on this device, never with the account.
 */
export const PSEUDO = 'en-XA';
/** A language the app can be shown in. */
export type ShownLanguage = LanguageCode | typeof PSEUDO;

export type LanguageInfo = {
  code: LanguageCode;
  /** Its name in itself, as the picker lists it. */
  name: string;
  /** Its name in English, for the docs and the check script. */
  english: string;
  /**
   * Translated by machine, not yet checked by a fluent speaker. The picker
   * says so, and links to the guide for improving it.
   */
  machine: boolean;
  /**
   * Listed in the picker. A language whose translation isn't finished
   * stays hidden, unless `languagesPreviewed` (and never `System` picks it).
   */
  shipped: boolean;
};

/**
 * Every language the app has text in, English first. Kept in
 * `locales/languages.json`, which `scripts/locales.ts` reads too: a
 * language's `shipped` there decides whether it may miss keys.
 */
export const LANGUAGE_INFO = languages as readonly LanguageInfo[];

export const languageInfo = (code: LanguageCode): LanguageInfo =>
  LANGUAGE_INFO.find((each) => each.code === code) ?? LANGUAGE_INFO[0]!;

const PREVIEW_KEY = 'wikistow.languagePreview';

/**
 * Whether the picker lists languages not shipped yet, and the
 * pseudo-language: in a development build, or with `wikistow.languagePreview`
 * set in this browser's storage, for trying a translation before it ships.
 */
export function languagesPreviewed(): boolean {
  if (import.meta.env.DEV) return true;
  try {
    return window.localStorage.getItem(PREVIEW_KEY) !== null;
  } catch {
    return false;
  }
}

/**
 * Other tags a device may give for a language the app has: Norwegian
 * (`no`) and Nynorsk (`nn`) readers read Bokmål, any Portuguese reads
 * Brazil's better than English, and Chinese of mainland China and
 * Singapore is written in simplified characters. Traditional Chinese
 * (`zh-TW`, `zh-HK`, `zh-Hant`) isn't simplified, so it isn't listed.
 */
const ALIASES: ReadonlyMap<string, LanguageCode> = new Map([
  ['no', 'nb'],
  ['nn', 'nb'],
  ['pt', 'pt-BR'],
  ['zh', 'zh-Hans'],
  ['zh-cn', 'zh-Hans'],
  ['zh-sg', 'zh-Hans'],
  ['zh-hans', 'zh-Hans'],
]);

/** The subtags that mark Chinese written in traditional characters, unless it says `Hans`. */
const TRADITIONAL: ReadonlySet<string> = new Set(['hant', 'tw', 'hk', 'mo']);

/**
 * The first of the device's preferred languages (`tags`, as
 * `navigator.languages`) that the app has among `offered`, else English.
 * A tag matches exactly, then by an alias, then by its language alone
 * (`de-AT` is `de`); a script subtag matches before the region (`zh-Hans-HK`
 * is `zh-Hans`).
 */
export function matchLanguage(
  tags: readonly string[],
  offered: readonly LanguageCode[],
): LanguageCode {
  const exact = new Map(offered.map((code) => [code.toLowerCase(), code]));
  for (const tag of tags) {
    const lower = tag.toLowerCase();
    const parts = lower.split('-');
    if (parts[0] === 'zh' && !parts.includes('hans') && parts.some((part) => TRADITIONAL.has(part)))
      continue;
    const tries = [lower, parts.slice(0, 2).join('-'), parts[0] ?? ''];
    for (const each of tries) {
      const found = exact.get(each) ?? ALIASES.get(each);
      if (found && offered.includes(found)) return found;
    }
  }
  return 'en';
}
