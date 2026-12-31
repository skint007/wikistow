// How the app looks (#1263): the language it shows and its palette, both
// the account's choices on every device, as the web's (`LanguageProvider`
// in packages/ui/src/i18n/language.tsx, `ThemeProvider` in
// packages/ui/src/theme/theme.tsx). The phone keeps the last of each, for
// the screens before sign-in and the first draw after a start. Kept apart
// from the screens, so it runs in Node's tests.
import {
  afterAccountRead,
  nextChosenAt,
  unclaimed,
  type KeptLanguage,
} from '@wikistow/client/language-choice';
import { accountRoutes } from '@wikistow/contracts';
import type { ChoiceStore } from './show-properties';
import type { ThemeChoice } from './palettes';

/** A language as the account keeps it: `system` follows the phone's. */
export type LanguageChoice = (typeof accountRoutes.LANGUAGES)[number];

/** What the screens are drawn with. */
export interface LookState {
  language: LanguageChoice;
  theme: ThemeChoice;
  /** The language the account couldn't take, which shows on this phone only; null for none. */
  unsaved: LanguageChoice | null;
}

/** The account's choices, as `GET /api/me` answers them. */
export interface AccountLook {
  id: string;
  language: LanguageChoice;
  languageChosenAt: string | null;
  theme: ThemeChoice;
}

/** How the signed-in account saves a choice. */
export interface LookSaver {
  accountId: string;
  language: (body: {
    language: LanguageChoice;
    chosenAt: string;
    accountId: string;
  }) => Promise<{ language: LanguageChoice; chosenAt: string | null }>;
  theme: (theme: ThemeChoice) => Promise<{ theme: ThemeChoice }>;
}

type Kept = { language: KeptLanguage<LanguageChoice>; theme: ThemeChoice };

/**
 * Where an account's look is kept (#1866): `own`, its choices, one made
 * offline and not sent yet among them; and `shown`, what the phone last
 * showed, for the screens with no account open and the first draw after a
 * start. An account new here starts from what is shown, until its server
 * answers with its own.
 */
export const accountLook = (own: ChoiceStore, shown: ChoiceStore): ChoiceStore => ({
  read: async () => {
    const mine = await own.read();
    if (mine !== null) return mine;
    // Shown alone, as no account's choice: another's, even one with the same
    // ID on another server, is never taken for this one's.
    const { language, theme } = readKept(await shown.read());
    return JSON.stringify({ language: unclaimed(language.choice), theme });
  },
  write: async (text) => {
    await Promise.all([own.write(text), shown.write(text)]);
  },
});

/** One account's palette saves (`Look.#themeSaves`). */
type ThemeSaves = { sending: boolean; answered: number };

const isLanguage = (value: unknown): value is LanguageChoice =>
  accountRoutes.LANGUAGES.some((each) => each === value);
const isTheme = (value: unknown): value is ThemeChoice =>
  accountRoutes.THEMES.some((each) => each === value);
const orNull = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/** What the phone kept, or the defaults for anything it can't read. */
export function readKept(text: string | null): Kept {
  let parsed: unknown = null;
  try {
    parsed = text === null ? null : JSON.parse(text);
  } catch {
    parsed = null;
  }
  const kept = (parsed ?? {}) as Record<string, unknown>;
  const language = (kept['language'] ?? {}) as Record<string, unknown>;
  const choice = language['choice'];
  const chosenAt = orNull(language['chosenAt']);
  const accountId = orNull(language['accountId']);
  return {
    language: !isLanguage(choice)
      ? unclaimed('system')
      : chosenAt !== null && accountId !== null
        ? { choice, chosenAt, accountId }
        : unclaimed(choice),
    theme: isTheme(kept['theme']) ? kept['theme'] : 'system',
  };
}

/**
 * The app's language and palette. Each choice shows at once, is kept on
 * the phone, and is saved to the signed-in account. The account's choices
 * show once the server answers: the language chosen last wins on every
 * device, whatever order saves and reads arrive in, and another account
 * signing in shows its own; a palette the account changed elsewhere
 * shows here, and a save that fails leaves this phone's choice showing,
 * as on the web.
 */
export class Look {
  #kept: Kept = { language: unclaimed('system'), theme: 'system' };
  #unsaved: LanguageChoice | null = null;
  #state: LookState = { language: 'system', theme: 'system', unsaved: null };
  #saver: LookSaver | null = null;
  /** The palette the account last answered with, this run: a change of it shows here. */
  #accountTheme: ThemeChoice | null = null;
  /**
   * The connected account's palette saves: one at a time, the latest choice
   * sent once the one before is answered, and those answered (`mark`). A
   * read they overtook says nothing of the palette. Made afresh for each
   * account, so another's save under way says nothing of this one's.
   */
  #themeSaves: ThemeSaves = { sending: false, answered: 0 };
  /** The language save under way, by when its choice was made. */
  #sending: string | null = null;
  #changed = false;
  /** The language choice the account was read holding: a save of it that fails later changes nothing. */
  #confirmed: string | null = null;
  readonly #store: ChoiceStore;
  readonly #listeners = new Set<() => void>();
  readonly #now: () => number;
  /** The read from the phone, which the first draw waits for. A choice made meanwhile outlasts it. */
  readonly read: Promise<void>;

  constructor(store: ChoiceStore, now: () => number = Date.now) {
    this.#store = store;
    this.#now = now;
    this.read = store.read().then(
      (text) => {
        if (!this.#changed) this.#set(readKept(text), null, false);
      },
      () => {},
    );
  }

  readonly get = (): LookState => this.#state;

  readonly subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  /**
   * Who saves the choices: the account signed in, once it is known, from
   * the server or, offline, from what the phone kept for the session; null
   * when no account is. A choice made offline is that account's, sent once
   * the server answers. Another account's palette shows at its next answer.
   */
  connect(saver: LookSaver | null) {
    if (saver?.accountId === this.#saver?.accountId) {
      this.#saver = saver;
      return;
    }
    this.#saver = saver;
    this.#accountTheme = null;
    this.#themeSaves = { sending: false, answered: 0 };
  }

  /** Taken as a read of the account begins, and given with its answer (`heard`). */
  readonly mark = (): number => this.#themeSaves.answered;

  /**
   * The account signed in, as the server answered for it (`GET /api/me`)
   * to a read begun at `mark`, or as the phone kept that answer, opening
   * offline: either is heard alike, as the web hears the answer it kept.
   * Its palette counts only when no save of one was under way or answered
   * since the read began: it may be from before it.
   */
  heard(account: AccountLook, mark: number) {
    if (account.id !== this.#saver?.accountId) return;
    let { language, theme } = this.#kept;
    let unsaved = this.#unsaved;
    const step = afterAccountRead(language, account);
    if (step.kind === 'adopt') language = step.kept;
    if (step.kind === 'adopt' || step.kind === 'took') unsaved = null;
    if (step.kind === 'took') this.#confirmed = language.chosenAt;
    const saves = this.#themeSaves;
    const current = !saves.sending && mark === saves.answered;
    if (current && account.theme !== this.#accountTheme) {
      this.#accountTheme = account.theme;
      theme = account.theme;
    }
    this.#set({ language, theme }, unsaved);
    if (step.kind === 'send') this.#send(step.language, step.chosenAt, step.accountId);
  }

  /** Chosen on this phone. */
  chooseLanguage(choice: LanguageChoice) {
    const at = nextChosenAt(this.#kept.language.chosenAt, this.#now());
    const by = this.#saver?.accountId ?? null;
    this.#set(
      {
        ...this.#kept,
        language: by === null ? unclaimed(choice) : { choice, chosenAt: at, accountId: by },
      },
      null,
    );
    if (by !== null) this.#send(choice, at, by);
  }

  /** Chosen on this phone. */
  chooseTheme(choice: ThemeChoice) {
    this.#set({ ...this.#kept, theme: choice }, this.#unsaved);
    this.#sendTheme();
  }

  /**
   * Saves the palette shown to the connected account, after any save under
   * way: the account ends up with the last choice, whatever order answers
   * would have come in.
   */
  #sendTheme() {
    const saver = this.#saver;
    const saves = this.#themeSaves;
    if (!saver || saves.sending) return;
    const sent = this.#kept.theme;
    saves.sending = true;
    void saver
      .theme(sent)
      .then(
        // What the account holds now: a later change of it elsewhere shows here.
        (answer) => {
          if (this.#themeSaves === saves) this.#accountTheme = answer.theme;
        },
        // The palette still shows here if the account can't take it.
        () => {},
      )
      .then(() => {
        saves.sending = false;
        saves.answered += 1;
        // Chosen again meanwhile: that one goes now. One refused isn't tried again.
        if (this.#themeSaves === saves && this.#kept.theme !== sent) this.#sendTheme();
      });
  }

  #send(language: LanguageChoice, at: string, by: string) {
    const saver = this.#saver;
    if (!saver || saver.accountId !== by || this.#sending === at) return;
    this.#sending = at;
    void saver
      .language({ language, chosenAt: at, accountId: by })
      .then(
        // What the account holds now: this choice, or one made later elsewhere.
        (answer) => {
          if (this.#saver?.accountId !== by) return;
          const step = afterAccountRead(this.#kept.language, {
            id: by,
            language: answer.language,
            languageChosenAt: answer.chosenAt,
          });
          if (step.kind === 'adopt') this.#set({ ...this.#kept, language: step.kept }, null);
          else if (step.kind === 'took') {
            this.#confirmed = at;
            this.#set(this.#kept, null);
          }
        },
        () => {
          // Said only while it is still the choice shown, for the same account.
          // Not once the account was found holding it.
          const now = this.#kept.language;
          if (
            now.chosenAt === at &&
            now.accountId === by &&
            this.#saver?.accountId === by &&
            this.#confirmed !== at
          ) {
            this.#set(this.#kept, language);
          }
        },
      )
      .finally(() => {
        if (this.#sending === at) this.#sending = null;
      });
  }

  #set(kept: Kept, unsaved: LanguageChoice | null, keep = true) {
    const same =
      kept.theme === this.#kept.theme &&
      kept.language.choice === this.#kept.language.choice &&
      kept.language.chosenAt === this.#kept.language.chosenAt &&
      kept.language.accountId === this.#kept.language.accountId;
    if (keep) this.#changed = true;
    if (same && unsaved === this.#unsaved) return;
    this.#kept = kept;
    this.#unsaved = unsaved;
    this.#state = { language: kept.language.choice, theme: kept.theme, unsaved };
    if (keep && !same) this.#write(kept);
    for (const listener of this.#listeners) listener();
  }

  /** Its account opened: what it shows is what the phone last showed (`accountLook`). */
  opened(shown: ChoiceStore) {
    void this.read.then(() => shown.write(JSON.stringify(this.#kept))).catch(() => {});
  }

  /** Writes in the order made, one at a time. A failed one is let go: the next start follows the account. */
  #writes: Promise<unknown> = Promise.resolve();
  #write(kept: Kept) {
    const text = JSON.stringify(kept);
    this.#writes = this.#writes.then(() => this.#store.write(text)).catch(() => {});
  }
}
