// The settings that follow the person's account (`account-settings.ts`), for
// one session: read from its contacts record, changed here at once, and sent
// when the server answers (protocol section 8.6, **Account settings**). A
// change waits sealed on the device until the session's record holds it, so
// one whose answer was lost is sent again, and is applied once.
import {
  accountSettingsIn,
  FavouritesFull,
  holdsChange,
  MAX_FAVOURITES,
  placed,
  withAccountSettings,
  type AccountSettings,
  type AccountSettingsChange,
  NumberedChange,
} from '../account-settings.ts';
import { noAnswer, refusedForNow, ApiError, type ApiClient } from '../api/client.ts';
import type { PrivateContacts } from '../contacts.ts';
import { CryptoError } from '../errors.ts';
import { newId } from '../ids.ts';
import { dropSettings, keepSetting, waitingSettings } from '../kept-settings.ts';
import { inTurn, keptSealer, type KeptStore } from '../kept-store.ts';
import { sendLaterDeadline } from '../send-later.ts';
import { READ_AGAIN_MS } from '../unread-changes.ts';
import { writeContacts, type ContactsBook } from './contacts.ts';
import {
  onSessionClosed,
  readNewerContacts,
  takeWritten,
  watchContacts,
  type ClientContext,
} from './session.ts';

/** The settings as this device shows them. The same object until something changes. */
export type AccountSettingsNow = AccountSettings & {
  /** Whether a change made on this device waits to be sent. */
  waiting: boolean;
  /**
   * Whether what waits on this device was read yet: until then these are
   * the record's alone, as for a moment after an unlock.
   */
  ready: boolean;
};

/**
 * How a send ended: all sent, or nothing to send; no answer; failed another
 * way; or to be sent in `later` milliseconds.
 */
export type SettingsSent = 'sent' | 'offline' | 'failed' | { later: number };

/** How long after a change it is sent, so a few in a row, as a list put in order, go as one version. */
const SEND_AFTER_MS = 2_000;
// How long until a send that failed goes again, doubled each time in a row.
const AGAIN_MS = 30_000;
const LONGEST_MS = 10 * 60 * 1000;
// A request not answered in full by then is given up. It is safe to send again.
const REQUEST_MS = 60_000;
// How long keys being replaced wait for a write under way before it is given up.
const HOLD_MS = 5_000;
// How often one send takes up the record again after losing a race.
const ATTEMPTS = 3;

const sessions = new WeakMap<ClientContext['contacts'], SessionSettings>();

/**
 * This session's account settings: the same object each time. Ask for them
 * with the session itself, not a copy of it. A person's own session only.
 */
export function accountSettings(ctx: ClientContext): SessionSettings {
  if (ctx.agent) throw new CryptoError('malformed', 'Agents have no account settings');
  let settings = sessions.get(ctx.contacts);
  if (!settings) {
    settings = new SessionSettings(ctx);
    sessions.set(ctx.contacts, settings);
  }
  return settings;
}

type Seen = { version: number; own: PrivateContacts };
const seenIn = ({ mark, payloads }: ContactsBook): Seen => ({
  version: mark?.version ?? 0,
  own: payloads.private,
});

export class SessionSettings {
  readonly #ctx: ClientContext;
  // Where changes wait, or null on a device that keeps nothing (`change`).
  readonly #store: Pick<KeptStore, 'queue' | 'queueExclusive'> | null;
  readonly #sealer: ReturnType<typeof keptSealer>;
  // This session's changes are numbered under an ID of its own (`NumberedChange`).
  readonly #sender = newId(NumberedChange.shape.sender);
  #seq = 0;
  // One at a time, for a session with no store.
  readonly #direct = inTurn();
  // The newest record this session knows of, taken as its own or not.
  #seen: Seen;
  #waiting: NumberedChange[] = [];
  // Sent by another tab, in a version not seen here yet: shown until it is.
  #landed: NumberedChange[] = [];
  #ready: boolean;
  #now: AccountSettingsNow;
  readonly #listeners = new Set<() => void>();
  readonly #keptListeners = new Set<() => void>();
  readonly #wakes = new Set<() => void>();
  // Writes of the record under way.
  readonly #writes = new Set<Promise<void>>();
  #sending: Promise<SettingsSent> | null = null;
  readonly #held = sendLaterDeadline();
  #unconfirmed: boolean;
  #closed = false;
  readonly #requests = new Set<AbortController>();
  #readAgain: ReturnType<typeof setTimeout> | undefined;

  constructor(ctx: ClientContext) {
    this.#ctx = ctx;
    this.#store = ctx.keptContent?.store ?? null;
    this.#sealer = keptSealer(ctx);
    this.#seen = seenIn(ctx.contacts.book);
    this.#unconfirmed = ctx.unconfirmed !== undefined;
    this.#ready = this.#store === null;
    this.#now = this.#worked();
    const unwatch = watchContacts(ctx, () => {
      // Read back online, it is what the server has, after a restore too.
      const confirmed = this.#unconfirmed && !ctx.unconfirmed;
      if (confirmed) this.#unconfirmed = false;
      this.#observe(ctx.contacts.book, confirmed);
    });
    onSessionClosed(ctx, () => {
      this.#closed = true;
      unwatch();
      this.#listeners.clear();
      this.#keptListeners.clear();
      this.#wakes.clear();
      clearTimeout(this.#readAgain);
      for (const request of this.#requests) request.abort();
    });
    void this.heard();
  }

  /** The settings now, changes made here included. */
  get(): AccountSettingsNow {
    return this.#now;
  }

  /** Call `listener` each time `get` answers something else; returns the way to stop. */
  subscribe(listener: () => void): () => void {
    const own = () => listener();
    this.#listeners.add(own);
    return () => void this.#listeners.delete(own);
  }

  /**
   * Make `change`. Resolved, it shows here and is kept on this device to be
   * sent, offline or not; one that would change nothing is let go. Fails
   * with nothing changed: `FavouritesFull`, or this device couldn't keep it.
   * A session that keeps nothing on the device sends it at once instead, and
   * fails if the server doesn't take it.
   */
  async change(asked: AccountSettingsChange): Promise<void> {
    if (this.#closed) throw new Error('The session has ended');
    const store = this.#store;
    if (!store) {
      return this.#direct(async () => {
        const change = this.#wanted(asked);
        if (!change) return;
        if (this.#ctx.unconfirmed) throw new ApiError(0, 'network', 'No connection');
        await this.#write([change]);
      });
    }
    const kept = await store.queueExclusive(async () => {
      // On top of every change made before it, another tab's too.
      this.#take(await waitingSettings(store, this.#sealer));
      const change = this.#wanted(asked);
      if (!change) return false;
      this.#take(await keepSetting(store, this.#sealer, change));
      return true;
    });
    if (kept) for (const listener of [...this.#keptListeners]) listener();
  }

  // `asked` with its place and number, or null if it changes nothing of what shows now.
  #wanted(asked: AccountSettingsChange): NumberedChange | null {
    if (this.#closed) throw new Error('The session has ended');
    const { favourites, dailyNotes } = this.#now;
    const change = { sender: this.#sender, seq: this.#seq + 1, change: placed(asked, this.#now) };
    const after = accountSettingsIn(withAccountSettings(this.#shown(), { changes: [change] }));
    if (JSON.stringify(after) === JSON.stringify({ favourites, dailyNotes })) return null;
    const { length } = after.favourites;
    if (length > favourites.length && length > MAX_FAVOURITES) throw new FavouritesFull();
    // Used up even if the change isn't kept: never one number twice.
    this.#seq += 1;
    return change;
  }

  /**
   * Hear when the changes waiting on this device change, by this session:
   * for its other tabs to be told, which call `heard`.
   */
  onKept(listener: () => void): () => void {
    const own = () => listener();
    this.#keptListeners.add(own);
    return () => void this.#keptListeners.delete(own);
  }

  /**
   * Another tab changed what waits on this device, or sent it: read it
   * again, and after a while where that fails, offline too.
   */
  async heard(): Promise<void> {
    clearTimeout(this.#readAgain);
    try {
      await this.#read();
    } catch {
      if (this.#closed) return;
      // One set by another call meanwhile goes.
      clearTimeout(this.#readAgain);
      this.#readAgain = setTimeout(() => void this.heard(), READ_AGAIN_MS);
    }
    if (this.#landed.length > 0) await this.#refresh().catch(() => {});
  }

  /** Show what `book` holds, a newer record that was read but not taken (`readNewerContacts`). */
  observe(book: ContactsBook): void {
    this.#observe(book, false);
  }

  /**
   * Send what waits, soon after each change too, until the returned function
   * is called. Call it while the app is online and its session confirmed.
   */
  sendWhile(): () => void {
    let ended = false;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = sendLaterDeadline();
    const later = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => void run(), deadline.wait(ms));
    };
    const run = async () => {
      deadline.clear();
      const sent = await this.send();
      if (ended) return;
      if (typeof sent === 'object') {
        deadline.set(sent.later);
        later(sent.later);
      } else if (sent === 'sent') {
        failures = 0;
        // Made while it was under way.
        if (this.#now.waiting) later(SEND_AFTER_MS);
      } else {
        later(Math.min(AGAIN_MS * 2 ** failures++, LONGEST_MS));
      }
    };
    // Made here or in another tab, which may close before it sends it.
    const wake = () => later(SEND_AFTER_MS);
    this.#wakes.add(wake);
    void run();
    return () => {
      ended = true;
      this.#wakes.delete(wake);
      clearTimeout(timer);
    };
  }

  /** Send what waits now, once: `sendWhile` does. Never throws. */
  send(): Promise<SettingsSent> {
    this.#sending ??= this.#send()
      .catch((error: unknown): SettingsSent => {
        if (noAnswer(error)) return 'offline';
        if (refusedForNow(error) && error instanceof ApiError && error.retryAfterSeconds) {
          return { later: error.retryAfterSeconds * 1000 };
        }
        return 'failed';
      })
      .finally(() => {
        this.#sending = null;
      });
    return this.#sending;
  }

  /**
   * Send nothing for `ms`, once what is under way is over, or was given up
   * for want of an answer: while a write about keys needs the record to stay
   * as it is (`prepareRotation`).
   */
  async hold(ms: number): Promise<void> {
    this.#held.set(ms);
    const giveUp = setTimeout(() => {
      for (const request of this.#requests) request.abort();
    }, HOLD_MS);
    await Promise.allSettled([...this.#writes]);
    clearTimeout(giveUp);
  }

  async #send(): Promise<SettingsSent> {
    const store = this.#store;
    if (!store) return 'sent';
    if (this.#closed || this.#ctx.unconfirmed) return 'offline';
    await this.#read();
    if (this.#landed.length > 0) await this.#refresh();
    const changes = this.#waiting;
    if (changes.length === 0) return 'sent';
    await this.#write(changes);
    await store.queueExclusive(async () => {
      if (!this.#closed) this.#take(await dropSettings(store, this.#sealer, changes));
    });
    for (const listener of [...this.#keptListeners]) listener();
    return 'sent';
  }

  // Write `changes` as a version of their own, apart from the session's
  // writes about keys (`saveContacts`), which neither carry them nor wait for
  // their request. Done once the session's own record holds them.
  #write(changes: readonly NumberedChange[]): Promise<void> {
    const writing = this.#writeOnTop(changes).finally(() => this.#writes.delete(writing));
    this.#writes.add(writing);
    return writing;
  }

  async #writeOnTop(changes: readonly NumberedChange[]): Promise<void> {
    const ctx = this.#ctx;
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      const left = this.#held.wait(0);
      if (left > 0) {
        const retryAfterSeconds = left / 1000;
        throw new ApiError(429, 'rate-limited', 'Keys are being replaced', undefined, {
          retryAfterSeconds,
        });
      }
      const from = ctx.contacts.book;
      const written = await writeContacts(
        { api: this.#timed(ctx.api), installationId: ctx.installationId, identity: ctx.identity },
        from,
        [{ kind: 'account-settings', changes }],
        { unlessHeld: true },
      );
      this.#observe(written, false);
      const taken = await takeWritten(ctx, from, written);
      const { private: own } = ctx.contacts.book.payloads;
      if (taken || changes.every((change) => holdsChange(own, change))) return;
    }
    throw new CryptoError('contacts-unconfirmed', 'Contacts kept changing meanwhile');
  }

  // Each request given up after a while, or as the session closes.
  #timed(api: ApiClient): ApiClient {
    const call = async (...[route, input, options]: Parameters<ApiClient['call']>) => {
      const stop = new AbortController();
      const timer = setTimeout(() => stop.abort(), REQUEST_MS);
      this.#requests.add(stop);
      if (this.#closed) stop.abort();
      try {
        return await api.call(route, input, { ...options, signal: stop.signal });
      } catch (error) {
        if (stop.signal.aborted) {
          throw new ApiError(0, 'network', 'The server did not answer', undefined, {
            cause: error,
          });
        }
        throw error;
      } finally {
        clearTimeout(timer);
        this.#requests.delete(stop);
      }
    };
    return { ...api, call: call as ApiClient['call'] };
  }

  // The record as the server has it, for what another tab sent.
  async #refresh(): Promise<void> {
    const landed = this.#landed;
    if (this.#ctx.unconfirmed) return;
    const book = await readNewerContacts(this.#ctx);
    // Read since they landed, the record holds them, or what came after them.
    this.#landed = this.#landed.filter((change) => !landed.includes(change));
    if (book) this.#observe(book, false);
    this.#tell();
  }

  // What waits on this device, read afresh: in turn with what writes it, so
  // a read never brings back what was there before a change made meanwhile.
  async #read(): Promise<void> {
    const store = this.#store;
    if (!store) return;
    await store.queueExclusive(async () => {
      this.#take(await waitingSettings(store, this.#sealer));
    });
  }

  #take(waiting: NumberedChange[]): void {
    const there = new Set(waiting.map(keyOf));
    const gone = this.#waiting.filter((change) => !there.has(keyOf(change)));
    const before = new Set(this.#waiting.map(keyOf));
    this.#landed = [...this.#landed, ...gone];
    this.#waiting = waiting;
    this.#ready = true;
    this.#tell();
    if (waiting.some((change) => !before.has(keyOf(change)))) {
      for (const wake of [...this.#wakes]) wake();
    }
  }

  #observe(book: ContactsBook, afresh: boolean): void {
    const seen = seenIn(book);
    if (!afresh && seen.version <= this.#seen.version) return;
    this.#seen = seen;
    this.#tell();
  }

  // The private payload with everything made on this device in it.
  #shown(): PrivateContacts {
    const changes = [...this.#landed, ...this.#waiting];
    return withAccountSettings(this.#seen.own, { changes });
  }

  #worked(): AccountSettingsNow {
    const { own } = this.#seen;
    this.#landed = this.#landed.filter((change) => !holdsChange(own, change));
    return {
      ...accountSettingsIn(this.#shown()),
      waiting: this.#waiting.some((change) => !holdsChange(own, change)),
      ready: this.#ready,
    };
  }

  #tell(): void {
    if (this.#closed) return;
    const now = this.#worked();
    if (JSON.stringify(now) === JSON.stringify(this.#now)) return;
    this.#now = now;
    for (const listener of [...this.#listeners]) listener();
  }
}

const keyOf = ({ sender, seq }: NumberedChange) => `${sender} ${seq}`;
