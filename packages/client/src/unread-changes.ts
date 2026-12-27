// The changes waiting on this device, laid over a space's tree that loaded
// while they couldn't be listed (#1625, #1650), as the web and the phone do
// it. Types only are imported: the phone app loads this before libsodium is
// ready, when the client library's own modules may not load yet
// (`apps/mobile/src/sodium.ts`).
import type { QueueEntry } from './operations/queue.ts';

/** How long until the queue is read again after a read that failed. */
export const READ_AGAIN_MS = 5_000;

/** A tree as an app shows it. `changesUnread`: without the changes waiting, which couldn't be listed as it loaded. */
export interface MayLackChanges {
  changesUnread?: boolean;
}

/** What this needs of React Query's `Query`: `state` is another object after anything that happens to it. */
interface ShownTree {
  readonly state: { readonly data: unknown };
  setState(state: { data: unknown }): void;
}

/**
 * Until the returned function is called, lay the changes waiting on this
 * device over the trees on screen that lack them. While there are any
 * (`shown`, of which those marked `changesUnread` count), the queue is
 * tried every few seconds (`read`, null when it can't be listed). The
 * server isn't asked: each tree gets what its own load would have given it
 * (`lay`), and keeps all else, a failed load's error too. One loading by
 * now is left to that load (`shown` leaves it out), and one that began to
 * load since the queue was read, whether that load ended or failed, to the
 * next try: what was read may be out of date.
 */
export function followUnreadChanges<Q extends ShownTree>({
  shown,
  read,
  lay,
}: {
  shown: () => Q[];
  read: () => Promise<QueueEntry[] | null>;
  lay: (query: Q, entries: QueueEntry[]) => MayLackChanges;
}): () => void {
  const unread = () =>
    shown().filter(
      (query) => (query.state.data as MayLackChanges | undefined)?.changesUnread === true,
    );
  let ended = false;
  // Each try is on its own: a read that hangs holds up no other.
  const attempt = async () => {
    const before = new Map(unread().map((query) => [query, query.state]));
    if (before.size === 0) return;
    const entries = await read();
    if (entries === null || ended) return;
    for (const query of unread()) {
      // Anything that happened to it meanwhile, a load that failed too, makes it another.
      if (before.get(query) !== query.state) continue;
      query.setState({ data: lay(query, entries) });
    }
  };
  const timer = setInterval(() => void attempt(), READ_AGAIN_MS);
  return () => {
    ended = true;
    clearInterval(timer);
  };
}
