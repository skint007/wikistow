// Plugin themes on the phone (#1270), as the web's `ThemeProvider` and
// theme picker draw and offer them (packages/ui/src/theme): the themes the
// running plugins offer, the one chosen on this phone (`plugin-theme.ts`),
// and the colours it draws in, over the palette it names as its base. They
// show once the vault is open and the plugins are listed, as a browser's
// do: until then, and on the screens before, the account's palette shows.
import { chosenTheme, type ThemeChoice } from '@wikistow/client/plugin-themes';
import { createContext, use, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { pluginThemeChoice } from '../device';
import { PluginThemeChoice, type PhoneTheme } from '../plugin-theme';
import type { PhonePlugins } from '../plugins';
import { themedColors, type Colors } from '../theme';

/** What Appearance offers of them: the themes offered now, the one chosen here, and how to choose. */
export type PluginThemesHere = {
  themes: readonly PhoneTheme[];
  /** The theme in use: chosen here, and offered now. */
  using: PhoneTheme | null;
  /** Show `theme` on this phone from now on, or with null, the account's palette. */
  choose: (theme: ThemeChoice | null) => void;
};

/** The session's plugin themes, for Appearance; null outside a session, where none show. */
export const PluginThemesContext = createContext<PluginThemesHere | null>(null);

export const usePluginThemes = () => use(PluginThemesContext);

/** The theme chosen on this phone, read once a run. */
let choice: PluginThemeChoice | null = null;
const chosenHere = () => (choice ??= new PluginThemeChoice(pluginThemeChoice));

/** Each theme's colours, made once for its stylesheet, so a `themed` sheet made for them is kept. */
const made = new Map<string, Colors>();
function colorsFor(theme: PhoneTheme): Colors {
  const key = JSON.stringify([theme.pluginId, theme.id, theme.base, theme.css]);
  let colors = made.get(key);
  if (!colors) {
    colors = themedColors(theme);
    made.set(key, colors);
  }
  return colors;
}

/**
 * The colours the session's screens draw in: `palette`'s, or the plugin
 * theme chosen here while a running plugin offers it; and what Appearance
 * offers. The themes come with the plugins' own listing (`themesNow`), so
 * they follow what runs: one turned off goes at once, here or on another
 * device, and the rest are read again as the plugins are listed again,
 * which the listing does by itself when the first was cut short (#1448). A
 * listing that fails keeps the last, as the plugins keep what runs while
 * the server is away.
 */
export function usePluginThemeColors(
  plugins: PhonePlugins,
  palette: Colors,
): { colors: Colors; here: PluginThemesHere } {
  const themes = useSyncExternalStore(plugins.subscribeThemes, () => plugins.themesNow());
  // Draws again once a listing asked here ends, so the themes are read from it.
  const [, setRead] = useState(0);
  useEffect(() => {
    let gone = false;
    // Listed now, and again as the plugins change: the listing asked tells
    // nobody as it ends, so its themes are read once it has.
    const list = () =>
      void plugins.set().then(
        () => {
          if (!gone) setRead((was) => was + 1);
        },
        () => {},
      );
    list();
    const stop = plugins.subscribe(list);
    return () => {
      gone = true;
      stop();
    };
  }, [plugins]);
  const store = chosenHere();
  const chosen = useSyncExternalStore(store.subscribe, store.get);
  const using = chosenTheme(themes, chosen);
  const here = useMemo<PluginThemesHere>(
    () => ({ themes, using, choose: (next) => void store.choose(next) }),
    [themes, using, store],
  );
  return { colors: using ? colorsFor(using) : palette, here };
}

/** Leave any plugin theme chosen here, as choosing a palette does on the web. */
export const leavePluginTheme = () => {
  // Even before what was kept is read: a choice made now outlasts it.
  void chosenHere().choose(null);
};
