import { ApiError, noAnswer } from '@wikistow/client/api';
import type { Waits } from './deadline';

// Whether the server answers (ADR 0009, decision 4), as the browser tells
// (`packages/ui/src/data/connection.ts`): offline from the first request
// that gets no answer, online again at the first answer. A 5xx may be that
// request's own failure, so the server is asked first. Offline, the app
// shows what the phone kept, and asks the server every 30 seconds, and each
// time the person comes back to the app, whether it is back.

/** Online, or offline since a request got no answer: `heardAt` is when the server last answered. */
export type ConnectionState = { online: true } | { online: false; heardAt: Date | null };

/** How often an offline app asks the server whether it is back. */
export const PROBE_MS = 30_000;

/** The longest wait before a request that keeps failing by itself is asked for again (`onAskAgain`). */
export const LONGEST_AGAIN_MS = 5 * 60_000;

/**
 * Whether `answer` says the server is there. A 5xx doesn't: a proxy's page
 * for a server behind it that is down (Cloudflare's 521 to 530 among them),
 * a gateway's JSON error, or WikiStow failing; whichever it is, the app
 * shows what's kept, and the account check finds the server again.
 */
const fromServer = (answer: Response): boolean => answer.status < 500;

/**
 * Whether a call failed for want of the server, as the connection takes it
 * (`fromServer`): no answer, or any 5xx, WikiStow's own among them. Then
 * what's kept stands in, as for no answer at all.
 */
export const noWord = (error: unknown): boolean =>
  noAnswer(error) || (error instanceof ApiError && error.status >= 500);

/**
 * Whether a request that failed with `error` got no answer: no connection,
 * or given up for want of one (a `TimeoutError`). A request the app gave up
 * itself, as when the vault locks, says nothing of the server.
 */
function unanswered(error: unknown, signal: AbortSignal | null | undefined): boolean {
  if (error instanceof Error && error.name === 'TimeoutError') return true;
  if (signal?.reason instanceof Error && signal.reason.name === 'TimeoutError') return true;
  return !signal?.aborted;
}

export class Connection {
  #state: ConnectionState;
  #heardAt: Date | null = null;
  #listeners = new Set<() => void>();
  #probe: (() => Promise<boolean>) | null = null;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #checking: Promise<void> | null = null;
  // Asks only whether the server is there, changing nothing (`#doubted`).
  #answers: (() => Promise<boolean>) | null = null;
  // The turn in which the server is asked so now, if it is.
  #doubting: number | null = null;
  // How many answers were heard.
  #answered = 0;
  // What asks again for requests that failed by themselves, and when.
  #askAgain = new Set<() => void>();
  #againTimer: ReturnType<typeof setTimeout> | null = null;
  #pause = PROBE_MS;
  #askedAt = -Infinity;
  // Whether something failed by itself while that waited.
  #failedSince = false;
  #stopped = false;
  // The requests under way that `answerWithin` waits for.
  #waiting = new Set<Waits>();
  // How many times the app went offline or came back online: a request
  // from before the last time says nothing of the server now.
  #turns = 0;

  /** Starts online unless told it opened offline. */
  constructor({ online = true }: { online?: boolean } = {}) {
    this.#state = online ? { online: true } : { online: false, heardAt: null };
  }

  get = (): ConnectionState => this.#state;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  #set(next: ConnectionState) {
    this.#state = next;
    for (const listener of this.#listeners) listener();
  }

  /**
   * The server answered: online. `since`, `now()` as the request that
   * heard it began: one from before the app went offline brings it back no
   * more than one from before it came back takes it offline, so a part of
   * an outage can't toss it to and fro. The account check, which asks
   * afresh, gives none.
   */
  heard(since?: number): boolean {
    if (since !== undefined && since !== this.#turns) return false;
    this.#heardAt = new Date();
    this.#answered += 1;
    if (this.#state.online) return true;
    this.#turns += 1;
    this.#stopProbing();
    this.#set({ online: true });
    return true;
  }

  /** How many times the app went offline or came back so far, for `heard` and `lost`. */
  now = (): number => this.#turns;

  /**
   * A request got no answer: offline until one does, asking every
   * `PROBE_MS`. `since`, `now()` at the request's last word from the
   * server: one from before the app last came back online says nothing.
   */
  lost(since?: number): void {
    if (since !== undefined && since !== this.#turns) return;
    this.#goOffline(PROBE_MS);
  }

  waits(request: Waits): () => void {
    this.#waiting.add(request);
    return () => void this.#waiting.delete(request);
  }

  /**
   * Waits for the server no longer, as the app is left and the vault is to
   * lock (#1910): every request that waits is given up as its own deadline
   * would, and the app is offline, so what is saved next goes into this
   * phone's queue. With `overdue`, only those past their deadline, which
   * Android runs no timer for in the background.
   */
  giveUp({ overdue }: { overdue: boolean }): void {
    const now = Date.now();
    for (const request of [...this.#waiting]) {
      const due = request.due();
      if (due !== null && (!overdue || due <= now)) request.giveUp();
    }
    if (!overdue) this.lost();
  }

  /** Offline, asking the server whether it is back in `wait`, then every `PROBE_MS`. */
  #goOffline(wait: number): void {
    if (!this.#state.online || this.#stopped) return;
    this.#turns += 1;
    // Coming back loads everything again, what failed by itself included.
    this.#stopAskingAgain();
    this.#set({ online: false, heardAt: this.#heardAt });
    this.#startProbing(wait);
  }

  /**
   * How to ask the server whether it answers: true if it did. The probe
   * says it heard the server itself (`heard`), the moment the answer comes:
   * this doesn't say so again later, after the connection may have gone.
   * `answers` only says whether the server is there, for a request that got
   * a 5xx while online (`#doubted`): without it, a 5xx is no answer.
   */
  setProbe(probe: () => Promise<boolean>, answers?: () => Promise<boolean>): void {
    this.#probe = probe;
    this.#answers = answers ?? null;
    if (!this.#state.online) this.#startProbing();
  }

  /** Offline, ask the server now, as when the person comes back or asks to try again. */
  check(): Promise<void> {
    if (this.#state.online || !this.#probe || this.#stopped) return Promise.resolve();
    const probe = this.#probe;
    this.#checking ??= probe()
      .then(() => {})
      .catch(() => {})
      .finally(() => {
        this.#checking = null;
      });
    return this.#checking;
  }

  /**
   * A request got a 5xx: the server may be down behind a proxy, or that
   * request alone fails. The server is asked, once for all that fail
   * meanwhile: with no answer the app is offline; else it stays online, and
   * what failed is asked for again later (`onAskAgain`). Going offline for
   * it would bring the app back at the next answer, which loads everything
   * again, this request among it, without end (#1688).
   */
  async #doubted(since: number): Promise<void> {
    if (since !== this.#turns || !this.#state.online || this.#stopped) return;
    if (!this.#answers) return this.lost(since);
    if (this.#doubting === since) return;
    this.#doubting = since;
    const began = Date.now();
    try {
      for (let tries = 1; ; tries += 1) {
        const before = this.#answered;
        const answered = await this.#answers().catch(() => false);
        // The app went or came back meanwhile: this says nothing of now.
        if (since !== this.#turns || this.#stopped) return;
        if (answered) {
          this.heard(since);
          return this.#askLater();
        }
        // Something else was answered since it was asked: asked once more.
        // Offline, it is found again as soon as if it had gone at the 5xx.
        if (before === this.#answered || tries === 2)
          return this.#goOffline(Math.max(0, PROBE_MS - (Date.now() - began)));
      }
    } finally {
      if (this.#doubting === since) this.#doubting = null;
    }
  }

  /**
   * Asks again for what failed by itself after a pause, twice as long each
   * time something fails again soon after, so what is slow to load gets to.
   * What fails while that waits is asked for once more after: it may still
   * be failing as the first comes, as a save whose answer is being read.
   */
  #askLater(): void {
    if (!this.#state.online || this.#stopped) return;
    if (this.#againTimer !== null) {
      this.#failedSince = true;
      return;
    }
    const again = Date.now() - this.#askedAt < this.#pause;
    this.#pause = again ? Math.min(this.#pause * 2, LONGEST_AGAIN_MS) : PROBE_MS;
    this.#againTimer = setTimeout(() => {
      const more = this.#failedSince;
      this.#stopAskingAgain();
      this.#askedAt = Date.now();
      for (const listener of [...this.#askAgain]) listener();
      if (more) this.#askLater();
    }, this.#pause);
  }

  #stopAskingAgain(): void {
    if (this.#againTimer !== null) clearTimeout(this.#againTimer);
    this.#againTimer = null;
    this.#failedSince = false;
  }

  /**
   * Tells `listener` when to ask again for what failed by itself while the
   * app stayed online (`#doubted`). Whatever tries again on coming back
   * online listens here too, as the app doesn't come back then: what's
   * shown, the changes waiting to be sent, and an editor's save.
   */
  onAskAgain(listener: () => void): () => void {
    this.#askAgain.add(listener);
    return () => void this.#askAgain.delete(listener);
  }

  /** Nothing more is asked or told: the session it is for is over. */
  stop(): void {
    this.#stopped = true;
    this.#stopProbing();
    this.#stopAskingAgain();
    this.#listeners.clear();
    this.#askAgain.clear();
  }

  #startProbing(wait = PROBE_MS) {
    if (this.#timer !== null || !this.#probe || this.#stopped) return;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      this.#startProbing();
      void this.check();
    }, wait);
  }

  #stopProbing() {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
  }

  /**
   * `send`, telling this connection of each request that got no answer. A
   * 5xx may be a proxy's, for a server that is down: the server is asked
   * (`#doubted`), which the request doesn't wait for. Headers alone
   * don't bring it back online, as they can come and then nothing: the
   * parts of a body do (`answerWithin`'s `heard`), and the probe.
   */
  watch(send: typeof fetch): typeof fetch {
    return async (input, init) => {
      // As the app stood when it was sent: a request from before it came
      // back online says nothing of the server now.
      const since = this.#turns;
      let answer: Response;
      try {
        answer = await send(input, init);
      } catch (error) {
        if (unanswered(error, init?.signal)) this.lost(since);
        throw error;
      }
      if (!fromServer(answer)) void this.#doubted(since);
      return answer;
    };
  }
}
