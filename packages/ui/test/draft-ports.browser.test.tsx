import {
  OWNER_REGION,
  PageId,
  RevisionId,
  SpaceId,
  newPayload,
  type ClientContext,
  type DraftWriter,
} from '@wikistow/client';
import { QueryClient } from '@tanstack/react-query';
import { expect, it, vi } from 'vite-plus/test';
import type { livePorts } from '../src/page/live/live-ports.ts';

// What the editor's draft session tells the app as a save lands (#408): a
// query table on the page, or anywhere, follows the index it tells.

vi.mock(import('../src/data/content-changed.ts'), () => ({
  contentChanged: vi.fn(async () => {}),
}));
// Editing live is only what it says once a save landed.
type Landed = Parameters<typeof livePorts>[3];
const live = vi.hoisted(() => ({ landed: null as unknown }));
vi.mock(import('../src/page/live/live-ports.ts'), () => ({
  livePorts: ((_ctx: unknown, _page: unknown, _client: unknown, landed: unknown) => {
    live.landed = landed;
  }) as never,
}));

const { contentChanged } = await import('../src/data/content-changed.ts');
const { appPorts } = await import('../src/page/use-draft-session.ts');
const { vaultStore } = await import('../src/vault/store.ts');

it('tells the index of each draft it saves, with what the server holds', async () => {
  const ctx = {} as ClientContext;
  const queryClient = new QueryClient();
  const page = { spaceId: SpaceId.parse('home'), pageId: PageId.parse('menu') };
  const told: string[] = [];
  const ports = appPorts(ctx, page, queryClient, {} as DraftWriter, (_page, revision) =>
    told.push(revision),
  );
  const revisionId = RevisionId.parse('r2');
  const basedOn = RevisionId.parse('r1');
  const written = newPayload({ title: 'Menu', markdown: '---\nservings: 9\n---\n' });
  await ports.saved({ revisionId, basedOn, written, region: OWNER_REGION });
  // `contentChanged` gives it to the index (`content-changed.test.ts`), which the table reads.
  expect(contentChanged).toHaveBeenCalledWith(queryClient, ctx, {
    saved: { ...page, basedOn, revisionId, payload: written, region: OWNER_REGION },
  });
  expect(told).toEqual(['r2']);
});

it('says nothing of a live save that lands once the vault locked, as another person may be here', () => {
  vi.mocked(contentChanged).mockClear();
  const told: string[] = [];
  const page = { spaceId: SpaceId.parse('home'), pageId: PageId.parse('menu') };
  appPorts({} as ClientContext, page, new QueryClient(), {} as DraftWriter, (_page, revision) =>
    told.push(revision),
  );
  const land = (revision: string) =>
    (live.landed as Landed)({
      revisionId: RevisionId.parse(revision),
      basedOn: RevisionId.parse('r1'),
      payload: newPayload({ title: 'Menu', markdown: '' }),
      region: OWNER_REGION,
    });
  land('r2');
  expect(contentChanged).toHaveBeenCalledOnce();
  vaultStore.lock();
  land('r3');
  expect(contentChanged).toHaveBeenCalledOnce();
  expect(told).toEqual(['r2']);
});
