import { accountRoutes } from '@wikistow/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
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

/** The languages the picker lists: those shipped, and the rest while previewing them. */
export const offeredLanguages = () =>
  LANGUAGE_INFO.filter((each) => each.shipped || languagesPreviewed());

/**
 * The language a choice shows. `system` picks from the device's languages
 * among those shipped only, previewing or not: a translation still being
 * written shows only to someone who picked it.
 */
export function shownFor(choice: Choice): ShownLanguage {
  if (choice === PSEUDO) return languagesPreviewed() ? PSEUDO : 'en';
  if (choice !== 'system') return choice;
  const device = typeof navigator === 'undefined' ? [] : navigator.languages;
  return matchLanguage(
    device,
    LANGUAGE_INFO.filter((each) => each.shipped).map((each) => each.code),
  );
}

/**
 * The locale dates, numbers and lists are written for: under `System`, the
 * device's own, with its region (undefined to `Intl`); else the language
 * chosen, so a person who picked Deutsch gets German dates too.
 */
const formatFor = (choice: Choice, shown: ShownLanguage) =>
  choice === 'system' ? undefined : shown === PSEUDO ? 'en' : shown;

/**
 * Show `choice`'s language and say so: `<html lang>`, which plugins read,
 * and the desktop app's menus, once its text has loaded, or English if it
 * won't load. Nothing, if another choice came after.
 */
async function show(choice: Choice): Promise<void> {
  const wanted = shownFor(choice);
  setFormatLocale(formatFor(choice, wanted));
  const { shown, latest } = await showLanguage(wanted);
  if (!latest) return;
  document.documentElement.lang = shown;
  void desktop?.setLanguage(shown === PSEUDO ? 'en' : shown).catch(() => {
    // The menus stay as they were.
  });
}

/**
 * Show the language this browser last showed, its text loaded. The app's
 * entry waits for it before the first paint, so nothing draws in English
 * first. Never fails: a catalog that won't load shows English.
 */
export async function languageReady(): Promise<void> {
  try {
    await show(stored());
  } catch {
    // English, bundled, shows instead.
  }
}

type LanguageContext = {
  choice: Choice;
  shown: ShownLanguage;
  /** The last choice couldn't be saved to the account: it shows on this device only. */
  unsaved: boolean;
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
  const [deviceChanges, setDeviceChanges] = useState(0);
  const [unsaved, setUnsaved] = useState(false);
  const { data: me } = useQuery(meQuery);
  const queryClient = useQueryClient();
  // Saves go one at a time, in order, so the last choice is the one kept.
  const saves = useRef({ queue: Promise.resolve(), sent: 0, settled: 0 });

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, choice);
    } catch {
      // Not fatal: the next load follows the system.
    }
    void show(choice).catch(() => {
      // A catalog that won't load: the text stays as it was.
    });
  }, [choice, deviceChanges]);

  // The account's choice wins once it loads, but not over the
  // pseudo-language here, nor while this device's own choice is being saved.
  const accountLanguage = me?.account.language;
  useEffect(() => {
    if (!accountLanguage || saves.current.settled < saves.current.sent) return;
    setLocal((local) => (local === PSEUDO ? local : accountLanguage));
  }, [accountLanguage]);

  // `System` follows the device as its languages change.
  useEffect(() => {
    if (choice !== 'system') return;
    const changed = () => setDeviceChanges((count) => count + 1);
    window.addEventListener('languagechange', changed);
    return () => window.removeEventListener('languagechange', changed);
  }, [choice]);

  const signedIn = Boolean(me);
  const setLanguage = useCallback(
    (next: Choice) => {
      setLocal(next);
      setUnsaved(false);
      if (!signedIn || next === PSEUDO) return;
      const own = saves.current;
      const turn = ++own.sent;
      own.queue = own.queue
        .then(() => api.call(accountRoutes.setLanguage, { body: { language: next } }))
        .then(
          () => {
            own.settled = turn;
            if (turn !== own.sent) return;
            // What the account now holds, without a fetch that could land
            // before a later save does.
            queryClient.setQueryData(meQuery.queryKey, (old) =>
              old ? { ...old, account: { ...old.account, language: next } } : old,
            );
          },
          () => {
            own.settled = turn;
            if (turn === own.sent) setUnsaved(true);
          },
        );
    },
    [signedIn, queryClient],
  );

  return (
    <Context value={{ choice, shown: shownFor(choice), unsaved, setLanguage }}>{children}</Context>
  );
}

export function useLanguage(): LanguageContext {
  const context = use(Context);
  if (!context) throw new Error('useLanguage outside LanguageProvider');
  return context;
}
