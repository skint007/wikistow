// Nothing here imports anything: the phone app loads it before libsodium
// is ready, when the client library's own modules may not load yet
// (`apps/mobile/src/sodium.ts`).

/**
 * A sender's own wait after a send ended as `{ later }` (#1111): how long
 * its next send waits, at least `min`. Timed by the time of day, which a
 * phone suspended meanwhile moves on too, so no wait is longer than the
 * server asked, and a clock read earlier than when it was set drops it
 * (#1163): the queue's kept deadline then answers the next send itself,
 * or the server does (#1134). `clear` once the send it waited for runs.
 */
export function sendLaterDeadline(now: () => number = Date.now) {
  let set = 0;
  let notBefore = 0;
  return {
    set(later: number) {
      set = now();
      notBefore = set + later;
    },
    clear() {
      notBefore = 0;
    },
    wait(min: number) {
      const at = now();
      // Set back since: dropped for good, not only for this wait.
      if (at < set) notBefore = 0;
      return Math.max(min, Math.min(notBefore - at, notBefore - set));
    },
  };
}
