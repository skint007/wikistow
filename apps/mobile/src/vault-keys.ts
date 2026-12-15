// What the phone's vault settings do (#1265), as the web's Settings → Vault
// and keys does (`packages/ui/src/settings/vault.tsx`, `vault/idle-lock.ts`)
// and its setup and recovery pages (`routes/_app/vault/setup.tsx`,
// `recover.tsx`): lock when idle, or on leaving the app; change the
// passphrase; make the vault; open it with the recovery key and choose a new
// passphrase. Nothing here names the phone, so it runs in Node's tests.
import type { ApiClient } from '@wikistow/client/api';
import { ApiError, outcomeUnknown } from '@wikistow/client/api';
import { accountRoutes, vaultRoutes } from '@wikistow/contracts';
import type { SecretText } from './session';

/** The delays the setting offers, in minutes, as the web's (`IDLE_DELAYS`). */
export const IDLE_DELAYS = [5, 15, 30, 60] as const;

/** How the vault locks by itself: after `idle` minutes nobody uses the app (null: never), and on leaving it. */
export type AutoLockChoice = { idle: number | null; background: boolean };

/** As the web: never, by default. Kept on the phone, as it is about the phone. */
export const NO_AUTO_LOCK: AutoLockChoice = { idle: null, background: false };

/** The choice as the phone kept it; nothing kept, or nothing that reads, is the default. */
export async function readAutoLock(store: SecretText): Promise<AutoLockChoice> {
  const text = await store.read().catch(() => null);
  if (!text) return NO_AUTO_LOCK;
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== 'object' || parsed === null) return NO_AUTO_LOCK;
    const { idle, background } = parsed as Record<string, unknown>;
    return {
      idle: typeof idle === 'number' && idle > 0 ? idle : null,
      background: background === true,
    };
  } catch {
    return NO_AUTO_LOCK;
  }
}

export const writeAutoLock = (store: SecretText, choice: AutoLockChoice) =>
  store.write(JSON.stringify(choice));

/** What locking by itself needs: the clock, a timer, and the lock. */
export interface AutoLockTools {
  now(): number;
  setTimer(run: () => void, ms: number): unknown;
  clearTimer(timer: unknown): void;
  /**
   * Lock as the person asked with nobody there to answer, as the web's
   * idle lock does (`requestLock(() => false)`): what an editor holds is
   * saved first, and if some can't be, the vault stays open. True if it locked.
   */
  lock(): Promise<boolean>;
}

/**
 * Locks the open vault once the chosen delay has passed with nobody using
 * the app, and, if chosen, as it goes to the background. Time in the
 * background counts as idle, by the clock, as a hidden tab's does on the
 * web: timers don't run there, so the app looks again as it comes back.
 * A lock that couldn't save what an editor holds leaves the vault open:
 * the idle lock tries again once the delay has passed again, the
 * background lock as the app comes back to the front.
 */
export class AutoLock {
  #choice: AutoLockChoice = NO_AUTO_LOCK;
  #lastActive: number;
  #timer: unknown = null;
  #locking = false;
  #stopped = false;
  /** A background lock that didn't happen, tried again on coming back. */
  #owed = false;
  /** Back in front while a lock was still settling: one more try once it ends. */
  #again = false;
  readonly #tools: AutoLockTools;

  constructor(tools: AutoLockTools) {
    this.#tools = tools;
    this.#lastActive = tools.now();
  }

  /** The choice, now and from now on; activity counts afresh. */
  choose(choice: AutoLockChoice) {
    this.#choice = choice;
    this.#lastActive = this.#tools.now();
    this.#schedule();
  }

  /** Someone used the app: a touch. The delay passed unnoticed: it locks rather than starting over. */
  active() {
    if (this.#stopped) return;
    if (this.#due()) return void this.#check();
    this.#lastActive = this.#tools.now();
  }

  /** The app went to the background, or came back to the front: React Native's `AppState`. */
  appState(state: string) {
    if (this.#stopped) return;
    if (state === 'background') {
      if (this.#choice.background) {
        this.#owed = true;
        void this.#attempt();
      }
      return;
    }
    if (state !== 'active') return;
    if (this.#locking) this.#again = this.#owed || this.#due();
    else if (this.#owed || this.#due()) void this.#attempt();
    else this.#schedule();
  }

  /** The vault locked, or the panel went: nothing more is done. */
  stop() {
    this.#stopped = true;
    this.#clear();
  }

  #due(): boolean {
    const { idle } = this.#choice;
    return idle !== null && this.#tools.now() - this.#lastActive >= idle * 60_000;
  }

  #clear() {
    if (this.#timer !== null) this.#tools.clearTimer(this.#timer);
    this.#timer = null;
  }

  #schedule() {
    this.#clear();
    const { idle } = this.#choice;
    if (this.#stopped || idle === null) return;
    const left = this.#lastActive + idle * 60_000 - this.#tools.now();
    this.#timer = this.#tools.setTimer(() => void this.#check(), Math.max(0, left));
  }

  async #check() {
    this.#clear();
    if (this.#stopped) return;
    if (!this.#due()) return this.#schedule();
    await this.#attempt();
  }

  async #attempt(): Promise<void> {
    if (this.#locking || this.#stopped) return;
    this.#locking = true;
    const locked = await this.#tools.lock().catch(() => false);
    this.#locking = false;
    const again = this.#again;
    this.#again = false;
    if (locked || this.#stopped) {
      this.#owed = false;
      return;
    }
    if (again) return this.#attempt();
    // Kept open: the delay starts again, as on the web.
    this.#lastActive = this.#tools.now();
    this.#schedule();
  }
}

/** The account password typed, checked with the server, never the passphrase (`confirmNewPassphrase`). */
export const verifyPassword = (api: ApiClient) => (password: string) =>
  api.call(accountRoutes.reauthenticate, { body: { password } });

/** What a passphrase change came to. */
export type PassphraseChange<T> =
  | { outcome: 'changed'; changed: T }
  /**
   * The change went out and its answer was lost: it may have landed. The
   * vault stays open, and sending it again once online is safe, whichever
   * way it went, as on the web.
   */
  | { outcome: 'unknown' };

/**
 * Send a passphrase change made by `change`, through `api`, as the web's
 * passphrase form does: `sent` says whether the change itself went out,
 * rather than only the read before it, so a lost answer to it is told
 * apart from a failure before it.
 */
export async function sendPassphraseChange<T>(
  api: ApiClient,
  change: (tracked: ApiClient) => Promise<T>,
): Promise<PassphraseChange<T>> {
  let sent = false;
  const tracked: ApiClient = {
    ...api,
    call: ((route, input) => {
      if ((route as unknown) === vaultRoutes.replaceVault) sent = true;
      return api.call(route, input as never);
    }) as ApiClient['call'],
  };
  try {
    return { outcome: 'changed', changed: await change(tracked) };
  } catch (error) {
    if (sent && outcomeUnknown(error)) return { outcome: 'unknown' };
    throw error;
  }
}

/** A key change wasn't sent: the vault it was for locked, or began to. */
export class LockedMeanwhile extends Error {
  constructor() {
    super('The vault locked before the change was sent');
  }
}

/**
 * One open vault's key changes, such as a new passphrase (#1265): the one
 * owner of each change's request, from the moment it is sent until what it
 * came to is kept. A lock, by itself or by hand, never cuts one short, which
 * would lose the only word of which passphrase works: it holds the changes
 * (`hold`), so nothing not yet sent goes, and waits for the one in flight.
 * Only the request is guarded, never what comes before it, such as a
 * recent sign-in still being asked for: the lock goes on, and that change
 * is refused once it is ready to send (`LockedMeanwhile`).
 */
export class KeyChanges<Outcome> {
  #inFlight: Promise<Outcome> | null = null;
  #holds = 0;
  #closed = false;
  #listeners = new Set<() => void>();

  /**
   * Send a change, `request`, which also keeps what it came to: refused
   * while held, or with another in flight. What it answers is the change's
   * outcome, which a lock waiting for it is told.
   */
  async send(request: () => Promise<Outcome>): Promise<Outcome> {
    if (this.#closed || this.#holds > 0 || this.#inFlight) throw new LockedMeanwhile();
    const run = request();
    this.#inFlight = run;
    this.#tell();
    try {
      return await run;
    } finally {
      this.#inFlight = null;
      this.#tell();
    }
  }

  /** Whether a change is in flight. */
  sending = (): boolean => this.#inFlight !== null;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  /**
   * Hold the changes for a lock: nothing more is sent until `release`.
   * `settled` answers once the change in flight, if any, has ended, with
   * its outcome (null for none, or one that failed, which changed nothing).
   */
  hold(): { settled: Promise<Outcome | null>; release: () => void } {
    this.#holds += 1;
    let released = false;
    const run = this.#inFlight;
    return {
      settled: run
        ? run.then(
            (outcome) => outcome,
            () => null,
          )
        : Promise.resolve(null),
      release: () => {
        if (released) return;
        released = true;
        this.#holds -= 1;
      },
    };
  }

  /** The vault locked: nothing is sent from now on. */
  close() {
    this.#closed = true;
  }

  #tell() {
    for (const listener of this.#listeners) listener();
  }
}

/** Why a passphrase change didn't happen, for the words to say. Nothing changed in any of these. */
export function passphraseFailure(error: unknown): 'stale' | 'signedOut' | 'other' {
  if (error instanceof ApiError && error.code === 'stale-vault-version') return 'stale';
  if (error instanceof ApiError && error.status === 401) return 'signedOut';
  return 'other';
}
