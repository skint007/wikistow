import { SETTINGS_SECTIONS, type Setting, type SettingId, type SettingsSection } from './sections';
import type { SectionText, SettingText, SettingsText } from './text';

/**
 * A section of Settings with only the rows this device shows now, and the
 * text of each in the language shown, with the title of its group.
 */
export type ShownSection = Omit<SettingsSection, 'rows'> &
  SectionText & {
    groupTitle: string;
    rows: readonly (Setting & SettingText & { id: SettingId })[];
  };

/** Every section with its text, and only the rows `shows`. */
export const shownSections = (
  text: SettingsText,
  shows: (id: SettingId) => boolean,
): ShownSection[] =>
  SETTINGS_SECTIONS.map((section) => ({
    ...section,
    ...text.section(section.id),
    groupTitle: text.group(section.group),
    rows: section.rows
      .filter((row) => shows(row.id))
      .map((row) => ({ ...row, ...text.setting(row.id) })),
  }));
