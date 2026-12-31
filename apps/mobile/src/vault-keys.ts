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
import type { KeysNews } from './unlock';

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

/**
 * How long a lock on leaving the app waits for the server (#1910): longer
 * than a save takes on a working connection, and short enough that the
 * lock is done before Android freezes the app, some ten seconds after it
 * was left, when nothing here runs.
 */
export const AWAY_WAIT_MS = 5_000;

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
  /**
   * Where no timer runs in the background, as on Android, one that does,
   * and what ends the lock's wait for the server (`Connection.giveUp`).
   */
  away?: { timer(run: () => void, ms: number): () => void; giveUp(): void } | undefined;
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
  /** The app is in the background, left with the lock on leaving on. */
  #left = false;
  /** Ends the wait set as the app was left (`#limit`). */
  #unlimit: () => void = () => {};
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

  /** Whether the delay passed with nobody using the app: what they do next locks it. */
  overdue = (): boolean => !this.#stopped && this.#due();

  /** The app went to the background, or came back to the front: React Native's `AppState`. */
  appState(state: string) {
    if (this.#stopped) return;
    if (state === 'background') {
      if (this.#choice.background) {
        this.#owed = true;
        this.#left = true;
        this.#limit();
        void this.#attempt();
      }
      return;
    }
    if (state !== 'active') return;
    this.#left = false;
    this.#unlimit();
    if (this.#locking) this.#again = this.#owed || this.#due();
    else if (this.#owed || this.#due()) void this.#attempt();
    else this.#schedule();
  }

  /** The vault locked, or the panel went: nothing more is done. */
  stop() {
    this.#stopped = true;
    this.#unlimit();
    this.#clear();
  }

  /**
   * While the app is away and a lock settles, the server is given up each
   * `AWAY_WAIT_MS`: more than once, as replaced keys on their way aren't
   * ended so, and what follows may wait again.
   */
  #limit() {
    this.#unlimit();
    const { away } = this.#tools;
    if (!away) return;
    this.#unlimit = away.timer(() => {
      away.giveUp();
      this.#limit();
    }, AWAY_WAIT_MS);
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
    this.#unlimit();
    const again = this.#again;
    this.#again = false;
    if (locked || this.#stopped) {
      this.#owed = false;
      return;
    }
    if (again) {
      // Left again meanwhile: this try is limited too.
      if (this.#left) this.#limit();
      return this.#attempt();
    }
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

/**
 * A passphrase change this phone sent and had no answer to, for as long as
 * the app runs. Whether it landed is unknown until the server shows whether
 * the vault moved. That it was this phone's is kept past that, until the
 * vault opens online: offline the one kept still opens with the passphrase
 * from before, and the server shows it moved once more (#1936).
 */
export class UnansweredChange {
  #unknown = false;
  #ours = false;

  /** Nobody can tell which passphrase the server takes: the locked screen says so. */
  get unknown(): boolean {
    return this.#unknown;
  }

  /** The vault locked, with a change nobody can tell of (`unknown`) or none. */
  locked(unknown: boolean): void {
    this.#unknown = unknown;
    if (unknown) this.#ours = true;
  }

  /** The server showed that the vault moved. Whether this phone may have moved it. */
  moved(): boolean {
    this.#unknown = false;
    return this.#ours;
  }

  /** The vault opened online, or its passphrase or keys changed with an answer. */
  settled(): void {
    this.#unknown = false;
    this.#ours = false;
  }
}

/**
 * What the locked screen says once the server showed that the vault an
 * offline unlock opened has moved since. Another device is named only where
 * this phone knows of no change of its own: a passphrase change it had no
 * answer to (`ours`, `UnansweredChange`), or keys it replaced (`news`), is
 * most likely what moved it (#1936). Should another device have changed the
 * passphrase after all, what is said still holds: the server's vault opens
 * with the new one alone.
 */
export function movedNotice(
  news: KeysNews,
  ours: boolean,
): 'keysRollback' | 'lockedReplaced' | 'lockedChanged' | 'changedElsewhere' {
  if (news === 'substituted') return 'keysRollback';
  if (news === 'replacedHere') return 'lockedReplaced';
  return ours ? 'lockedChanged' : 'changedElsewhere';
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
 * for the one in flight. Only as the app is left on Android does the wait
 * end sooner, for a new passphrase (`AWAY_WAIT_MS`): the lock then says
 * nobody can tell. Only the write is guarded, never what comes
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
  /** What the last write came to, for as long as the person may not know it (`keep`). */
  #unseen: { outcome: Outcome; until: 'seen' | 'later' } | null = null;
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

  /**
   * Keep what a write came to for a later lock or Sign out to say (#1323),
   * as it is said only under You, where the person may never go: until
   * they have used the app with it on screen (`seen`), or, for one that
   * can't be told, until a later change says.
   */
  keep(outcome: Outcome, until: 'seen' | 'later') {
    this.#unseen = { outcome, until };
  }

  /** The person used the app with what the last write came to on screen. */
  seen() {
    if (this.#unseen?.until === 'seen') this.#unseen = null;
  }

  /** A later change says what opens the vault, or that nobody can tell: what was kept no longer does. */
  forget() {
    this.#unseen = null;
  }

  /** What `keep` kept, if it is still to be said; null for nothing. */
  unseen = (): Outcome | null => this.#unseen?.outcome ?? null;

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

  /** What the last change came to, if Sign out must still say it (`KeyChanges.keep`). */
  unseen = (): unknown => this.#changes?.unseen() ?? null;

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
