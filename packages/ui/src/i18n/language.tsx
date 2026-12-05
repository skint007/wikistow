import { accountRoutes } from '@wikistow/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, use, useCallback, useEffect, useState, type ReactNode } from 'react';
import { api, meQuery } from '../api';
import { desktop } from '../desktop';
import { setFormatLocale } from './format';
import { showLanguage } from './i18n';
import {
  LANGUAGE_INFO,
  PSEUDO,
  languagesPreviewed,
  matchLanguage,
  type LanguageChoice,
  type ShownLanguage,
} from './languages';

const STORAGE_KEY = 'wikistow.language';

/** What the person chose: a language, `system`, or the pseudo-language on this device. */
export type Choice = LanguageChoice | typeof PSEUDO;

const isChoice = (value: unknown): value is Choice =>
  value === PSEUDO || accountRoutes.LANGUAGES.some((language) => language === value);

/** The choice this browser last showed, for the first paint and the screens before sign-in. */
function stored(): Choice {
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    return isChoice(value) ? value : 'system';
  } catch {
    return 'system';
  }
}

/** The languages `System` may pick, and the picker lists. */
export const offeredLanguages = () =>
  LANGUAGE_INFO.filter((each) => each.shipped || languagesPreviewed());

/** The language a choice shows: `system` picks from the device's languages. */
export function shownFor(choice: Choice): ShownLanguage {
  if (choice === PSEUDO) return languagesPreviewed() ? PSEUDO : 'en';
  if (choice !== 'system') return choice;
  const device = typeof navigator === 'undefined' ? [] : navigator.languages;
  return matchLanguage(
    device,
    offeredLanguages().map((each) => each.code),
  );
}

/**
 * The locale dates, numbers and lists are written for: under `System`, the
 * device's own, with its region (undefined to `Intl`); else the language
 * chosen, so a person who picked Deutsch gets German dates too.
 */
const formatFor = (choice: Choice, shown: ShownLanguage) =>
  choice === 'system' ? undefined : shown === PSEUDO ? 'en' : shown;

function apply(choice: Choice) {
  const shown = shownFor(choice);
  setFormatLocale(formatFor(choice, shown));
  document.documentElement.lang = shown;
  return shown;
}

/**
 * Show the language this browser last showed, its text loaded. The app's
 * entry waits for it before the first paint, so nothing draws in English
 * first. Never fails: a catalog that won't load shows English.
 */
export async function languageReady(): Promise<void> {
  try {
    await showLanguage(apply(stored()));
  } catch {
    // English, bundled, shows instead.
  }
}

type LanguageContext = {
  choice: Choice;
  shown: ShownLanguage;
  setLanguage: (choice: Choice) => void;
};
const Context = createContext<LanguageContext | null>(null);

/**
 * Shows the app in the person's language. The browser remembers the last
 * choice for the first paint; the account's wins once it loads, and changes
 * are saved to the account, as the theme is. The pseudo-language stays on
 * this device. The desktop app's menus follow it too.
 */
export function LanguageProvider({ children }: { children: ReactNode }) {
  const [choice, setLocal] = useState<Choice>(stored);
  // Bumped as the device's languages change, which `System` follows.
  const [, setDeviceChanges] = useState(0);
  const { data: me } = useQuery(meQuery);
  const queryClient = useQueryClient();
  const shown = shownFor(choice);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, choice);
    } catch {
      // Not fatal: the next load follows the system.
    }
    apply(choice);
    void showLanguage(shown).catch(() => {
      // A catalog that won't load: the text stays as it was.
    });
    void desktop?.setLanguage(shown === PSEUDO ? 'en' : shown).catch(() => {
      // The menus stay as they were.
    });
  }, [choice, shown]);

  // The account's choice wins once it loads, but not over the pseudo-language here.
  const accountLanguage = me?.account.language;
  useEffect(() => {
    if (accountLanguage) setLocal((local) => (local === PSEUDO ? local : accountLanguage));
  }, [accountLanguage]);

  // `System` follows the device as its languages change.
  useEffect(() => {
    if (choice !== 'system') return;
    const changed = () => setDeviceChanges((count) => count + 1);
    window.addEventListener('languagechange', changed);
    return () => window.removeEventListener('languagechange', changed);
  }, [choice]);

  const setLanguage = useCallback(
    (next: Choice) => {
      setLocal(next);
      if (!me || next === PSEUDO) return;
      void api.call(accountRoutes.setLanguage, { body: { language: next } }).then(
        () => queryClient.invalidateQueries({ queryKey: meQuery.queryKey }),
        () => {
          // The language still shows here; the account keeps its old choice.
        },
      );
    },
    [me, queryClient],
  );

  return <Context value={{ choice, shown, setLanguage }}>{children}</Context>;
}

export function useLanguage(): LanguageContext {
  const context = use(Context);
  if (!context) throw new Error('useLanguage outside LanguageProvider');
  return context;
}
