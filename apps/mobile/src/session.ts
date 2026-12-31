// The app's session with a server: which server, and the session cookie the
// server gave this app when it signed in (`sign-in.ts`). Nothing here names
// the phone: `device.ts` supplies the secure store, and tests supply a map.
import { accountRoutes, serverOrigin } from '@wikistow/contracts';
import { ApiError, createApiClient } from '@wikistow/client/api';
import { z } from 'zod';
import type { MeAnswer } from './kept';

/** Where the app is signed in, and as what. The cookie is a secret. */
export interface Session {
  /** The server's address, as `serverOrigin` writes it. */
  server: string;
  /** `name=value`, as the server answered the sign-in. */
  cookie: string;
}

const Kept = z.object({ server: z.string(), cookie: z.string().min(1) });

/** A place for one secret text that outlives the app closing. */
export interface SecretText {
  read(): Promise<string | null>;
  write(text: string): Promise<void>;
  clear(): Promise<void>;
}

/** The session the phone kept, if it kept one that still reads as a session. */
export async function keptSession(secret: SecretText): Promise<Session | null> {
  const text = await secret.read();
  if (text === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const kept = Kept.safeParse(parsed);
  // An address the app wouldn't sign in to today isn't sent the cookie either.
  if (!kept.success || serverOrigin(kept.data.server) !== kept.data.server) return null;
  return kept.data;
}

/**
 * Keeps `session`, or fails with nothing kept: a store that took the session
 * and then couldn't hold on to it is cleared, so the app doesn't open later
 * on a session it had said it couldn't keep.
 */
export async function keepSession(secret: SecretText, session: Session): Promise<void> {
  try {
    await secret.write(JSON.stringify({ server: session.server, cookie: session.cookie }));
  } catch (error) {
    await forgetSession(secret, session);
    throw error;
  }
}

/**
 * Forgets `session`, if it is the one kept: a later sign-in's session is
 * left alone. If the store won't remove it, it is written over with nothing,
 * which reads back as no session. True once the store says `session` is no
 * longer the one kept; false if it still is, or the store can't say.
 */
export async function forgetSession(secret: SecretText, session: Session): Promise<boolean> {
  const kept = await keptSession(secret).catch(() => null);
  if (kept && kept.cookie !== session.cookie) return true;
  // Read back only after a clear or overwrite the store said it made: on
  // Android a failed one can still read back as done, from memory, while the
  // session stays on disk.
  let made = true;
  try {
    await secret.clear();
  } catch {
    await secret.write('').catch(() => {
      made = false;
    });
  }
  if (!made) return false;
  try {
    const after = await keptSession(secret);
    return after === null || after.cookie !== session.cookie;
  } catch {
    return false;
  }
}

/**
 * A note in a plain file of the app's, outside the secure store, read and
 * written at once. On iOS every secure store call waits in one line behind
 * a Face ID prompt, so a sign-out's clearing can wait as long as a prompt
 * stays open; the note can't.
 */
export interface PlainNote {
  read(): string | null;
  write(text: string): void;
  clear(): void;
}

const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

/**
 * What the note says of `session`: a hash, so it holds no secret, and names
 * this session only; and who ended it, the person or the server, which
 * deletes less of what the phone keeps (`Leaving.forgetKept`).
 */
const signingOutTag = (
  session: Session,
  sha256: (bytes: Uint8Array) => Uint8Array,
  byServer: boolean,
) => `${byServer ? BY_SERVER : BY_PERSON}:${sessionTag(session, sha256)}`;

/** A note's tag for whichever session the account has: no hash is all zeros. */
const ANY_SESSION = '0'.repeat(64);
const BY_PERSON = 'signing-out';
const BY_SERVER = 'signed-out-by-server';

/** A session's tag, which holds no secret: the hash of its server and cookie. */
export const sessionTag = (session: Session, sha256: (bytes: Uint8Array) => Uint8Array) =>
  hex(sha256(new TextEncoder().encode(`${session.server}\n${session.cookie}`)));

/**
 * Notes that the phone is signing out of `session`, before anything is
 * cleared: an app closed while the clearing waits, or one whose store
 * wouldn't clear, finishes it at the next start (`signingOut`). False if the
 * note couldn't be written; the clearing goes on without it.
 */
export function noteSigningOut(
  note: PlainNote,
  session: Session,
  sha256: (bytes: Uint8Array) => Uint8Array,
  byServer = false,
): boolean {
  try {
    note.write(signingOutTag(session, sha256, byServer));
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether a sign-out of `session` was begun and not finished, or null if
 * the note can't be read: then nobody can tell, and it stays.
 */
export function signingOut(
  note: PlainNote,
  session: Session,
  sha256: (bytes: Uint8Array) => Uint8Array,
): boolean | null {
  const by = signedOutBy(note, session, sha256);
  return by === null ? null : by !== 'none';
}

/**
 * What a note's text says: no note; a sign-out begun by the person or the
 * server, of the session with that tag; or something else, as a note an
 * app closed while writing left empty, which says a sign-out was begun of
 * a session nobody can name.
 */
type NoteSays = { kind: 'none' } | { kind: 'person' | 'server'; tag: string } | { kind: 'unknown' };

const NOTE = new RegExp(`^(${BY_PERSON}|${BY_SERVER}):([0-9a-f]{64})$`);

function noteSays(text: string | null): NoteSays {
  if (text === null) return { kind: 'none' };
  const found = NOTE.exec(text);
  if (!found) return { kind: 'unknown' };
  return { kind: found[1] === BY_SERVER ? 'server' : 'person', tag: found[2] ?? '' };
}

/**
 * Who began the unfinished sign-out of `session`: the person, the server,
 * or `none` begun; null if the note can't be read. A note that says
 * nothing whole is taken as about this session, by the server: one sign-in
 * too many at worst, with nothing deleted.
 */
export function signedOutBy(
  note: PlainNote,
  session: Session,
  sha256: (bytes: Uint8Array) => Uint8Array,
): 'person' | 'server' | 'none' | null {
  let says: NoteSays;
  try {
    says = noteSays(note.read());
  } catch {
    return null;
  }
  if (says.kind === 'unknown') return 'server';
  if (says.kind === 'none') return 'none';
  if (says.tag !== ANY_SESSION && says.tag !== sessionTag(session, sha256)) return 'none';
  return says.kind;
}

/**
 * Who began the sign-out a note names, whichever session it is about; null
 * for none. A note that says nothing whole counts as the server's, whose
 * sign-out deletes the least (#1866): nobody can say the person asked for
 * more, and the account can still be removed. One that can't be read says
 * nothing at all.
 */
function leftOver(note: PlainNote): 'person' | 'server' | 'unread' | null {
  let says: NoteSays;
  try {
    says = noteSays(note.read());
  } catch {
    return 'unread';
  }
  if (says.kind === 'none') return null;
  return says.kind === 'unknown' ? 'server' : says.kind;
}

/** Who began a sign-out not finished, for listing the account (`leftOver`). */
export const signOutBegun = leftOver;

/**
 * Notes that everything an account keeps is to go, as signing out does, for
 * one that isn't open: what is left of it is finished as a sign-out by the
 * person is, whichever session it still has, as one that can't be read now.
 * Throws if it couldn't be noted.
 */
export const noteForgetting = (note: PlainNote): void => note.write(`${BY_PERSON}:${ANY_SESSION}`);

/** The sign-out is done, or the note is about some other session: it goes. */
export function clearSigningOut(note: PlainNote): void {
  try {
    note.clear();
  } catch {
    // Left, it names a session that is gone, and matches none.
  }
}

/** What signing out and starting do besides the session, which the app supplies. */
export interface Leaving {
  /** Forget the remembered vault key. */
  forgetKey(): Promise<unknown>;
  /**
   * Delete what the phone kept for offline use (ADR 0009, decision 10);
   * `byServer`, for a session the server ended, only what opens it offline.
   * False if that failed: the sign-out isn't done, and its note stays.
   */
  forgetKept(byServer: boolean): Promise<boolean>;
  /** Tell the server the session is over; nobody waits for the answer. */
  tellServer(session: Session): void;
}

/**
 * Sign the phone out of `session`: noted first (`noteSigningOut`), with
 * whether the server ended it (`byServer`), then the remembered key, what's
 * kept and the session forgotten. The note goes only once the
 * session has; a store that wouldn't clear it is tried again at the next
 * start (`startingSession`), and once more now when there is no note either.
 * False while any of it is left to do.
 */
export async function endSession(
  secret: SecretText,
  note: PlainNote,
  session: Session,
  sha256: (bytes: Uint8Array) => Uint8Array,
  leaving: Pick<Leaving, 'forgetKey' | 'forgetKept'>,
  byServer = false,
): Promise<boolean> {
  const noted = noteSigningOut(note, session, sha256, byServer);
  const [, deleted] = await Promise.all([
    leaving.forgetKey().catch(() => {}),
    leaving.forgetKept(byServer).catch(() => false),
  ]);
  let gone = await forgetSession(secret, session);
  if (!gone && !noted) gone = await forgetSession(secret, session);
  // What's kept not deleted, the note stays, and the next start deletes it.
  if (gone && deleted) clearSigningOut(note);
  return gone && deleted;
}

/**
 * The session to open the app on, or null to ask for a sign-in. A kept
 * session whose sign-out was begun and not finished (`signingOut`) is
 * finished first: the server told again in case it never heard, the key,
 * what's kept and the session forgotten, and null. The note stays until the session is
 * gone. It is dropped only once the store said what it keeps, and that is
 * no session or another one: a store or note that didn't answer may still
 * hold the session the note is about. With a note that can't be read, it
 * opens nothing, as the note may be about this session, and deletes nothing
 * either: nobody asked for that. Signing in to the account again clears the
 * note (`finishLeftOver`).
 */
export async function startingSession(
  secret: SecretText,
  note: PlainNote,
  sha256: (bytes: Uint8Array) => Uint8Array,
  leaving: Leaving,
): Promise<Session | null> {
  let session: Session | null = null;
  let read = true;
  try {
    session = await keptSession(secret);
  } catch {
    read = false;
  }
  // A note that doesn't answer is asked once more. Still silent, nothing is
  // opened: that could reopen a session its owner left.
  let by = session ? signedOutBy(note, session, sha256) : null;
  if (session && by === null) by = signedOutBy(note, session, sha256);
  if (session && by === null) return null;
  // Who began it says how much of what's kept goes.
  const noted = by === null ? null : by !== 'none';
  if (session && noted) {
    leaving.tellServer(session);
    const [, deleted] = await Promise.all([
      leaving.forgetKey().catch(() => {}),
      leaving.forgetKept(by === 'server').catch(() => false),
    ]);
    if ((await forgetSession(secret, session)) && deleted) clearSigningOut(note);
    return null;
  }
  // A note about no session kept now, or another one: that session went,
  // and what's kept may not have. Its delete is finished first.
  if (read && (session === null || noted === false)) await finishLeftOver(note, leaving);
  return session;
}

/**
 * Finish a sign-out whose session is gone but whose delete of what's kept
 * may not have been done, as the note says who began it, then drop the
 * note; it stays if the delete fails again. Run at the start, and before a
 * new session is kept, so signing in again never leaves it undone. False
 * if the delete failed, or the note couldn't be dropped: a new session
 * isn't kept then, as the note would delete what it keeps. A note that
 * can't be read is dropped with nothing deleted: what's kept is sealed, for
 * the account that signs in again.
 */
export async function finishLeftOver(
  note: PlainNote,
  leaving: Pick<Leaving, 'forgetKept'>,
): Promise<boolean> {
  const left = leftOver(note);
  if (!left) return true;
  if (left !== 'unread' && !(await leaving.forgetKept(left === 'server').catch(() => false)))
    return false;
  try {
    note.clear();
    return true;
  } catch {
    return false;
  }
}

/**
 * The secure store's session, written and cleared one at a time, so a new
 * session a change on the server gave (`keep`, #1264) and a sign-out's
 * clearing (`leave`) never overlap, and neither undoes the other. Once the
 * phone begins leaving a session, a new cookie for it is never kept: it is
 * ended on the server (`tellServer`) instead.
 */
export function storeTurns(secret: SecretText, tellServer: (session: Session) => void) {
  let turn: Promise<unknown> = Promise.resolve();
  // The account's session, one object from when it opens until it is left:
  // every screen that opens the account meanwhile, and a sign-in to it
  // again, has the same one, so whichever cookie the store ends up with is
  // the one its requests go with.
  let live: Session | null = null;
  const left = new WeakSet<Session>();
  const inTurn = <T>(run: () => Promise<T>): Promise<T> => {
    const next = turn.then(run, run);
    turn = next.catch(() => {});
    return next;
  };
  return {
    /**
     * Keep `next`, the session a change gave in place of `session`'s cookie
     * `before`. Failing, `before` goes from the store too, as the server
     * ended it, and the next start asks to sign in.
     */
    keep: (session: Session, next: Session, before: Session): Promise<void> | 'left' => {
      // Decided as it comes, before anything takes the new cookie: one that
      // came before the sign-out began is kept, and the sign-out's clearing,
      // in turn after it, clears it. One after is never taken at all.
      if (left.has(session)) {
        tellServer(next);
        return 'left';
      }
      return inTurn(async () => {
        try {
          await keepSession(secret, next);
        } catch (error) {
          await forgetSession(secret, before).catch(() => false);
          throw error;
        }
        // As it is kept, too: a sign-in's cookie kept before it came between.
        session.cookie = next.cookie;
      });
    },
    /** Leave `session`: from now on no new cookie for it is kept, and `clear` runs in turn. */
    leave: <T>(session: Session, clear: () => Promise<T>): Promise<T> => {
      left.add(session);
      if (live === session) live = null;
      return inTurn(clear);
    },
    /** The account opens with `kept`, read from the store: the session every screen of it goes with. */
    opened: (kept: Session): Session => (live ??= kept),
    /**
     * `next`, from a new sign-in to the account, is kept in the store now:
     * the session it has open goes on with that cookie, and is the answer.
     */
    signedIn: (next: Session): Session => {
      live ??= next;
      live.cookie = next.cookie;
      return live;
    },
    /** `work` with the store to itself, as opening the account, or signing in to it again. */
    run: inTurn,
  };
}

export type StoreTurns = ReturnType<typeof storeTurns>;

/**
 * A session whose cookie a change on the server can replace, as a password
 * change does (`SessionSwaps` in `account-security.ts`): whether one is
 * under way, and when none is.
 */
export interface CookieChanges {
  busy(): boolean;
  settled(): Promise<void>;
}

const changing = new WeakMap<Session, CookieChanges>();

/** From now on, `session`'s requests allow for its cookie being replaced (`sessionFetch`). */
export function followCookie(session: Session, changes: CookieChanges): void {
  changing.set(session, changes);
}

/**
 * `fetch` for the session's server, signed in as the session. It sends the
 * cookie itself and the server's own address as `Origin`: the server refuses
 * a cookie without one, and any origin but its own. The phone's own cookie
 * store is left out of it (`credentials`), so the only session sent is this
 * one. A redirect is an error: it could carry the cookie to another server.
 *
 * The cookie is read as each request goes. A request refused for want of a
 * session (401, which the server answers having done nothing) whose cookie
 * was replaced meanwhile (`followCookie`) is sent again with the new one,
 * once no change is under way, each try judged by the cookie it went with,
 * so nothing that was under way then takes a change for a sign-out. Within
 * the request's own deadline (its signal), and at most a few times. Not a
 * body that is a stream, which can't be read twice; nor with `replacing`, for
 * a change's own request.
 */
export function sessionFetch(
  session: Session,
  send: typeof fetch = fetch,
  { replacing = false }: { replacing?: boolean } = {},
): typeof fetch {
  type Input = Parameters<typeof send>[0];
  const once = (input: Input, init: RequestInit | undefined, cookie: string) => {
    const headers = new Headers(init?.headers);
    headers.set('origin', session.server);
    headers.set('cookie', cookie);
    return send(input, { ...init, headers, credentials: 'omit', redirect: 'error' });
  };
  return async (input, init) => {
    let used = session.cookie;
    let answer = await once(input as Input, init, used);
    const changes = replacing ? undefined : changing.get(session);
    if (!changes || isStream(init?.body)) return answer;
    for (let tries = 0; answer.status === 401 && tries < CHANGED_TRIES; tries += 1) {
      // Waited for no longer than the request's own deadline allows.
      if (changes.busy()) await untilAborted(changes.settled(), init?.signal);
      if (session.cookie === used || init?.signal?.aborted) return answer;
      // The refused answer's body is left unread: drop it.
      void answer.body?.cancel().catch(() => {});
      used = session.cookie;
      answer = await once(input as Input, init, used);
    }
    return answer;
  };
}

/** `wait`, or until `signal` aborts, whichever is first. */
function untilAborted(wait: Promise<void>, signal: AbortSignal | null | undefined): Promise<void> {
  if (!signal) return wait;
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      signal.removeEventListener('abort', done);
      resolve();
    };
    signal.addEventListener('abort', done);
    void wait.then(done);
  });
}

/** How many times a request goes again with a cookie replaced under it: a change needs one each. */
const CHANGED_TRIES = 3;

const isStream = (body: unknown) =>
  typeof ReadableStream !== 'undefined' && body instanceof ReadableStream;

/** Whose account a session is. */
export interface Account {
  id: string;
  name: string;
  email: string;
  /** Null when the account shows its initials. */
  avatar: string | null;
  /** Whether the list of people shows the account; null from a server without the setting. */
  listed: boolean | null;
}

/** What asking the server who a session is came to. */
export type WhoAmI =
  /** `me` is the server's whole answer, which the phone keeps for opening offline. */
  | { state: 'signed-in'; account: Account; me: MeAnswer }
  /** The server no longer knows the session: signed out there, or expired. */
  | { state: 'signed-out' }
  /**
   * The server didn't answer, or not as a WikiStow server does. The session
   * may be fine. `answered` when WikiStow itself answered, with a refusal of
   * its own other than the session's and short of a 5xx: the server is there.
   */
  | { state: 'unreachable'; answered?: boolean };

/** How long the app waits for the server before it calls it unreachable. */
export const SERVER_WAIT_MS = 15_000;

export async function whoAmI(
  session: Session,
  send: typeof fetch = fetch,
  waitMs = SERVER_WAIT_MS,
): Promise<WhoAmI> {
  const signedIn = sessionFetch(session, send);
  const api = createApiClient({
    baseUrl: session.server,
    // A phone's connection can open and then say nothing: without a limit
    // the app would wait on it for good.
    fetch: (url, init) => signedIn(url, { ...init, signal: AbortSignal.timeout(waitMs) }),
  });
  try {
    const me = await api.call(accountRoutes.me);
    const { account } = me;
    return {
      state: 'signed-in',
      account: {
        id: account.id,
        name: account.name,
        email: account.email,
        avatar: account.avatar,
        listed: account.listed,
      },
      me,
    };
  } catch (error) {
    // The server's own word that it knows no such session. A 401 from
    // anything in front of it, such as a proxy asking for a password during
    // maintenance, says nothing about the session.
    if (error instanceof ApiError && error.code === 'unauthenticated')
      return { state: 'signed-out' };
    // WikiStow's own refusal (its JSON error, not a proxy's page) is an answer.
    // Not a 5xx, though: the server failing is as good as no answer, and the
    // app goes on with what's kept until it answers again.
    const answered =
      error instanceof ApiError &&
      error.status < 500 &&
      error.code !== 'network' &&
      error.code !== 'unreadable-response';
    return { state: 'unreachable', ...(answered && { answered }) };
  }
}
