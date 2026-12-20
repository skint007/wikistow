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
import type { Connection } from '../connection';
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
 * offers. The themes are listed again as the plugins change; a listing that
 * fails keeps the last, as the plugins keep what runs while the server is away.
 */
export function usePluginThemeColors(
  plugins: PhonePlugins,
  palette: Colors,
  /** The session's connection: back online, the themes are read again, as after an offline start. */
  connection: Connection,
): { colors: Colors; here: PluginThemesHere } {
  const [themes, setThemes] = useState<readonly PhoneTheme[]>([]);
  useEffect(() => {
    let gone = false;
    // Only the latest read's answer: one that ends after a newer one, as a
    // slow stylesheet's from before a plugin was turned off, says nothing.
    let asked = 0;
    const list = () => {
      const read = (asked += 1);
      void plugins.themes().then(
        (listed) => {
          if (!gone && read === asked) setThemes(listed);
        },
        () => {},
      );
    };
    list();
    // Read again as the plugins change, and as a listing ends, as the first
    // that works after an offline start: a read already answered from it
    // reads it again at once, and asks nothing more of the server.
    const stopChanges = plugins.subscribe(list);
    const stopListed = plugins.onListed(list);
    // And as the phone is back online: a listing that failed offline is asked again.
    let online = connection.get().online;
    const stopConnection = connection.subscribe(() => {
      const now = connection.get().online;
      if (now && !online) list();
      online = now;
    });
    return () => {
      gone = true;
      stopChanges();
      stopListed();
      stopConnection();
    };
  }, [plugins, connection]);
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
  if (chosenHere().get()) void chosenHere().choose(null);
};
