import { SECTION_GROUPS, type SectionId, type SettingId, type SettingsSection } from './sections';
import type { ShownSection } from './shown';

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
 * Text as search compares it: in lower case, with a curly apostrophe as a
 * straight one and a hyphen as a space, so "two factor" finds Two-factor
 * sign-in.
 */
const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[-‐‑–]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * The settings and sections of `sections` that `query` finds: those with
 * every word of it somewhere in their name first, then those with every
 * word in their name, explanation and other words together, each in
 * Settings' own order. A setting is found by its name, its explanation and
 * its `words`; a section by its title, its note and its `words`. Nothing
 * for a query of no words.
 *
 * Pass what `useShownSettings` returns, so a setting this device doesn't
 * show is never found.
 */
export function searchSettings(sections: readonly ShownSection[], query: string): SettingsResult[] {
  const words = plain(query).split(' ').filter(Boolean);
  if (words.length === 0) return [];
  const byName: SettingsResult[] = [];
  const byRest: SettingsResult[] = [];
  const consider = (result: SettingsResult, rest: string) => {
    const name = plain(result.name);
    if (words.every((word) => name.includes(word))) byName.push(result);
    else {
      const all = `${name} ${plain(rest)}`;
      if (words.every((word) => all.includes(word))) byRest.push(result);
    }
  };
  for (const section of sections) {
    const at = { section: section.id, to: section.to };
    const group = SECTION_GROUPS.find((each) => each.id === section.group);
    consider(
      { ...at, key: section.id, name: section.title, under: group?.title ?? '', row: null },
      `${section.note} ${section.words}`,
    );
    for (const row of section.rows)
      consider(
        { ...at, key: row.id, name: row.name, under: section.title, row: row.id },
        `${row.explanation} ${row.words ?? ''}`,
      );
  }
  return [...byName, ...byRest];
}
