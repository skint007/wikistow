// What the phone's sign-in settings ask the server (#1264): the password,
// two-factor sign-in with its backup codes, passkeys, and the apps signed in,
// as the web's Settings → Sign-in asks it (`packages/ui/src/settings/sign-in.tsx`).
// The web sends these through Better Auth's client; the phone sends the same
// requests itself, signed in as its session (`sessionFetch`). Nothing here
// names the phone, so it runs in Node's tests.
//
// A password change, and two-factor turned on or off, end the session they
// came with and answer with a new one, in the answer's cookie. The phone
// takes that cookie in place of its own (`SessionSwaps`), so it stays signed
// in, with the vault open, as the browser tab does.
import { accountRoutes, desktopRoutes } from '@wikistow/contracts';
import { ApiError, createApiClient } from '@wikistow/client/api';
import { followCookie, sessionFetch, type Session } from './session';

/** How long one of these requests waits for its answer. */
export const SECURITY_WAIT_MS = 30_000;

/**
 * A refusal, by its code: Better Auth's (`INVALID_PASSWORD`), or WikiStow's
 * own (`reauth-required`, `wrong-code`), which `security.ts`'s words say.
 */
export class SecurityError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status: number) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/** No answer, or none that reads as the server's: nothing is known of what it did. */
export const NO_ANSWER = 'network';

/** Whether `error` asks for a recent sign-in first (`useReauth`). */
export const needsReauth = (error: unknown) =>
  (error instanceof SecurityError || error instanceof ApiError) && error.code === 'reauth-required';

/** The code of whatever a call threw, for the words to say. */
export function codeOf(error: unknown): string {
  if (error instanceof SecurityError || error instanceof ApiError) return error.code;
  return 'generic';
}

/**
 * The value of the cookie named `name` that `setCookies` sets, or null. On
 * iOS the answer's cookies come joined into one header by commas, which an
 * expiry date also has, so each is found by its name at the start of a part.
 */
export function cookieSet(setCookies: readonly string[], name: string): string | null {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`(?:^|,)\\s*${escaped}=([^;,]*)`);
  for (const header of setCookies) {
    const found = pattern.exec(header);
    // An empty value is a cookie being cleared, never a session.
    if (found?.[1]) return found[1];
  }
  return null;
}

/** Every `Set-Cookie` an answer carries, however the phone's `fetch` gives them. */
function setCookiesOf(headers: Headers): string[] {
  const all = (headers as Headers & { getSetCookie?: () => string[] }).getSetCookie?.();
  if (all && all.length > 0) return all;
  const joined = headers.get('set-cookie');
  return joined ? [joined] : [];
}

/**
 * The session the phone is signed in as now. A request that may end it and
 * give a new one goes through `replacing`, which takes the new cookie in
 * place of the old in the very `Session` every request reads (`sessionFetch`
 * reads it as each request goes), so nothing else needs to know.
 */
export class SessionSwaps {
  readonly #listeners = new Set<() => void>();
  #pending = 0;
  #swapped = 0;
  #settled: (() => void)[] = [];
  /** The changes go one at a time: each is sent with the cookie the one before left. */
  #turn: Promise<unknown> = Promise.resolve();
  private readonly session: Session;
  private readonly keep: (next: Session, before: Session) => Promise<void> | 'left';

  constructor(
    session: Session,
    /**
     * Keeps the new session in the phone's secure store; throws if it can't.
     * `left` at once when the phone has begun leaving the session: the new
     * one isn't taken at all (`storeTurns`).
     */
    keep: (next: Session, before: Session) => Promise<void> | 'left',
  ) {
    this.session = session;
    this.keep = keep;
    // Every request of the session allows for the cookie being replaced.
    followCookie(session, this);
  }

  /**
   * Whether the session may have changed under a request: one that replaces
   * it is under way, or one did since this screen opened. A refusal for want
   * of a session is then asked about again, with the cookie as it is now,
   * before the phone signs out.
   */
  unsure(): boolean {
    return this.#pending > 0 || this.#swapped > 0;
  }

  /** Calls `listener` once each new cookie is kept, or couldn't be. Answers how to stop. */
  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  }

  /** The session goes with a new cookie, already kept, from a sign-in to the account again (#1866). */
  signedIn(): void {
    this.#swapped += 1;
    for (const listener of [...this.#listeners]) listener();
  }

  /** Whether a request that may replace the session is under way now. */
  busy(): boolean {
    return this.#pending > 0;
  }

  /** Done once no request that replaces the session is under way. */
  settled(): Promise<void> {
    if (this.#pending === 0) return Promise.resolve();
    return new Promise((resolve) => this.#settled.push(resolve));
  }

  /**
   * Runs `request` with a `fetch` whose answers' new session cookie, if any,
   * becomes the phone's. False in `kept` when the phone couldn't keep it: it
   * is still used until the app closes, and the next start asks to sign in.
   */
  async replacing<T>(
    request: (send: typeof fetch) => Promise<T>,
    send: typeof fetch,
  ): Promise<{ value: T; kept: boolean }> {
    this.#pending += 1;
    // After any change already under way: one sent beside it would go with
    // a cookie that change is about to end, and could bring back an older one.
    const before = this.#turn;
    let done = () => {};
    this.#turn = new Promise<void>((resolve) => (done = resolve));
    await before.catch(() => {});
    let kept = true;
    const name = this.session.cookie.slice(0, this.session.cookie.indexOf('='));
    const signedIn = sessionFetch(this.session, send, { replacing: true });
    const watching: typeof fetch = async (input, init) => {
      const answer = await signedIn(input, init);
      const value = name ? cookieSet(setCookiesOf(answer.headers), name) : null;
      const cookie = value === null ? null : `${name}=${value}`;
      if (cookie && cookie !== this.session.cookie) {
        const was = { ...this.session };
        const keeping = this.keep({ server: this.session.server, cookie }, was);
        // Signing out began: the new session is ended, and not taken.
        if (keeping === 'left') return answer;
        // In place at once: the old session is gone on the server already.
        this.session.cookie = cookie;
        this.#swapped += 1;
        await keeping.catch(() => {
          kept = false;
        });
        for (const listener of [...this.#listeners]) listener();
      }
      return answer;
    };
    try {
      return { value: await request(watching), kept };
    } finally {
      done();
      this.#pending -= 1;
      if (this.#pending === 0) for (const resolve of this.#settled.splice(0)) resolve();
    }
  }
}

// One for each session, whichever screens of its account show it: a second
// screen knows of a change the first began.
const swapsBySession = new WeakMap<Session, SessionSwaps>();

/** `session`'s changes of cookie, kept with `keep`. */
export function swapsOf(
  session: Session,
  keep: (session: Session, next: Session, before: Session) => Promise<void> | 'left',
): SessionSwaps {
  let swaps = swapsBySession.get(session);
  if (!swaps) {
    swaps = new SessionSwaps(session, (next, before) => keep(session, next, before));
    swapsBySession.set(session, swaps);
  }
  return swaps;
}

/** `session` goes with a new cookie from a sign-in to its account again. */
export const signedInAgain = (session: Session): void => swapsBySession.get(session)?.signedIn();

/**
 * One change at a time, for as long as the account screen is shown: a row
 * closed, or You left and shown again, draws its form afresh, and joins
 * the change under way rather than starting another beside it.
 */
export class OneAtATime {
  #busy = false;
  #listeners = new Set<() => void>();

  busy = (): boolean => this.#busy;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  /** Runs `action` unless one is under way. False if it didn't run. */
  async run(action: () => Promise<void>): Promise<boolean> {
    if (this.#busy) return false;
    this.#set(true);
    try {
      await action();
      return true;
    } finally {
      this.#set(false);
    }
  }

  #set(busy: boolean) {
    this.#busy = busy;
    for (const listener of this.#listeners) listener();
  }
}

/** The changes the sign-in settings make, each one at a time. */
export type SecurityTurns = { password: OneAtATime; twoFactor: OneAtATime };

export const securityTurns = (): SecurityTurns => ({
  password: new OneAtATime(),
  twoFactor: new OneAtATime(),
});

/** A JSON body, or undefined for one that isn't. */
async function bodyOf(answer: Response): Promise<unknown> {
  try {
    return JSON.parse(await answer.text());
  } catch {
    return undefined;
  }
}

/**
 * A Better Auth route's answer, as its client reads it: the body when it
 * succeeded, otherwise its `{ code, message }`, or WikiStow's own `{ error: {
 * code, message } }` from a hook in front of it.
 */
export async function authCall(
  server: string,
  send: typeof fetch,
  path: string,
  { method = 'POST', body }: { method?: 'GET' | 'POST'; body?: unknown } = {},
): Promise<unknown> {
  let answer: Response;
  try {
    answer = await send(`${server}/api/auth${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(method === 'POST' && { body: JSON.stringify(body ?? {}) }),
      signal: AbortSignal.timeout(SECURITY_WAIT_MS),
    });
  } catch {
    throw new SecurityError(NO_ANSWER, 'No answer', 0);
  }
  const read = await bodyOf(answer);
  if (answer.ok) {
    if (read === undefined) throw new SecurityError('unreadable-response', 'Unreadable', 0);
    return read;
  }
  const refusal = refusalOf(read);
  if (refusal) throw new SecurityError(refusal.code, refusal.message, answer.status);
  // A proxy's page, or the server failing: as no answer.
  if (answer.status === 429) throw new SecurityError('rate-limited', 'Too many', 429);
  throw new SecurityError(NO_ANSWER, `HTTP ${answer.status}`, answer.status);
}

function refusalOf(body: unknown): { code: string; message: string } | null {
  if (typeof body !== 'object' || body === null) return null;
  const inner = 'error' in body && typeof body.error === 'object' ? body.error : body;
  if (typeof inner !== 'object' || inner === null || !('code' in inner)) return null;
  const { code } = inner;
  const message = 'message' in inner && typeof inner.message === 'string' ? inner.message : '';
  return typeof code === 'string' && code ? { code, message } : null;
}

/** What the phone shows of the account's sign-in: whether two-factor is on. */
export async function twoFactorOn(server: string, send: typeof fetch): Promise<boolean> {
  // A GET never renews the session (`deferSessionRefresh`), and the phone
  // takes no cookie from it.
  const read = await authCall(server, send, '/get-session', { method: 'GET' });
  const user =
    typeof read === 'object' && read !== null && 'user' in read ? (read.user as unknown) : null;
  if (typeof user !== 'object' || user === null) {
    // The server's word that there is no such session.
    throw new SecurityError('unauthenticated', 'Signed out', 401);
  }
  return 'twoFactorEnabled' in user && user.twoFactorEnabled === true;
}

/** Setting two-factor up, as `/two-factor/enable` answers. */
export type TwoFactorSetup = { uri: string; secret: string | null; backupCodes: string[] };

export function setupOf(read: unknown): TwoFactorSetup {
  if (
    typeof read !== 'object' ||
    read === null ||
    !('totpURI' in read) ||
    typeof read.totpURI !== 'string' ||
    !('backupCodes' in read) ||
    !Array.isArray(read.backupCodes)
  ) {
    throw new SecurityError('unreadable-response', 'Unreadable', 0);
  }
  let secret: string | null = null;
  try {
    secret = new URL(read.totpURI).searchParams.get('secret');
  } catch {
    // Shown without the key: the link still sets it up.
  }
  return {
    uri: read.totpURI,
    secret,
    backupCodes: read.backupCodes.filter((code): code is string => typeof code === 'string'),
  };
}

export function codesOf(read: unknown): string[] {
  if (
    typeof read !== 'object' ||
    read === null ||
    !('backupCodes' in read) ||
    !Array.isArray(read.backupCodes)
  ) {
    throw new SecurityError('unreadable-response', 'Unreadable', 0);
  }
  return read.backupCodes.filter((code): code is string => typeof code === 'string');
}

/** A passkey, as the list names it. */
export type Passkey = { id: string; name: string | null; createdAt: string };

export function passkeysOf(read: unknown): Passkey[] {
  if (!Array.isArray(read)) throw new SecurityError('unreadable-response', 'Unreadable', 0);
  return read.flatMap((each: unknown) => {
    if (typeof each !== 'object' || each === null) return [];
    const { id, name, createdAt } = each as Record<string, unknown>;
    if (typeof id !== 'string') return [];
    return [
      {
        id,
        name: typeof name === 'string' && name ? name : null,
        createdAt: typeof createdAt === 'string' ? createdAt : '',
      },
    ];
  });
}

/** The phone's own API client for the routes it calls here, signed in as `session`. */
export function securityApi(session: Session, send: typeof fetch) {
  const signedIn = sessionFetch(session, send);
  return createApiClient({
    baseUrl: session.server,
    fetch: (url, init) => signedIn(url, { ...init, signal: AbortSignal.timeout(SECURITY_WAIT_MS) }),
  });
}

/** The desktop and phone apps signed in to the account, newest first. */
export const listApps = (api: ReturnType<typeof securityApi>) =>
  api.call(desktopRoutes.listDesktopSessions).then((answer) => answer.sessions);

/** Signs one app out. */
export const signAppOut = (api: ReturnType<typeof securityApi>, sessionId: string) =>
  api.call(desktopRoutes.revokeDesktopSession, { params: { sessionId } });

/**
 * A recent sign-in for this session (`POST /api/me/reauth`): the password,
 * then, when two-factor is on, a code with it. `code-required` asks for it.
 */
export const reauthenticate = (
  api: ReturnType<typeof securityApi>,
  password: string,
  code?: { kind: 'totp' | 'backup'; value: string },
) =>
  api
    .call(accountRoutes.reauthenticate, { body: { password, ...(code && { code }) } })
    .then((answer) => answer.status);

/** The form's checks on a new password, as the web's (`NewPassword`). */
export function passwordProblem(
  current: string,
  password: string,
  confirm: string,
): 'currentEmpty' | 'short' | 'long' | 'mismatch' | null {
  if (current.length === 0) return 'currentEmpty';
  if (password.length < 12) return 'short';
  if (password.length > 256) return 'long';
  if (password !== confirm) return 'mismatch';
  return null;
}

/** A setup code as typed: six digits, spaces around them dropped. */
export const totpCode = (typed: string): string | null => {
  const code = typed.trim();
  return /^\d{6}$/.test(code) ? code : null;
};
