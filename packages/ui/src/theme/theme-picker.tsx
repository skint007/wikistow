import { accountRoutes } from '@wikistow/contracts';
import { useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { runCommand } from '../commands/command';
import {
  requirementsHere,
  setPluginTheme,
  setTheme as setThemeCommand,
} from '../commands/ui-commands';
import { usePlugins, type PluginThemeOption } from '../plugins/runtime';
import { useT } from '../i18n';
import { SettingRow } from '../settings/rows';
import { pluginTheme, usePluginTheme } from './plugin-theme';
import { useTheme, type Theme } from './theme';

const env = { satisfies: requirementsHere() };

/** The themes enabled plugins add, which the Plugin themes row lists. None, and there is no row. */
export const usePluginThemes = () => usePlugins().themes;

/** The plugin theme in use here, of `themes`, or null: the palette shows. */
function useThemeInUse(themes: readonly PluginThemeOption[]) {
  const { chosen } = usePluginTheme();
  return (
    themes.find((option) => chosen?.pluginId === option.pluginId && chosen.themeId === option.id) ??
    null
  );
}

const choose = (option: PluginThemeOption | null) =>
  void runCommand(
    setPluginTheme,
    {
      theme: option && {
        pluginId: option.pluginId,
        themeId: option.id,
        base: option.base,
        href: option.href,
      },
    },
    env,
  );

/**
 * Leaving Settings ends a theme preview started in it, whichever section
 * is shown by then; the workshop's goes on. For Settings' own layout.
 */
export function useSettingsPreviewEnds() {
  useEffect(
    () => () => {
      if (pluginTheme.get().preview?.by === 'settings') pluginTheme.preview(null);
    },
    [],
  );
}

/**
 * Settings' Palette row: the built-in palettes, synced to the account. A
 * built-in choice, or "Use … here", leaves a plugin theme, and a preview
 * of one, started under Plugin themes, says so here.
 */
export function PaletteRow() {
  const { t } = useT('settings');
  const label = (each: Theme) => t(`appearance.themes.${each}`);
  const { theme, setTheme } = useTheme();
  const themes = usePluginThemes();
  const { preview } = usePluginTheme();
  // The plugin theme shown here when nothing is previewed; with its plugin off, the palette is.
  const using = useThemeInUse(themes);
  // Null for a theme no enabled plugin lists, such as one whose plugin was just turned off.
  const previewing = preview && (themes.find((option) => option.href === preview.href) ?? null);
  return (
    <SettingRow id="palette" state={t('appearance.palette.state')}>
      <div role="group" aria-label={t('appearance.palette.label')} className="flex flex-wrap gap-2">
        {accountRoutes.THEMES.map((choice) => {
          const on = !using && choice === theme;
          return (
            <Button
              key={choice}
              size="sm"
              variant={on ? 'default' : 'outline'}
              aria-pressed={on}
              onClick={() =>
                void runCommand(setThemeCommand, { theme: choice }, { ...env, setTheme })
              }
            >
              <Swatch theme={choice} />
              {label(choice)}
            </Button>
          );
        })}
      </div>
      {preview ? (
        <div
          role="status"
          className="flex flex-wrap items-center gap-2 rounded-control bg-muted p-3 text-sm"
        >
          <span className="flex-1">
            {previewing
              ? t('appearance.palette.previewing', { name: previewing.name })
              : t('appearance.palette.previewingUnknown')}
          </span>
          {previewing && (
            <Button size="sm" onClick={() => choose(previewing)}>
              {t('appearance.palette.use', { name: previewing.name })}
            </Button>
          )}
          <Button size="sm" variant="outline" onClick={() => pluginTheme.preview(null)}>
            {t('appearance.palette.stopPreview')}
          </Button>
        </div>
      ) : (
        using && (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="flex-1 text-muted-foreground">
              {t('appearance.palette.pluginOn', { name: using.name, theme: label(theme) })}
            </span>
            <Button size="sm" variant="outline" onClick={() => choose(null)}>
              {t('appearance.palette.useHere', { theme: label(theme) })}
            </Button>
          </div>
        )
      )}
    </SettingRow>
  );
}

/**
 * Settings' Plugin themes row: the themes enabled plugins add, kept on this
 * computer or in this browser. One can be previewed before it is used.
 */
export function PluginThemesRow() {
  const { t } = useT('settings');
  const themes = usePluginThemes();
  const using = useThemeInUse(themes);
  return (
    <SettingRow
      id="plugin-themes"
      state={
        using
          ? t('appearance.pluginThemes.inUse', { name: using.name })
          : t('appearance.pluginThemes.none')
      }
    >
      <ul aria-label={t('appearance.pluginThemes.label')} className="grid gap-2">
        {themes.map((option) => {
          const on = using === option;
          return (
            <li
              key={`${option.pluginId}:${option.id}`}
              className="flex flex-wrap items-center gap-2"
            >
              <Button
                size="sm"
                variant={on ? 'default' : 'outline'}
                aria-pressed={on}
                onClick={() => choose(option)}
              >
                {option.name}
              </Button>
              <span className="text-sm text-muted-foreground">
                {option.base === 'dark'
                  ? t('appearance.pluginThemes.dark', { plugin: option.pluginName })
                  : t('appearance.pluginThemes.light', { plugin: option.pluginName })}
              </span>
              {!on && (
                <Button
                  variant="outline"
                  size="sm"
                  aria-label={t('appearance.pluginThemes.previewName', { name: option.name })}
                  onClick={() => pluginTheme.preview({ base: option.base, href: option.href })}
                >
                  {t('appearance.pluginThemes.preview')}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </SettingRow>
  );
}

// Each palette's background, as styles/theme.css sets it: fixed here, so a
// plugin theme, which restyles every [data-theme], can't recolour the dots.
const DOTS = {
  light: 'bg-[#f4f1ec]',
  slate: 'bg-[#0a0f1c]',
  warm: 'bg-[#131110]',
  oled: 'bg-[#000000]',
} as const;

/** A dot of the palette's background; System is half Light, half Midnight slate. */
function Swatch({ theme }: { theme: Theme }) {
  return (
    <span className="flex size-3.5 overflow-hidden rounded-full border border-foreground/25">
      {(theme === 'system' ? (['light', 'slate'] as const) : [theme]).map((each) => (
        <span key={each} className={`flex-1 ${DOTS[each]}`} />
      ))}
    </span>
  );
}
