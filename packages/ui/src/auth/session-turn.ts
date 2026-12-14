import { inTurn } from '@wikistow/client';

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

/**
 * `work` in the session turn, unless `signal` gives it up while it waits,
 * as a read of who is signed in does past its deadline (`api.ts`).
 */
export function sessionTurn<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  if (typeof navigator !== 'undefined' && navigator.locks) {
    return navigator.locks.request(LOCK, signal ? { signal } : {}, () => work());
  }
  if (!signal) return here(work);
  signal.throwIfAborted();
  // Given up while it waits: the caller hears so at once, and the work,
  // when its turn comes, doesn't run. Once it runs, it runs to its end.
  let leave: () => void = () => {};
  const givenUp = new Promise<never>((_resolve, reject) => {
    leave = () => reject(signal.reason);
    signal.addEventListener('abort', leave, { once: true });
  });
  const turn = here(async () => {
    signal.removeEventListener('abort', leave);
    signal.throwIfAborted();
    return work();
  });
  turn.catch(() => {});
  return Promise.race([turn, givenUp]).finally(() => signal.removeEventListener('abort', leave));
}

/**
 * `send`, for Better Auth's client: each request but a read in the session
 * turn, until its answer's headers, and with them its cookies, have come.
 * None is given up for the turn's sake: one given up could still change the
 * session on the server after the next one went (#1174).
 */
export function inSessionTurn(send: typeof fetch): typeof fetch {
  return (input, init) => {
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    if (method.toUpperCase() === 'GET') return send(input, init);
    return sessionTurn(() => send(input, init));
  };
}
