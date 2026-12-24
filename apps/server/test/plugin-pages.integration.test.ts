import {
  memoryKeptStore,
  newPayload,
  openSession,
  pageOperations,
  pluginFailure,
  spaceOperations,
} from '@wikistow/client';
import { pagesFor } from '@wikistow/client/plugin-host';
import { afterAll, beforeAll, expect, it } from 'vite-plus/test';
import { draftOf, personWithVault } from './support/content.ts';
import { createTestApp, type TestApp } from './support/harness.ts';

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
