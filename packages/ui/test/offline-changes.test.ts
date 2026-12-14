import { PageId, RevisionId, SpaceId, type ClientContext } from '@wikistow/client';
import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vite-plus/test';
import { followQueue, onSent } from '../src/data/offline-changes.ts';
import { searchIndexKey, treeQuery } from '../src/data/queries.ts';

vi.mock(import('../src/data/content-changed.ts'), () => ({
  contentChanged: vi.fn(async () => {}),
}));
const { contentChanged } = await import('../src/data/content-changed.ts');
vi.mock(import('../src/data/keeper.ts'), () => ({
  keepChanged: vi.fn(),
  pageOpened: vi.fn(),
}));
const { keepChanged } = await import('../src/data/keeper.ts');

const ctx = {} as ClientContext;
const spaceId = SpaceId.parse('home');
const pageId = PageId.parse('plan');

// What the app does as it hears of the queue, here or from another tab.
describe('following the queue', () => {
  it('tells the search index of a page’s change discarded, for its space (#453)', () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(searchIndexKey, 'index');
    queryClient.setQueryData(treeQuery(ctx, spaceId).queryKey, { pages: [] } as never);
    followQueue(queryClient, ctx, { kind: 'changed', spaceId, id: pageId });
    // Changed alone, as for a save into an entry it made: the tree, not the index.
    expect(queryClient.getQueryState(treeQuery(ctx, spaceId).queryKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(searchIndexKey)?.isInvalidated).toBe(false);
    const sessions: unknown[] = [];
    const stop = onSent((sent) => sessions.push(sent));
    followQueue(queryClient, ctx, { kind: 'discarded', spaceId, pageId });
    stop();
    expect(queryClient.getQueryState(searchIndexKey)?.isInvalidated).toBe(true);
    // No version was sent: the draft sessions hear nothing.
    expect(sessions).toEqual([]);
  });

  it('tells what a save that reached the server changed, as a query table follows it (#408)', () => {
    const queryClient = new QueryClient();
    const revisionId = RevisionId.parse('r2');
    vi.mocked(contentChanged).mockClear();
    followQueue(queryClient, ctx, { kind: 'landed', spaceId, pageId, revisionId });
    // `contentChanged` tells the index (`content-changed.test.ts`), which the table reads.
    expect(contentChanged).toHaveBeenCalledWith(queryClient, ctx, { spaceId, pageId });
  });

  it('keeps what went for offline, and moves no draft session onto it (#1125)', () => {
    const queryClient = new QueryClient();
    vi.mocked(contentChanged).mockClear();
    vi.mocked(keepChanged).mockClear();
    const sessions: unknown[] = [];
    const stop = onSent((sent) => sessions.push(sent));
    // As the queue tells of a draft that landed for a change discarded meanwhile.
    followQueue(queryClient, ctx, { kind: 'sent', spaceId });
    stop();
    expect(contentChanged).toHaveBeenCalledWith(queryClient, ctx, { spaceId });
    expect(keepChanged).toHaveBeenCalledWith(ctx, { spaces: [spaceId] });
    expect(sessions).toEqual([]);
  });
});
