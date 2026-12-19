// The language an account shows in, kept by each device and synced to the
// account (`setLanguage`), as the web and the phone app both follow it: the
// choice made last wins on every device, whatever order saves and reads
// arrive in, and another account's choice never carries over.

/**
 * A device's choice, when it was made (an ISO time), and the account it was
 * made for: both null for one no account here made, such as before sign-in.
 */
export type KeptLanguage<C extends string> = {
  choice: C;
  chosenAt: string | null;
  accountId: string | null;
};

/** A choice no account made, such as one made before signing in. */
export const unclaimed = <C extends string>(choice: C): KeptLanguage<C> => ({
  choice,
  chosenAt: null,
  accountId: null,
});

/** The account's language, as `GET /api/me` answers it. */
export type AccountLanguage<C extends string> = {
  id: string;
  language: C;
  languageChosenAt: string | null;
};

/** What a device does once it reads the account's language. */
export type LanguageStep<C extends string> =
  /** Show the account's choice: `kept` is what the device keeps from now on. */
  | { kind: 'adopt'; kept: KeptLanguage<C> }
  /** The device's choice is later than the account's: send it again, as after a save that failed. */
  | { kind: 'send'; language: C; chosenAt: string; accountId: string }
  /** The account holds the device's choice, though its answer never came. */
  | { kind: 'took' }
  /** Nothing to do: the device's choice stays on it. */
  | { kind: 'stay' };

/**
 * What to do with the account's language read while the device keeps
 * `here`. `stays(choice)` is true for a choice that is never sent, such as
 * the web's pseudo-language.
 */
export function afterAccountRead<C extends string>(
  here: KeptLanguage<C>,
  account: AccountLanguage<C>,
  stays: (choice: C) => boolean = () => false,
): LanguageStep<C> {
  const { id, language, languageChosenAt } = account;
  // Made for another account, or before any signed in: this account's own
  // choice shows, System for one that never made any.
  if (here.accountId !== id) {
    return {
      kind: 'adopt',
      kept:
        languageChosenAt === null
          ? unclaimed(language)
          : { choice: language, chosenAt: languageChosenAt, accountId: id },
    };
  }
  if (here.chosenAt === null || stays(here.choice)) return { kind: 'stay' };
  if (here.chosenAt === languageChosenAt && here.choice === language) return { kind: 'took' };
  if (languageChosenAt === null || here.chosenAt > languageChosenAt) {
    return { kind: 'send', language: here.choice, chosenAt: here.chosenAt, accountId: id };
  }
  return { kind: 'adopt', kept: { choice: language, chosenAt: languageChosenAt, accountId: id } };
}

/** When a new choice is made: now, but later than `last`, even within one millisecond. */
export function nextChosenAt(last: string | null, now: number): string {
  const before = last === null ? 0 : Date.parse(last);
  return new Date(Math.max(now, (Number.isNaN(before) ? 0 : before) + 1)).toISOString();
}

/**
 * Whether the answer to a save made at `answered` replaces what the device
 * last read of the account, chosen at `held`: never an older one.
 */
export const answerIsNewer = (held: string | null, answered: string | null): boolean =>
  (held ?? '') <= (answered ?? '');
