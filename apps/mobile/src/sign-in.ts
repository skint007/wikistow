// Signing the phone app in through the system browser, as the desktop app
// does (`desktopRoutes`). The person types the server's address; the app
// checks it is a WikiStow server, makes a verifier only it holds, and opens
// the browser at the server's sign-in page with the verifier's hash. The
// person signs in there and approves, and the browser hands a one-time code
// back through a `wikistow://` link. The app trades the code and the
// verifier for a session of its own.
//
// The browser is what keeps passkeys working for any server's address: an
// app can use passkeys itself only for domains fixed when it was built.
//
// Nothing here names the phone. `device.ts` supplies the browser, the random
// bytes and the hash, and tests supply their own.
import {
  checkServer,
  handoffCode,
  redeem,
  SignInError,
  signOutSession,
  type SignInFailure,
} from '@wikistow/client/app-sign-in';
import { desktopRoutes, serverOrigin } from '@wikistow/contracts';
import { SERVER_WAIT_MS, type Session } from './session';

/** An address shown where one is asked for. */
export const EXAMPLE_ADDRESS = 'https://wiki.example.com';

/** The link the browser comes back by. `app.config.js` claims its scheme. */
export const RETURN_LINK = desktopRoutes.DESKTOP_LINKS.stable;

/** Why the app isn't signed in, for `words.ts` to say. */
export type Problem =
  /** What was typed isn't an address the app signs in to. */
  | { why: 'address' }
  | { why: 'unreachable'; server: string }
  | { why: 'notWikistow'; server: string }
  | { why: 'outdated' }
  | { why: 'otherAddress'; address: string }
  /** The browser wouldn't open. */
  | { why: 'browser' }
  /** The person closed the browser, or it came back with anything but the app's own link. */
  | { why: 'cancelled' }
  /** The server no longer knows the code: it waited too long, or was for another app. */
  | { why: 'expired' }
  | { why: 'failed' };

export type SignedIn = { ok: true; session: Session } | { ok: false; problem: Problem };

export interface SignInTools {
  /** `fetch`, with no session and none of the phone's cookies. */
  send: typeof fetch;
  /** Random bytes from the system. */
  randomBytes(length: number): Uint8Array;
  sha256(bytes: Uint8Array): Uint8Array;
  /**
   * Opens `url` in the system browser and waits for it to come back by a
   * link that starts with `returnLink`. Answers that link, or null if the
   * person closed the browser. Throws if the browser can't be opened.
   */
  browse(url: string, returnLink: string): Promise<string | null>;
}

/**
 * The server's address from what a person typed. A bare name is taken as
 * `https://`, since nobody types that on a phone. Null for what the app
 * won't sign in to: see `serverOrigin`.
 */
export function typedAddress(typed: string): string | null {
  const text = typed.trim();
  if (text === '') return null;
  return serverOrigin(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
}

const BASE64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** Base64url without padding, as the sign-in routes take 32 bytes. */
export function base64url(bytes: Uint8Array): string {
  let text = '';
  for (let at = 0; at < bytes.length; at += 3) {
    const [a = 0, b = 0, c = 0] = bytes.subarray(at, at + 3);
    const group = (a << 16) | (b << 8) | c;
    const left = bytes.length - at;
    text += BASE64URL.charAt(group >> 18) + BASE64URL.charAt((group >> 12) & 63);
    if (left > 1) text += BASE64URL.charAt((group >> 6) & 63);
    if (left > 2) text += BASE64URL.charAt(group & 63);
  }
  return text;
}

/**
 * Whether `link` is addressed as a sign-in's return is, whatever it carries.
 * `handoffCode` reads the code out of one that is whole.
 */
export function isReturnLink(link: string): boolean {
  try {
    const url = new URL(link);
    return `${url.protocol}//${url.host}` === RETURN_LINK;
  } catch {
    return false;
  }
}

/** A fresh verifier, and the challenge the browser page sends for it. */
export function newVerifier(tools: Pick<SignInTools, 'randomBytes' | 'sha256'>): {
  verifier: string;
  challenge: string;
} {
  const verifier = base64url(tools.randomBytes(32));
  // The hash of the verifier's text, as the server hashes it to compare.
  return { verifier, challenge: base64url(tools.sha256(new TextEncoder().encode(verifier))) };
}

/** A shared sign-in step's failure, as this app says it. */
function problemOf(error: unknown, server: string): Problem {
  if (!(error instanceof SignInError)) return { why: 'failed' };
  const reasons: Partial<Record<SignInFailure, Problem>> = {
    unreachable: { why: 'unreachable', server },
    'redeem-unreachable': { why: 'unreachable', server },
    'not-wikistow': { why: 'notWikistow', server },
    outdated: { why: 'outdated' },
    ...(error.address && { 'other-address': { why: 'otherAddress', address: error.address } }),
  };
  return reasons[error.code] ?? { why: 'failed' };
}

/** The server's own pages for what signing in in the app doesn't do (#1264). */
export const ACCOUNT_PAGES = { register: '/register', forgot: '/forgot-password' } as const;

/**
 * The address of the server's page to make an account, or to reset a
 * forgotten password, once what was typed is checked as signing in checks
 * it; or why not. The page opens in the browser, which signs in on it.
 */
export async function accountPage(
  typed: string,
  page: keyof typeof ACCOUNT_PAGES,
  send: typeof fetch,
  waitMs = SERVER_WAIT_MS,
): Promise<{ ok: true; url: string } | { ok: false; problem: Problem }> {
  const server = typedAddress(typed);
  if (!server) return { ok: false, problem: { why: 'address' } };
  try {
    await checkServer(server, (input, init) =>
      send(input, { ...init, signal: AbortSignal.timeout(waitMs) }),
    );
  } catch (error) {
    return { ok: false, problem: problemOf(error, server) };
  }
  return { ok: true, url: `${server}${ACCOUNT_PAGES[page]}` };
}

/** The ending of sessions nobody will use (`endUnused`), settled when none is under way. */
let ending: Promise<void> = Promise.resolve();

/**
 * Ends, on the server, a session this app was given and won't use: one made
 * for a sign-in the person gave up, or one the phone couldn't keep. The next
 * sign-in waits for it before it opens the browser (`signIn`). `session` may
 * be still on its way, and null if there turns out to be none.
 */
export function endUnused(
  session: Promise<Session | null>,
  send: typeof fetch,
  waitMs = SERVER_WAIT_MS,
): void {
  const mine = session.then(
    (unused) =>
      unused
        ? signOutSession(unused.server, unused.cookie, AbortSignal.timeout(waitMs), send)
        : undefined,
    () => {},
  );
  ending = Promise.all([ending, mine]).then(() => {});
}

/**
 * The verifier of a sign-in whose code hasn't come yet, and the server it is
 * for. A sign-in given up in the app can leave its page open: Android's tab
 * can't be closed by the app, and a person can move the page to their
 * browser. The next sign-in to that server carries the same verifier on, so
 * approving on either page signs the app in, where a fresh verifier would
 * make the earlier page's code fail the newer sign-in. It is dropped the
 * moment a code is sent with it, and it never outlives the app's process.
 */
let waiting: { server: string; verifier: string; challenge: string } | null = null;

/** Resolves when `signal` aborts, and never otherwise. */
const aborted = (signal: AbortSignal | undefined) =>
  new Promise<null>((resolve) => {
    if (signal?.aborted) resolve(null);
    signal?.addEventListener('abort', () => resolve(null), { once: true });
  });

/**
 * Signs in to the server a person typed the address of. Answers the session,
 * which the caller keeps, or why there is none. The verifier stays in this
 * module until a code is sent with it (`waiting`).
 *
 * Each request to the server is given `waitMs`; the browser has no limit,
 * since a person signing in takes as long as they take.
 *
 * Aborting `signal` gives the sign-in up from the app's side, wherever it
 * has got to: the check of the address stops, and a browser still open is no
 * longer waited for, so a link it sends later is redeemed by nothing and
 * signs nobody in, unless the person starts signing in to that server again.
 * A code already sent to the server is left to be answered, and the session
 * the answer brings is ended.
 */
export async function signIn(
  typed: string,
  tools: SignInTools,
  signal?: AbortSignal,
  waitMs = SERVER_WAIT_MS,
): Promise<SignedIn> {
  const cancelled: SignedIn = { ok: false, problem: { why: 'cancelled' } };
  // Each request ends after `waitMs`: a connection that opens and says
  // nothing would otherwise hold the sign-in until the person gave up on it.
  const limited: typeof fetch = (input, init) =>
    tools.send(input, { ...init, signal: AbortSignal.timeout(waitMs) });
  // And when the sign-in is given up, for a request that changes nothing.
  const send: typeof fetch = (input, init) =>
    tools.send(input, {
      ...init,
      signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(waitMs)]),
    });
  const server = typedAddress(typed);
  if (!server) return { ok: false, problem: { why: 'address' } };
  try {
    await checkServer(server, send);
  } catch (error) {
    return signal?.aborted ? cancelled : { ok: false, problem: problemOf(error, server) };
  }
  // The server refuses a sign-in approved before one of the account's
  // sessions ended. So a session still being ended, for a sign-in given up
  // a moment ago, is ended before the person can approve this one.
  await Promise.race([ending, aborted(signal)]);
  if (signal?.aborted) return cancelled;

  if (waiting?.server !== server) waiting = { server, ...newVerifier(tools) };
  const { verifier, challenge } = waiting;
  let link: string | null;
  try {
    link = await Promise.race([
      tools.browse(`${server}/desktop-sign-in?challenge=${challenge}`, RETURN_LINK),
      aborted(signal),
    ]);
  } catch {
    return { ok: false, problem: { why: 'browser' } };
  }
  // Any app can open a `wikistow://` link. One that isn't a sign-in's own
  // shape is no answer to this sign-in, and one that is still needs the
  // verifier, which only this call has.
  const code = link === null ? null : handoffCode(link);
  if (code === null || signal?.aborted) return cancelled;
  // A verifier goes to the server once.
  if (waiting?.verifier === verifier) waiting = null;

  // Once the code has gone, the server may make the session whether or not
  // the app hears of it. So giving up doesn't stop this request: the app
  // stops waiting for it, and ends the session its answer brings, since
  // nobody is going to use it.
  // A phone, so the server's list of apps signed in says so (#1264).
  const trading = redeem(server, code, verifier, limited, 'phone');
  const traded = await Promise.race([
    trading.then(
      (cookie) => ({ cookie }),
      (error: unknown) => ({ error }),
    ),
    aborted(signal),
  ]);
  if (traded === null || signal?.aborted) {
    endUnused(
      trading.then((cookie) => (cookie === null ? null : { server, cookie })),
      tools.send,
      waitMs,
    );
    return cancelled;
  }
  if ('error' in traded) return { ok: false, problem: problemOf(traded.error, server) };
  if (traded.cookie === null) return { ok: false, problem: { why: 'expired' } };
  return { ok: true, session: { server, cookie: traded.cookie } };
}
