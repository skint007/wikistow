// What one Page screen's own version loads were refused (#1417), apart
// from the page's basis, which every screen of the page shares and keeps
// for the page's state only (#1298). Recorded from React Query's cache,
// each load as it settles, never from what a render happened to see, so
// no refusal is lost to batched notifications. A refusal stands through
// loads that merely fail (a 429, offline) until one opens the version; and
// each one counts, so what is open on the screen closes again with a
// second refusal (`count`). Never by the clock. Pure but for React
// Query's cache, so Node's tests run it.
import type { QueryCache } from '@tanstack/react-query';

/** This screen's refusals of the version it shows. */
export type OwnRefusals = {
  /** The query whose loads these were (`queryHash`). */
  hash: string;
  /** Whether its last load that settled, other than a mere failure, was refused. */
  refused: boolean;
  /** How many of its loads were refused while the screen watched: each one closes what is open. */
  count: number;
};

/**
 * Watch the loads of the query `hash` in `cache`, telling `changed` each
 * refusal (`refusedBy`) and each load that opened it after one. A change of
 * `hash`, as when the screen switches version, starts afresh but keeps
 * counting. Returns the way to stop.
 */
export function watchRefusals(
  cache: Pick<QueryCache, 'subscribe'>,
  hash: string,
  refusedBy: (error: unknown) => boolean,
  before: OwnRefusals,
  changed: (next: OwnRefusals) => void,
): () => void {
  let now: OwnRefusals =
    before.hash === hash ? before : { hash, refused: false, count: before.count };
  if (now !== before) changed(now);
  return cache.subscribe((event) => {
    if (event.type !== 'updated' || event.query.queryHash !== hash) return;
    const { action } = event;
    if (action.type === 'error' && refusedBy(action.error)) {
      now = { hash, refused: true, count: now.count + 1 };
      changed(now);
    } else if (action.type === 'success' && !action.manual && now.refused) {
      now = { ...now, refused: false };
      changed(now);
    }
  });
}
