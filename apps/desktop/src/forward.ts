import { ANSWER_WAIT_HEADER } from '@wikistow/contracts';

/**
 * Where the pages' API requests go, and the server's cookies that go with
 * them, as a `Cookie` header: the session, and the device cookie that keeps
 * password checks from counting against the account (`password-guesses.ts`).
 */
export type Upstream = { origin: string; cookie: string | null };

/**
 * The server's answer, for the page, and the cookies it set or cleared (a
 * password change replaces the session), which `cookiesAfter` takes in.
 */
export type Forwarded = { response: Response; setCookies: string[] };

// Headers a page may not choose: who it is and what it carries are the app's
// to say. The body is re-sent whole, so its length and framing are recomputed.
// The connection's own headers stay with the page's connection, as any
// proxy's do (RFC 9110, 7.6.1); HTTP/2 refuses a request that carries them.
const DROPPED_REQUEST = [
  'cookie',
  'origin',
  'referer',
  'authorization',
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'keep-alive',
  'proxy-connection',
  'te',
  'upgrade',
  ANSWER_WAIT_HEADER,
];

// How much longer than the page this waits for an answer's headers, so the
// page is the one that gives up, and says why.
const AFTER_THE_PAGE_MS = 1_000;
// The longest wait a page may ask for.
const LONGEST_WAIT_MS = 60_000;

// The cookies stay in the main process. `fetch` has already decoded the
// body, so its encoding and length no longer describe it.
const DROPPED_RESPONSE = ['set-cookie', 'content-encoding', 'content-length', 'transfer-encoding'];

/**
 * Send one of the pages' `app://wikistow/api/…` requests on to the server, as
 * the server's own pages would send it: with the session cookie and the
 * server's origin. Better Auth refuses a request with cookies and no origin,
 * and the server refuses any origin but its own, so the origin is replaced,
 * never dropped. Redirects come back as they are, so the cookie never
 * follows one anywhere.
 *
 * Electron doesn't say when a page gives a request up before its answer's
 * headers (its `request.signal`, passed on in case it does, never aborts
 * then), so a read waits only a moment longer than the page said it would
 * (`ANSWER_WAIT_HEADER`), and is then given up, which ends it on the server.
 * A page that stops reading a body cancels it, which ends it too. Over
 * HTTP/1.1 either closes the request's connection; over HTTP/2 (main's
 * `fetch`, `server-fetch.ts`) it resets only the request's stream, and the
 * connection stays for the others.
 */
export async function forward(
  request: Request,
  upstream: Upstream,
  send: typeof fetch = fetch,
): Promise<Forwarded> {
  const url = new URL(request.url);
  const headers = new Headers(request.headers);
  // An agent the app runs (the page chat's) sends its own token, and never
  // goes with the person's session (protocol section 9.6).
  const agent = headers.get('authorization')?.startsWith('Bearer wsa_') ?? false;
  // What `Connection` names belongs to that connection too.
  const named = (headers.get('connection') ?? '').split(',').map((name) => name.trim());
  for (const name of [...named.filter(Boolean), ...DROPPED_REQUEST])
    if (!(agent && name.toLowerCase() === 'authorization')) headers.delete(name);
  headers.set('origin', upstream.origin);
  if (upstream.cookie && !agent) headers.set('cookie', upstream.cookie);
  const wait = Number(request.headers.get(ANSWER_WAIT_HEADER));
  const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
  const stop = new AbortController();
  const timer =
    Number.isInteger(wait) && wait > 0 && wait <= LONGEST_WAIT_MS
      ? setTimeout(
          () => stop.abort(new DOMException('No answer in time', 'TimeoutError')),
          wait + AFTER_THE_PAGE_MS,
        )
      : undefined;
  let answer: Response;
  try {
    answer = await send(`${upstream.origin}${url.pathname}${url.search}`, {
      method: request.method,
      headers,
      redirect: 'manual',
      signal: AbortSignal.any([request.signal, stop.signal]),
      ...(hasBody ? { body: await request.arrayBuffer() } : {}),
    });
  } finally {
    clearTimeout(timer);
  }
  const kept = new Headers(answer.headers);
  for (const name of DROPPED_RESPONSE) kept.delete(name);
  return {
    response: new Response(answer.body, {
      status: answer.status,
      statusText: answer.statusText,
      headers: kept,
    }),
    setCookies: answer.headers.getSetCookie(),
  };
}

// The session's cookies, as `__Secure-better-auth.…` over HTTPS; the data
// cookie may be cut into numbered chunks. As the server's `SESSION_COOKIE`.
const SESSION_COOKIE =
  /^(__Secure-)?better-auth\.(session_token|session_data(\.\d+)?|dont_remember)$/;
const SESSION_TOKEN = /^(__Secure-)?better-auth\.session_token$/;

const pairs = (header: string | null) =>
  (header?.split('; ') ?? []).map((pair) => {
    const split = pair.indexOf('=');
    return split > 0 ? [pair.slice(0, split), pair.slice(split + 1)] : ['', ''];
  });

const sessionToken = (header: string | null) =>
  pairs(header).find(([name = '']) => SESSION_TOKEN.test(name))?.[1] ?? null;

/** Whether the `Cookie` header holds a session, and not only the server's other cookies. */
export const hasSession = (header: string | null) => sessionToken(header) !== null;

/** Whether two `Cookie` headers hold the same session, or both none. */
export const sameSession = (one: string | null, other: string | null) =>
  sessionToken(one) === sessionToken(other);

const cookieName = (setCookie: string) => {
  const pair = setCookie.split(';', 1)[0] ?? '';
  return pair.slice(0, Math.max(pair.indexOf('='), 0)).trim();
};

/**
 * The `Cookie` header `current` becomes with the `setCookies` of an answer
 * to a request sent with `sentWith`, or undefined when nothing changes.
 * The session's cookies change only if the session the request went with is
 * still the one held: an answer to one sent before a sign-in or a password
 * change replaced it can't put the ended session back, nor clear the new
 * one. Its other cookies, as the password-guess device cookie, are taken
 * in either way, beside the session held now (#1184).
 */
export function cookiesAfter(
  current: string | null,
  sentWith: string | null,
  setCookies: string[],
): string | null | undefined {
  const same = sameSession(current, sentWith);
  const taken = same
    ? setCookies
    : setCookies.filter((setCookie) => !SESSION_COOKIE.test(cookieName(setCookie)));
  return cookieChange(current, taken);
}

/**
 * What the server's `Set-Cookie` headers make of the `Cookie` header
 * `current`: the new header, null when no cookie is left, or undefined when
 * nothing changed. One server, so paths and domains don't matter.
 */
export function cookieChange(
  current: string | null,
  setCookies: string[],
): string | null | undefined {
  const jar = new Map<string, string>();
  for (const pair of current?.split('; ') ?? []) {
    const split = pair.indexOf('=');
    if (split > 0) jar.set(pair.slice(0, split), pair.slice(split + 1));
  }
  let changed = false;
  for (const header of setCookies) {
    const [pair = '', ...attributes] = header.split(';');
    const split = pair.indexOf('=');
    if (split <= 0) continue;
    const name = pair.slice(0, split).trim();
    const value = pair.slice(split + 1).trim();
    const expired = attributes.some((attribute) => /^\s*max-age\s*=\s*0\s*$/i.test(attribute));
    if (value === '' || expired) changed = jar.delete(name) || changed;
    else if (jar.get(name) !== value) {
      jar.set(name, value);
      changed = true;
    }
  }
  if (!changed) return undefined;
  return jar.size === 0 ? null : [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
}
