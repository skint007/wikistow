import {
  PageId,
  RevisionId,
  SpaceId,
  type ClientContext,
  type queueOperations,
} from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { ownPublications, reaches } from '@wikistow/client/reading-changes';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vite-plus/test';
import {
  discardSeen,
  followQueue,
  onSent,
  publishTryOf,
  queueQuery,
  sentBefore,
} from '../src/data/offline-changes.ts';
import { searchIndexKey, trashQuery, treeQuery } from '../src/data/queries.ts';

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

  it('keeps what it heard of a page’s versions for a view that opens after, until the change is discarded (#1235)', () => {
    const queryClient = new QueryClient();
    const revisionId = RevisionId.parse('r-sent');
    const page = { spaceId, pageId: PageId.parse('trip') };
    const recorded = { kind: 'recorded', ...page, revisionId, basedOn: RevisionId.parse('r0') };
    const landed = { kind: 'landed', ...page, revisionId, version: 4, at: 1 };
    followQueue(queryClient, ctx, recorded as never);
    // Told again as it goes again, its answer lost: kept once.
    followQueue(queryClient, ctx, recorded as never);
    followQueue(queryClient, ctx, landed as never);
    expect(sentBefore(page.pageId)).toEqual([recorded, landed]);
    followQueue(queryClient, ctx, { kind: 'discarded', ...page });
    expect(sentBefore(page.pageId)).toEqual([]);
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

  it('takes ticks another tab published as the person’s own (#1920)', () => {
    const page = PageId.parse('ticked-elsewhere');
    const [before, draftHead, revisionId] = ['p0', 'd1', 'p1'].map((id) => RevisionId.parse(id));
    vi.mocked(contentChanged).mockClear();
    followQueue(new QueryClient(), ctx, {
      kind: 'ticked',
      spaceId,
      pageId: page,
      revisionId: revisionId!,
      draftHead: draftHead!,
      over: [before!],
      version: 7,
    });
    expect(reaches<string>(ownPublications(page), before!, revisionId!)).toBe(true);
    // Its `changed` and `sent` come next, and load the page again.
    expect(contentChanged).not.toHaveBeenCalled();
  });

  it('reads the queue again when it changes during its first read (#1312)', async () => {
    const queryClient = new QueryClient();
    const reads = [Promise.withResolvers<unknown[]>(), Promise.withResolvers<unknown[]>()];
    let asked = 0;
    const queue = { entriesOrFail: () => reads[asked++]!.promise };
    const reading = { keptContent: { queue } } as unknown as ClientContext;
    const waiting = new QueryObserver(queryClient, queueQuery(reading));
    const stop = waiting.subscribe(() => {});
    expect(asked).toBe(1);
    // Another tab deletes a page once this read has listed the queue.
    followQueue(queryClient, reading, { kind: 'changed', spaceId, id: pageId });
    reads[0]!.resolve([]);
    await vi.waitFor(() => expect(asked).toBe(2));
    reads[1]!.resolve(['the delete']);
    await vi.waitFor(() => expect(waiting.getCurrentResult().data).toEqual(['the delete']));
    stop();
  });

  it('loads the tree again when the queue changes during its first load (#1592)', async () => {
    const queryClient = new QueryClient();
    const answers = [Promise.withResolvers<string[]>(), Promise.withResolvers<string[]>()];
    let loads = 0;
    const query = {
      queryKey: treeQuery(ctx, spaceId).queryKey,
      queryFn: () => answers[loads++]!.promise as never,
      retry: false,
    };
    const tree = new QueryObserver(queryClient, query);
    const stop = tree.subscribe(() => {});
    // As a dialog awaits the tree the sidebar is loading.
    const awaited = queryClient.fetchQuery(query);
    expect(loads).toBe(1);
    // Another tab deletes a folder's pages once this load has read the queue.
    for (const id of [pageId, PageId.parse('list')]) {
      followQueue(queryClient, ctx, { kind: 'changed', spaceId, id });
    }
    answers[0]!.resolve(['Plan', 'List', 'Soup']);
    // Never cancelled: that would fail whoever awaits it.
    await expect(awaited).resolves.toEqual(['Plan', 'List', 'Soup']);
    await vi.waitFor(() => expect(loads).toBe(2));
    answers[1]!.resolve(['Soup']);
    await vi.waitFor(() => expect(tree.getCurrentResult().data).toEqual(['Soup']));
    // One load for both changes.
    expect(loads).toBe(2);
    stop();
  });

  // In a space left as its tree loads, then come back to: before that load ends, or after it.
  for (const back of ['before', 'after'] as const) {
    it(`loads a tree again when the queue changed as it loaded off screen, shown again ${back} it loaded (#1657)`, async () => {
      const queryClient = new QueryClient();
      const answers = [Promise.withResolvers<string[]>(), Promise.withResolvers<string[]>()];
      let loads = 0;
      const query = {
        queryKey: treeQuery(ctx, spaceId).queryKey,
        queryFn: () => answers[loads++]!.promise as never,
        retry: false,
        // Loaded again only as it is out of date.
        staleTime: Infinity,
      };
      // Shown before, out of date, and loading again as the person leaves.
      queryClient.setQueryData(query.queryKey, ['Plan'] as never);
      void queryClient.invalidateQueries({ queryKey: query.queryKey });
      new QueryObserver(queryClient, query).subscribe(() => {})();
      // As a copy awaits it.
      const awaited = queryClient.fetchQuery(query);
      expect(loads).toBe(1);
      // Another tab moves a page once this load has read the queue.
      followQueue(queryClient, ctx, { kind: 'changed', spaceId, id: pageId });
      const tree = new QueryObserver(queryClient, query);
      let stop = back === 'before' ? tree.subscribe(() => {}) : () => {};
      answers[0]!.resolve(['Plan', 'Soup']);
      await expect(awaited).resolves.toEqual(['Plan', 'Soup']);
      if (back === 'after') {
        // Off screen, nothing loads: it is only out of date.
        await vi.waitFor(() =>
          expect(queryClient.getQueryState(query.queryKey)).toMatchObject({
            isInvalidated: true,
            fetchStatus: 'idle',
          }),
        );
        expect(loads).toBe(1);
        stop = tree.subscribe(() => {});
      }
      await vi.waitFor(() => expect(loads).toBe(2));
      answers[1]!.resolve(['Soup']);
      await vi.waitFor(() => expect(tree.getCurrentResult().data).toEqual(['Soup']));
      expect(loads).toBe(2);
      stop();
    });
  }

  it('starts a tree’s later load over, not waiting for one no answer comes to (#1592)', async () => {
    const queryClient = new QueryClient();
    const { queryKey } = treeQuery(ctx, spaceId);
    queryClient.setQueryData(queryKey, ['Plan', 'Soup'] as never);
    let loads = 0;
    const tree = new QueryObserver(queryClient, {
      queryKey,
      // The first hangs, as on a connection just lost.
      queryFn: () => (++loads === 1 ? new Promise(() => {}) : Promise.resolve(['Soup'])) as never,
    });
    const stop = tree.subscribe(() => {});
    expect(loads).toBe(1);
    followQueue(queryClient, ctx, { kind: 'changed', spaceId, id: pageId });
    await vi.waitFor(() => expect(tree.getCurrentResult().data).toEqual(['Soup']));
    stop();
  });

  it('loads the trash again when a delete lands during its first load (#1497)', async () => {
    const queryClient = new QueryClient();
    // The Trash page's first load, read on the server before the delete landed.
    const answers = [Promise.withResolvers<string[]>(), Promise.withResolvers<string[]>()];
    let loads = 0;
    const trash = new QueryObserver(queryClient, {
      queryKey: trashQuery(ctx).queryKey,
      queryFn: () => answers[loads++]!.promise as never,
      retry: false,
    });
    const stop = trash.subscribe(() => {});
    expect(loads).toBe(1);
    followQueue(queryClient, ctx, { kind: 'sent', spaceId });
    answers[0]!.resolve(['Old notes']);
    await vi.waitFor(() => expect(loads).toBe(2));
    answers[1]!.resolve(['Old notes', 'Bread']);
    await vi.waitFor(() => expect(trash.getCurrentResult().data).toEqual(['Old notes', 'Bread']));
    expect(trash.getCurrentResult().error).toBeNull();
    stop();
  });
});

// Discard mine and view theirs, as a draft view asks it (#1218).
describe('discarding the change a draft view saw', () => {
  const asked: (number | undefined)[] = [];
  const choices = (refuse?: unknown) => ({
    async discard(_key: unknown, { version }: { version?: number } = {}) {
      asked.push(version);
      if (refuse) throw refuse;
    },
  });

  it('discards only the version the view saw', async () => {
    asked.length = 0;
    expect(await discardSeen(choices(), pageId, 3)).toBe(false);
    expect(asked).toEqual([3]);
  });

  it('keeps one another window saved into since, as the queue refuses it', async () => {
    asked.length = 0;
    const stale = new ApiError(409, 'stale-head', 'The draft changed on this device meanwhile');
    expect(await discardSeen(choices(stale), pageId, 3)).toBe(true);
    expect(asked).toEqual([3]);
  });

  it('keeps one made while the view showed none, never asking to discard it', async () => {
    asked.length = 0;
    expect(await discardSeen(choices(), pageId, null)).toBe(true);
    expect(asked).toEqual([]);
  });

  it('fails as the queue does for any other reason', async () => {
    await expect(discardSeen(choices(new Error('Unreadable')), pageId, 3)).rejects.toThrow(
      'Unreadable',
    );
  });
});

describe('a publish’s try of its draft', () => {
  const revisionId = RevisionId.parse('r-try');
  const publish = (draft: boolean, failure: unknown = null) =>
    ({
      kind: 'publish',
      id: pageId,
      draft: draft ? { version: 1 } : null,
      sending: { revisionId },
      failure,
    }) as unknown as queueOperations.QueueEntry;

  it('is the draft view’s own, stopped or not (#1226)', () => {
    expect(publishTryOf([publish(true)], pageId)).toBe(revisionId);
    expect(publishTryOf([publish(true, { kind: 'refused', message: 'No' })], pageId)).toBe(
      revisionId,
    );
  });

  it('is none for a publish’s own request, or another page’s publish', () => {
    expect(publishTryOf([publish(false)], pageId)).toBeNull();
    expect(publishTryOf([publish(true)], PageId.parse('other'))).toBeNull();
    expect(publishTryOf(undefined, pageId)).toBeNull();
  });
});
