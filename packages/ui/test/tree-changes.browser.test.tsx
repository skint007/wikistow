import { SpaceId, type ClientContext } from '@wikistow/client';
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
  QueryObserver,
} from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vite-plus/test';

// The server's tree changes (`useTreeChanges`): a change saved on another
// device reaches what this one shows, a query table included (#408), through
// `contentChanged`, which tells the search index (`content-changed.test.ts`),
// and a stream refused for want of a session re-checks who is signed in.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const heard = vi.hoisted(() => ({
  onChange: null as null | ((spaceIds: string[]) => void),
  onMissed: null as null | (() => void),
  fetch: null as null | ((url: string, init: RequestInit) => Promise<Response>),
}));

vi.mock('@wikistow/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@wikistow/client')>()),
  watchTreeChanges: (options: {
    onChange: (spaceIds: string[]) => void;
    onMissed: () => void;
    fetch: (url: string, init: RequestInit) => Promise<Response>;
  }) => {
    heard.onChange = options.onChange;
    heard.onMissed = options.onMissed;
    heard.fetch = options.fetch;
    return new Promise(() => {});
  },
}));
vi.mock(import('../src/data/content-changed.ts'), () => ({
  contentChanged: vi.fn(async () => {}),
}));
vi.mock(import('../src/data/keeper.ts'), async (actual) => ({
  ...(await actual()),
  keepChanged: () => {},
}));

const { contentChanged } = await import('../src/data/content-changed.ts');
const { useTreeChanges } = await import('../src/data/tree-changes.ts');
const { meQuery } = await import('../src/api.ts');
const { connection } = await import('../src/data/connection.ts');
const { treeQuery } = await import('../src/data/queries.ts');

const unmounts: (() => void)[] = [];
afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
  heard.onChange = null;
  heard.onMissed = null;
  connection.heard();
  heard.fetch = null;
});

async function listening(ctx: ClientContext | null, queryClient: QueryClient) {
  function Listening() {
    useTreeChanges(ctx);
    return null;
  }
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <Listening />
      </QueryClientProvider>,
    ),
  );
  unmounts.push(() => {
    act(() => root.unmount());
    container.remove();
  });
}

it('tells what changed in each space the server names', async () => {
  const ctx = {} as ClientContext;
  const queryClient = new QueryClient();
  await listening(ctx, queryClient);
  await expect.poll(() => heard.onChange).not.toBeNull();
  const home = SpaceId.parse('home');
  act(() => heard.onChange!([home]));
  expect(contentChanged).toHaveBeenCalledWith(queryClient, ctx, [{ spaceId: home }]);
});

// The server ends a stream whose session was revoked on another device
// (#1029); the next try is refused, and the tab asks who is signed in, but
// not for a refusal that isn't WikiStow's, as a proxy's.
it('asks again who is signed in when WikiStow refuses the stream for want of a session', async () => {
  const queryClient = new QueryClient();
  await listening({} as ClientContext, queryClient);
  await expect.poll(() => heard.fetch).not.toBeNull();
  const answering = (response: () => Response) =>
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => response()),
    );
  const refusal = (status: number, code: string) => () =>
    Response.json({ error: { code, message: 'Refused' } }, { status });
  // Whether the stream's answer had the account checked again: from a
  // fresh account each time, so one check doesn't hide the next.
  const checks = async (response: () => Response) => {
    queryClient.setQueryData(meQuery.queryKey, null);
    answering(response);
    const answer = await heard.fetch!('/api/me/tree-changes', {});
    // The body is still the caller's to read.
    await answer.text();
    return queryClient.getQueryState(meQuery.queryKey)?.isInvalidated;
  };

  expect(await checks(refusal(401, 'unauthenticated'))).toBe(true);
  expect(await checks(refusal(403, 'account-suspended'))).toBe(true);
  expect(await checks(() => new Response('<h1>Sign in to the proxy</h1>', { status: 401 }))).toBe(
    false,
  );
  expect(await checks(refusal(500, 'internal'))).toBe(false);
  expect(await checks(refusal(403, 'forbidden'))).toBe(false);
  // A code with a status WikiStow never sends it with isn't WikiStow's.
  expect(await checks(refusal(403, 'unauthenticated'))).toBe(false);
  expect(await checks(refusal(401, 'account-suspended'))).toBe(false);
  // Nor is a refusal larger than any of WikiStow's.
  const padded = () =>
    Response.json(
      { error: { code: 'unauthenticated', message: 'x'.repeat(70_000) } },
      { status: 401 },
    );
  expect(await checks(padded)).toBe(false);
});

// A refusal whose body stops coming, as a stalled proxy's, is given up, so
// the stream is tried again rather than waiting on it for ever.
it('gives up reading a refusal that stalls, and leaves the session be', async () => {
  const queryClient = new QueryClient();
  await listening({} as ClientContext, queryClient);
  await expect.poll(() => heard.fetch).not.toBeNull();
  // The read's deadline only.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  queryClient.setQueryData(meQuery.queryKey, null);
  let cancelled = false;
  const stalled = new ReadableStream<Uint8Array>({
    start: (controller) => controller.enqueue(new TextEncoder().encode('{"error":')),
    cancel: () => {
      cancelled = true;
    },
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(stalled, { status: 401, headers: { 'content-type': 'application/json' } }),
    ),
  );
  const answer = heard.fetch!('/api/me/tree-changes', {});
  await vi.advanceTimersByTimeAsync(5_000);
  const response = await answer;
  expect(response.status).toBe(401);
  expect(queryClient.getQueryState(meQuery.queryKey)?.isInvalidated).toBe(false);
  // The caller's cancel, as `watchStream` makes, ends the request.
  await response.body?.cancel();
  expect(cancelled).toBe(true);
});

it('marks the trees nothing shows out of date once it is back online, as they are only what is kept', async () => {
  const queryClient = new QueryClient();
  const ctx = {} as ClientContext;
  const { queryKey } = treeQuery(ctx, SpaceId.parse('work'));
  await listening(ctx, queryClient);
  act(() => connection.lost());
  // Read offline, by a list closed since.
  const read = vi.fn(async () => ({ pages: [] }));
  await queryClient.fetchQuery({ queryKey, queryFn: read } as never);
  expect(queryClient.getQueryState(queryKey)?.isInvalidated).toBe(false);
  act(() => connection.heard());
  await expect.poll(() => queryClient.getQueryState(queryKey)?.isInvalidated).toBe(true);
  // Only marked: what shows it next reads it.
  expect(read).toHaveBeenCalledTimes(1);
  expect(queryClient.isFetching({ queryKey })).toBe(0);
});

// What changed while the stream was down, a load still running may have read
// before: its end clears the mark that the tree is out of date (#1742).
for (const missed of ['the stream opens again', 'the app goes offline'] as const) {
  for (const shown of [true, false]) {
    it(`loads a tree again after its first load, running as ${missed}, ${shown ? 'on' : 'off'} screen`, async () => {
      const queryClient = new QueryClient();
      const ctx = {} as ClientContext;
      const { queryKey } = treeQuery(ctx, SpaceId.parse('work'));
      const answers = [Promise.withResolvers<string[]>(), Promise.withResolvers<string[]>()];
      let loads = 0;
      const tree = new QueryObserver(queryClient, {
        queryKey: queryKey as readonly unknown[],
        queryFn: () => answers[loads++]!.promise,
        retry: false,
        staleTime: Infinity,
      });
      await listening(ctx, queryClient);
      await expect.poll(() => heard.onMissed).not.toBeNull();
      let stop = tree.subscribe(() => {});
      if (!shown) stop();
      // More than once, as on a poor connection: still one load more, not one for each.
      act(() => {
        if (missed === 'the app goes offline') connection.lost();
        else for (let times = 0; times < 3; times++) heard.onMissed!();
      });
      expect(loads).toBe(1);
      await act(async () => answers[0]!.resolve(['before the change']));
      if (!shown) {
        // Nothing shows it: only out of date, until something does.
        await expect.poll(() => queryClient.getQueryState(queryKey)?.isInvalidated).toBe(true);
        expect(loads).toBe(1);
        stop = tree.subscribe(() => {});
      }
      await expect.poll(() => loads).toBe(2);
      await act(async () => answers[1]!.resolve(['changed']));
      await expect.poll(() => tree.getCurrentResult().data).toEqual(['changed']);
      expect(queryClient.isFetching({ queryKey })).toBe(0);
      expect(queryClient.getQueryState(queryKey)?.isInvalidated).toBe(false);
      expect(loads).toBe(2);
      stop();
    });
  }
}

// A tab out of view, or offline, hears of no change, and what loads the
// trees again as it is back joins a load still running, which may have read
// before one, or only what is kept (#1966).
function comesBack(queryClient: QueryClient) {
  // As the app's router has it.
  onlineManager.setEventListener((setOnline) =>
    connection.subscribe(() => setOnline(connection.get().online)),
  );
  unmounts.push(() => onlineManager.setEventListener(() => undefined));
  const view = vi.spyOn(document, 'visibilityState', 'get');
  const turn = (to: DocumentVisibilityState) =>
    act(async () => {
      view.mockReturnValue(to);
      document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    });
  const { queryKey } = treeQuery({} as ClientContext, SpaceId.parse('work'));
  const answers: ((tree: string[]) => void)[] = [];
  const tree = new QueryObserver(queryClient, {
    queryKey: queryKey as readonly unknown[],
    queryFn: () => new Promise<string[]>((resolve) => answers.push(resolve)),
    retry: false,
    refetchOnReconnect: true,
    networkMode: 'always',
  });
  const answer = (load: number, said: string) => act(async () => answers[load]!([said]));
  const idle = () => expect.poll(() => queryClient.isFetching({ queryKey })).toBe(0);
  return {
    queryKey,
    tree,
    answers,
    answer,
    idle,
    away: {
      'the tab is out of view': { leave: () => turn('hidden'), back: () => turn('visible') },
      'the app is offline': {
        leave: () => act(async () => connection.lost()),
        back: () => act(async () => connection.heard()),
      },
    },
  };
}

for (const while_ of ['the tab is out of view', 'the app is offline'] as const) {
  for (const shown of [true, false]) {
    it(`loads a tree again after a load still running from while ${while_}, ${shown ? 'on' : 'off'} screen`, async () => {
      const queryClient = new QueryClient();
      const { queryKey, tree, answers, answer, idle, away } = comesBack(queryClient);
      await listening({} as ClientContext, queryClient);
      let stop = tree.subscribe(() => {});
      await answer(0, 'at first');
      await away[while_].leave();
      // One starts while nothing is heard, as for a change made here.
      if (answers.length === 1) void tree.refetch();
      expect(answers).toHaveLength(2);
      if (!shown) stop();
      await away[while_].back();
      expect(answers).toHaveLength(2);
      await answer(1, 'before the change');
      if (!shown) {
        await expect.poll(() => queryClient.getQueryState(queryKey)?.isInvalidated).toBe(true);
        expect(answers).toHaveLength(2);
        stop = tree.subscribe(() => {});
      }
      await expect.poll(() => answers.length).toBe(3);
      await answer(2, 'changed');
      await idle();
      expect(tree.getCurrentResult().data).toEqual(['changed']);
      expect(answers).toHaveLength(3);
      stop();
    });
  }

  it(`loads a tree on screen once as it comes back from while ${while_}, with no load running`, async () => {
    const queryClient = new QueryClient();
    const { tree, answers, answer, idle, away } = comesBack(queryClient);
    await listening({} as ClientContext, queryClient);
    const stop = tree.subscribe(() => {});
    await answer(0, 'at first');
    await away[while_].leave();
    // Offline, it read what is kept.
    if (answers.length > 1) await answer(1, 'kept');
    await idle();
    const before = answers.length;
    await away[while_].back();
    await expect.poll(() => answers.length).toBe(before + 1);
    await answer(before, 'changed');
    await idle();
    expect(answers).toHaveLength(before + 1);
    stop();
  });
}

it('loads a tree once more after a first load running through several returns to the tab', async () => {
  const queryClient = new QueryClient();
  const { tree, answers, answer, idle, away } = comesBack(queryClient);
  await listening({} as ClientContext, queryClient);
  const stop = tree.subscribe(() => {});
  for (let times = 0; times < 3; times++) {
    await away['the tab is out of view'].leave();
    await away['the tab is out of view'].back();
  }
  expect(answers).toHaveLength(1);
  await answer(0, 'before the change');
  await expect.poll(() => answers.length).toBe(2);
  await answer(1, 'changed');
  await idle();
  expect(answers).toHaveLength(2);
  expect(tree.getCurrentResult().data).toEqual(['changed']);
  stop();
});

it('follows a load once the app is both back in view and online, not before', async () => {
  const queryClient = new QueryClient();
  const { tree, answers, answer, idle, away } = comesBack(queryClient);
  await listening({} as ClientContext, queryClient);
  const stop = tree.subscribe(() => {});
  await answer(0, 'at first');
  await away['the tab is out of view'].leave();
  await away['the app is offline'].leave();
  await expect.poll(() => answers.length).toBe(2);
  // Online, still out of view: its load ends, and no other follows it.
  await away['the app is offline'].back();
  await answer(1, 'kept');
  await idle();
  expect(answers).toHaveLength(2);
  // One that runs as the tab is back is followed.
  void tree.refetch();
  await away['the tab is out of view'].back();
  expect(answers).toHaveLength(3);
  await answer(2, 'before the change');
  await expect.poll(() => answers.length).toBe(4);
  await answer(3, 'changed');
  await idle();
  expect(answers).toHaveLength(4);
  stop();
});

// Unlocked offline, the session is confirmed only once the app is online,
// and until then nothing listens for changes (`AppShell`).
it('loads a tree again after it read what is kept as the app came online, its session not confirmed yet', async () => {
  const queryClient = new QueryClient();
  const { tree, answers, answer, idle, away } = comesBack(queryClient);
  await listening(null, queryClient);
  await away['the app is offline'].leave();
  const stop = tree.subscribe(() => {});
  await away['the app is offline'].back();
  expect(answers).toHaveLength(1);
  await answer(0, 'kept');
  await expect.poll(() => answers.length).toBe(2);
  await answer(1, 'from the server');
  await idle();
  expect(tree.getCurrentResult().data).toEqual(['from the server']);
  expect(answers).toHaveLength(2);
  stop();
});
