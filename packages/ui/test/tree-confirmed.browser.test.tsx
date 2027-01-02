import type { ClientContext, UnlockedVault } from '@wikistow/client';
import { onlineManager, QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vite-plus/test';

// A session's trees as it starts to listen for changes, as `AppShell` has it
// (`useConfirmSession`, `useTreeChanges`), with the real stream: unlocked
// offline, the trees load from the server before anything listens (#1990).

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const client = vi.hoisted(() => ({ confirm: async (_ctx: unknown) => 'confirmed' }));
vi.mock('@wikistow/client', async (original) => ({
  ...(await original<object>()),
  confirmSession: (ctx: unknown) => client.confirm(ctx),
}));
vi.mock(import('../src/data/keeper.ts'), async (actual) => ({
  ...(await actual()),
  keepChanged: () => {},
}));

const { generateIdentity, IdentityId, InstallationId, SpaceId, TrustStore } =
  await import('@wikistow/client');
const { useConfirmSession, useSessionConfirmed } = await import('../src/vault/confirm.ts');
const { useTreeChanges } = await import('../src/data/tree-changes.ts');
const { connection } = await import('../src/data/connection.ts');
const { spacesQuery, treeQuery } = await import('../src/data/queries.ts');
const { vaultStore } = await import('../src/vault/store.ts');

const SPACE = SpaceId.parse('work');

let unmount = () => {};
afterEach(() => {
  unmount();
  unmount = () => {};
  vaultStore.lock();
  onlineManager.setEventListener(() => undefined);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  connection.heard();
});

/** A server whose space gets pages, and the app unlocked on it with that space on screen. */
async function unlocked({
  offline,
  refusals = 0,
  byOwn = false,
  nothingKept = false,
}: {
  offline: boolean;
  refusals?: number;
  /** Its kept contacts record is out of date, so it goes by the person's own writing until confirmed. */
  byOwn?: boolean;
  /** The device keeps nothing of the space. */
  nothingKept?: boolean;
}) {
  // As the app's router has it.
  onlineManager.setEventListener((setOnline) =>
    connection.subscribe(() => setOnline(connection.get().online)),
  );
  if (offline) connection.lost();
  const server = {
    pages: ['first'],
    loads: 0,
    lists: 0,
    streams: 0,
    refusals,
    /** Holds each answer, read already, until it resolves. */
    slow: null as Promise<void> | null,
  };
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (!String(url).endsWith('/tree-changes')) return new Response(null, { status: 404 });
    server.streams += 1;
    if (server.refusals-- > 0) return new Response(null, { status: 500 });
    const body = new ReadableStream<Uint8Array>({
      start: (stream) =>
        init.signal?.addEventListener('abort', () => stream.error(new Error('Stopped'))),
    });
    return new Response(body, { headers: { 'content-type': 'application/x-ndjson' } });
  });
  const ctx = {
    trust: new TrustStore(InstallationId.parse('test')),
    keyring: { wipe() {} },
    revisions: { close() {} },
    spaces: new Map(),
    ...(offline && { unconfirmed: { vaultVersion: 1 } }),
  } as unknown as ClientContext;
  if (byOwn) ctx.trust.goByOwn([]);
  const confirming = Promise.withResolvers<void>();
  client.confirm = async () => {
    await confirming.promise;
    delete ctx.unconfirmed;
    return 'confirmed';
  };
  let shown: string[] = [];
  function App() {
    useConfirmSession();
    useTreeChanges(useSessionConfirmed(ctx) ? ctx : null);
    const { data } = useQuery({
      queryKey: treeQuery(ctx, SPACE).queryKey as readonly unknown[],
      queryFn: async () => {
        if (!connection.get().online) {
          if (nothingKept) throw new Error('Nothing kept');
          return ['kept'];
        }
        server.loads += 1;
        const read = [...server.pages];
        await server.slow;
        return read;
      },
    });
    useQuery({
      queryKey: spacesQuery(ctx).queryKey as readonly unknown[],
      queryFn: () => {
        if (connection.get().online) server.lists += 1;
        return [];
      },
    });
    shown = (data as string[] | undefined) ?? [];
    return null;
  }
  vaultStore.unlock(ctx, {
    identity: generateIdentity({ kind: 'human', id: IdentityId.parse('me') }),
    retired: [],
    vaultKey: new Uint8Array(32),
  } as unknown as UnlockedVault);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, networkMode: 'always', refetchOnReconnect: true } },
  });
  const root = createRoot(document.createElement('div'));
  unmount = () => act(() => root.unmount());
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <App />
      </QueryClientProvider>,
    ),
  );
  return {
    server,
    shown: () => shown,
    confirm: () => act(async () => confirming.resolve()),
    idle: () => expect.poll(() => queryClient.isFetching()).toBe(0),
  };
}

it('shows a page added as an offline unlock was being confirmed, with one load more (#1990)', async () => {
  const { server, shown, confirm, idle } = await unlocked({ offline: true });
  await expect.poll(shown).toEqual(['kept']);
  await act(async () => connection.heard());
  await expect.poll(shown).toEqual(['first']);
  await idle();
  expect(server).toMatchObject({ loads: 1, streams: 0 });
  // Someone else adds a page, and nothing listens yet.
  server.pages.push('added');
  await confirm();
  await expect.poll(shown).toEqual(['first', 'added']);
  await idle();
  // The list of spaces with it, as one may have been shared meanwhile.
  expect(server).toMatchObject({ loads: 2, lists: 2, streams: 1 });
});

it('loads the trees once more, not twice, where confirming does so itself (#1560)', async () => {
  const { server, shown, confirm, idle } = await unlocked({ offline: true, byOwn: true });
  await act(async () => connection.heard());
  await expect.poll(shown).toEqual(['first']);
  await idle();
  server.pages.push('added');
  await confirm();
  await expect.poll(shown).toEqual(['first', 'added']);
  await expect.poll(() => server.streams).toBe(1);
  await idle();
  expect(server).toMatchObject({ loads: 2, lists: 2 });
});

for (const byOwn of [false, true]) {
  it(`loads a tree again after its first load, running as it is confirmed${byOwn ? ', by confirming itself' : ''}`, async () => {
    const { server, shown, confirm, idle } = await unlocked({
      offline: true,
      byOwn,
      nothingKept: true,
    });
    const answer = Promise.withResolvers<void>();
    server.slow = answer.promise;
    await act(async () => connection.heard());
    await expect.poll(() => server.loads).toBe(1);
    server.pages.push('added');
    await confirm();
    await expect.poll(() => server.streams).toBe(1);
    expect(server.loads).toBe(1);
    await act(async () => answer.resolve());
    await expect.poll(shown).toEqual(['first', 'added']);
    await idle();
    expect(server.loads).toBe(2);
  });
}

it('loads the trees once as it is unlocked online', async () => {
  const { server, shown, idle } = await unlocked({ offline: false });
  await expect.poll(shown).toEqual(['first']);
  await expect.poll(() => server.streams).toBe(1);
  await idle();
  expect(server.loads).toBe(1);
});

it('loads the trees once more, not twice, where the first try to listen fails', async () => {
  const { server, shown, confirm, idle } = await unlocked({ offline: true, refusals: 1 });
  await act(async () => connection.heard());
  await expect.poll(shown).toEqual(['first']);
  await idle();
  server.pages.push('added');
  await confirm();
  await expect.poll(shown).toEqual(['first', 'added']);
  await idle();
  expect(server).toMatchObject({ loads: 2, streams: 2 });
});

it('loads the trees once on the return to a tab whose session was confirmed out of view', async () => {
  const { server, shown, confirm, idle } = await unlocked({ offline: true });
  await act(async () => connection.heard());
  await expect.poll(shown).toEqual(['first']);
  await idle();
  const view = vi.spyOn(document, 'visibilityState', 'get');
  const turn = (to: DocumentVisibilityState) =>
    act(async () => {
      view.mockReturnValue(to);
      document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    });
  await turn('hidden');
  server.pages.push('added');
  await confirm();
  expect(server).toMatchObject({ loads: 1, streams: 0 });
  await turn('visible');
  await expect.poll(shown).toEqual(['first', 'added']);
  await expect.poll(() => server.streams).toBe(1);
  await idle();
  expect(server.loads).toBe(2);
});
