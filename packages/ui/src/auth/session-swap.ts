/**
 * Requests that replace this tab's session with a new one. Turning
 * two-factor on or off, and changing the password with other devices
 * signed out, make Better Auth end the old session before its answer
 * brings the new cookie. A request this tab sends meanwhile goes with the
 * old cookie and is refused as signed out, though the person never was
 * (#1143). `meQuery` reads again once the swap has landed, rather than
 * send the tab to sign-in.
 */
let started = 0;
const running = new Set<Promise<unknown>>();

/** Send `request`, which replaces the session, telling reads of who is signed in. */
export async function replacingSession<T>(request: () => Promise<T>): Promise<T> {
  started += 1;
  const sent = request();
  // Out of the set before it settles, so a wait for it never sees it again.
  const landed: Promise<void> = sent
    .then(
      () => {},
      () => {},
    )
    .finally(() => running.delete(landed));
  running.add(landed);
  return sent;
}

/**
 * Taken as a read is sent: whether a refusal of it, for want of a
 * session, may be a swap's doing rather than a real sign-out, because a
 * swap was under way as it went or started before it was answered.
 */
export function swapWatch(): () => boolean {
  const before = started;
  const during = running.size > 0;
  return () => during || started !== before;
}

/** Resolves once every swap under way has its answer, and with it the new cookie. */
export async function swapsLanded(): Promise<void> {
  while (running.size > 0) await Promise.all(running);
}
