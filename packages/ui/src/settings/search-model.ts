import type { SectionId, SettingId, SettingsSection } from './sections';
import type { ShownSection } from './shown-sections';

/** What a search of Settings found: one setting, or a whole section. */
export type SettingsResult = {
  /** The setting's ID or the section's. No two are the same. */
  key: string;
  name: string;
  /** Shown under the name: a setting's section, or the heading a section is listed under. */
  under: string;
  section: SectionId;
  to: SettingsSection['to'];
  /** The setting to show and mark in that section, or null for the section itself. */
  row: SettingId | null;
};

/**
 * The words of a text as search compares them: in lower case, without
 * apostrophes, split at whatever is neither a letter nor a digit. So "two
 * factor" finds Two-factor sign-in, and "wasnt" finds "wasn’t".
 */
const wordsOf = (text: string) =>
  text
    .toLowerCase()
    .replace(/['‘’]/g, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/**
 * Chinese and Japanese, written without spaces between words: what is
 * typed in them may start anywhere in a word as search splits it.
 */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

/** Whether `typed` finds `word`: starts it, or for text in an unspaced script, is in it. */
const finds = (word: string, typed: string) =>
  word.startsWith(typed) || (UNSPACED.test(typed) && word.includes(typed));

/**
 * The settings and sections of `sections` that `query` finds. Each word
 * typed must start a word of what it finds (in Chinese or Japanese, be in
 * one): "pass" finds Password and "passphrase", and "ai" finds AI provider
 * but not Email. Those with every
 * word typed in their name come first, then those with every word in their
 * name, explanation and other words together, each in Settings' own order.
 * A setting is found by its name, its explanation and its `words`; a
 * section by its title, its note and its `words`. Nothing for a query of
 * no words.
 *
 * Pass what `useShownSettings` returns, so a setting this device doesn't
 * show is never found.
 */
export function searchSettings(sections: readonly ShownSection[], query: string): SettingsResult[] {
  const typed = wordsOf(query);
  if (typed.length === 0) return [];
  const byName: SettingsResult[] = [];
  const byRest: SettingsResult[] = [];
  const consider = (result: SettingsResult, rest: string) => {
    const name = wordsOf(result.name);
    const starts = (words: readonly string[]) =>
      typed.every((word) => words.some((each) => finds(each, word)));
    if (starts(name)) byName.push(result);
    else if (starts([...name, ...wordsOf(rest)])) byRest.push(result);
  };
  for (const section of sections) {
    const at = { section: section.id, to: section.to };
    consider(
      { ...at, key: section.id, name: section.title, under: section.groupTitle, row: null },
      `${section.note} ${section.words}`,
    );
    for (const row of section.rows)
      consider(
        { ...at, key: row.id, name: row.name, under: section.title, row: row.id },
        `${row.explanation} ${row.words}`,
      );
  }
  return [...byName, ...byRest];
}
