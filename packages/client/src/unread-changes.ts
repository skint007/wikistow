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

/** A tree on screen, which `followUnreadChanges` may lay changes over. */
export interface ShownTree {
  readonly tree: MayLackChanges | null | undefined;
  /** Another object after anything that happens to the tree: a load that begins, ends or fails. */
  readonly state: object;
  /** Show it with `entries` laid over it, as its own load would have given it. */
  lay(entries: QueueEntry[]): void;
}

/**
 * Until the returned function is called, lay the changes waiting on this
 * device over the trees on screen that lack them. While there are any
 * (`shown`, of which those marked `changesUnread` count), the queue is
 * tried every few seconds (`read`, null when it can't be listed). The
 * server isn't asked: each tree gets what its own load would have given
 * it, and keeps all else, a failed load's error too. One loading by now is
 * left to that load (`shown` leaves it out), and one that began to load
 * since the queue was read, whether that load ended or failed, to the next
 * try: what was read may be out of date.
 */
export function followUnreadChanges(
  shown: () => ShownTree[],
  read: () => Promise<QueueEntry[] | null>,
): () => void {
  const unread = () => shown().filter(({ tree }) => tree?.changesUnread === true);
  let ended = false;
  // Each try is on its own: a read that hangs holds up no other.
  const attempt = async () => {
    const before = new Set(unread().map(({ state }) => state));
    if (before.size === 0) return;
    const entries = await read();
    if (entries === null || ended) return;
    // Anything that happened to one meanwhile, a load that failed too, makes its state another.
    for (const each of unread()) if (before.has(each.state)) each.lay(entries);
  };
  const timer = setInterval(() => void attempt(), READ_AGAIN_MS);
  return () => {
    ended = true;
    clearInterval(timer);
  };
}
