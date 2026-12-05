import { QueryClient } from '@tanstack/react-query';
import type { MeAnswer } from '@wikistow/client';
import { accountRoutes } from '@wikistow/contracts';
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { meQuery } from '../src/api.ts';
import { forgetKept, keptFor, keptMe, meKeeper } from '../src/data/kept-store.ts';

afterEach(async () => {
  vi.restoreAllMocks();
  await forgetKept();
});

const ME = {
  account: {
    id: '00000000-0000-4000-8000-00000000092a',
    email: 'kept@example.test',
    name: 'kept',
    role: 'user',
    theme: 'system',
    language: 'system',
    languageChosenAt: null,
    avatar: null,
  },
  session: { createdAt: '2026-12-05T00:00:00.000Z' },
  identity: null,
};

/** `fetch` whose `/api/me` answers `ME` once `release` is called, and not before. */
function heldMe() {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  let asked!: () => void;
  const sent = new Promise<void>((resolve) => (asked = resolve));
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    expect(input).toContain(accountRoutes.me.path);
    asked();
    await held;
    return Response.json(ME);
  });
  return { sent, release };
}

it('keeps the account for offline after reading it', async () => {
  await keptFor(ME.account);
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(ME));
  await new QueryClient().fetchQuery(meQuery);
  expect(await keptMe()).toMatchObject({ account: { id: ME.account.id } });
});

it('doesn’t keep the account again when a read of it finishes after signing out (#929)', async () => {
  await keptFor(ME.account);
  const { sent, release } = heldMe();
  const read = new QueryClient().fetchQuery(meQuery);
  await sent;
  // Sign-out deletes what's kept while the read waits for its answer.
  await forgetKept();
  release();
  await read;
  expect(await keptMe()).toBeNull();
  // Nothing was made again for the next person to find.
  const databases = await indexedDB.databases();
  expect(databases.map((db) => db.name)).not.toContain('wikistow-kept');
});

it('deletes an answer that was being kept when signing out started (#929)', async () => {
  // Nothing is kept yet, so keeping the answer notes whose it is first. It
  // is being written as signing out starts: the sign-out waits for it, then
  // deletes it with the rest.
  const keeping = meKeeper()(ME as MeAnswer);
  const signingOut = forgetKept();
  await Promise.all([keeping, signingOut]);
  expect(await keptMe()).toBeNull();
  const databases = await indexedDB.databases();
  expect(databases.map((db) => db.name)).not.toContain('wikistow-kept');
});
