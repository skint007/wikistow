// The web's keeper (`data/keeper.ts`): which spaces and pages each run is
// asked to keep. What a run keeps is `packages/client/test/kept.test.ts`'s.
import { keptOperations, type ClientContext, type PageId, type SpaceId } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import { keepChanged, pageOpened } from '../src/data/keeper';
import { TurnLost } from '../src/data/kept-store';

vi.mock('../src/data/kept-store', () => ({
  keptStore: async () => ({ onDisk: false }),
  TurnLost: class TurnLost extends Error {},
}));

const api = vi.hoisted(() => ({ download: vi.fn() }));
vi.mock('../src/api', () => ({ turnApi: api }));

const space = (id: string) => id as SpaceId;
const GATHERED = 300;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function keeping(fail: (run: number) => Error | null, kept: object = {}) {
  const runs: unknown[] = [];
  vi.spyOn(keptOperations, 'keep').mockImplementation(async (_ctx, { spaces, opened }) => {
    runs.push({ spaces, opened });
    const error = fail(runs.length);
    if (error) throw error;
  });
  const ctx = { keptContent: { closed: false, ...kept } } as unknown as ClientContext;
  return { ctx, runs };
}

it('keeps what a run couldn’t, as what’s kept couldn’t be read, with the next change (#1552)', async () => {
  const { ctx, runs } = keeping((run) => {
    if (run === 1) return new keptOperations.KeptReadFailed();
    return run === 2 ? new Error('no answer') : null;
  });
  for (const id of ['a', 'b', 'c']) {
    keepChanged(ctx, { spaces: [space(id)] });
    await vi.advanceTimersByTimeAsync(GATHERED);
  }
  expect(runs).toEqual([
    { spaces: [space('a')], opened: [] },
    { spaces: [space('b'), space('a')], opened: [] },
    { spaces: [space('c')], opened: [] },
  ]);
});

it('keeps what a run couldn’t, as another tab took its turn, with the next change (#1588)', async () => {
  const { ctx, runs } = keeping((run) => (run === 1 ? new TurnLost() : null));
  for (const id of ['a', 'b']) {
    keepChanged(ctx, { spaces: [space(id)] });
    await vi.advanceTimersByTimeAsync(GATHERED);
  }
  expect(runs).toEqual([
    { spaces: [space('a')], opened: [] },
    { spaces: [space('b'), space('a')], opened: [] },
  ]);
});

it('keeps a page opened that couldn’t be marked so for now with the next run (#1552)', async () => {
  const { ctx, runs } = keeping(() => null, {
    page: () => ({ opened: false }),
    markOpened: async () => {
      throw new keptOperations.KeptReadFailed();
    },
  });
  const ref = { spaceId: space('a'), pageId: 'p' as PageId };
  pageOpened(ctx, ref);
  await vi.advanceTimersByTimeAsync(GATHERED);
  expect(runs).toEqual([{ spaces: [], opened: [ref] }]);
});

it('asks for no more files in a run once three got no answer, and again in the next (#1700)', async () => {
  const asked: string[] = [];
  const kept: string[][] = [];
  const wanted = ['a', 'gone', 'b', 'c', 'd', 'e'];
  // As the keeper does: each image once, a page kept without one that fails.
  vi.spyOn(keptOperations, 'keep').mockImplementation(async (_ctx, { source }) => {
    const got: string[] = [];
    for (const hash of wanted) {
      await source!.blob(hash).then(
        () => got.push(hash),
        () => {},
      );
    }
    kept.push(got);
  });
  let stalled = true;
  api.download.mockImplementation(async (path: string) => {
    const hash = path.split('/').at(-1)!;
    asked.push(hash);
    if (hash === 'gone') throw new ApiError(404, 'not-found', 'Not found');
    if (stalled) throw new ApiError(0, 'network', 'No answer');
    return new Uint8Array(1);
  });
  const ctx = { keptContent: { closed: false } } as unknown as ClientContext;
  keepChanged(ctx);
  await vi.advanceTimersByTimeAsync(GATHERED);
  // One the server says is gone is an answer.
  expect(asked).toEqual(['a', 'gone', 'b', 'c']);
  asked.length = 0;
  stalled = false;
  keepChanged(ctx);
  await vi.advanceTimersByTimeAsync(GATHERED);
  expect(asked).toEqual(wanted);
  expect(kept).toEqual([[], ['a', 'b', 'c', 'd', 'e']]);
});
