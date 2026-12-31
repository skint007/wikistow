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

// What the router asks before it leaves the page.
let leaving = async () => false;
vi.mock(import('@tanstack/react-router'), async (original) => ({
  ...(await original()),
  useBlocker: ((options: { shouldBlockFn: () => Promise<boolean> }) => {
    leaving = options.shouldBlockFn;
  }) as never,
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

it('neither leaving the page nor the page chat waits offline for a save with no answer (#1906)', async () => {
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
  // As in a live session: its save gets no answer, and what it can't save is kept.
  let unsaved = true;
  const flush = vi.spyOn(session!, 'flush').mockReturnValue(new Promise(() => {}));
  vi.spyOn(session!, 'hasUnsaved').mockImplementation(() => unsaved);
  vi.spyOn(session!, 'flushOnline').mockResolvedValue(false);
  const keep = vi.spyOn(session!, 'flushOrKeep').mockImplementation(async () => {
    unsaved = false;
  });
  vi.spyOn(vaultStore, 'get').mockReturnValue({ status: 'unlocked', ctx } as never);
  connection.lost();
  try {
    expect(await saveOpenDraft(page.pageId)).toMatch(/connection/i);
    expect(await leaving()).toBe(false);
    expect(keep).toHaveBeenCalledOnce();
    expect(flush).not.toHaveBeenCalled();
  } finally {
    connection.heard();
    vi.restoreAllMocks();
    act(() => root.unmount());
  }
});
