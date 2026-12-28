import { QueryClient } from '@tanstack/react-query';
import { accountRoutes } from '@wikistow/contracts';
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { api, meQuery } from '../src/api.ts';
import { authClient } from '../src/auth/client.ts';
import { sessionTurn } from '../src/auth/session-turn.ts';
import { forgetKept, keptMe } from '../src/data/kept-store.ts';

// The browser's requests that may change its session cookie take turns
// across its tabs (`session-turn.ts`). Turning two-factor on or off, and
// changing the password with other devices signed out, replace the session:
// Better Auth ends the old one before its answer brings the new cookie. A
// read of who is signed in, which renews the session, that went with the
// old cookie was refused, and the tab went to sign-in (#1143); one that
// renewed the old session and landed after the new cookie put the old one
// back (#1182). A sign-out sent meanwhile went with the old cookie and left
// the new session signed in (#1174).

afterEach(async () => {
  vi.restoreAllMocks();
  await forgetKept();
});

const ME = {
  account: {
    id: '00000000-0000-4000-8000-000000001182',
    email: 'turn@example.test',
    name: 'turn',
    role: 'user',
    theme: 'system',
    language: 'system',
    languageChosenAt: null,
    avatar: null,
    listed: true,
  },
  session: { createdAt: '2026-12-14T00:00:00.000Z' },
  identity: null,
};

const signedOut = () =>
  Response.json({ error: { code: 'unauthenticated', message: 'Sign in' } }, { status: 401 });

/** Resolves when `release` is called. */
function held() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => (release = resolve));
  return { promise, release };
}

type Sent = { path: string; session: string };

/**
 * The server, with the browser's session as `session.now`: a password
 * change replaces it, a sign-out ends it, and `/api/me` is refused for a
 * session that isn't the live one. `hold` holds a path's answer until its
 * promise resolves; the session changes only as the answer comes, as the
 * cookie does.
 */
function server(hold: Record<string, Promise<void>> = {}) {
  const session = { now: 'old', live: new Set(['old']) };
  const sent: Sent[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const path = new URL(input instanceof Request ? input.url : String(input), location.href)
      .pathname;
    const went = session.now;
    sent.push({ path, session: went });
    const answer = hold[path];
    if (answer) await answer;
    if (path === accountRoutes.me.path) {
      return session.live.has(went) ? Response.json(ME) : signedOut();
    }
    if (path === '/api/auth/change-password') {
      session.live.delete(went);
      session.live.add('new');
      session.now = 'new';
      return Response.json({ token: 'new', user: ME.account });
    }
    if (path === '/api/auth/sign-out') {
      session.live.delete(went);
      session.now = 'none';
      return Response.json({ success: true });
    }
    throw new Error(`Not expected: ${path}`);
  });
  return { sent, session };
}

/** Once a request waits for the session turn, which something else holds. */
const waitingForTurn = () =>
  expect
    .poll(async () => {
      const { pending = [] } = await navigator.locks.query();
      return pending.filter((lock) => lock.name === 'wikistow-session').length;
    })
    .toBe(1);

const changePassword = () =>
  authClient.changePassword({
    currentPassword: 'a long password',
    newPassword: 'another long password',
    revokeOtherSessions: true,
  });

it('reads who is signed in only once a replacement under way has landed', async () => {
  const landing = held();
  const { sent } = server({ '/api/auth/change-password': landing.promise });
  const changing = changePassword();
  await expect.poll(() => sent.length).toBe(1);
  const read = new QueryClient().fetchQuery(meQuery);
  // Its turn comes once the new cookie has come.
  await waitingForTurn();
  expect(sent).toHaveLength(1);
  landing.release();
  await changing;
  expect(await read).toMatchObject({ account: { id: ME.account.id } });
  expect(sent).toEqual([
    { path: '/api/auth/change-password', session: 'old' },
    { path: accountRoutes.me.path, session: 'new' },
  ]);
});

it('replaces the session only once a read that renews it has its answer', async () => {
  const answer = held();
  const { sent, session } = server({ [accountRoutes.me.path]: answer.promise });
  const read = new QueryClient().fetchQuery(meQuery);
  await expect.poll(() => sent.length).toBe(1);
  const changing = changePassword();
  await waitingForTurn();
  // The renewal's answer, with the old session's cookie, lands first, and
  // the replacement's new cookie after it, so the new one stays (#1182).
  expect(sent).toHaveLength(1);
  answer.release();
  expect(await read).toMatchObject({ account: { id: ME.account.id } });
  await changing;
  expect(session.now).toBe('new');
  expect(sent.map(({ path }) => path)).toEqual([
    accountRoutes.me.path,
    '/api/auth/change-password',
  ]);
});

it('signs out the session a replacement under way brings', async () => {
  const landing = held();
  const { sent, session } = server({ '/api/auth/change-password': landing.promise });
  const changing = changePassword();
  await expect.poll(() => sent.length).toBe(1);
  const out = authClient.signOut();
  await waitingForTurn();
  expect(sent).toHaveLength(1);
  landing.release();
  await changing;
  await out;
  // It went with the new cookie, so the new session is the one ended (#1174).
  expect(sent[1]).toEqual({ path: '/api/auth/sign-out', session: 'new' });
  expect(session.live.size).toBe(0);
});

it('waits for another tab’s turn, which takes the same Web Lock', async () => {
  const { sent } = server();
  const otherTab = held();
  let inTurn!: () => void;
  const turnTaken = new Promise<void>((resolve) => (inTurn = resolve));
  const holding = navigator.locks.request('wikistow-session', async () => {
    inTurn();
    await otherTab.promise;
  });
  await turnTaken;
  const out = authClient.signOut();
  await waitingForTurn();
  expect(sent).toEqual([]);
  otherTab.release();
  await holding;
  await out;
  expect(sent.map(({ path }) => path)).toEqual(['/api/auth/sign-out']);
});

it('reads who is signed in in its turn from any caller, as after replacing keys', async () => {
  const landing = held();
  const { sent } = server({ '/api/auth/change-password': landing.promise });
  const changing = changePassword();
  await expect.poll(() => sent.length).toBe(1);
  const read = api.call(accountRoutes.me);
  await waitingForTurn();
  expect(sent).toHaveLength(1);
  landing.release();
  await changing;
  await read;
  expect(sent[1]).toEqual({ path: accountRoutes.me.path, session: 'new' });
});

it('goes on from what’s kept when the turn doesn’t come in time', async () => {
  // Signed in, the account kept, as the app keeps it.
  const { sent } = server();
  expect(await new QueryClient().fetchQuery(meQuery)).toMatchObject({ account: ME.account });
  // Another tab's request in the turn gets no answer.
  const otherTab = held();
  let inTurn!: () => void;
  const turnTaken = new Promise<void>((resolve) => (inTurn = resolve));
  const holding = navigator.locks.request('wikistow-session', async () => {
    inTurn();
    await otherTab.promise;
  });
  await turnTaken;
  // As with no answer: what's kept, without sending anything.
  expect(await new QueryClient().fetchQuery(meQuery)).toMatchObject({ account: ME.account });
  expect(sent).toHaveLength(1);
  otherTab.release();
  await holding;
});

it('is signed out at once by a refusal', async () => {
  const { sent, session } = server();
  session.live.clear();
  expect(await new QueryClient().fetchQuery(meQuery)).toBeNull();
  expect(sent).toHaveLength(1);
});

it('doesn’t keep the account read after a sign-out while it waited its turn', async () => {
  const landing = held();
  const { sent } = server({ '/api/auth/change-password': landing.promise });
  const changing = changePassword();
  await expect.poll(() => sent.length).toBe(1);
  const read = new QueryClient().fetchQuery(meQuery);
  await waitingForTurn();
  // Signing out, in this tab or another, deletes what's kept meanwhile.
  await forgetKept();
  landing.release();
  await changing;
  expect(await read).toMatchObject({ account: { id: ME.account.id } });
  expect(sent[1]).toEqual({ path: accountRoutes.me.path, session: 'new' });
  expect(await keptMe()).toBeNull();
});

it('gives up waiting for the turn in time where the page has no Web Locks', async () => {
  // As a page served over plain HTTP: turns within the tab only.
  Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true });
  try {
    const stalled = held();
    const holding = sessionTurn(() => stalled.promise);
    let ran = false;
    const waiting = sessionTurn(async () => {
      ran = true;
    }, AbortSignal.timeout(20));
    await expect(waiting).rejects.toThrow();
    stalled.release();
    await holding;
    // Given up, it never runs.
    await sessionTurn(async () => {});
    expect(ran).toBe(false);
  } finally {
    Reflect.deleteProperty(navigator, 'locks');
  }
  expect(navigator.locks).toBeDefined();
});
