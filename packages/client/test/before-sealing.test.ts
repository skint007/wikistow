// When a session under a new key tells its device that what is kept is about
// to be sealed again (`beforeSealing`), over the real `openSession`: a phone
// opens offline with the earlier key until then, and not after (#1924).
import { expect, it } from 'vite-plus/test';
import {
  AccountId,
  createApiClient,
  generateIdentity,
  IdentityId,
  InstallationId,
  keptOperations,
  memoryKeptStore,
  newId,
  newPayload,
  openSession,
  SpaceId,
} from '../src/index.ts';

const installationId = newId(InstallationId);

/** Opens a session under a second key, over a change queued under the first; the contacts answered or not. */
async function opening({ answers }: { answers: boolean }) {
  const id = newId(IdentityId);
  const first = generateIdentity({ kind: 'human', id });
  const second = generateIdentity({ kind: 'human', id, keyVersion: 2 });
  const store = memoryKeptStore();
  const before = await keptOperations.KeptContent.open(store, { identity: first, installationId });
  await before.keepList({ spaces: [], order: { homeId: null, spaceIds: [] }, shared: [] });
  await before.queue.newPage({
    spaceId: newId(SpaceId),
    parentId: null,
    payload: newPayload({ title: 'Typed offline', markdown: 'Words' }),
  });
  const names = async () =>
    [...(await store.items.list()), ...(await store.queue.list())].map((item) => item.name).sort();
  const kept = await names();
  const asked: string[] = [];
  const told: { asked: string[]; kept: string[] }[] = [];
  const session = openSession(
    createApiClient({
      fetch: async (url) => {
        const { pathname } = new URL(url, 'http://app');
        asked.push(pathname);
        if (pathname === '/api/installation')
          return Response.json({ installationId, publicRegistration: false, restore: null });
        if (!answers) throw new TypeError('No connection');
        return Response.json({ record: null, chain: [] });
      },
    }),
    {
      accountId: AccountId.parse('sealing-account'),
      identity: second,
      retired: [first],
      vaultKey: new Uint8Array(32),
    },
    {
      content: store,
      beforeSealing: async () => void told.push({ asked: [...asked], kept: await names() }),
    },
  );
  const opened = await session.then(
    () => true,
    () => false,
  );
  return { opened, asked, told, kept, after: await names() };
}

it('tells once the server has answered all it is asked, with nothing sealed again yet', async () => {
  const { opened, asked, told, kept, after } = await opening({ answers: true });
  expect(opened).toBe(true);
  expect(told).toEqual([{ asked, kept }]);
  expect(asked).toContain('/api/me/contacts');
  expect(after).not.toEqual(kept);
});

it('never tells, and leaves what is kept as it was, while the server doesn’t answer', async () => {
  const { opened, told, kept, after } = await opening({ answers: false });
  expect(opened).toBe(false);
  expect(told).toEqual([]);
  expect(after).toEqual(kept);
});
