import type { ClientContext, keptOperations, SpaceId } from '@wikistow/client';
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';

// The keeper takes reads the app makes of what it keeps too, rather than
// make the same read again (#943): a read started after it was asked, or
// with `joining`, one on its way then. Never one that ended before, and
// each for one run.

const runs = vi.hoisted(() => [] as keptOperations.HandedReads[]);
const spacesOf = vi.hoisted(() => [] as unknown[]);
// While set, a run waits on it, as one reading from the server would.
const busy = vi.hoisted(() => ({ until: null as Promise<void> | null }));

vi.mock('@wikistow/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@wikistow/client')>();
  return {
    ...actual,
    keptOperations: {
      ...actual.keptOperations,
      serverSource: (_ctx: unknown, handed: keptOperations.HandedReads) => ({ handed }),
      keep: async (
        _ctx: unknown,
        { source, spaces }: { source: { handed: keptOperations.HandedReads }; spaces: unknown },
      ) => {
        runs.push(source.handed);
        spacesOf.push(spaces);
        await busy.until;
      },
    },
  };
});
vi.mock(import('../src/data/kept-store.ts'), () => ({
  keptStore: async () => ({ onDisk: false }) as never,
}));

const { handToKeeper, keepChanged } = await import('../src/data/keeper.ts');

const session = () =>
  ({ keptContent: { closed: false, listed: () => 'kept' } }) as unknown as ClientContext;
const HOME = 'home' as SpaceId;
const OTHER = 'other' as SpaceId;
const list = () => Promise.resolve([]) as never;

beforeEach(() => {
  vi.useFakeTimers();
  runs.length = 0;
  spacesOf.length = 0;
  busy.until = null;
});
afterEach(() => vi.useRealTimers());

// Past the gathering, and the run's own awaits.
const ran = async () => {
  await vi.advanceTimersByTimeAsync(1000);
};

it('takes a read the app starts once the keeper was asked', async () => {
  const ctx = session();
  keepChanged(ctx, { spaces: [HOME] });
  const listed = Promise.resolve({}) as never;
  handToKeeper(ctx, { tree: HOME, listed });
  await ran();
  expect(runs).toHaveLength(1);
  expect(runs[0]?.trees?.get(HOME)).toBe(listed);
});

it('takes a read on its way only when joining', async () => {
  const ctx = session();
  const listed = new Promise(() => {}) as never;
  handToKeeper(ctx, { tree: HOME, listed });
  keepChanged(ctx, { spaces: [OTHER] });
  await ran();
  expect(runs[0]?.trees?.has(HOME)).toBe(false);

  keepChanged(ctx, { joining: true });
  await ran();
  expect(runs[1]?.trees?.get(HOME)).toBe(listed);
});

it('lets no later run join a read a change came after', async () => {
  const ctx = session();
  const listed = new Promise(() => {}) as never;
  handToKeeper(ctx, { tree: HOME, listed });
  keepChanged(ctx, { spaces: [HOME] });
  keepChanged(ctx, { joining: true });
  await ran();
  expect(runs[0]?.trees?.has(HOME)).toBe(false);
});

it('lets no later run join a read an earlier one took', async () => {
  const ctx = session();
  keepChanged(ctx);
  const spaces = new Promise(() => {}) as never;
  handToKeeper(ctx, { spaces });
  await ran();
  keepChanged(ctx, { joining: true });
  await ran();
  expect(runs.map((run) => run.spaces)).toEqual([spaces, undefined]);
});

it('never takes a read that ended before it was asked', async () => {
  const ctx = session();
  handToKeeper(ctx, { order: list() });
  await vi.advanceTimersByTimeAsync(0);
  keepChanged(ctx, { joining: true });
  await ran();
  expect(runs[0]?.order).toBeUndefined();
});

it('drops a read handed before a later change, while the run gathers', async () => {
  const ctx = session();
  keepChanged(ctx, { spaces: [HOME] });
  const before = new Promise(() => {}) as never;
  handToKeeper(ctx, { tree: HOME, listed: before });
  keepChanged(ctx, { spaces: [HOME] });
  await ran();
  expect(runs[0]?.trees?.has(HOME)).toBe(false);
});

it('drops a tree from the run under way when a change comes after it', async () => {
  const ctx = session();
  let done = () => {};
  busy.until = new Promise((resolve) => (done = resolve));
  keepChanged(ctx);
  handToKeeper(ctx, { tree: HOME, listed: new Promise(() => {}) as never });
  await ran();
  expect(runs[0]?.trees?.has(HOME)).toBe(true);
  keepChanged(ctx, { spaces: [HOME] });
  expect(runs[0]?.trees?.has(HOME)).toBe(false);
  done();
  await ran();
});

it('lists the spaces again after a change, once the run under way took a handed list', async () => {
  const ctx = session();
  let done = () => {};
  busy.until = new Promise((resolve) => (done = resolve));
  keepChanged(ctx);
  handToKeeper(ctx, { spaces: list() });
  await ran();
  // As `serverSource` marks it once its listing takes the handed list.
  runs[0]!.listTaken = true;
  keepChanged(ctx, { spaces: [HOME] });
  busy.until = null;
  done();
  await ran();
  expect(spacesOf).toEqual(['all', 'all']);
});

it('gives each read to one run', async () => {
  const ctx = session();
  keepChanged(ctx);
  const spaces = list();
  handToKeeper(ctx, { spaces });
  await ran();
  keepChanged(ctx);
  await ran();
  expect(runs.map((run) => run.spaces)).toEqual([spaces, undefined]);
});

it('keeps nothing handed for a session that keeps nothing', async () => {
  const ctx = {} as ClientContext;
  handToKeeper(ctx, { spaces: list() });
  keepChanged(ctx, { joining: true });
  await ran();
  expect(runs).toEqual([]);
});
