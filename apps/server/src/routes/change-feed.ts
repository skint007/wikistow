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

/** One open stream, as an audience rule sees it: whose it is, and what it keeps. */
export type FeedStream<S> = { readonly accountId: string; readonly state: S };

/**
 * Who hears of which changes. The feed asks once per person for each
 * gathering, then each of their streams open by then.
 */
export type Audience<C, S> = {
  /** What a stream keeps for the rule, read as it opens, before it hears anything. */
  opened?: (accountId: string) => Promise<S>;
  /**
   * Runs as `change` starts gathering, with the streams open then, so
   * access the change gave counts before anyone hears of it.
   */
  gathering?: (change: C, streams: ReadonlySet<FeedStream<S>>) => Promise<void>;
  /**
   * What each of `accountId`'s streams hears of `changes`: the IDs it is
   * sent, none for nothing sent. The answer is asked of every stream of
   * theirs open once the read is done, and may update its state.
   */
  heard: (accountId: string, changes: C[]) => Promise<(state: S) => readonly string[]>;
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
 * lasts only as long as its session: one signed out, revoked or suspended
 * since it opened ends as the next gathering is told, before it hears
 * anything. `close` ends every stream, so the server can stop.
 */
export function mountChangeFeed<R extends StreamRouteDef, C, S = undefined>(
  routes: Routes,
  { db, log }: { db: Database; log: Log },
  feed: {
    route: R;
    event: (ids: string[]) => z.input<R['event']>;
    /** The log event a failed gathering is logged as. */
    failed: string;
    /** Which changes are one: a change gathered again replaces its earlier copy. */
    key: (change: C) => string;
    /** Slow to `BUSY_GATHER_MS` for something told of within that time. */
    slowWhenBusy?: boolean;
    audience: Audience<C, S>;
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
          tell(changes).catch(failed);
        }, ms);
      },
      stop: () => timer && clearTimeout(timer),
    };
  }

  async function tell(changes: Map<string, C>) {
    if (feed.slowWhenBusy) {
      const now = Date.now();
      for (const [key, at] of lastTold) if (now - at >= BUSY_GATHER_MS) lastTold.delete(key);
      for (const key of changes.keys()) lastTold.set(key, now);
    }
    // Only those asked about end: one opening meanwhile was checked as it opened.
    const open = [...listeners];
    const live = await liveSessionIds(
      db,
      open.map((listener) => listener.sessionId),
    );
    for (const listener of open) if (!live.has(listener.sessionId)) listener.end();
    const accounts = new Set([...listeners].map((listener) => listener.accountId));
    const told = [...changes.values()];
    await Promise.all(
      [...accounts].map(async (accountId) => {
        const hears = await audience.heard(accountId, told);
        for (const listener of listeners) {
          if (listener.accountId !== accountId) continue;
          const ids = hears(listener.state);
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
    const listener: Listener<S> = {
      accountId: principal.accountId,
      sessionId: principal.sessionId,
      // A rule that keeps nothing has nothing to read.
      state: (audience.opened ? await audience.opened(principal.accountId) : undefined) as S,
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
      ended.addEventListener(
        'abort',
        () => {
          listeners.delete(listener);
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
      closing.abort();
    },
  };
}
