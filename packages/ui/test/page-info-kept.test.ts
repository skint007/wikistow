import { PageId, RevisionId, SpaceId, type ClientContext, type QueuedPage } from '@wikistow/client';
import { expect, it, vi } from 'vite-plus/test';
import { loadPageInfo } from '../src/data/queries.ts';

const spaceId = SpaceId.parse('home');
const pageId = PageId.parse('plan');
const base = RevisionId.parse('r-mine');
const theirs = RevisionId.parse('r-theirs');

// Which drafts are newer is the client's to say (`kept.test.ts`): here, only
// an answer asked for as the change waits is one it may go by (#1844).
it('notes the head the server names only where a change waited before it was asked', async () => {
  const noteBase = vi.fn(async () => {});
  let waiting: Partial<QueuedPage> | null = null;
  const ctx = {
    revisions: 'revisions',
    api: {
      call: async () => {
        // Made while the server was asked: its base may be newer than the answer.
        waiting ??= { kind: 'page', id: pageId, spaceId, basedOn: base, newPage: null };
        return { pageId, spaceId, heads: { draftHead: theirs } };
      },
    },
    keptContent: { queue: { entry: async () => waiting }, noteBase },
  } as unknown as ClientContext;
  await loadPageInfo(ctx, pageId);
  expect(noteBase).not.toHaveBeenCalled();
  await loadPageInfo(ctx, pageId);
  expect(noteBase).toHaveBeenCalledExactlyOnceWith({ spaceId, pageId }, base, 'revisions', theirs);
});
