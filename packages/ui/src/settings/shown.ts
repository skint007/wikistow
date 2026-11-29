import { useMemo } from 'react';
import { desktop } from '../desktop';
import { useMeaningOffer } from '../meaning/setting';
import { useUncheckedFollows } from '../sharing/follow-notice';
import { usePluginThemes } from '../theme/theme-picker';
import { useReplaceKeysShown } from './replace-keys';
import { SETTINGS_SECTIONS, type Setting, type SettingId, type SettingsSection } from './sections';

/** A section of Settings with only the rows this device shows now. */
export type ShownSection = Omit<SettingsSection, 'rows'> & {
  rows: readonly (Setting & { id: SettingId })[];
};

/**
 * Every section of Settings, each with the rows this device shows now, in
 * order: `SETTINGS_SECTIONS` without what the device, the server or the
 * account leaves out. A section's page draws exactly these rows
 * (`SettingsSectionView`), so what is listed here is what is on the page:
 * `settingElement(row.id)` is the row's element once its section shows,
 * and `/settings/<section>#<row>` opens its form, if it has one.
 */
export function useShownSettings(): readonly ShownSection[] {
  const meaning = useMeaningOffer();
  const themes = usePluginThemes().length > 0;
  const replaceKeys = useReplaceKeysShown();
  const follows = useUncheckedFollows().length > 0;
  return useMemo(() => {
    /** The rows some devices, servers or accounts leave out. The rest always show. */
    const shown: Partial<Record<SettingId, boolean>> = {
      // A browser's own: the desktop app remembers the unlock from its unlock page.
      'remember-unlock': !desktop,
      'replace-keys': replaceKeys,
      'replaced-keys': follows,
      'plugin-themes': themes,
      'browser-clipping': desktop !== null,
      // Not on phones yet, and not before the device's store is known.
      'search-by-meaning': meaning !== null && meaning !== 'phone',
    };
    return SETTINGS_SECTIONS.map((section) => ({
      ...section,
      rows: section.rows.filter((row) => shown[row.id] ?? true),
    }));
  }, [meaning, themes, replaceKeys, follows]);
}
