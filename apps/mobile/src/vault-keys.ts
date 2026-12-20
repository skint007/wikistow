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
 *
 * On Android the system's file and photo pickers are other apps' screens,
 * so opening one sends the app to the background (#1378). While a picker
 * the app opened itself is open (`ownPicker`), going to the background
 * isn't leaving; the phone's own signs of leaving (`left`), its task hidden
 * by another app, Home, Recents or the screen going off, or too long away,
 * still lock then.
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
  /** The app's own pickers open. */
  #picks = new Set<symbol>();
  /** In the background while one of those pickers was open: not leaving, unless the phone says so. */
  #inPicker = false;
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

  /**
   * A picker of the app's own opens: until it settles, the app going to the
   * background isn't leaving, only the phone's signs are (`left`). Answers
   * what to call once the pick settles.
   */
  ownPicker(): () => void {
    const pick = Symbol('pick');
    if (!this.#stopped) this.#picks.add(pick);
    return () => void this.#picks.delete(pick);
  }

  /**
   * The phone says the person is leaving the app: its task hidden by
   * another app or the screen (`hidden`), the app away in a picker too long
   * (`long`), the screen gone off (`screenOff`), or Home, Recents or
   * another of the system's keys. Locks as leaving does, when chosen, while
   * the app is away in a picker or one of its own pickers is open; in front,
   * going to the background says so anyway. The screen going off always
   * counts, even as a sign that comes late.
   */
  left(reason: string) {
    if (this.#stopped || !this.#choice.background) return;
    if (reason !== 'screenOff' && !this.#inPicker && this.#picks.size === 0) return;
    this.#inPicker = false;
    this.#owed = true;
    void this.#attempt();
  }

  /** The app went to the background, or came back to the front: React Native's `AppState`. */
  appState(state: string) {
    if (this.#stopped) return;
    if (state === 'background') {
      // For a picker of its own, as Android's cropper after its photo picker too.
      if (this.#picks.size > 0) {
        this.#inPicker = true;
        return;
      }
      if (this.#choice.background) {
        this.#owed = true;
        void this.#attempt();
      }
      return;
    }
    if (state !== 'active') return;
    // Back in front: going to the background counts again once no picker is open.
    this.#inPicker = false;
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
 * apart from a failure before it. `writing` runs just before the change
 * itself goes, and may refuse it by throwing: nothing is written then.
 */
export async function sendPassphraseChange<T>(
  api: ApiClient,
  change: (tracked: ApiClient) => Promise<T>,
  writing: () => void = () => {},
): Promise<PassphraseChange<T>> {
  let sent = false;
  const tracked: ApiClient = {
    ...api,
    call: ((route, input) => {
      if ((route as unknown) === vaultRoutes.replaceVault) {
        writing();
        sent = true;
      }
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
 * owner of each change, and of its write once that goes, until what it came
 * to is kept. A lock, by itself or by hand, and signing out never cut a
 * write short, which would lose the only word of which passphrase works:
 * they hold the changes (`hold`), so no write not yet sent goes, and wait
 * for the one in flight. Only the write is guarded, never what comes
 * before it, such as reading the vault or a recent sign-in still being
 * asked for: the lock goes on, and that change is refused at the moment it
 * would write (`LockedMeanwhile`).
 */
export class KeyChanges<Outcome> {
  /** The change under way, from its first read. */
  #running: Promise<Outcome> | null = null;
  /** Whether its write went out: only then does a hold wait for it. */
  #written = false;
  #holds = 0;
  #closed = false;
  /**
   * What the last write came to, if a hold waited for it: kept for the next
   * lock until a later write ends, whose outcome the person sees instead.
   */
  #waited: Outcome | null = null;
  #listeners = new Set<() => void>();

  /**
   * Run a change, `request`, which also keeps what it came to. It calls
   * `writing` just before its write goes, which throws `LockedMeanwhile`
   * while the changes are held. Refused at once while held, or with
   * another under way. What it answers is the change's outcome.
   */
  async send<Own extends Outcome>(request: (writing: () => void) => Promise<Own>): Promise<Own> {
    if (this.#closed || this.#holds > 0 || this.#running) throw new LockedMeanwhile();
    let settle!: { resolve: (outcome: Outcome) => void; reject: (error: unknown) => void };
    const running = new Promise<Outcome>((resolve, reject) => {
      settle = { resolve, reject };
    });
    // Only a hold waits on it; one that failed is no hold's error.
    running.catch(() => {});
    this.#running = running;
    // Under way from here: Sign out shows it is waiting.
    this.#tell();
    const writing = () => {
      if (this.#closed || this.#holds > 0 || this.#running !== running) throw new LockedMeanwhile();
      this.#written = true;
      this.#tell();
    };
    try {
      const outcome = await request(writing);
      settle.resolve(outcome);
      return outcome;
    } catch (error) {
      settle.reject(error);
      throw error;
    } finally {
      // A later write's outcome is the person's to see: an earlier one a
      // lock waited for is no longer the lock's to say. A hold waiting on
      // this one sets it again, after this.
      if (this.#written) this.#waited = null;
      this.#running = null;
      this.#written = false;
      this.#tell();
    }
  }

  /** Whether a change is under way, from its first read until what it came to is kept. */
  running = (): boolean => this.#running !== null;

  /** Whether a change's write is in flight. */
  writing = (): boolean => this.#running !== null && this.#written;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  /**
   * Hold the changes: no write goes until `release`. `settled` answers once
   * the write in flight, if any, has ended, with its outcome (null for none,
   * or one that failed, which changed nothing). A change still reading is
   * not waited for: it is refused as it comes to write.
   */
  hold(): { settled: Promise<Outcome | null>; release: () => void } {
    this.#holds += 1;
    let released = false;
    const run = this.#written ? this.#running : null;
    return {
      settled: run
        ? run.then(
            (outcome) => (this.#waited = outcome),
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

  /**
   * What the last write a hold waited for came to, even if that hold's lock
   * didn't happen, as when an editor's text couldn't be saved: the next
   * lock still says it. Null for none.
   */
  waited = (): Outcome | null => this.#waited;

  /** The vault locked: nothing is sent from now on. */
  close() {
    this.#closed = true;
  }

  #tell() {
    for (const listener of this.#listeners) listener();
  }
}

/**
 * The open vault's key changes, as signing out sees them: whichever
 * `KeyChanges` the vault open now has, or none. Sign out never meets a
 * change under way: it is busy while one runs, and once pressed it holds
 * the changes, so none starts while the person is asked about unsaved work.
 */
export class OpenKeyChanges {
  #changes: KeyChanges<unknown> | null = null;
  #stop: (() => void) | null = null;
  #listeners = new Set<() => void>();

  /** The vault opened with `changes`, or locked (null). */
  use(changes: KeyChanges<unknown> | null) {
    this.#stop?.();
    this.#changes = changes;
    this.#stop = changes?.subscribe(() => this.#tell()) ?? null;
    this.#tell();
  }

  /** Whether a change is under way: Sign out waits, busy. */
  busy = (): boolean => this.#changes?.running() ?? false;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  /**
   * Sign out was pressed: hold the changes until it goes, or `release` if
   * the person stays. Null while a change is under way, which it waits for.
   */
  holdForLeaving(): (() => void) | null {
    if (this.busy()) return null;
    return this.#changes?.hold().release ?? (() => {});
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
