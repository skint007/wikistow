// What each kind of change loads again, and what it tells the search index.
import { PageId, RevisionCache, RevisionId, SpaceId, type ClientContext } from '@wikistow/client';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vite-plus/test';
import { PLAIN } from '../src/vault/store.ts';

vi.mock(import('../src/data/queries.ts'), async (actual) => ({
  ...(await actual()),
  searchIndexChanged: vi.fn(),
}));

const { contentChanged } = await import('../src/data/content-changed.ts');
const { searchIndexChanged } = await import('../src/data/queries.ts');

const home = SpaceId.parse('home');
const work = SpaceId.parse('work');
const soup = PageId.parse('soup');
const notes = PageId.parse('notes');
const ctx = { revisions: new RevisionCache() } as unknown as ClientContext;

/** A page entry in home's tree, as last loaded. */
const entry = {
  id: soup,
  title: 'Soup',
  draftHead: 'r1',
  draftChanges: false,
  region: { kind: 'share', spaceId: home, shareId: 'recipes' },
};

/** Each query on screen, counting the times it loads. */
function shown() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const loads: string[] = [];
  const show = (kind: string, id: string, data: unknown = null) =>
    new QueryObserver(queryClient, {
      queryKey: [PLAIN, kind, id],
      queryFn: () => {
        loads.push(`${kind} ${id}`);
        return data;
      },
      staleTime: Infinity,
    }).subscribe(() => {});
  show('tree', home, { pages: [entry] });
  show('tree', work);
  for (const id of [soup, notes]) {
    show('page', id);
    show('history', id);
  }
  const first = vi.waitFor(() => {
    expect(loads).toHaveLength(6);
    expect(queryClient.isFetching()).toBe(0);
  });
  return {
    queryClient,
    /** What `run` loaded again. */
    loadsOf: async (run: () => Promise<void>) => {
      await first;
      loads.length = 0;
      await run();
      return [...loads].sort();
    },
  };
}

describe('contentChanged', () => {
  // In a space left as its tree loads, then come back to: before that load ends, or after it.
  for (const back of ['before', 'after'] as const) {
    it(`loads a tree again that was loading off screen, shown again ${back} it loaded (#1697)`, async () => {
      const queryClient = new QueryClient();
      const answers = [Promise.withResolvers<string[]>(), Promise.withResolvers<string[]>()];
      let loads = 0;
      const query = {
        queryKey: [PLAIN, 'tree', home],
        queryFn: () => answers[loads++]!.promise,
        retry: false,
        // Loaded again only as it is out of date.
        staleTime: Infinity,
      };
      // Loading as the person leaves.
      new QueryObserver(queryClient, query).subscribe(() => {})();
      expect(loads).toBe(1);
      // A page moved there on another device once the server had read this answer.
      // Nobody waits for a load that isn't shown.
      await contentChanged(queryClient, ctx, { spaceId: home });
      expect(queryClient.isFetching()).toBe(1);
      const tree = new QueryObserver(queryClient, query);
      let stop = back === 'before' ? tree.subscribe(() => {}) : () => {};
      answers[0]!.resolve(['Plan']);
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
      answers[1]!.resolve(['Plan', 'Soup']);
      await vi.waitFor(() => expect(tree.getCurrentResult().data).toEqual(['Plan', 'Soup']));
      expect(loads).toBe(2);
      stop();
    });
  }

  // A tick published after leaving the space, as its tree loads for the first
  // time, told with `unshown`. TanStack Query skips such a load altogether.
  it('loads a tree off screen again after its first load, once however many changes come, and waits for neither (#1742)', async () => {
    const queryClient = new QueryClient();
    const answers = [Promise.withResolvers<string[]>(), Promise.withResolvers<string[]>()];
    let loads = 0;
    const query = {
      queryKey: [PLAIN, 'tree', home],
      queryFn: () => answers[loads++]!.promise,
      retry: false,
      staleTime: Infinity,
    };
    new QueryObserver(queryClient, query).subscribe(() => {})();
    // Each resolves with the first load still running, which may never end.
    for (let ticks = 0; ticks < 3; ticks++) {
      await contentChanged(queryClient, ctx, { spaceId: home }, { unshown: true });
    }
    expect(loads).toBe(1);
    answers[0]!.resolve(['before the ticks']);
    await vi.waitFor(() => expect(loads).toBe(2));
    answers[1]!.resolve(['ticked']);
    await vi.waitFor(() =>
      expect(queryClient.getQueryState(query.queryKey)).toMatchObject({
        data: ['ticked'],
        fetchStatus: 'idle',
        isInvalidated: false,
      }),
    );
    expect(loads).toBe(2);
  });

  it('loads the spaces’ trees and the pages named, and tells the index those spaces', async () => {
    const { queryClient, loadsOf } = shown();
    vi.mocked(searchIndexChanged).mockClear();
    const loads = await loadsOf(() =>
      contentChanged(queryClient, ctx, [{ spaceId: home }, { spaceId: work, pageId: notes }]),
    );
    expect(loads).toEqual(['history notes', 'page notes', `tree ${home}`, `tree ${work}`]);
    expect(vi.mocked(searchIndexChanged).mock.calls).toEqual([
      [queryClient, { spaces: [home, work] }],
    ]);
  });

  it('shows a saved draft in its tree at once, and loads the tree again only when its marker changes', async () => {
    const { queryClient, loadsOf } = shown();
    const saved = (basedOn: string, revisionId: string) => ({
      spaceId: home,
      pageId: soup,
      basedOn: RevisionId.parse(basedOn),
      revisionId: RevisionId.parse(revisionId),
      payload: {
        format: { major: 1 as const, minor: 0 },
        title: 'Bean soup',
        markdown: 'beans',
        attachments: [],
        extensions: {},
      },
      region: { kind: 'owner' as const },
    });
    vi.mocked(searchIndexChanged).mockClear();
    const first = saved('r1', 'r2');
    // The first save since publishing marks the page as changed: the tree loads again.
    expect(await loadsOf(() => contentChanged(queryClient, ctx, { saved: first }))).toEqual([
      'history soup',
      'page soup',
      `tree ${home}`,
    ]);
    // With the time it was saved, as this device tells it: the server's answer has none.
    expect(vi.mocked(searchIndexChanged).mock.calls).toEqual([
      [
        queryClient,
        { saved: { ...first, updated: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/) } },
      ],
    ]);
    // The next is patched in alone, the tree as loaded holding its marker by now.
    queryClient.setQueryData([PLAIN, 'tree', home], { pages: [{ ...entry, draftChanges: true }] });
    const next = saved('r2', 'r3');
    // Written here, it is held with the time it was written (`cacheWritten`), which the index takes.
    const writtenAt = '2026-11-13T09:30:00.000Z';
    ctx.revisions.put({
      record: { spaceId: home, pageId: soup, revisionId: next.revisionId, audience: 'draft' },
      opened: { kind: 'current', payload: next.payload },
      region: next.region,
      keyVersion: null,
      createdAt: writtenAt,
    } as unknown as Parameters<typeof ctx.revisions.put>[0]);
    vi.mocked(searchIndexChanged).mockClear();
    expect(await loadsOf(() => contentChanged(queryClient, ctx, { saved: next }))).toEqual([
      'history soup',
      'page soup',
    ]);
    expect(queryClient.getQueryData([PLAIN, 'tree', home])).toEqual({
      pages: [
        {
          ...entry,
          title: 'Bean soup',
          emoji: null,
          icon: null,
          symbol: null,
          region: { kind: 'owner' },
          draftHead: 'r3',
          draftChanges: true,
        },
      ],
    });
    expect(vi.mocked(searchIndexChanged).mock.calls).toEqual([
      [queryClient, { saved: { ...next, updated: writtenAt } }],
    ]);
    // One saved into this device's queue, on its base, isn't taken yet: the
    // index keeps its base's time.
    vi.mocked(searchIndexChanged).mockClear();
    const queued = saved('r3', 'r3');
    await contentChanged(queryClient, ctx, { saved: queued });
    expect(vi.mocked(searchIndexChanged).mock.calls).toEqual([[queryClient, { saved: queued }]]);
  });

  it('shows the first save after a discard as a change again, and keeps what the tree says of its own version (#978)', async () => {
    const { queryClient, loadsOf } = shown();
    const saved = (revisionId: string) => ({
      spaceId: home,
      pageId: soup,
      basedOn: RevisionId.parse('r1'),
      revisionId: RevisionId.parse(revisionId),
      payload: {
        format: { major: 1 as const, minor: 0 },
        title: 'Soup',
        markdown: 'soup',
        attachments: [],
        extensions: {},
      },
      region: { kind: 'owner' as const },
    });
    const tree = () =>
      (queryClient.getQueryData([PLAIN, 'tree', home]) as { pages: (typeof entry)[] }).pages[0];
    // The tree says the draft is the publication restored, as a discard leaves it.
    const restored = { ...entry, draftChanges: true, draftRestored: true };
    const list = (pages: object[]) => queryClient.setQueryData([PLAIN, 'tree', home], { pages });
    // The restore's own save, heard after the tree listed it: nothing changes.
    const own = await loadsOf(() => {
      list([restored]);
      return contentChanged(queryClient, ctx, { saved: saved('r1') });
    });
    expect(own).toEqual(['history soup', 'page soup']);
    expect(tree()).toMatchObject({ draftHead: 'r1', draftRestored: true });
    // A new version: shown as a change at once, and the tree loads again to say.
    const shownAtOnce: unknown[] = [];
    const next = await loadsOf(async () => {
      list([restored]);
      const changed = contentChanged(queryClient, ctx, { saved: saved('r2') });
      shownAtOnce.push(tree());
      await changed;
    });
    expect(shownAtOnce).toMatchObject([{ draftHead: 'r2', draftRestored: false }]);
    expect(next).toEqual(['history soup', 'page soup', `tree ${home}`]);
  });

  it('leaves a tree listed without `draftRestored` without it', async () => {
    const { queryClient, loadsOf } = shown();
    await loadsOf(() => {
      queryClient.setQueryData([PLAIN, 'tree', home], {
        pages: [{ ...entry, draftChanges: true }],
      });
      return contentChanged(queryClient, ctx, {
        saved: {
          spaceId: home,
          pageId: soup,
          basedOn: RevisionId.parse('r1'),
          revisionId: RevisionId.parse('r2'),
          payload: {
            format: { major: 1 as const, minor: 0 },
            title: 'Soup',
            markdown: 'soup',
            attachments: [],
            extensions: {},
          },
          region: { kind: 'owner' as const },
        },
      });
    });
    expect(
      (queryClient.getQueryData([PLAIN, 'tree', home]) as { pages: object[] }).pages[0],
    ).not.toHaveProperty('draftRestored');
  });
});
