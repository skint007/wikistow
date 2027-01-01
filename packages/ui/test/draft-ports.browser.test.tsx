import {
  OWNER_REGION,
  PageId,
  RevisionId,
  SpaceId,
  newPayload,
  type ClientContext,
  type DraftWriter,
} from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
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
const { connection } = await import('../src/data/connection.ts');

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

// Another window's landing may be heard before this one knows it is back online (#1825).
describe('opening a draft that landed', () => {
  afterEach(() => {
    connection.heard();
    vi.useRealTimers();
  });
  const page = { spaceId: SpaceId.parse('home'), pageId: PageId.parse('menu') };
  const landed = RevisionId.parse('r2');
  const opens = (open: () => Promise<unknown>) => {
    const ctx = { trust: { narrowed: 0 } } as unknown as ClientContext;
    const queryClient = new QueryClient();
    queryClient.fetchQuery = open as never;
    return appPorts(ctx, page, queryClient, {} as DraftWriter, () => {}).landedDraft!(landed);
  };
  /** Whether what it answered says to try again now. */
  const settled = async (answer: Awaited<ReturnType<typeof opens>>) => {
    if (!answer || !('again' in answer)) throw new Error('Not for now');
    return Promise.race([
      answer.again.then(() => true),
      new Promise<boolean>((resolve) => queueMicrotask(() => queueMicrotask(() => resolve(false)))),
    ]);
  };

  it('says to try again as the app is back online', async () => {
    connection.lost();
    const answer = await opens(() => Promise.reject(new ApiError(0, 'network', 'Offline')));
    expect(await settled(answer)).toBe(false);
    connection.heard();
    expect(await settled(answer)).toBe(true);
  });

  it('says to try again at once where the app came back while it was asked', async () => {
    connection.lost();
    const answer = await opens(async () => {
      connection.heard();
      throw new ApiError(0, 'network', 'Offline');
    });
    expect(await settled(answer)).toBe(true);
  });

  it('says to try again after a while where the server refused it for now', async () => {
    vi.useFakeTimers();
    const answer = await opens(() => Promise.reject(new ApiError(429, 'rate-limited', 'Later')));
    expect(await settled(answer)).toBe(false);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await settled(answer)).toBe(true);
  });

  it('says it can’t be opened where the server refuses it, or it fails its checks', async () => {
    expect(await opens(() => Promise.reject(new ApiError(404, 'not-found', 'Gone')))).toBeNull();
    expect(await opens(() => Promise.reject(new Error('Not signed by them')))).toBeNull();
  });
});

// The walk back to the draft two tabs share, past one this device doesn't keep (#1903).
it('says what a draft was saved on by this device’s last save only where it can’t be opened', async () => {
  const page = { spaceId: SpaceId.parse('home'), pageId: PageId.parse('menu') };
  const [asked, before, known] = ['r2', 'r1', 'r0'].map((id) => RevisionId.parse(id));
  const basedOn = (open: () => Promise<unknown>, landed?: RevisionId) => {
    const landedOn = vi.fn(async () => landed);
    const ctx = { trust: { narrowed: 0 }, keptContent: { landedOn } } as unknown as ClientContext;
    const queryClient = new QueryClient();
    queryClient.fetchQuery = open as never;
    const ports = appPorts(ctx, page, queryClient, {} as DraftWriter, () => {});
    return ports.basedOn!(asked!);
  };
  const opens = (on: RevisionId | null) => async () => ({ record: { basedOn: on } });
  expect(await basedOn(opens(before!), known)).toBe(before);
  expect(await basedOn(opens(null), known)).toBeNull();
  const error = new ApiError(0, 'network', 'Offline');
  const fails = () => Promise.reject(error);
  expect(await basedOn(fails, known)).toBe(known);
  // Not known there either: never taken for a page's first draft.
  await expect(basedOn(fails)).rejects.toBe(error);
});
