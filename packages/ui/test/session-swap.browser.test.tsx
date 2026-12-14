import { QueryClient } from '@tanstack/react-query';
import { accountRoutes } from '@wikistow/contracts';
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { meQuery } from '../src/api.ts';
import { replacingSession } from '../src/auth/session-swap.ts';
import { forgetKept, keptMe } from '../src/data/kept-store.ts';

// Turning two-factor on or off, and changing the password with other
// devices signed out, replace this tab's session: Better Auth ends the old
// one before its answer brings the new cookie. A read of who is signed in
// that went with the old cookie is refused, though the person is still
// signed in, and the tab went to sign-in (#1143).

afterEach(async () => {
  vi.restoreAllMocks();
  await forgetKept();
});

const ME = {
  account: {
    id: '00000000-0000-4000-8000-000000001143',
    email: 'swap@example.test',
    name: 'swap',
    role: 'user',
    theme: 'system',
    language: 'system',
    languageChosenAt: null,
    avatar: null,
  },
  session: { createdAt: '2026-12-13T00:00:00.000Z' },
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

/**
 * `/api/me` as the server answers it: refused while `oldCookie()` says the
 * browser still sends the session the swap ended, the account after.
 * Each read waits for `answer` first, when given.
 */
function meServer(oldCookie: () => boolean, answer?: Promise<void>) {
  const sent: boolean[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    expect(input).toContain(accountRoutes.me.path);
    const old = oldCookie();
    sent.push(old);
    if (answer) await answer;
    return old ? signedOut() : Response.json(ME);
  });
  return sent;
}

it('reads who is signed in again once a swap under way as it was sent lands', async () => {
  let swapped = false;
  const sent = meServer(() => !swapped);
  const swap = held();
  const swapping = replacingSession(async () => {
    await swap.promise;
    swapped = true;
  });
  const read = new QueryClient().fetchQuery(meQuery);
  await expect.poll(() => sent.length).toBe(1);
  swap.release();
  await swapping;
  expect(await read).toMatchObject({ account: { id: ME.account.id } });
  // Refused once, with the old cookie, then answered with the new one.
  expect(sent).toEqual([true, false]);
});

it('reads who is signed in again when a swap starts before the answer comes', async () => {
  let swapped = false;
  const answer = held();
  const sent = meServer(() => !swapped, answer.promise);
  const read = new QueryClient().fetchQuery(meQuery);
  await expect.poll(() => sent.length).toBe(1);
  // The session the read went with ends as the swap is made, before it's answered.
  const swap = held();
  const swapping = replacingSession(async () => {
    await swap.promise;
    swapped = true;
  });
  answer.release();
  swap.release();
  await swapping;
  expect(await read).toMatchObject({ account: { id: ME.account.id } });
  expect(sent).toEqual([true, false]);
});

it('is signed out when the swap itself is refused', async () => {
  const sent = meServer(() => true);
  const swap = held();
  const swapping = replacingSession(async () => {
    await swap.promise;
    throw new Error('Refused');
  });
  const read = new QueryClient().fetchQuery(meQuery);
  await expect.poll(() => sent.length).toBe(1);
  swap.release();
  await expect(swapping).rejects.toThrow('Refused');
  expect(await read).toBeNull();
  // Asked once more, after the swap: still refused, so the session is over.
  expect(sent).toEqual([true, true]);
});

it('is signed out at once by a refusal with no swap', async () => {
  const sent = meServer(() => true);
  expect(await new QueryClient().fetchQuery(meQuery)).toBeNull();
  expect(sent).toEqual([true]);
});

it('doesn’t keep the account read again after a sign-out while the swap was landing', async () => {
  let swapped = false;
  const sent = meServer(() => !swapped);
  const swap = held();
  const swapping = replacingSession(async () => {
    await swap.promise;
    swapped = true;
  });
  const read = new QueryClient().fetchQuery(meQuery);
  await expect.poll(() => sent.length).toBe(1);
  // Signing out, in this tab or another, deletes what's kept meanwhile.
  await forgetKept();
  swap.release();
  await swapping;
  await read;
  expect(sent).toEqual([true, false]);
  expect(await keptMe()).toBeNull();
});
