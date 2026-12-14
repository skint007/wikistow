import { inTurn } from '@wikistow/client';
import { ANSWER_WAIT_HEADER } from '@wikistow/contracts';

/**
 * The session turn: the browser's requests that may change its session
 * cookie, one at a time across its tabs (#1182, #1174). They are Better
 * Auth's requests other than reads, so signing in, signing out, and what
 * replaces the session (turning two-factor on or off, changing the password
 * with other devices signed out), and the reads that renew the session:
 * `/api/me`, the one WikiStow route that renews it, and Better Auth's own
 * POST of the session. The server renews it on nothing else.
 *
 * Each goes with the cookie the one before it left, and its answer, with
 * whatever cookie it brings, lands before the next goes. So a renewal sent
 * with a session another tab is replacing can't land after the replacement
 * and put the ended session's cookie back, and a sign-out always goes with
 * the newest session, so it ends that one. A request out of the turn that
 * meets a session being replaced is refused as signed out; the recheck of
 * who is signed in that follows (`meQuery`) waits its turn, so it asks with
 * the new cookie (#1143).
 *
 * Across tabs through a Web Lock; a page without Web Locks, as one served
 * over plain HTTP, takes turns within the tab only.
 */
const LOCK = 'wikistow-session';
const here = inTurn();

/** `work` in the session turn, unless `signal` gives it up while it waits. */
export function sessionTurn<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  if (typeof navigator !== 'undefined' && navigator.locks) {
    return navigator.locks.request(LOCK, signal ? { signal } : {}, () => work());
  }
  return here(async () => {
    signal?.throwIfAborted();
    return work();
  });
}

/**
 * How long one of Better Auth's requests holds the turn waiting for its
 * answer's headers before it is given up, so one that stalls doesn't keep
 * every tab from signing out or reading who is signed in.
 */
export const AUTH_TURN_MS = 30_000;

/**
 * `send`, for Better Auth's client: each request but a read in the session
 * turn, until its answer's headers, and with them its cookies, have come,
 * or for `AUTH_TURN_MS` at most. The desktop app sends the request on
 * itself and isn't told when a page gives one up, so the wait goes with it
 * (`ANSWER_WAIT_HEADER`), as the API's reads say theirs.
 */
export function inSessionTurn(send: typeof fetch, waitMs = AUTH_TURN_MS): typeof fetch {
  return (input, init) => {
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    if (method.toUpperCase() === 'GET') return send(input, init);
    return sessionTurn(() => {
      const headers = new Headers(init?.headers);
      headers.set(ANSWER_WAIT_HEADER, `${waitMs}`);
      const late = AbortSignal.timeout(waitMs);
      const signal = init?.signal ? AbortSignal.any([init.signal, late]) : late;
      return send(input, { ...init, headers, signal });
    });
  };
}
