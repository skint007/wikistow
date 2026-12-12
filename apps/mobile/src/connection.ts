import { ApiError, noAnswer } from '@wikistow/client/api';

// Whether the server answers (ADR 0009, decision 4), as the browser tells
// (`packages/ui/src/data/connection.ts`): offline from the first request
// that gets no answer, online again at the first answer. Offline, the app
// shows what the phone kept, and asks the server every 30 seconds, and each
// time the person comes back to the app, whether it is back.

/** Online, or offline since a request got no answer: `heardAt` is when the server last answered. */
export type ConnectionState = { online: true } | { online: false; heardAt: Date | null };

/** How often an offline app asks the server whether it is back. */
export const PROBE_MS = 30_000;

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
  #timer: ReturnType<typeof setInterval> | null = null;
  #checking: Promise<void> | null = null;
  #stopped = false;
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
    if (!this.#state.online || this.#stopped) return;
    this.#turns += 1;
    this.#set({ online: false, heardAt: this.#heardAt });
    this.#startProbing();
  }

  /**
   * How to ask the server whether it answers: true if it did. The probe
   * says it heard the server itself (`heard`), the moment the answer comes:
   * this doesn't say so again later, after the connection may have gone.
   */
  setProbe(probe: () => Promise<boolean>): void {
    this.#probe = probe;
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

  /** Nothing more is asked or told: the session it is for is over. */
  stop(): void {
    this.#stopped = true;
    this.#stopProbing();
    this.#listeners.clear();
  }

  #startProbing() {
    if (this.#timer !== null || !this.#probe || this.#stopped) return;
    this.#timer = setInterval(() => void this.check(), PROBE_MS);
  }

  #stopProbing() {
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#timer = null;
  }

  /**
   * `send`, telling this connection of each request that got no answer. An
   * answer from a proxy for a server that is down is none. Headers alone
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
      if (!fromServer(answer)) this.lost(since);
      return answer;
    };
  }
}
