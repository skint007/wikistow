import { systemRoutes } from '@wikistow/contracts';
import { expect, it, vi } from 'vite-plus/test';
import { ApiError, type ApiClient } from '../src/api/client.ts';
import {
  closeSession,
  generateIdentity,
  IdentityId,
  InstallationId,
  MAX_RECENT,
  memoryKeptStore,
  newId,
  openSession,
  PageId,
  queueOperations,
  recentPages,
  SpaceId,
  type KeptStore,
  type PrivateIdentity,
  type UnlockedVault,
} from '../src/index.ts';

const installationId = newId(InstallationId);
const person = () => generateIdentity({ kind: 'human', id: newId(IdentityId) });
// Only what opening a session asks; the pages opened ask for nothing.
const call = vi.fn(async (route: unknown) => {
  if (route === systemRoutes.installation) return { installationId, restore: null };
  if (!route) throw new ApiError(0, 'network', 'No answer');
  return { record: null, chain: [] };
});
const open = (content: KeptStore, identity: PrivateIdentity, retired: PrivateIdentity[] = []) =>
  openSession(
    { call } as unknown as ApiClient,
    {
      identity: {
        ...identity,
        boxSecretKey: identity.boxSecretKey.slice(),
        signSecretKey: identity.signSecretKey.slice(),
      },
      retired,
      accountId: 'account',
    } as unknown as UnlockedVault,
    { content },
  );
const page = () => ({ spaceId: newId(SpaceId), pageId: newId(PageId) });

it('lists the latest 20 pages opened, each once, kept sealed for the next session and told to nobody', async () => {
  const content = memoryKeptStore();
  const identity = person();
  const ctx = await open(content, identity);
  const asked = call.mock.calls.length;
  const recent = recentPages(ctx);
  const pages = Array.from({ length: MAX_RECENT + 2 }, page);
  for (const each of pages) await recent.opened(each);
  const latest = pages.toReversed().slice(0, MAX_RECENT);
  expect(recent.get()).toEqual(latest);
  await recent.opened(latest[4]!);
  const expected = [latest[4]!, ...latest.filter((_, at) => at !== 4)];
  expect(recent.get()).toEqual(expected);
  // The one open already changes nothing.
  const shown = recent.get();
  await recent.opened(latest[4]!);
  expect(recent.get()).toBe(shown);
  expect(call.mock.calls).toHaveLength(asked);

  // Not counted among what signing out would lose, and no ID to be read of it.
  expect(await queueOperations.queuedChanges(content)).toBe(0);
  const items = await content.queue.list();
  expect(items).toHaveLength(1);
  const bytes = Buffer.from((await content.queue.read(items[0]!.name))!).toString('latin1');
  expect(items[0]!.name + bytes).not.toContain(latest[0]!.pageId);

  closeSession(ctx);
  const next = recentPages(await open(content, identity));
  await next.heard();
  expect(next.get()).toEqual(expected);
  await next.clear();
  expect(next.get()).toEqual([]);
  expect(await content.queue.list()).toEqual([]);
});

it('puts a page that moved to another space where it was, under its new ID', async () => {
  const recent = recentPages(await open(memoryKeptStore(), person()));
  const [a, b, c, moved] = [page(), page(), page(), page()];
  for (const each of [c, b, a]) await recent.opened(each);
  await recent.moved(b.pageId, moved);
  expect(recent.get()).toEqual([a, moved, c]);
  // Opened where it is now before it was known to have moved.
  await recent.moved(c.pageId, a);
  expect(recent.get()).toEqual([a, moved]);
});

it('keeps what two tabs opened, and shows each what the other did', async () => {
  const content = memoryKeptStore();
  const identity = person();
  const one = recentPages(await open(content, identity));
  const two = recentPages(await open(content, identity));
  one.onKept(() => void two.heard());
  two.onKept(() => void one.heard());
  const [a, b] = [page(), page()];
  await Promise.all([one.opened(a), two.opened(b)]);
  const both = (list: readonly { pageId: string }[]) => list.map((p) => p.pageId).toSorted();
  await vi.waitFor(() => {
    expect(both(one.get())).toEqual(both([a, b]));
    expect(two.get()).toEqual(one.get());
  });
  await two.clear();
  await vi.waitFor(() => expect(one.get()).toEqual([]));
});

it('goes on for the session where the device can’t keep them, and never writes over a list it couldn’t read', async () => {
  const content = memoryKeptStore();
  const identity = person();
  const [kept, opened] = [page(), page()];
  const first = await open(content, identity);
  await recentPages(first).opened(kept);
  closeSession(first);
  const read = vi.spyOn(content.queue, 'read').mockResolvedValue(null);
  const recent = recentPages(await open(content, identity));
  await recent.opened(opened);
  expect(recent.get()).toEqual([opened]);
  read.mockRestore();
  await recent.heard();
  expect(recent.get()).toEqual([kept]);
  // One that couldn't be cleared says so.
  vi.spyOn(content.queue, 'remove').mockRejectedValue(new Error('Held'));
  await expect(recent.clear()).rejects.toThrow('Held');
  expect(recent.get()).toEqual([]);
});

it('writes nothing once the session ended, as for a page still opening at a lock or sign-out', async () => {
  const content = memoryKeptStore();
  const ctx = await open(content, person());
  const recent = recentPages(ctx);
  await recent.heard();
  const opening = recent.opened(page());
  closeSession(ctx);
  await opening;
  await recent.opened(page());
  expect(await content.queue.list()).toEqual([]);
});

it('follows replaced keys, the pages opened since first', async () => {
  const content = memoryKeptStore();
  const [before, after] = [person(), person()];
  const [a, b, c] = [page(), page(), page()];
  const earlier = recentPages(await open(content, before));
  for (const each of [b, a]) await earlier.opened(each);
  const now = recentPages(await open(content, after));
  for (const each of [b, c]) await now.opened(each);
  // Unlocking with the earlier keys at hand takes up what they sealed.
  const next = recentPages(await open(content, after, [before]));
  await next.heard();
  expect(next.get()).toEqual([c, b, a]);
  expect(await content.queue.list()).toHaveLength(1);
});

it('is ready once what was kept is read, and says so even when there was nothing, or it failed', async () => {
  for (const fails of [false, true]) {
    const content = memoryKeptStore();
    const ctx = await open(content, person());
    const { promise, resolve } = Promise.withResolvers<void>();
    const run = content.queueExclusive.bind(content);
    content.queueExclusive = async (work) => {
      await promise;
      if (fails) throw new Error('No room');
      return run(work);
    };
    const recent = recentPages(ctx);
    const heard = vi.fn();
    recent.subscribe(heard);
    expect(recent.ready).toBe(false);
    resolve();
    await vi.waitFor(() => expect(recent.ready).toBe(true));
    expect(heard).toHaveBeenCalledTimes(1);
    expect(recent.get()).toEqual([]);
  }
});
