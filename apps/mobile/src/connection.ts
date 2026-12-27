import { ApiError, noAnswer } from '@wikistow/client/api';

// Whether the server answers (ADR 0009, decision 4), as the browser tells
// (`packages/ui/src/data/connection.ts`): offline from the first request
// that gets no answer, online again at the first answer. A request that goes
// on failing while the server answers others is its own failure. Offline, the app
// shows what the phone kept, and asks the server every 30 seconds, and each
// time the person comes back to the app, whether it is back.

/** Online, or offline since a request got no answer: `heardAt` is when the server last answered. */
export type ConnectionState = { online: true } | { online: false; heardAt: Date | null };

/** How often an offline app asks the server whether it is back. */
export const PROBE_MS = 30_000;

/**
 * How lately the server must have answered for a request that was failing
 * already to be taken as failing by itself (`#failsAlone`): longer than
 * between two of the loads that ask for it again (`onAskAgain`).
 */
const ANSWERING_MS = 2 * PROBE_MS;

/** A request on its way: `sent` in turn, and whether one sent after it was answered first. */
type Asking = { request: string; sent: number; overtaken: boolean };

/**
 * What kind of request it is: its method and path, with the query and any
 * ID left out, so that one page's failing is the next page's too.
 */
const kindOf = (request: string): string =>
  request.replace(/[?#].*$/s, '').replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, ':id');

/** A request's method, path and query, without the server's address. */
function requestOf(input: string | URL | Request, init?: RequestInit): string {
  const asked = typeof input === 'object' && 'url' in input ? input : null;
  const address = typeof input === 'string' ? input : 'url' in input ? input.url : input.href;
  const path = address.replace(/^\w+:\/\/[^/?#]*/, '');
  return `${(init?.method ?? asked?.method ?? 'GET').toUpperCase()} ${path}`;
}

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
  // The requests last answered with a 5xx, until each is answered otherwise, by when it was sent.
  #failing = new Map<string, number>();
  #asking = new Set<Asking>();
  #sent = 0;
  #askAgain = new Set<() => void>();
  #againTimer: ReturnType<typeof setTimeout> | null = null;
  // Whether another failed since that timer was set.
  #failedSince = false;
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
    // After a silence, as an outage, what failed before says nothing now.
    if (this.#heardAt && !this.#answering()) this.#failing.clear();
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
    // Coming back loads everything again, what failed alone included.
    this.#stopAskingAgain();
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
    this.#stopAskingAgain();
    this.#listeners.clear();
    this.#askAgain.clear();
  }

  /**
   * Tells `listener`, `PROBE_MS` after a request failed by itself while the
   * app stayed online (`watch`). Whatever tries again on coming back online
   * listens here too, as it doesn't come back then: what's shown, the
   * changes waiting to be sent, and an editor's save.
   */
  onAskAgain(listener: () => void): () => void {
    this.#askAgain.add(listener);
    return () => void this.#askAgain.delete(listener);
  }

  #stopAskingAgain() {
    if (this.#againTimer !== null) clearTimeout(this.#againTimer);
    this.#againTimer = null;
    this.#failedSince = false;
  }

  /**
   * A request failed by itself: asked for again in `PROBE_MS`. One that
   * fails while that waits is asked for once more after: what asks may
   * still be at the read that failed, and let this one by.
   */
  #askLater() {
    if (!this.#state.online || this.#stopped) return;
    if (this.#againTimer !== null) {
      this.#failedSince = true;
      return;
    }
    this.#againTimer = setTimeout(() => {
      const more = this.#failedSince;
      this.#stopAskingAgain();
      for (const listener of [...this.#askAgain]) listener();
      if (more) this.#askLater();
    }, PROBE_MS);
  }

  /** Whether the server answered something lately. */
  #answering = (): boolean =>
    this.#heardAt !== null && Math.abs(Date.now() - this.#heardAt.getTime()) < ANSWERING_MS;

  /** The server answered `asked`: it, and any sent before it, no longer say that it fails. */
  #answered(asked: Asking) {
    if ((this.#failing.get(asked.request) ?? 0) < asked.sent) this.#failing.delete(asked.request);
    for (const each of this.#asking) {
      if (each.request === asked.request && each.sent < asked.sent) each.overtaken = true;
    }
  }

  /**
   * Notes that `asked` got a 5xx, and says whether it fails by itself: it,
   * or one of its kind, was failing already, and the server answers others.
   * Going offline for it each time would load everything again at the next
   * answer, this request among it, without end (#1688). One answered since
   * says nothing of that.
   */
  #failsAlone(asked: Asking): boolean {
    if (asked.overtaken) return false;
    const kind = kindOf(asked.request);
    const known = [...this.#failing.keys()].some((each) => kindOf(each) === kind);
    this.#failing.set(asked.request, Math.max(asked.sent, this.#failing.get(asked.request) ?? 0));
    return known && this.#answering();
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
   * answer from a proxy for a server that is down is none, but for a
   * request that fails while the server answers others (`#failsAlone`):
   * that is its own failure, and is asked for again later. Headers alone
   * don't bring it back online, as they can come and then nothing: the
   * parts of a body do (`answerWithin`'s `heard`), and the probe.
   */
  watch(send: typeof fetch): typeof fetch {
    return async (input, init) => {
      // As the app stood when it was sent: a request from before it came
      // back online says nothing of the server now.
      const since = this.#turns;
      this.#sent += 1;
      const asked = { request: requestOf(input, init), sent: this.#sent, overtaken: false };
      this.#asking.add(asked);
      let answer: Response;
      try {
        answer = await send(input, init);
      } catch (error) {
        if (unanswered(error, init?.signal)) this.lost(since);
        throw error;
      } finally {
        this.#asking.delete(asked);
      }
      if (fromServer(answer)) this.#answered(asked);
      else if (this.#failsAlone(asked)) this.#askLater();
      else this.lost(since);
      return answer;
    };
  }
}
