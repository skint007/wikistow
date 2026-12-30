import { expect, it } from 'vite-plus/test';
import {
  generateIdentity,
  IdentityId,
  InstallationId,
  keptSealer,
  memoryKeptStore,
  newId,
  PageId,
  RevisionId,
} from '../src/index.ts';
import { dropOlder, MAX_OLDER, noteOlder, readOlder } from '../src/kept-older.ts';

const installationId = newId(InstallationId);
const sealer = () =>
  keptSealer({
    identity: generateIdentity({ kind: 'human', id: newId(IdentityId) }),
    installationId,
  });
const drafts = (count: number) => Array.from({ length: count }, () => newId(RevisionId));

it('goes on with what was noted of a page only where its new base goes on from that one', async () => {
  const store = memoryKeptStore();
  const mine = sealer();
  const pageId = newId(PageId);
  const [first, second, third, fourth, other, before] = drafts(6) as [
    RevisionId,
    RevisionId,
    RevisionId,
    RevisionId,
    RevisionId,
    RevisionId,
  ];
  await noteOlder(store, mine, { pageId, base: second, older: [first] });
  await noteOlder(store, mine, { pageId, base: fourth, older: [third, second] });
  expect(await readOlder(store, mine)).toEqual([
    { pageId, base: fourth, older: [third, second, first] },
  ]);
  // Of a base whose place after the last isn't known, only what is.
  await noteOlder(store, mine, { pageId, base: other, older: [before] });
  expect(await readOlder(store, mine)).toEqual([{ pageId, base: other, older: [before] }]);
});

it('notes the newest drafts of each page, sealed, and lets go of them with the key', async () => {
  const store = memoryKeptStore();
  const mine = sealer();
  const pageId = newId(PageId);
  const [base, ...older] = drafts(MAX_OLDER + 5) as [RevisionId, ...RevisionId[]];
  await noteOlder(store, mine, { pageId, base, older });
  expect(await readOlder(store, mine)).toEqual([
    { pageId, base, older: older.slice(0, MAX_OLDER) },
  ]);
  const items = await store.queue.list();
  const sealed = JSON.stringify(
    await Promise.all(
      items.map(async ({ name }) => [
        name,
        new TextDecoder().decode((await store.queue.read(name))!),
      ]),
    ),
  );
  for (const hidden of [pageId, base, older[0]!]) expect(sealed).not.toContain(hidden);
  expect(await readOlder(store, sealer())).toEqual([]);

  const listed = new Set(items.map(({ name }) => name));
  await dropOlder(store, sealer(), listed);
  expect(await store.queue.list()).toHaveLength(1);
  await dropOlder(store, mine, listed);
  expect(await store.queue.list()).toEqual([]);
});
