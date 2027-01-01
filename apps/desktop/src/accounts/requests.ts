// The API requests of an account's pages, sent on with its session. Each is
// the account's from its start, so its answer's cookies go to that account
// however late they come, and only there.
import { accountRoutes } from '@wikistow/contracts';
import { z } from 'zod';
import { cookiesAfter, forward, hasSession, sameSession } from '../forward.ts';
import type { About, DesktopAccount } from './account.ts';

const ME = accountRoutes.me.path;

const Me = z.object({
  account: z.object({ id: z.string().min(1), name: z.string(), email: z.string() }),
});

/** Whose session the server's `/api/me` answer says it is; null for any other answer. */
export function whoseIn(text: string): About | null {
  try {
    const { account } = Me.parse(JSON.parse(text));
    return { id: account.id, name: account.name, email: account.email };
  } catch {
    return null;
  }
}

/** Whether a refusal is WikiStow's own word that the session is over, as the pages take it, and not a proxy's. */
function saysSignedOut(text: string): boolean {
  try {
    const answer: unknown = JSON.parse(text);
    return ['unauthenticated', 'account-suspended'].includes(Refusal.parse(answer).error.code);
  } catch {
    return false;
  }
}
const Refusal = z.object({ error: z.object({ code: z.string() }) });

/** What the pages are told of a request with no session: they ask for a sign-in. */
export const signInFirst = () =>
  Response.json({ error: { code: 'unauthenticated', message: 'Sign in first' } }, { status: 401 });

/** How long the app asks a server whose session it has before it gives up. */
const ASK_MS = 15_000;

/**
 * Whose the session just made by `server` is, by the server's word, with the
 * cookies to keep: the session's, as that answer changed them. Null if it
 * didn't say.
 */
export async function whoIs(
  origin: string,
  cookie: string,
  send: typeof fetch = fetch,
): Promise<{ about: About; cookies: string[] } | null> {
  try {
    const { response, setCookies } = await forward(
      new Request(`${origin}${ME}`),
      { origin, cookie },
      (url, init) => send(url, { ...init, signal: AbortSignal.timeout(ASK_MS) }),
    );
    const about = response.ok ? whoseIn(await response.text()) : null;
    return about && { about, cookies: setCookies };
  } catch {
    return null;
  }
}

export type SenderOptions = {
  /** Ends a session on its server; nobody waits for the answer. */
  endOnServer: (server: string, cookie: string) => void;
};

export function accountRequests({ endOnServer }: SenderOptions) {
  /** Asks under way whose an account's session is, one for each, with the answer's status. */
  const asking = new WeakMap<DesktopAccount, Promise<number>>();

  /** `request` with the account's session, keeping any cookie the server changes. */
  async function pass(account: DesktopAccount, request: Request, send: typeof fetch) {
    const origin = account.server();
    if (!origin) throw new Error('No server');
    const sentWith = account.cookie();
    const sent = await forward(request, { origin, cookie: sentWith }, send);
    // Into the cookies held now, which other answers may have changed
    // meanwhile; the session's only if nothing replaced it (`cookiesAfter`).
    const next =
      account.gone() || account.server() !== origin
        ? undefined
        : cookiesAfter(account.cookie(), sentWith, sent.setCookies);
    if (next !== undefined) account.setCookie(next);
    return sent.response;
  }

  /**
   * `/api/me`, whose answer says whose the session is. Another account's
   * can only be one an app from before #1883 left, signed in to on the same
   * server just before the update: its session ends, and what this account
   * keeps stays for its own next sign-in.
   */
  async function me(
    account: DesktopAccount,
    request: Request,
    send: typeof fetch,
  ): Promise<Response> {
    const origin = account.server();
    const sentWith = account.cookie();
    const answer = await pass(account, request, send);
    // The session held now, and not one a sign-in replaced meanwhile.
    const current = () => sameSession(account.cookie(), sentWith);
    if (answer.status === 401 || answer.status === 403) {
      const refusal = await answer.text();
      // One sent with no session, as its file couldn't be read, says nothing of it.
      if (hasSession(sentWith) && current() && saysSignedOut(refusal)) account.answered(false);
      return new Response(refusal, { status: answer.status, headers: answer.headers });
    }
    if (!answer.ok) return answer;
    const text = await answer.text();
    const whose = whoseIn(text);
    if (whose && !account.gone()) {
      const mine = await account.whoseNow();
      if (mine && mine.id !== whose.id) {
        // Of a session that a sign-in replaced since: asked again with that one.
        if (!current()) return me(account, request, send);
        if (origin && sentWith) endOnServer(origin, sentWith);
        account.endSession();
        return signInFirst();
      }
      if (current()) account.answered(true);
      account.noted(whose);
    }
    return new Response(text, { status: answer.status, headers: answer.headers });
  }

  /**
   * Send `request` on to the account's server with its session. Fails when
   * there is no answer, or while nobody knows whose the session is, so
   * nothing the account keeps is sent as somebody else.
   */
  return async function toServer(
    account: DesktopAccount,
    request: Request,
    send: typeof fetch = fetch,
  ): Promise<Response> {
    if (account.gone() || !account.server()) return signInFirst();
    const asks = request.method === 'GET' && new URL(request.url).pathname === ME;
    if (asks) return me(account, request, send);
    if (account.cookie() && !account.checked()) {
      const ask =
        asking.get(account) ??
        me(account, new Request(new URL(ME, request.url)), (url, init) =>
          fetch(url, { ...init, signal: AbortSignal.timeout(ASK_MS) }),
        )
          .then(async ({ status, body }) => {
            await body?.cancel().catch(() => {});
            return status;
          })
          .finally(() => asking.delete(account));
      asking.set(account, ask);
      const status = await ask;
      // Refused as signed out: so will this be, which the pages act on.
      if (!account.checked() && status !== 401) throw new Error('Not known whose this is');
    }
    return pass(account, request, send);
  };
}
