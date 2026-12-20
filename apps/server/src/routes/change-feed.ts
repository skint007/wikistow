import type { StreamRouteDef } from '@wikistow/contracts';
import { liveSessionIds, type Database } from '@wikistow/server';
import type { z } from 'zod';
import type { Log } from '../http/logger.ts';
import type { Routes } from '../http/mount.ts';

/**
 * How long changes gather before anyone hears of them: a second after a
 * quiet spell, and, for a feed that slows when busy, longer while one
 * thing's changes keep coming. An agent making fifty pages then costs an
 * app a tree load every few seconds, not fifty, and a person's other
 * devices stay well inside their fetch limit. Other things keep the quick
 * pace meanwhile.
 */
const GATHER_MS = 1000;
const BUSY_GATHER_MS = 3000;

/**
 * How often the open streams' sessions are checked while nothing is told,
 * as often as a quiet stream sends its blank line (`STREAM_KEEPALIVE_MS`).
 * One read asks of every open stream at once, so the check costs a feed
 * one query each time for up to 5,000 sessions (`liveSessionIds`), not one
 * a stream (#1029).
 */
export const SESSION_CHECK_MS = 15_000;

/** One open stream, as an audience rule sees it: whose it is, and what it keeps. */
export type FeedStream<S> = { readonly accountId: string; readonly state: S };

/**
 * Who hears of which changes. For each gathering the feed reads once per
 * person, then asks `heard` of each of their streams open once that read
 * is done, at once, before any other gathering's read can land between.
 */
export type Audience<C, S, R> = {
  /**
   * What a stream keeps for the rule, read as it opens, before it hears
   * anything: `undefined` for a rule that keeps nothing, given at once so
   * the stream listens from the same tick.
   */
  opened: (accountId: string) => S | Promise<S>;
  /**
   * Runs as `change` starts gathering, with the open streams: a set that
   * changes as streams open and end, so streams opened during its reads
   * are there for it too. It reads access the change gave, so that counts
   * once the gathering is told, as long as the read is done by then; the
   * telling doesn't wait for it.
   */
  gathering?: (change: C, streams: ReadonlySet<FeedStream<S>>) => Promise<void>;
  /** What the rule reads of `changes` for `accountId`, once per gathering. */
  read: (accountId: string, changes: C[]) => Promise<R>;
  /**
   * The IDs one of that person's streams is sent, given `read`: none for
   * nothing sent. It may update the stream's state.
   */
  heard: (read: R, state: S, changes: C[]) => readonly string[];
};

type Listener<S> = FeedStream<S> & {
  sessionId: string;
  hear: (ids: readonly string[]) => void;
  end: () => void;
};

/**
 * A stream of changes, such as the tree changes and the comment changes:
 * `route` sends each person, as `event` names them, the IDs `audience`
 * says they hear of. `changed` takes a change as the database names it;
 * soon after, with the others gathered meanwhile, it is told. A stream
 * lasts only as long as its session: each gathering, as it is told, first
 * ends the streams whose session was signed out, revoked or suspended by
 * then, before they hear of it, and while streams are open they are
 * checked so every `SESSION_CHECK_MS` too, so a quiet one ends within
 * that and its app's next try is refused.
 * `close` ends every stream, so the server can stop.
 */
export function mountChangeFeed<Route extends StreamRouteDef, C, S, R>(
  routes: Routes,
  { db, log }: { db: Database; log: Log },
  feed: {
    route: Route;
    event: (ids: string[]) => z.input<Route['event']>;
    /** The log event a failed gathering is logged as. */
    failed: string;
    /** Which changes are one: a change gathered again replaces its earlier copy. */
    key: (change: C) => string;
    /** Slow to `BUSY_GATHER_MS` for something told of within that time. */
    slowWhenBusy?: boolean;
    /**
     * A gathering that fails, as when the database can't check the
     * streams' sessions, is gathered again and told after the slow pause,
     * rather than dropped: for a feed nothing else catches up on.
     */
    againOnFailure?: boolean;
    audience: Audience<C, S, R>;
  },
) {
  const { audience } = feed;
  const listeners = new Set<Listener<S>>();
  const closing = new AbortController();
  // When each thing was last told of, while that is recent.
  const lastTold = new Map<string, number>();
  const quick = gathering(GATHER_MS);
  const busy = gathering(BUSY_GATHER_MS);

  function failed(error: unknown) {
    log({
      level: 'error',
      event: feed.failed,
      name: error instanceof Error ? error.name : 'unknown',
    });
  }

  // Changes gathered for `ms`, then told of together.
  function gathering(ms: number) {
    let gathered = new Map<string, C>();
    let timer: ReturnType<typeof setTimeout> | null = null;
    return {
      has: (key: string) => gathered.has(key),
      add(key: string, change: C) {
        gathered.set(key, change);
        timer ??= setTimeout(() => {
          const changes = gathered;
          gathered = new Map();
          timer = null;
          tell(changes).catch((error: unknown) => {
            failed(error);
            if (!feed.againOnFailure || closing.signal.aborted) return;
            for (const [key, change] of changes) if (!busy.has(key)) busy.add(key, change);
          });
        }, ms);
      },
      stop: () => timer && clearTimeout(timer),
    };
  }

  // Ends the open streams whose session was signed out, revoked or
  // suspended, all asked of in one read. Only those asked about end: one
  // opening meanwhile was checked as it opened.
  async function endSignedOut() {
    const open = [...listeners];
    const live = await liveSessionIds(db, [...new Set(open.map((listener) => listener.sessionId))]);
    for (const listener of open) if (!live.has(listener.sessionId)) listener.end();
  }

  // The check between gatherings, on a timer kept only while a stream is
  // open, and never two of the timer's at once (a gathering checks for
  // itself as well).
  let checkTimer: ReturnType<typeof setInterval> | null = null;
  let checking = false;
  function checkSessions() {
    if (checkTimer) return;
    checkTimer = setInterval(() => {
      if (checking) return;
      checking = true;
      endSignedOut()
        .catch(failed)
        .finally(() => (checking = false));
    }, SESSION_CHECK_MS);
    checkTimer.unref?.();
  }
  function stopCheckingSessions() {
    if (checkTimer) clearInterval(checkTimer);
    checkTimer = null;
  }

  async function tell(changes: Map<string, C>) {
    if (feed.slowWhenBusy) {
      const now = Date.now();
      for (const [key, at] of lastTold) if (now - at >= BUSY_GATHER_MS) lastTold.delete(key);
      for (const key of changes.keys()) lastTold.set(key, now);
    }
    await endSignedOut();
    const accounts = new Set([...listeners].map((listener) => listener.accountId));
    const told = [...changes.values()];
    await Promise.all(
      [...accounts].map(async (accountId) => {
        const read = await audience.read(accountId, told);
        for (const listener of listeners) {
          if (listener.accountId !== accountId) continue;
          const ids = audience.heard(read, listener.state, told);
          if (ids.length > 0) listener.hear(ids);
        }
      }),
    );
  }

  routes.stream(feed.route, async (_body, { principal, signal }) => {
    const left = new AbortController();
    const ended = AbortSignal.any([signal, closing.signal, left.signal]);
    let heard = new Set<string>();
    let wake: (() => void) | null = null;
    const opening = audience.opened(principal.accountId);
    const listener: Listener<S> = {
      accountId: principal.accountId,
      sessionId: principal.sessionId,
      state: opening instanceof Promise ? await opening : opening,
      hear(ids) {
        for (const id of ids) heard.add(id);
        wake?.();
      },
      end: () => left.abort(),
    };
    // Listening already as the answer starts, until the person leaves or
    // the server stops.
    if (!ended.aborted) {
      listeners.add(listener);
      checkSessions();
      ended.addEventListener(
        'abort',
        () => {
          listeners.delete(listener);
          if (listeners.size === 0) stopCheckingSessions();
          wake?.();
        },
        { once: true },
      );
    }
    return (async function* () {
      while (!ended.aborted) {
        if (heard.size === 0) {
          await new Promise<void>((resolve) => (wake = resolve));
          wake = null;
          continue;
        }
        const ids = [...heard];
        heard = new Set();
        yield feed.event(ids);
      }
    })();
  });

  return {
    /** The accounts with a stream open now. */
    accounts: () => [...new Set([...listeners].map((listener) => listener.accountId))],
    changed: (change: C) => {
      if (listeners.size === 0) return;
      const key = feed.key(change);
      // Busy while waiting in the slow batch too, which ends a little after
      // its first change, not three seconds after the last notice.
      const told = lastTold.get(key);
      const recent = told !== undefined && Date.now() - told < BUSY_GATHER_MS;
      if (!quick.has(key) && !busy.has(key)) {
        audience.gathering?.(change, listeners).catch(failed);
      }
      (recent || busy.has(key) ? busy : quick).add(key, change);
    },
    close: () => {
      quick.stop();
      busy.stop();
      stopCheckingSessions();
      closing.abort();
    },
  };
}
