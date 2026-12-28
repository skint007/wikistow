import {
  generateIdentity,
  IdentityId,
  keyHash,
  newContactsPayloads,
  PageId,
  RevisionId,
  searchOperations,
  SpaceId,
  type ClientContext,
  type UnlockedVault,
} from '@wikistow/client';
import { QueryClient } from '@tanstack/react-query';
import { expect, it, vi } from 'vite-plus/test';
import { searchIndexKey, treeQuery } from '../src/data/queries.ts';
import { vaultStore } from '../src/vault/store.ts';
import { bareSession } from './page-view.ts';

// The search index as the app gives it to plugins (`startAppPlugins`), once
// another device's decline of a key comes (#1559).

type Reach = Parameters<typeof import('../src/plugins/runtime.ts').createRuntime>[1];
const given = vi.hoisted(() => ({ reach: null as unknown, told: [] as unknown[] }));
vi.mock('../src/plugins/runtime', async (original) => {
  const real = await original<typeof import('../src/plugins/runtime.ts')>();
  return {
    ...real,
    createRuntime: (...args: Parameters<typeof real.createRuntime>) => {
      given.reach = args[1];
      const indexChanged = (changes: unknown) => void given.told.push(changes);
      return { ...real.createRuntime(...args), indexChanged };
    },
  };
});

it('gives plugins no page a key declined since signed, and tells them it went', async () => {
  const { startAppPlugins } = await import('../src/plugins/app-plugins.ts');
  const sam = generateIdentity({ kind: 'human', id: IdentityId.parse('sam') }).public;
  const ctx = {
    ...bareSession(),
    contacts: { book: { mark: null, payloads: newContactsPayloads() }, pending: [] },
  } as unknown as ClientContext;
  vaultStore.unlock(ctx, {} as UnlockedVault);
  const spaceId = SpaceId.parse('home');
  const index = new searchOperations.PageIndex();
  const pages = ['soup', 'bread'].map((id) => ({ id: PageId.parse(id), parentId: null }));
  for (const { id } of pages) {
    const signed = { authorId: sam.id, keyVersion: sam.keyVersion, signer: keyHash(sam) };
    index.addText(
      {
        spaceId,
        pageId: id,
        revisionId: RevisionId.parse(`${id}-1`),
        parentId: null,
        folderIds: [],
        path: [],
        draft: false,
        unpublished: false,
      },
      { title: id, text: id, signed: id === 'soup' ? signed : null },
    );
  }
  const queries = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  queries.setQueryData(searchIndexKey, index);
  queries.setQueryData(treeQuery(ctx, spaceId).queryKey, { folders: [], pages } as never);
  startAppPlugins(queries);
  const { pages: pagesOf, watchIndex } = given.reach as Reach;
  const plugin = pagesOf({
    id: 'tally',
    version: 'a'.repeat(64),
    name: 'Tally',
    signal: new AbortController().signal,
    access: 'read',
    scopes: () => [{ spaceId, folderId: null, access: 'read' }],
    live: () => true,
    write: () => {},
    wrote: () => {},
    changed: () => {},
  });
  const titles = async () => (await plugin.index!(spaceId)).map(({ title }) => title).sort();
  const unwatch = watchIndex!();
  expect(await titles()).toEqual(['bread', 'soup']);
  // The index shown as a plugin begins to listen is no change.
  expect(given.told).toEqual([]);
  ctx.trust.declineKey(sam);
  expect(given.told).toEqual([[{ spaceId, folderIds: [] }]]);
  expect(await titles()).toEqual(['bread']);
  unwatch();
  ctx.trust.declineKey(generateIdentity({ kind: 'human', id: IdentityId.parse('gus') }).public);
  expect(given.told).toHaveLength(1);
});
