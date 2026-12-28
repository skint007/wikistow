import {
  memoryKeptStore,
  newPayload,
  openSession,
  pageOperations,
  pluginFailure,
  searchOperations,
  spaceOperations,
  type ClientContext,
} from '@wikistow/client';
import { pagesFor } from '@wikistow/client/plugin-host';
import { pageRoutes, structureRoutes } from '@wikistow/contracts';
import { afterAll, beforeAll, expect, it } from 'vite-plus/test';
import { draftOf, personWithVault } from './support/content.ts';
import { createTestApp, type TestApp } from './support/harness.ts';
import { invite, library, shareFolder } from './support/sharing.ts';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.drop());

const nowhere = () => Promise.reject(new Error('Not reached here'));

it('refuses a plugin’s save of a page with a change waiting on the device, one or many (#1393)', async () => {
  const person = await personWithVault(t);
  const ctx = await openSession(person.api, person.vault, { content: memoryKeptStore() });
  const queue = ctx.keptContent?.queue;
  if (!queue) throw new Error('The session keeps nothing');
  const spaceId = await spaceOperations.createSpace(ctx, { name: 'Notes' });
  const pageId = await pageOperations.createPage(ctx, { spaceId, parentId: null, title: 'Plan' });
  const page = { spaceId, pageId };
  const { revisionId: base, region } = await draftOf(ctx, page);
  const plugin = pagesFor(
    {
      id: 'tally',
      version: 'a'.repeat(64),
      name: 'Tally',
      signal: new AbortController().signal,
      access: 'write',
      scopes: () => [{ spaceId, folderId: null, access: 'write' }],
      live: () => true,
      write: () => {},
      wrote: () => {},
      changed: () => {},
      // The page isn't open in the editor.
      open: async () => null,
      tree: nowhere,
      index: nowhere,
      flush: nowhere,
      trash: nowhere,
    },
    {
      session: () => ctx,
      failure: pluginFailure,
      labels: { folder: () => '', page: () => '' },
    },
  );
  // The person edited it offline, and closed it.
  await queue.saveDraft({
    page,
    basedOn: base,
    region,
    payload: newPayload({ title: 'Plan', markdown: 'typed offline' }),
    seen: null,
  });

  await expect(plugin.saveDraft(page, { base, markdown: 'by the plugin' })).rejects.toMatchObject({
    code: 'unsupported',
  });
  expect(await plugin.saveDrafts([{ page, base, markdown: 'by the plugin' }])).toMatchObject([
    { ok: false, code: 'unsupported' },
  ]);

  // So the change sends with no conflict, and the plugin's goes after it.
  expect(await queue.send(ctx)).toBe('sent');
  expect(await queue.waiting(pageId)).toEqual([]);
  const sent = await draftOf(ctx, page);
  expect(sent.payload.markdown).toBe('typed offline');
  const saved = await plugin.saveDraft(page, { base: sent.revisionId, markdown: 'by the plugin' });
  expect((await draftOf(ctx, page)).revisionId).toBe(saved.revision);
});

// Each with people of its own: a session may write a decline into the contacts record.
it.each(['search', 'index', 'query'] as const)(
  'gives a plugin no page whose key was declined while it read the index: %s (#1557)',
  async (asked) => {
    const [alice, ed] = await Promise.all([personWithVault(t), personWithVault(t)]);
    const lib = await library(alice);
    await shareFolder(alice.ctx, {
      spaceId: lib.spaceId,
      rootId: lib.shared,
      people: [await invite(alice, ed, 'editor')],
    });
    await pageOperations.editDraft(ed.ctx, lib.page, { markdown: 'zebra by ed' });
    await pageOperations.editDraft(alice.ctx, lib.beside, { markdown: 'zebra by alice' });

    // The pages the plugin gets, where `during` runs once, after the index was
    // read, as the space's tree is asked for.
    const read = async (during: (ctx: ClientContext) => void) => {
      const ctx = await openSession(alice.api, alice.vault);
      let indexed = false;
      let ran = false;
      const treeAsked = () => {
        if (!indexed || ran) return;
        ran = true;
        during(ctx);
      };
      const { call } = ctx.api;
      ctx.api = {
        ...ctx.api,
        call: (async (...args: Parameters<typeof call>) => {
          if (args[0] === structureRoutes.tree) treeAsked();
          const answer = await call(...args);
          if (args[0] === pageRoutes.fetchRevisions) indexed = true;
          return answer;
        }) as typeof call,
      };
      let indexing: ReturnType<typeof searchOperations.indexSpaces> | undefined;
      const plugin = pagesFor(
        {
          id: 'tally',
          version: 'a'.repeat(64),
          name: 'Tally',
          signal: new AbortController().signal,
          access: 'read',
          scopes: () => [{ spaceId: lib.spaceId, folderId: null, access: 'read' }],
          live: () => true,
          write: () => {},
          wrote: () => {},
          changed: () => {},
          open: async () => null,
          // Loaded after the index it is read with.
          tree: async (_, spaceId) => {
            await Promise.resolve();
            await indexing;
            return spaceOperations.loadTree(ctx, spaceId);
          },
          index: () => (indexing = searchOperations.indexSpaces(ctx)),
          flush: nowhere,
          trash: nowhere,
        },
        {
          session: () => ctx,
          failure: pluginFailure,
          labels: { folder: () => '', page: () => '' },
        },
      );
      const pages = {
        search: async () => plugin.search('zebra'),
        index: async () => (await plugin.index(lib.spaceId)).map(({ page }) => page),
        query: async () =>
          (await plugin.query({ spaceId: lib.spaceId })).rows.map(({ page }) => page),
      };
      const got = (await pages[asked]()).map(({ pageId }) => pageId);
      expect(ran).toBe(true);
      return got;
    };

    const both = [lib.page.pageId, lib.beside.pageId];
    expect(await read(() => {})).toEqual(expect.arrayContaining(both));
    const left = await read((ctx) => ctx.trust.declineKey(ed.vault.identity.public));
    expect(left).toContain(lib.beside.pageId);
    expect(left).not.toContain(lib.page.pageId);
  },
);
