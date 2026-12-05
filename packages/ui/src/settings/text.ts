import type { ParseKeys } from 'i18next';
import { useMemo } from 'react';
import { i18n as appI18n, useT } from '../i18n';
import type { SectionGroup, SectionId, SettingId } from './sections';

/** A key of the `settings` catalog, for a message kept as its key until shown. */
export type SettingsKey = ParseKeys<'settings'>;

/** A section's text, from the `settings` catalog's `sections.<id>`. */
export type SectionText = { title: string; note: string; words: string };
/** A setting's text, from the `settings` catalog's `rows.<id>`. */
export type SettingText = { name: string; explanation: string; words: string };

export type SettingsText = {
  /** The heading the sidebar lists a group's sections under. */
  group: (id: SectionGroup) => string;
  section: (id: SectionId) => SectionText;
  setting: (id: SettingId) => SettingText;
};

/**
 * The text of Settings' sections and rows in `i18n`'s language. A
 * section's or row's `words` also hold the English ones in another
 * language, so a search for "2fa" or "theme" finds the same rows there.
 */
export function settingsTextIn(i18n: typeof appI18n): SettingsText {
  const language = i18n.language;
  // The keys are made from IDs, which the catalog's types can't follow.
  const read = (key: string, lng?: string) =>
    i18n.t(key as 'groups.you', { ns: 'settings', lng, defaultValue: '' }) as string;
  const words = (key: string) => {
    const here = read(key);
    const english = language === 'en' ? '' : read(key, 'en');
    return english && english !== here ? `${here} ${english}` : here;
  };
  return {
    group: (id) => read(`groups.${id}`),
    section: (id) => ({
      title: read(`sections.${id}.title`),
      note: read(`sections.${id}.note`),
      words: words(`sections.${id}.words`),
    }),
    setting: (id) => ({
      name: read(`rows.${id}.name`),
      explanation: read(`rows.${id}.explanation`),
      words: words(`rows.${id}.words`),
    }),
  };
}

/** `settingsTextIn` the language shown, redrawing as it changes. */
export function useSettingsText(): SettingsText {
  const { i18n } = useT('settings');
  const language = i18n.language;
  return useMemo(() => settingsTextIn(i18n), [i18n, language]);
}
