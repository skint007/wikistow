// The app's session with a server: which server, and the session cookie the
// server gave this app when it signed in (`sign-in.ts`). Nothing here names
// the phone: `device.ts` supplies the secure store, and tests supply a map.
import { accountRoutes, serverOrigin } from '@wikistow/contracts';
import { ApiError, createApiClient } from '@wikistow/client/api';
import { z } from 'zod';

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
 * which reads back as no session.
 */
export async function forgetSession(secret: SecretText, session: Session): Promise<void> {
  const kept = await keptSession(secret).catch(() => null);
  if (kept && kept.cookie !== session.cookie) return;
  try {
    await secret.clear();
  } catch {
    await secret.write('').catch(() => {});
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

/** What the note says of `session`: a hash, so it holds no secret, and names this session only. */
const signingOutTag = (session: Session, sha256: (bytes: Uint8Array) => Uint8Array) =>
  `signing-out:${hex(sha256(new TextEncoder().encode(`${session.server}\n${session.cookie}`)))}`;

/**
 * Notes that the phone is signing out of `session`, before anything is
 * cleared: an app closed while the clearing waits finishes it at the next
 * start (`signingOut`). A note that can't be written leaves the sign-out as
 * it was without one.
 */
export function noteSigningOut(
  note: PlainNote,
  session: Session,
  sha256: (bytes: Uint8Array) => Uint8Array,
): void {
  try {
    note.write(signingOutTag(session, sha256));
  } catch {
    // The clearing goes on; only a close in the middle of it is left uncovered.
  }
}

/** Whether a sign-out of `session` was begun and not finished. */
export function signingOut(
  note: PlainNote,
  session: Session,
  sha256: (bytes: Uint8Array) => Uint8Array,
): boolean {
  try {
    return note.read() === signingOutTag(session, sha256);
  } catch {
    return false;
  }
}

/** The sign-out is done, or the note is about some other session: it goes. */
export function clearSigningOut(note: PlainNote): void {
  try {
    note.clear();
  } catch {
    // Left, it names a session that is gone, and matches none.
  }
}

/**
 * `fetch` for the session's server, signed in as the session. It sends the
 * cookie itself and the server's own address as `Origin`: the server refuses
 * a cookie without one, and any origin but its own. The phone's own cookie
 * store is left out of it (`credentials`), so the only session sent is this
 * one. A redirect is an error: it could carry the cookie to another server.
 */
export function sessionFetch(session: Session, send: typeof fetch = fetch): typeof fetch {
  return (input, init) => {
    const headers = new Headers(init?.headers);
    headers.set('origin', session.server);
    headers.set('cookie', session.cookie);
    return send(input, { ...init, headers, credentials: 'omit', redirect: 'error' });
  };
}

/** Whose account a session is. */
export interface Account {
  id: string;
  name: string;
  email: string;
}

/** What asking the server who a session is came to. */
export type WhoAmI =
  | { state: 'signed-in'; account: Account }
  /** The server no longer knows the session: signed out there, or expired. */
  | { state: 'signed-out' }
  /** The server didn't answer, or not as a WikiStow server does. The session may be fine. */
  | { state: 'unreachable' };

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
    const { account } = await api.call(accountRoutes.me);
    return {
      state: 'signed-in',
      account: { id: account.id, name: account.name, email: account.email },
    };
  } catch (error) {
    // The server's own word that it knows no such session. A 401 from
    // anything in front of it, such as a proxy asking for a password during
    // maintenance, says nothing about the session.
    if (error instanceof ApiError && error.code === 'unauthenticated')
      return { state: 'signed-out' };
    return { state: 'unreachable' };
  }
}
