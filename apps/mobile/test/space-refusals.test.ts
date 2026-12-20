// The spaces the server refused this person since (#1354): only the
// server's own reads mark and clear them, each by when it was asked.
import type { ClientContext } from '@wikistow/client';
import { describe, expect, it } from 'vite-plus/test';
import { tick } from '../src/access.ts';
import {
  noteSpaceRefused,
  noteSpaceServed,
  onSpaceRefusals,
  servedRead,
  spaceDrops,
  spaceRefused,
  spaceRefusalCount,
} from '../src/space-refusals.ts';

const session = () => ({}) as ClientContext;
class Refused extends Error {}
const refused = (error: unknown) => error instanceof Refused;

describe('a space the server refused', () => {
  it('stays refused until a read asked after the refusal is answered', () => {
    const ctx = session();
    const before = tick();
    const refusedAt = tick();
    noteSpaceRefused(ctx, 's', refusedAt);
    expect(spaceRefused(ctx, 's')).toBe(true);
    // An answer to a read asked before the refusal, arriving late.
    noteSpaceServed(ctx, 's', before);
    expect(spaceRefused(ctx, 's')).toBe(true);
    noteSpaceServed(ctx, 's', tick());
    expect(spaceRefused(ctx, 's')).toBe(false);
    // Another space, and another session, aren't touched.
    expect(spaceRefused(ctx, 'other')).toBe(false);
    expect(spaceRefused(session(), 's')).toBe(false);
  });

  it('isn’t cleared by a read already under way as the refusal came, answered after it', () => {
    const ctx = session();
    // A tree read asked first, then a groups read, refused.
    const tree = tick();
    const groups = tick();
    noteSpaceRefused(ctx, 's', groups);
    // The tree read, asked before the refusal came, opens its old answer.
    noteSpaceServed(ctx, 's', tree);
    expect(spaceRefused(ctx, 's')).toBe(true);
    // Even one asked after the refused read, if before its refusal came.
    const between = tick();
    noteSpaceRefused(ctx, 's', tick());
    noteSpaceServed(ctx, 's', between);
    expect(spaceRefused(ctx, 's')).toBe(true);
  });

  it('counts each time the space comes to be refused, for work started before', () => {
    const ctx = session();
    expect(spaceDrops(ctx, 's')).toBe(0);
    noteSpaceRefused(ctx, 's', tick());
    noteSpaceRefused(ctx, 's', tick());
    expect(spaceDrops(ctx, 's')).toBe(1);
    noteSpaceServed(ctx, 's', tick());
    noteSpaceRefused(ctx, 's', tick());
    expect(spaceDrops(ctx, 's')).toBe(2);
  });

  it('isn’t refused by a refusal of a read asked before a later answer', () => {
    const ctx = session();
    const early = tick();
    noteSpaceServed(ctx, 's', tick());
    noteSpaceRefused(ctx, 's', early);
    expect(spaceRefused(ctx, 's')).toBe(false);
  });

  it('is noted by the server’s reads only: a failure that isn’t a refusal changes nothing', async () => {
    const ctx = session();
    await expect(
      servedRead(
        ctx,
        's',
        async () => {
          throw new Refused('gone');
        },
        refused,
      ),
    ).rejects.toBeInstanceOf(Refused);
    expect(spaceRefused(ctx, 's')).toBe(true);
    // Offline, or a busy server: still refused.
    const busy = new Error('429');
    await expect(
      servedRead(
        ctx,
        's',
        async () => {
          throw busy;
        },
        refused,
      ),
    ).rejects.toBe(busy);
    expect(spaceRefused(ctx, 's')).toBe(true);
    await expect(servedRead(ctx, 's', async () => 'tree', refused)).resolves.toBe('tree');
    expect(spaceRefused(ctx, 's')).toBe(false);
  });

  it('tells its listeners when a space is refused or cleared, not on every answer', () => {
    const ctx = session();
    let told = 0;
    const stop = onSpaceRefusals(() => (told += 1));
    const count = spaceRefusalCount();
    noteSpaceServed(ctx, 's', tick());
    expect(told).toBe(0);
    noteSpaceRefused(ctx, 's', tick());
    noteSpaceRefused(ctx, 's', tick());
    expect(told).toBe(1);
    noteSpaceServed(ctx, 's', tick());
    expect(told).toBe(2);
    expect(spaceRefusalCount()).toBe(count + 2);
    stop();
  });
});
