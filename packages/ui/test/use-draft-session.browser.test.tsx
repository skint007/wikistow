// A draft view hears what this device's queue said of its page before it
// mounted, as what it opens on was read earlier (#1235): the hook's own
// wiring. What the session makes of it is `draft-session.test.ts`'s.
import {
  newPayload,
  OWNER_REGION,
  PageId,
  RevisionId,
  SpaceId,
  type ClientContext,
} from '@wikistow/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vite-plus/test';
import type { DraftSession } from '../src/page/draft-session.ts';
import { AppPluginsContext, type AppPlugins } from '../src/plugins/app-plugins.ts';

vi.mock(import('@tanstack/react-router'), async (original) => ({
  ...(await original()),
  useBlocker: (() => {}) as never,
}));
vi.mock(import('../src/page/live/live-ports.ts'), () => ({
  livePorts: (() => undefined) as never,
}));
vi.mock(import('../src/data/content-changed.ts'), () => ({
  contentChanged: vi.fn(async () => {}),
}));
vi.mock(import('../src/data/keeper.ts'), () => ({
  keepChanged: vi.fn(),
  pageOpened: vi.fn(),
}));

const { followQueue } = await import('../src/data/offline-changes.ts');
const { revisionQuery } = await import('../src/data/queries.ts');
const { connection } = await import('../src/data/connection.ts');
const { vaultStore } = await import('../src/vault/store.ts');
const { saveOpenDraft, useDraftSession } = await import('../src/page/use-draft-session.ts');

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// What the hook hears of the vault with, called by hand here.
const lockListeners = new Set<() => void>();
const subscribe = vaultStore.subscribe;
vaultStore.subscribe = (listener) => {
  lockListeners.add(listener);
  const stop = subscribe(listener);
  return () => {
    lockListeners.delete(listener);
    return stop();
  };
};

it('shows a change that landed after the draft it opens on was read, never as a conflict', async () => {
  const ctx = { trust: { narrowed: 0 } } as unknown as ClientContext;
  const page = { spaceId: SpaceId.parse('home'), pageId: PageId.parse('plan') };
  const [base, sent] = [RevisionId.parse('r0'), RevisionId.parse('r-sent')];
  const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  const draft = (markdown: string) => newPayload({ title: 'Plan', markdown });
  queryClient.setQueryData(revisionQuery(ctx, page, 'draft', sent).queryKey, {
    opened: { kind: 'current', payload: draft('As it landed.') },
    region: OWNER_REGION,
  } as never);
  // Another tab's change went and landed before this view mounts on the draft before it.
  followQueue(queryClient, ctx, { kind: 'recorded', ...page, revisionId: sent, basedOn: base });
  followQueue(queryClient, ctx, { kind: 'landed', ...page, revisionId: sent, version: 3, at: 1 });
  let session: DraftSession | null = null;
  const surface = { current: null };
  function View() {
    session = useDraftSession({
      ctx,
      page,
      base,
      head: sent,
      payload: draft('Before.'),
      region: OWNER_REGION,
      surface,
    }).session;
    return null;
  }
  const root = createRoot(document.createElement('div'));
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <AppPluginsContext value={{ runtime: { editorSaved: () => {} } } as unknown as AppPlugins}>
          <View />
        </AppPluginsContext>
      </QueryClientProvider>,
    ),
  );
  await vi.waitFor(() =>
    expect(session!.snapshot()).toMatchObject({ status: 'saved', markdown: 'As it landed.' }),
  );
  act(() => root.unmount());
});

it('says at once that the page chat’s change needs a connection, with a save unanswered (#1906)', async () => {
  const ctx = { trust: { narrowed: 0 } } as unknown as ClientContext;
  const page = { spaceId: SpaceId.parse('home'), pageId: PageId.parse('offline') };
  const base = RevisionId.parse('r0');
  let session: DraftSession | null = null;
  const surface = { current: null };
  function View() {
    session = useDraftSession({
      ctx,
      page,
      base,
      head: base,
      payload: newPayload({ title: 'Plan', markdown: 'Before.' }),
      region: OWNER_REGION,
      surface,
    }).session;
    return null;
  }
  const root = createRoot(document.createElement('div'));
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <AppPluginsContext value={{ runtime: { editorSaved: () => {} } } as unknown as AppPlugins}>
          <View />
        </AppPluginsContext>
      </QueryClientProvider>,
    ),
  );
  // As in a live session, offline: its save gets no answer.
  const flush = vi.spyOn(session!, 'flush').mockReturnValue(new Promise(() => {}));
  vi.spyOn(session!, 'flushOnline').mockResolvedValue(false);
  vi.spyOn(vaultStore, 'get').mockReturnValue({ status: 'unlocked', ctx } as never);
  connection.lost();
  try {
    expect(await saveOpenDraft(page.pageId)).toMatch(/connection/i);
    expect(flush).not.toHaveBeenCalled();
  } finally {
    connection.heard();
    vi.restoreAllMocks();
    act(() => root.unmount());
  }
});

it('shows the session a page was left with offline, until its change is no longer as it was kept (#1906)', async () => {
  const ctx = { trust: { narrowed: 0 } } as unknown as ClientContext;
  const page = { spaceId: SpaceId.parse('home'), pageId: PageId.parse('left') };
  const base = RevisionId.parse('r0');
  const shown: DraftSession[] = [];
  function View() {
    const { session } = useDraftSession({
      ctx,
      page,
      base,
      head: base,
      payload: newPayload({ title: 'Plan', markdown: 'Before.' }),
      region: OWNER_REGION,
      surface: { current: null },
    });
    if (shown.at(-1) !== session) shown.push(session);
    return null;
  }
  const queryClient = new QueryClient();
  /** The page opened, and what leaves it. */
  const open = async () => {
    const root = createRoot(document.createElement('div'));
    await act(async () =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <AppPluginsContext
            value={{ runtime: { editorSaved: () => {} } } as unknown as AppPlugins}
          >
            <View />
          </AppPluginsContext>
        </QueryClientProvider>,
      ),
    );
    return () => act(() => root.unmount());
  };
  let vault: unknown = { status: 'unlocked', ctx };
  vi.spyOn(vaultStore, 'get').mockImplementation(() => vault as never);
  try {
    const leave = await open();
    const [session] = shown as [DraftSession];
    vi.spyOn(session, 'unfinished').mockReturnValue(true);
    const asKept = vi.spyOn(session, 'asKept').mockResolvedValue(true);
    const drop = vi.spyOn(session, 'drop');
    const landed = vi.spyOn(session, 'landed');
    leave();
    // Still told of its page, and shown again as it is.
    followQueue(queryClient, ctx, { kind: 'landed', ...page, revisionId: RevisionId.parse('r1') });
    expect(landed).toHaveBeenCalledOnce();
    const leaveAgain = await open();
    expect(shown).toEqual([session]);
    leaveAgain();
    // Another window saves into some change: looked at, and this one's is as it was kept.
    followQueue(queryClient, ctx, { kind: 'saved' });
    await vi.waitFor(() => expect(asKept).toHaveBeenCalledOnce());
    expect(drop).not.toHaveBeenCalled();
    // One that can't be read for now is no reason to end it.
    asKept.mockRejectedValueOnce(new Error('unread'));
    followQueue(queryClient, ctx, { kind: 'saved' });
    await vi.waitFor(() => expect(asKept).toHaveBeenCalledTimes(2));
    expect(drop).not.toHaveBeenCalled();
    asKept.mockResolvedValue(false);
    followQueue(queryClient, ctx, { kind: 'saved' });
    await vi.waitFor(() => expect(drop).toHaveBeenCalledOnce());
    const leaveNew = await open();
    expect(shown).toHaveLength(2);
    // Replacing the keys opens another session, its own over at once.
    const next = shown[1]!;
    vi.spyOn(next, 'unfinished').mockReturnValue(true);
    const over = vi.spyOn(next, 'drop');
    leaveNew();
    vault = { status: 'unlocked', ctx: { ...ctx } };
    for (const listener of lockListeners) listener();
    expect(over).toHaveBeenCalledOnce();
    // So does one on screen then, whose view goes with its keys.
    const leaveLast = await open();
    const last = shown[2]!;
    vi.spyOn(last, 'unfinished').mockReturnValue(true);
    const closed = vi.spyOn(last, 'close');
    vault = { status: 'unlocked', ctx: { ...ctx } };
    leaveLast();
    expect(closed).toHaveBeenCalledOnce();
  } finally {
    vi.restoreAllMocks();
  }
});
