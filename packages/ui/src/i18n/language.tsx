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

/**
 * A choice, when it was made (an ISO time), and the account it was made
 * for: both null for one no account here made, such as before sign-in.
 */
type Kept = { choice: Choice; chosenAt: string | null; accountId: string | null };

const CHOSEN_AT_KEY = 'wikistow.languageChosenAt';
const ACCOUNT_KEY = 'wikistow.languageAccount';

const unclaimed = (choice: Choice): Kept => ({ choice, chosenAt: null, accountId: null });

/** The choice this browser last showed, for the first paint and the screens before sign-in. */
function stored(): Kept {
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    const chosenAt = window.localStorage.getItem(CHOSEN_AT_KEY);
    const accountId = window.localStorage.getItem(ACCOUNT_KEY);
    if (!isChoice(value)) return unclaimed('system');
    return chosenAt !== null && accountId !== null
      ? { choice: value, chosenAt, accountId }
      : unclaimed(value);
  } catch {
    return unclaimed('system');
  }
}

function keep({ choice, chosenAt, accountId }: Kept) {
  try {
    window.localStorage.setItem(STORAGE_KEY, choice);
    if (chosenAt === null || accountId === null) {
      window.localStorage.removeItem(CHOSEN_AT_KEY);
      window.localStorage.removeItem(ACCOUNT_KEY);
    } else {
      window.localStorage.setItem(CHOSEN_AT_KEY, chosenAt);
      window.localStorage.setItem(ACCOUNT_KEY, accountId);
    }
  } catch {
    // Not fatal: the next load follows the account, or the system.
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
    await show(stored().choice);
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

/**
 * Shows the app in the person's language. The browser remembers the last
 * choice for the first paint, with when it was made and for which account.
 * Changes are saved to the account, and the account's choice shows here
 * when it was made after this device's for the same account: the choice
 * made last wins on every device, whatever order saves and reads arrive
 * in, and an answer read earlier, or kept for opening offline, never
 * undoes a later choice. Another account signing in shows its own choice,
 * never the last one's. The pseudo-language stays on this device. The
 * desktop app's menus follow it too.
 */
export function LanguageProvider({ children }: { children: ReactNode }) {
  const [local, setLocal] = useState<Kept>(stored);
  const { choice, chosenAt } = local;
  // Bumped as the device's languages change, which `System` follows.
  const [deviceChanges, setDeviceChanges] = useState(0);
  // The choice the account couldn't take, which shows here only.
  const [unsaved, setUnsaved] = useState<LanguageChoice | null>(null);
  const { data: me } = useQuery(meQuery);
  const queryClient = useQueryClient();
  const latest = useRef(chosenAt);
  latest.current = chosenAt;
  const signedInAs = useRef<string | null>(null);

  useEffect(() => {
    keep(local);
    void show(choice).catch(() => {
      // A catalog that won't load: the text stays as it was.
    });
  }, [local, choice, deviceChanges]);

  // The account's choice, when it was made after this device's for it.
  const account = me?.account;
  const accountId = account?.id ?? null;
  const accountLanguage = account?.language;
  const accountChosenAt = account?.languageChosenAt ?? null;
  const mine = useRef(local);
  mine.current = local;
  useEffect(() => {
    if (!accountLanguage || accountId === null) return;
    const here = mine.current;
    if (here.accountId !== accountId) {
      // Another account's choice, or none's: this account's own shows,
      // and this device's choice stays as it is until it makes one.
      setLocal(
        accountChosenAt === null
          ? unclaimed(here.choice === PSEUDO ? 'system' : here.choice)
          : { choice: accountLanguage, chosenAt: accountChosenAt, accountId },
      );
      setUnsaved(null);
      return;
    }
    if (accountChosenAt === null || here.chosenAt === null) return;
    if (here.chosenAt === accountChosenAt && here.choice === accountLanguage) {
      // The account took this device's choice, though its answer never came.
      setUnsaved(null);
      return;
    }
    if (here.chosenAt > accountChosenAt || here.choice === PSEUDO) return;
    setLocal({ choice: accountLanguage, chosenAt: accountChosenAt, accountId });
    setUnsaved(null);
  }, [accountId, accountLanguage, accountChosenAt]);

  // `System` follows the device as its languages change.
  useEffect(() => {
    if (choice !== 'system') return;
    const changed = () => setDeviceChanges((count) => count + 1);
    window.addEventListener('languagechange', changed);
    return () => window.removeEventListener('languagechange', changed);
  }, [choice]);

  signedInAs.current = accountId;
  const setLanguage = useCallback(
    (next: Choice) => {
      // Later than this device's last choice, even within one millisecond.
      const last = latest.current === null ? 0 : Date.parse(latest.current);
      const at = new Date(Math.max(Date.now(), last + 1)).toISOString();
      latest.current = at;
      const by = signedInAs.current;
      setLocal(by === null ? unclaimed(next) : { choice: next, chosenAt: at, accountId: by });
      setUnsaved(null);
      if (by === null || next === PSEUDO) return;
      const body = { language: next, chosenAt: at, accountId: by };
      void api.call(accountRoutes.setLanguage, { body }).then(
        (kept) => {
          // What the account holds now, for this session: the next read
          // of the account brings the same, and keeps it for offline.
          queryClient.setQueryData(meQuery.queryKey, (old) =>
            old &&
            old.account.id === by &&
            (old.account.languageChosenAt ?? '') <= (kept.chosenAt ?? '')
              ? {
                  ...old,
                  account: {
                    ...old.account,
                    language: kept.language,
                    languageChosenAt: kept.chosenAt,
                  },
                }
              : old,
          );
        },
        () => {
          if (latest.current === at && signedInAs.current === by) setUnsaved(next);
        },
      );
    },
    [queryClient],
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
