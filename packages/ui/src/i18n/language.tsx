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
  /** The choice the account couldn't take, which shows on this device only; null for none. */
  unsaved: LanguageChoice | null;
  setLanguage: (choice: Choice) => void;
};
const Context = createContext<LanguageContext | null>(null);

type Saved = { language: LanguageChoice; accountId: string };

/**
 * Saves the language to the account, one request at a time: a choice made
 * while one is on its way waits, and only the latest waiting is sent, so
 * the account ends on the last choice. A choice is sent only while the
 * account it was made for is still the one signed in. Like every write, a
 * save keeps no deadline (ADR 0009, decision 4): one given up on could still
 * land after the next.
 */
export function languageSaver(
  send: (language: LanguageChoice) => Promise<unknown>,
  signedIn: () => string | null,
  told: { saved(saved: Saved): void; failed(saved: Saved): void },
) {
  let sending: Saved | null = null;
  let waiting: Saved | null = null;
  async function pump() {
    while (waiting) {
      const next: Saved = waiting;
      waiting = null;
      if (signedIn() !== next.accountId) continue;
      sending = next;
      try {
        await send(next.language);
        if (!waiting) told.saved(next);
      } catch {
        if (!waiting) told.failed(next);
      }
      sending = null;
    }
  }
  return {
    save(saved: Saved) {
      const idle = sending === null && waiting === null;
      waiting = saved;
      if (idle) void pump();
    },
    /** Whether a choice made for `accountId` is on its way or waiting. */
    busy: (accountId: string | null) =>
      sending?.accountId === accountId || waiting?.accountId === accountId,
    /** Forget a waiting choice, as when another account signs in. */
    drop() {
      waiting = null;
    },
  };
}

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
  // The choice the account couldn't take, which shows here only.
  const [unsaved, setUnsaved] = useState<LanguageChoice | null>(null);
  const { data: me } = useQuery(meQuery);
  const queryClient = useQueryClient();
  const accountId = me?.account.id ?? null;
  const signedIn = useRef(accountId);
  signedIn.current = accountId;

  const [saver] = useState(() =>
    languageSaver(
      (language) => api.call(accountRoutes.setLanguage, { body: { language } }),
      () => signedIn.current,
      {
        saved({ language, accountId: saver }) {
          if (signedIn.current !== saver) return;
          setUnsaved(null);
          // A read already on its way may have left before the save: it's
          // given up, so it neither shows nor keeps the old language. The
          // account is shown at once with the language saved, then read
          // again, which keeps the answer for opening offline, or, after a
          // sign-out, forgets it.
          void queryClient.cancelQueries({ queryKey: meQuery.queryKey }).then(() => {
            if (queryClient.getQueryData(meQuery.queryKey)?.account.id !== saver) return;
            queryClient.setQueryData(meQuery.queryKey, (old) =>
              old ? { ...old, account: { ...old.account, language } } : old,
            );
            void queryClient.invalidateQueries({ queryKey: meQuery.queryKey });
          });
        },
        failed({ language, accountId: saver }) {
          if (signedIn.current === saver) setUnsaved(language);
        },
      },
    ),
  );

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

  // Another account signed in: nothing chosen for the last one is sent.
  useEffect(() => {
    saver.drop();
    setUnsaved(null);
  }, [saver, accountId]);

  // The account's choice wins once it loads, but not over the
  // pseudo-language here, nor over a choice of this device's that is still
  // being saved or that the account couldn't take.
  const accountLanguage = me?.account.language;
  useEffect(() => {
    if (!accountLanguage || saver.busy(accountId) || unsaved !== null) return;
    setLocal((local) => (local === PSEUDO ? local : accountLanguage));
  }, [saver, accountLanguage, accountId, unsaved]);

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
      setUnsaved(null);
      if (accountId === null || next === PSEUDO) return;
      saver.save({ language: next, accountId });
    },
    [saver, accountId],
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
