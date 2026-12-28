// Changes made offline, brought back after an app from before #1693 sealed
// them with wiped keys (#1720), against the real server: nothing of them goes
// until the person tries it again, and then never over what is newer there.
import {
  generateIdentity,
  keptOperations,
  memoryKeptStore,
  newFolderMetadata,
  newPayload,
  openSession,
  pageOperations as pages,
  spaceOperations as spaces,
  type PageId,
} from '@wikistow/client';
import { afterAll, beforeAll, expect, it, vi } from 'vite-plus/test';
import { personWithVault } from './support/content.ts';
import { createTestApp, type TestApp } from './support/harness.ts';

/** While `on`, items are sealed as an app from before #1693 did: with wiped keys too. */
const released = vi.hoisted(() => ({ on: false }));
vi.mock('../../../packages/client/src/device-seal.ts', async (original) => {
  const { releasedSealer } =
    await import('../../../packages/client/test/support/released-sealer.ts');
  return releasedSealer(await original(), released);
});

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.drop());

it('wait for the person, and tried again never replace what is newer on the server', async () => {
  const person = await personWithVault(t);
  const { ctx } = person;
  const spaceId = await spaces.createSpace(ctx, { name: 'Notes' });
  const make = (title: string) =>
    pages.createPage(ctx, { spaceId, parentId: null, title, markdown: 'first words' });
  const [same, changed, trashed, deleted, moved] = await Promise.all(
    ['Same', 'Changed', 'Trashed', 'Deleted', 'Moved'].map(make),
  );
  const folder = await spaces.createFolder(ctx, { spaceId, parentId: null, name: 'Folder' });
  const head = async (id: PageId) => (await pages.loadPage(ctx, id)).heads.draftHead!;

  // Made offline under a key the person replaced since.
  const identity = person.vault.identity;
  const earlier = generateIdentity({ kind: 'human', id: identity.public.id });
  const vault = { ...person.vault, retired: [earlier] };
  const { installationId } = ctx;
  const store = memoryKeptStore();
  const before = await keptOperations.KeptContent.open(store, {
    identity: earlier,
    installationId,
  });
  // The first of them, sealed well before the keys went.
  const made = await before.queue.newFolder({
    spaceId,
    parentId: null,
    metadata: newFolderMetadata('Made offline'),
  });
  for (const pageId of [same!, changed!, trashed!]) {
    await before.queue.saveDraft({
      page: { spaceId, pageId },
      basedOn: await head(pageId),
      region: null,
      payload: newPayload({ title: 'Mine', markdown: 'typed offline' }),
      seen: null,
    });
  }
  // Made on the server by a request whose answer was lost, and renamed there since.
  const landed = await before.queue.newFolder({
    spaceId,
    parentId: null,
    metadata: newFolderMetadata('Old name'),
    tried: true,
  });
  const metadata = newFolderMetadata('Old name');
  await spaces.createFolderAs(ctx, { spaceId, parentId: null, folderId: landed.id, metadata });
  const nameNow = async () => {
    const { folders } = await spaces.loadStructure(ctx, spaceId);
    const found = folders.find(({ id }) => id === landed.id)?.metadata;
    return { found, name: found?.opened.kind === 'current' && found.opened.metadata.name };
  };
  const { found } = await nameNow();
  await spaces.updateMetadata(ctx, {
    spaceId,
    subject: { kind: 'folder', folderId: landed.id },
    current: found!,
    changes: { name: 'Newer name' },
  });
  await before.queue.delete({ spaceId, id: deleted!, node: 'page', name: 'Deleted' });
  await before.queue.move({ spaceId, id: moved!, node: 'page', name: 'Moved', parentId: folder });

  // The released app sealed them again, its keys wiped once it had sealed the first.
  const keys = [identity, earlier].map((key) => ({
    ...key,
    boxSecretKey: key.boxSecretKey.slice(),
  }));
  const { write } = store.queue;
  store.queue.write = async (name, sealed) => {
    for (const key of keys) key.boxSecretKey.fill(0);
    return write(name, sealed);
  };
  released.on = true;
  await keptOperations.sealKeptAgain(store, {
    identity: keys[0]!,
    installationId,
    retired: [keys[1]!],
  });
  released.on = false;
  store.queue.write = write;

  // Meanwhile a page was changed, and one deleted, elsewhere.
  await pages.editDraft(ctx, { spaceId, pageId: changed! }, { markdown: 'newer words' });
  await pages.deleteNode(ctx, { spaceId, nodeId: trashed! });

  const next = await openSession(person.api, vault, { content: store });
  const queue = next.keptContent!.queue;
  const waiting = async () =>
    new Map<string, string | undefined>(
      (await queue.entries()).map((entry) => [entry.id, entry.failure?.kind]),
    );
  const all = [same!, changed!, trashed!, landed.id, deleted!, moved!].map(
    (id): [string, string] => [id, 'refused'],
  );
  expect(await waiting()).toEqual(
    new Map<string, string | undefined>([[made.id, undefined], ...all]),
  );
  // Nothing of them goes on its own, and the rest does.
  const heads = async () =>
    Promise.all([same!, changed!, deleted!, moved!].map((id) => pages.loadPage(ctx, id)));
  const untouched = await heads();
  expect(await queue.send(next)).toBe('sent');
  expect(await waiting()).toEqual(new Map(all));
  expect(await heads()).toEqual(untouched);

  // Tried again, each meets what the server has as any change does.
  for (const id of [same!, changed!, trashed!]) await queue.retry({ kind: 'page', id });
  expect(await queue.send(next)).toBe('sent');
  expect(await waiting()).toEqual(
    new Map<string, string | undefined>([
      [changed!, 'conflict'],
      [trashed!, 'gone'],
      [landed.id, 'refused'],
      [deleted!, 'refused'],
      [moved!, 'refused'],
    ]),
  );
  const textOf = async (pageId: PageId) => {
    const { opened } = await pages.openRevisionOf(
      ctx,
      { spaceId, pageId },
      'draft',
      await head(pageId),
      {
        fresh: true,
      },
    );
    return opened.kind === 'current' && opened.payload.markdown;
  };
  expect(await textOf(same!)).toBe('typed offline');
  expect(await textOf(changed!)).toBe('newer words');
  // A folder that may be there already says what trying it again does to its
  // name: renamed since, it asks which stays (#1726).
  const entry = (await queue.entries()).find(({ id }) => id === landed.id);
  expect(entry?.failure).toMatchObject({
    message: expect.stringMatching(/asks you which to keep/),
  });
  await queue.retry({ kind: 'folder', id: landed.id });
  expect(await queue.send(next)).toBe('sent');
  expect((await queue.entries()).find(({ id }) => id === landed.id)).toMatchObject({
    kind: 'rename',
    failure: { kind: 'conflict' },
  });
  expect((await nameNow()).name).toBe('Newer name');
  await queue.discard({ kind: 'rename', id: landed.id });
  expect(await queue.send(next)).toBe('sent');
  expect((await nameNow()).name).toBe('Newer name');
});
