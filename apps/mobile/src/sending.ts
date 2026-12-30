import type { queueOperations } from '@wikistow/client';
// Not the client library's root, which loads only once libsodium is ready (`src/sodium.ts`).
import { sendLaterDeadline } from '@wikistow/client/send-later';

// As the web's sending (`useOfflineChanges`): a change waits this long after
// it was saved, so a run of saves goes as one; another sender, or a send that
// failed on this phone or got no answer, waits longer.
export const SEND_AFTER_MS = 1_000;
export const BUSY_MS = 30_000;

// What sending reads of the queue's events.
type Heard = Pick<queueOperations.QueueEvent, 'kind'> &
  Pick<Extract<queueOperations.QueueEvent, { kind: 'changed' }>, 'putBack'>;

/** What sending the changes made offline needs of the queue and the connection. */
export type Sending = {
  send(): ReturnType<queueOperations.OfflineQueue['send']>;
  /** Hear of what changes in the queue, until the returned function is called. */
  subscribe(heard: (event: Heard) => void): () => void;
  /** Hear when to ask again for what the server failed (`Connection.onAskAgain`), until the returned function is called. */
  onAskAgain(again: () => void): () => void;
};

/**
 * Sends the changes this phone kept while offline, from now, while the app
 * is online and its session confirmed, until the returned function is
 * called: at once, after each change saved, and again when a send says when,
 * one at a time.
 */
export function sendWhileOnline({ send: sendQueue, subscribe, onAskAgain }: Sending): () => void {
  let running = false;
  let again = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Past the server's limit, nothing is sent before then (#1111), nor
  // later than it asked, whatever the clock does meanwhile (#1163).
  const deadline = sendLaterDeadline();
  // Ended: a send that ends after schedules nothing more.
  let ended = false;
  const send = async () => {
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      do {
        again = false;
        // The queue answers a send before its deadline itself (#1134).
        deadline.clear();
        const sent = await sendQueue().catch(() => 'failed' as const);
        if (ended) return;
        if (sent === 'busy') later(BUSY_MS);
        // Failed on this phone, as on a write its storage refused for a
        // moment, which nothing else tells of (#1739). The queue ends a send
        // as `'offline'` for some of those too, and for no answer while the
        // app stays online; going offline ends all this. Not later than for
        // a change saved meanwhile.
        if ((sent === 'offline' || sent === 'failed') && !again && timer === undefined) {
          later(BUSY_MS);
        }
        // Past the server's limit: what is left goes once it has passed,
        // whatever was saved meanwhile.
        if (typeof sent === 'object') {
          deadline.set(sent.later);
          later(sent.later);
          break;
        }
      } while (again);
    } finally {
      running = false;
    }
  };
  const later = (wait = SEND_AFTER_MS) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      void send();
    }, deadline.wait(wait));
  };
  void send();
  const stop = subscribe((event) => {
    // Not one put back as it was by a send that got no answer, as on the web: `send` says when to try that again (#1856).
    if (event.kind === 'saved' || (event.kind === 'changed' && !event.putBack)) later();
  });
  const stopAgain = onAskAgain(() => later(0));
  return () => {
    ended = true;
    stop();
    stopAgain();
    clearTimeout(timer);
  };
}
