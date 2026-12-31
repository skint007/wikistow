// You → Appearance (#1263): the language the app shows and its palette,
// both the account's, as the web's Settings → Appearance
// (`packages/ui/src/i18n/language-row.tsx`, `theme/theme-picker.tsx`).
// And the plugins' themes, chosen on this phone only (#1270), as the web's
// Plugin themes row.
import { accountRoutes } from '@wikistow/contracts';
import { useSyncExternalStore } from 'react';
import { View } from 'react-native';
import languages from '../../../../packages/ui/src/locales/languages.json';
import type { LanguageChoice, Look } from '../look';
import { PALETTES, paletteFor, themed, type ThemeChoice } from '../theme';
import { catalogFor, filled, type Words } from '../words';
import { Button } from './parts';
import { Choices, Hint, SettingRow, SettingsSection, useLeaveEmpty } from './settings-parts';
import { useAccountStores } from './account-stores';
import { usePluginThemes } from './plugin-themes';

/** Where someone who reads a language well learns to improve its translation. */
const TRANSLATING_GUIDE = 'https://github.com/skint007/wikistow/blob/main/docs/translating.md';

/** The languages the app ships, by their own names, as the web's picker lists them. */
const SHIPPED = languages.filter((each) => each.shipped);

/** A language by its own name. */
const nameOf = (code: string) => languages.find((each) => each.code === code)?.name ?? code;

export function AppearanceSettings({
  words,
  look,
  phoneLanguage,
  openInBrowser,
}: {
  words: Words;
  look: Look;
  /** The phone's own language, which System shows. */
  phoneLanguage: string;
  openInBrowser: (url: string) => Promise<void>;
}) {
  const w = words.look;
  const shown = useSyncExternalStore(look.subscribe, look.get);
  const pluginThemes = usePluginThemes();
  const { pluginTheme } = useAccountStores();
  const using = pluginThemes?.using ?? null;
  const t = words.pluginThemes;
  useLeaveEmpty('row-plugin-themes', pluginThemes?.themes.length === 0);
  const shownLanguage = catalogFor(shown.language === 'system' ? phoneLanguage : shown.language);
  const machine = languages.find((each) => each.code === shownLanguage)?.machine ?? false;
  const languageState =
    shown.unsaved !== null
      ? w.languageUnsaved
      : shown.language === 'system'
        ? filled(w.languageSystemState, { language: nameOf(shownLanguage) })
        : nameOf(shown.language);
  const options: { value: LanguageChoice; label: string }[] = [
    { value: 'system', label: w.languageSystem },
    ...SHIPPED.filter((each) => accountRoutes.LANGUAGES.some((code) => code === each.code)).map(
      (each) => ({ value: each.code as LanguageChoice, label: each.name }),
    ),
  ];
  return (
    <SettingsSection testID="appearance-settings">
      <SettingRow
        name={w.language}
        state={languageState}
        problem={shown.unsaved !== null ? w.languageUnsaved : null}
        testID="row-language"
      >
        <Hint>{w.languageExplanation}</Hint>
        <Choices
          label={w.language}
          options={options}
          value={shown.language}
          choose={(choice) => look.chooseLanguage(choice)}
          testID="language"
        />
        {shown.unsaved !== null && (
          <Button
            testID="language-retry"
            quiet
            label={w.languageRetry}
            onPress={() => shown.unsaved !== null && look.chooseLanguage(shown.unsaved)}
          />
        )}
        {machine && (
          <>
            <Hint>{`${w.machine} ${w.machineNote}`}</Hint>
            <Button
              testID="language-improve"
              quiet
              label={w.improve}
              onPress={() => void openInBrowser(TRANSLATING_GUIDE).catch(() => {})}
            />
          </>
        )}
      </SettingRow>
      <SettingRow name={w.palette} state={using ? using.name : w[shown.theme]} testID="row-palette">
        <Hint>{w.paletteExplanation}</Hint>
        {using && (
          <>
            <Hint>{filled(t.pluginOn, { name: using.name, theme: w[shown.theme] })}</Hint>
            <Button
              testID="palette-use-here"
              quiet
              label={filled(t.useHere, { theme: w[shown.theme] })}
              onPress={() => pluginThemes?.choose(null)}
            />
          </>
        )}
        <Choices
          label={w.palette}
          options={accountRoutes.THEMES.map((choice) => ({
            value: choice,
            label: w[choice],
            before: <Swatch choice={choice} />,
          }))}
          value={shown.theme}
          choose={(choice) => {
            // Choosing a palette leaves a plugin theme, as on the web, even
            // before what was kept is read: a choice made now outlasts it.
            void pluginTheme.choose(null);
            look.chooseTheme(choice);
          }}
          // As the web's buttons: the one chosen saves it again, as after a save that failed.
          again
          testID="palette"
        />
      </SettingRow>
      {pluginThemes && pluginThemes.themes.length > 0 && (
        <SettingRow
          name={t.label}
          state={using ? filled(t.inUse, { name: using.name }) : t.state}
          testID="row-plugin-themes"
        >
          <Choices
            label={t.label}
            options={pluginThemes.themes.map((theme) => ({
              value: `${theme.pluginId}/${theme.id}`,
              label: theme.name,
              detail: filled(theme.base === 'dark' ? t.dark : t.light, {
                plugin: theme.pluginName,
              }),
            }))}
            value={using ? `${using.pluginId}/${using.id}` : ''}
            choose={(value) => {
              const theme = pluginThemes.themes.find(
                (each) => `${each.pluginId}/${each.id}` === value,
              );
              if (theme) pluginThemes.choose({ pluginId: theme.pluginId, themeId: theme.id });
            }}
            testID="plugin-theme"
          />
        </SettingRow>
      )}
    </SettingsSection>
  );
}

/** A palette's background with its accent, as the web's swatch; System's is Light and Midnight slate. */
function Swatch({ choice }: { choice: ThemeChoice }) {
  const styles = useStyles();
  const halves =
    choice === 'system'
      ? [PALETTES[paletteFor('system', 'light')], PALETTES[paletteFor('system', 'dark')]]
      : [PALETTES[choice]];
  return (
    <View style={styles.swatch}>
      {halves.map((each) => (
        <View key={each.palette} style={[styles.half, { backgroundColor: each.background }]}>
          <View style={[styles.dot, { backgroundColor: each.primary }]} />
        </View>
      ))}
    </View>
  );
}

const useStyles = themed((colors) => ({
  swatch: {
    flexDirection: 'row',
    width: 32,
    height: 22,
    borderRadius: 6,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.border,
  },
  half: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  dot: { width: 8, height: 8, borderRadius: 4 },
}));
