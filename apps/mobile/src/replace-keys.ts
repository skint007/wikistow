// What Replace my keys does on the phone (#1265 part 2), as the web's
// Settings → Vault and keys → Replace my keys does it
// (`packages/ui/src/settings/replace-keys.tsx`): a rotation made on the
// phone is held until the server answers, so closing the screen or a lost
// answer sends the same one again, never new keys with a recovery key
// nobody saved. Nothing here names the phone, so it runs in Node's tests.
import { ApiError } from '@wikistow/client/api';

/**
 * A refusal that stored nothing, so the keys prepared are of no use: the
 * server answered with one of the rotation's own refusals. A cancelled
 * sign-in, a busy or failing server, or an answer that couldn't be read
 * may come before or after it landed, so the same request is sent again.
 */
export function definitelyRefused(error: unknown): error is ApiError {
  return (
    error instanceof ApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    ![
      'reauth-required',
      'request-timeout',
      'rate-limited',
      'account-rate-limited',
      'unreadable-response',
      'network',
    ].includes(error.code)
  );
}

/** Two groups of the key, chosen at random, to type back as proof it was saved. */
export function pickGroups(count: number, random: () => number = Math.random): [number, number] {
  const first = Math.floor(random() * count);
  const second = (first + 1 + Math.floor(random() * (count - 1))) % count;
  return first < second ? [first, second] : [second, first];
}

/** Whether what was typed for `asked` is those groups of the key, spacing and capitals aside. */
export const groupsTyped = (
  groups: readonly string[],
  asked: readonly number[],
  typed: readonly string[],
): boolean => asked.every((index, i) => (typed[i] ?? '').trim().toLowerCase() === groups[index]);

/** Whether a wrapper served holds the keyring a rotation sent (`request.wrapper`). */
export const sameKeyring = (
  served: { format: number },
  sent: { keyring: { nonce: string; ciphertext: string } },
): boolean => {
  if (!('keyring' in served) || typeof served.keyring !== 'object' || served.keyring === null)
    return false;
  const keyring = served.keyring as { nonce?: unknown; ciphertext?: unknown };
  return keyring.nonce === sent.keyring.nonce && keyring.ciphertext === sent.keyring.ciphertext;
};

/** How sending a held rotation ended. */
export type RotationOutcome =
  /** It landed: the old vault locked, and the new passphrase opens the new one. */
  | { kind: 'done' }
  /** Nothing was stored, and these keys are of no use now; `stale`: newer keys were made since. */
  | { kind: 'dropped'; why: 'locked' | 'exists' | 'refused' | 'stale'; error?: unknown }
  /**
   * Not landed, or no clear answer: the same rotation is sent again.
   * `notSent`: nothing went, as while a lock held the changes. `notKept`:
   * nothing went, as the phone couldn't note the statement first.
   */
  | { kind: 'again'; why: 'noAnswer' | 'reauth' | 'notSent' | 'notKept' };

/** What sending a rotation needs, so the steps can be tested apart from the phone. */
export interface RotationSteps {
  /** Keep the statement's hash before sending, or forget it (null) once the answer is clear. */
  keepSent(statementHash: string | null): Promise<void>;
  statementHash: string;
  /**
   * Send it, after a recent sign-in if the server asks. Throws
   * `LockedMeanwhile` (`isLocked`) if the vault locked, or began to, before
   * it went.
   */
  send(): Promise<unknown>;
  isLocked(error: unknown): boolean;
  /** Whether the server holds this rotation's own statement. */
  landed(): Promise<boolean>;
  /**
   * What follows a rotation that landed: the old vault locks, as it opens
   * nothing the server takes now, and the phone takes the new keys as its
   * own. Whatever fails there, it landed.
   */
  finish(): Promise<void>;
  /** Zero the keys prepared: nothing was stored. */
  drop(): void;
}

/**
 * Send a held rotation and finish, as the web's `sendAndFinish`: kept as
 * sent before it goes, so the phone knows its own statement later. A
 * refusal or an unclear answer asks the server whether it landed before
 * anything is dropped. Once it landed, the old vault locks (`finish`).
 */
export async function sendRotation(steps: RotationSteps): Promise<RotationOutcome> {
  // Not sent unless noted: a lost answer would leave nothing to know it by.
  try {
    await steps.keepSent(steps.statementHash);
  } catch {
    return { kind: 'again', why: 'notKept' };
  }
  try {
    await steps.send();
  } catch (error) {
    if (steps.isLocked(error)) return { kind: 'dropped', why: 'locked' };
    // A first send whose answer was lost may have landed: a refusal now, or
    // no clear answer, says nothing of it until the server is asked.
    const landed = await steps.landed().catch(() => null);
    if (landed !== true) {
      if (landed === false && definitelyRefused(error)) {
        await steps.keepSent(null).catch(() => {});
        steps.drop();
        return error.code === 'rotation-exists'
          ? { kind: 'dropped', why: 'exists' }
          : { kind: 'dropped', why: 'refused', error };
      }
      return {
        kind: 'again',
        why: error instanceof ApiError && error.code === 'reauth-required' ? 'reauth' : 'noAnswer',
      };
    }
  }
  await steps.finish().catch(() => {});
  return { kind: 'done' };
}

/** What follows a rotation that landed, so its order can be tested apart from the phone. */
export interface LandedSteps {
  /**
   * Close the old vault to every change but the lock, at once: nothing
   * remembers its key behind the face or finger from now on, and a key
   * remembered, or being remembered, is forgotten.
   */
  closeOld(): Promise<void>;
  /** Save what an editor holds, or keep it to copy, as before any lock. */
  keepEdits(): Promise<void>;
  /** Lock the old vault, zeroing its keys, running `after` once they are gone and before the passphrase is asked for. */
  lock(after: () => Promise<void>): Promise<void>;
  /** Take the new keys as the phone's own (`keepRotated`): only their public half is needed. */
  keepRotated(): Promise<void>;
}

/**
 * After a rotation landed: the old vault is closed to everything but the
 * lock the moment it lands, then locks once what an editor holds is saved,
 * and only then does the phone take the new keys as its own, so nothing of
 * the old vault is open while it does (#1265). Each step goes on whatever
 * the one before came to: it landed.
 */
export async function finishLanded(steps: LandedSteps): Promise<void> {
  await steps.closeOld().catch(() => {});
  await steps.keepEdits().catch(() => {});
  await steps.lock(() => steps.keepRotated().catch(() => {}));
}

/**
 * A rotation made on the phone and not yet answered, held by the open
 * vault, not by the screen: closing the screen, or a lost answer, sends the
 * same one again. A lock drops it, with its keys.
 */
export class HeldRotation<Prepared> {
  readonly prepared: Prepared;
  /** Whether the person asked to change their password too. */
  readonly password: boolean;
  /** The send under way, which the screen opened again waits for too. */
  #run: Promise<RotationOutcome> | null = null;
  /** Sent at least once: it may have landed, so it is never replaced. */
  #sent = false;
  /** How the last send ended, once it ended for good (landed, or dropped). */
  #ended: RotationOutcome | null = null;

  constructor(prepared: Prepared, password: boolean) {
    this.prepared = prepared;
    this.password = password;
  }

  get sent(): boolean {
    return this.#sent;
  }

  get running(): Promise<RotationOutcome> | null {
    return this.#run;
  }

  get ended(): RotationOutcome | null {
    return this.#ended;
  }

  /** Send it, once at a time: a second call joins the send under way. */
  send(steps: RotationSteps): Promise<RotationOutcome> {
    this.#run ??= sendRotation({
      ...steps,
      send: () => {
        this.#sent = true;
        return steps.send();
      },
    })
      .then((outcome) => {
        if (outcome.kind !== 'again') this.#ended = outcome;
        return outcome;
      })
      .finally(() => {
        this.#run = null;
      });
    return this.#run;
  }
}
