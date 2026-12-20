// What each page query's own loads were refused (#1417), apart from the
// page's basis, which every screen of the page shares and keeps for the
// page's state only (#1298). Recorded from React Query's cache from the
// moment the client is made (`followRefusals`), each load as it settles,
// never from what a render happened to see, so no refusal is lost to
// batched notifications, nor to a screen subscribing late. A refusal
// stands through loads that merely fail (a 429, offline) until one opens
// the version; and each one counts, so what is open on a screen closes
// again with a second refusal (`count`). Never by the clock. A Page screen
// goes by its own version query's record only, so another visit's refusal
// of another version stops nothing on it. Pure but for React Query's
// cache, so Node's tests run it.
import type { QueryCache } from '@tanstack/react-query';

/** A query's refusals. */
export type Refusals = {
  /** Whether its last load that settled, other than a mere failure, was refused. */
  refused: boolean;
  /** How many of its loads were refused: each one closes what is open. */
  count: number;
};

const NONE: Refusals = { refused: false, count: 0 };

type Record = { byHash: Map<string, Refusals>; listeners: Set<() => void> };
const records = new WeakMap<Pick<QueryCache, 'subscribe'>, Record>();

/**
 * Record, from now on, the refusals (`refusedBy`) of every query in
 * `cache` whose key starts with `'page'`, and each load that opened one
 * after. Once per cache: made with the client, before any screen loads.
 */
export function followRefusals(
  cache: Pick<QueryCache, 'subscribe'>,
  refusedBy: (error: unknown) => boolean,
): void {
  if (records.has(cache)) return;
  const record: Record = { byHash: new Map(), listeners: new Set() };
  records.set(cache, record);
  const set = (hash: string, next: Refusals | undefined) => {
    if (next) record.byHash.set(hash, next);
    else record.byHash.delete(hash);
    for (const listener of [...record.listeners]) listener();
  };
  cache.subscribe((event) => {
    const { query } = event;
    if (query.queryKey[0] !== 'page') return;
    const hash = query.queryHash;
    const now = record.byHash.get(hash) ?? NONE;
    if (event.type === 'removed') {
      if (record.byHash.has(hash)) set(hash, undefined);
      return;
    }
    if (event.type !== 'updated') return;
    const { action } = event;
    if (action.type === 'error' && refusedBy(action.error)) {
      set(hash, { refused: true, count: now.count + 1 });
    } else if (action.type === 'success' && !action.manual && now.refused) {
      set(hash, { ...now, refused: false });
    }
  });
}

/** The refusals recorded of the query `hash` in `cache`. */
export const refusalsOf = (cache: Pick<QueryCache, 'subscribe'>, hash: string): Refusals =>
  records.get(cache)?.byHash.get(hash) ?? NONE;

/** Be told of each change to what `cache`'s record holds; returns the way to stop. */
export function onRefusals(cache: Pick<QueryCache, 'subscribe'>, listener: () => void) {
  const record = records.get(cache);
  record?.listeners.add(listener);
  return () => void record?.listeners.delete(listener);
}
