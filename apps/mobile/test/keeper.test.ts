import { keptOperations, type ClientContext, type SpaceId } from '@wikistow/client';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { GATHER_MS, keeper } from '../src/keeper.ts';

afterEach(() => {
  vi.useRealTimers();
});

const session = (over: Partial<ClientContext> = {}) =>
  ({ keptContent: { closed: false }, ...over }) as unknown as ClientContext;
const space = (id: string) => id as SpaceId;

describe('the keeper', () => {
  it('gathers changes into one run', async () => {
    vi.useFakeTimers();
    const runs: unknown[] = [];
    const keep = keeper(async (_ctx, spaces) => void runs.push(spaces));
    const ctx = session();
    keep.changed(ctx, [space('a')]);
    keep.changed(ctx, [space('b'), space('a')]);
    await vi.advanceTimersByTimeAsync(GATHER_MS);
    expect(runs).toEqual([[space('a'), space('b')]]);
  });

  it('keeps every space when any change asks for all', async () => {
    vi.useFakeTimers();
    const runs: unknown[] = [];
    const keep = keeper(async (_ctx, spaces) => void runs.push(spaces));
    const ctx = session();
    keep.changed(ctx, [space('a')]);
    keep.changed(ctx);
    await vi.advanceTimersByTimeAsync(GATHER_MS);
    expect(runs).toEqual(['all']);
  });

  it('runs once more for changes while it runs, and again after a failure', async () => {
    vi.useFakeTimers();
    const runs: unknown[] = [];
    let finish = () => {};
    const keep = keeper(async (_ctx, spaces) => {
      runs.push(spaces);
      if (runs.length === 1) {
        await new Promise<void>((resolve) => (finish = resolve));
        throw new Error('no answer');
      }
    });
    const ctx = session();
    keep.changed(ctx);
    await vi.advanceTimersByTimeAsync(GATHER_MS);
    keep.changed(ctx, [space('c')]);
    keep.changed(ctx, [space('d')]);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(runs).toEqual(['all', [space('c'), space('d')]]);
  });

  it('keeps what a run couldn’t, as what’s kept couldn’t be read, with the next change (#1552)', async () => {
    vi.useFakeTimers();
    const runs: unknown[] = [];
    const keep = keeper(async (_ctx, spaces) => {
      runs.push(spaces);
      if (runs.length === 1) throw new keptOperations.KeptReadFailed();
      if (runs.length === 2) throw new Error('no answer');
    });
    const ctx = session();
    for (const id of ['a', 'b', 'c']) {
      keep.changed(ctx, [space(id)]);
      await vi.advanceTimersByTimeAsync(GATHER_MS);
    }
    expect(runs).toEqual([[space('a')], [space('b'), space('a')], [space('c')]]);
  });

  it('says each pass it kept, a failed one too, and the run once it ends', async () => {
    vi.useFakeTimers();
    const said: string[] = [];
    let finish = () => {};
    let passes = 0;
    const keep = keeper(
      async () => {
        passes += 1;
        if (passes === 1) {
          await new Promise<void>((resolve) => (finish = resolve));
          throw new Error('no answer');
        }
      },
      () => void said.push('ran'),
      () => void said.push('kept'),
    );
    const ctx = session();
    keep.changed(ctx);
    await vi.advanceTimersByTimeAsync(GATHER_MS);
    // A change while it runs: a second pass, after the first is said.
    keep.changed(ctx, [space('c')]);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(said).toEqual(['kept', 'kept', 'ran']);
  });

  it('keeps nothing for a session that keeps nothing, is closed, or waits to be confirmed', async () => {
    vi.useFakeTimers();
    const runs: unknown[] = [];
    const keep = keeper(async (_ctx, spaces) => void runs.push(spaces));
    keep.changed({} as ClientContext);
    keep.changed(session({ keptContent: { closed: true } as never }));
    keep.changed(session({ unconfirmed: { vaultVersion: 1 } }));
    await vi.advanceTimersByTimeAsync(GATHER_MS * 2);
    expect(runs).toEqual([]);
  });

  it('stops for a session locked while it ran', async () => {
    vi.useFakeTimers();
    const runs: unknown[] = [];
    const ctx = session();
    const keep = keeper(async (_ctx, spaces) => {
      runs.push(spaces);
      (ctx.keptContent as { closed: boolean }).closed = true;
      throw new Error('Keeping stopped');
    });
    keep.changed(ctx);
    await vi.advanceTimersByTimeAsync(GATHER_MS);
    keep.changed(ctx, [space('e')]);
    await vi.advanceTimersByTimeAsync(GATHER_MS);
    expect(runs).toEqual(['all']);
  });
});
