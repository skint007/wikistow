// Signing an app in through the system browser (`desktopRoutes`): what the
// desktop app and the phone app both do once the person has typed a server's
// address. Each app makes its own verifier, opens the browser and receives
// the link in its own way. Nothing here loads libsodium, so the desktop's
// main process can import it.
import { desktopRoutes, systemRoutes } from '@wikistow/contracts';

/** Why a sign-in stopped, for an app that words it itself. */
export type SignInFailure =
  /** The server didn't answer. */
  | 'unreachable'
  /** Something answered that isn't a WikiStow server. */
  | 'not-wikistow'
  /** A WikiStow server too old to say where it is reached. */
  | 'outdated'
  /** The server names another address as its own: `SignInError.address`. */
  | 'other-address'
  /** The server didn't answer when the code was redeemed. */
  | 'redeem-unreachable'
  /** The server refused the code in a way that isn't its having expired. */
  | 'redeem-failed'
  /** Anything an app adds of its own. */
  | 'other';

/** A sign-in that stopped, with a message in English and the reason as a code. */
export class SignInError extends Error {
  override readonly name = 'SignInError';
  readonly code: SignInFailure;
  /** For `other-address`: the address the server calls its own. */
  readonly address: string | undefined;
  constructor(message: string, code: SignInFailure = 'other', address?: string) {
    super(message);
    this.code = code;
    this.address = address;
  }
}

/**
 * The one-time code in a `wikistow://signed-in?code=…` link, or the beta
 * desktop app's `wikistow-beta://` one, or null for anything else. Links
 * arrive from outside the app, from any program.
 */
export function handoffCode(
  link: string,
  which: desktopRoutes.DesktopApp = 'stable',
): string | null {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  // Windows hands the link over with a `/` after its host.
  const path = url.pathname === '/' ? '' : url.pathname;
  if (`${url.protocol}//${url.host}${path}` !== desktopRoutes.DESKTOP_LINKS[which]) return null;
  const codes = url.searchParams.getAll('code');
  if (codes.length !== 1 || [...url.searchParams.keys()].length !== 1) return null;
  const parsed = desktopRoutes.HandoffCode.safeParse(codes[0]);
  return parsed.success ? parsed.data : null;
}

/**
 * An answer's JSON, or null if what came isn't JSON. An answer that stops
 * coming partway, as on a connection that stalls, throws `otherwise`: that
 * is the server not being reached, not a server saying the wrong thing.
 */
async function jsonOf(answer: Response, otherwise: SignInError): Promise<unknown> {
  try {
    return await answer.json();
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw otherwise;
  }
}

/**
 * Check `origin` really is a WikiStow server that calls itself by that name,
 * so a mistyped address or a redirect can't receive the session.
 */
export async function checkServer(origin: string, send: typeof fetch = fetch): Promise<void> {
  const unreachable = new SignInError(
    `Couldn’t reach ${origin}. Check the address and your connection.`,
    'unreachable',
  );
  const answer = await send(`${origin}${systemRoutes.installation.path}`, {
    redirect: 'error',
  }).catch(() => {
    throw unreachable;
  });
  const facts = answer.ok
    ? systemRoutes.installation.response.safeParse(await jsonOf(answer, unreachable))
    : null;
  if (!facts?.success) throw new SignInError(`${origin} isn’t a WikiStow server.`, 'not-wikistow');
  if (!facts.data.origin) {
    throw new SignInError('That server needs updating for the desktop app.', 'outdated');
  }
  if (facts.data.origin !== origin) {
    throw new SignInError(
      `That server calls itself ${facts.data.origin}. Use that address.`,
      'other-address',
      facts.data.origin,
    );
  }
}

/**
 * Trade a code and its verifier for the session cookie. Null when the server
 * doesn't know the pair: a code that expired, or one made for another app.
 * The phone app says it is one (`device`), so Settings tells it from a computer.
 */
export async function redeem(
  origin: string,
  code: string,
  verifier: string,
  send: typeof fetch = fetch,
  device?: desktopRoutes.AppDevice,
): Promise<string | null> {
  const route = desktopRoutes.redeemHandoff;
  const unreachable = new SignInError(
    `Couldn’t reach ${origin} to finish signing in.`,
    'redeem-unreachable',
  );
  const answer = await send(`${origin}${route.path}`, {
    method: route.method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code, verifier, ...(device && { device }) }),
    redirect: 'error',
  }).catch(() => {
    throw unreachable;
  });
  if (answer.status === 410) return null;
  const body = route.response.safeParse(await jsonOf(answer, unreachable));
  if (!answer.ok || !body.success) {
    throw new SignInError('Signing in didn’t finish. Start again from this app.', 'redeem-failed');
  }
  return body.data.cookie;
}

/**
 * End a session on the server, as signing out does; failures are ignored,
 * and so is the answer once `signal` aborts, such as when the app quits.
 */
export async function signOutSession(
  origin: string,
  cookie: string,
  signal?: AbortSignal,
  send: typeof fetch = fetch,
): Promise<void> {
  // Better Auth takes only JSON, even with nothing to say.
  await send(`${origin}/api/auth/sign-out`, {
    method: 'POST',
    headers: { cookie, origin, 'content-type': 'application/json' },
    body: '{}',
    redirect: 'error',
    signal: signal ?? null,
  }).catch(() => {});
}
