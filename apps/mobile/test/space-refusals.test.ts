// The spaces the server refused this person since (#1354): the space's
// tree query decides, by when each of its reads was asked.
import { QueryClient, replaceEqualDeep } from '@tanstack/react-query';
import type { ClientContext } from '@wikistow/client';
import { describe, expect, it } from 'vite-plus/test';
import { tick } from '../src/access.ts';
import {
  carryAsked,
  followTrees,
  noteAsked,
  noteSpaceRefused,
  noteSpaceServed,
  onSpaceRefusals,
  servedTree,
  spaceDrops,
  spaceRefused,
  spaceRefusalCount,
} from '../src/space-refusals.ts';

const session = () => ({}) as ClientContext;
class Refused extends Error {}
const refused = (error: unknown) => error instanceof Refused;

describe('a space the server refused', () => {
  it('stays refused until a read asked after the refusal came is answered', () => {
    const ctx = session();
    const before = tick();
    noteSpaceRefused(ctx, 's', tick());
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

  it('isn’t cleared by a read under way as the refusal came, asked after the refused one', () => {
    const ctx = session();
    const refusedRead = tick();
    const between = tick();
    noteSpaceRefused(ctx, 's', refusedRead);
    noteSpaceServed(ctx, 's', between);
    expect(spaceRefused(ctx, 's')).toBe(true);
  });

  it('isn’t refused by a refusal of a read asked before a later answer', () => {
    const ctx = session();
    const early = tick();
    noteSpaceServed(ctx, 's', tick());
    noteSpaceRefused(ctx, 's', early);
    expect(spaceRefused(ctx, 's')).toBe(false);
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

describe('the space’s tree query', () => {
  /** A tree query as `treeOptions` makes it: what the server answers, noted with when it was asked. */
  function setup() {
    const ctx = session();
    const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const stop = followTrees(queries.getQueryCache(), ctx);
    let answer: () => object = () => ({ pages: ['a'] });
    let kept = false;
    const load = () =>
      queries
        .fetchQuery({
          queryKey: ['tree', 's'],
          staleTime: 0,
          queryFn: async () => {
            const asked = tick();
            try {
              const tree = answer();
              if (!kept) noteAsked(tree, asked);
              return tree;
            } catch (error) {
              if (refused(error)) noteSpaceRefused(ctx, 's', asked);
              throw error;
            }
          },
          structuralSharing: (before: unknown, next: unknown) => {
            const same = replaceEqualDeep(before, next);
            carryAsked(next, same);
            return same;
          },
        })
        .catch(() => undefined);
    return {
      ctx,
      load,
      answer: (next: () => object) => (answer = next),
      offline: (on: boolean) => (kept = on),
      stop,
    };
  }

  it('marks the space as its read is refused, and clears it with the tree given after', async () => {
    const space = setup();
    await space.load();
    expect(spaceRefused(space.ctx, 's')).toBe(false);
    space.answer(() => {
      throw new Refused('404');
    });
    await space.load();
    expect(spaceRefused(space.ctx, 's')).toBe(true);
    // A busy server: still refused.
    space.answer(() => {
      throw new Error('429');
    });
    await space.load();
    expect(spaceRefused(space.ctx, 's')).toBe(true);
    // What's kept, offline: still refused.
    space.offline(true);
    space.answer(() => ({ pages: ['a'] }));
    await space.load();
    expect(spaceRefused(space.ctx, 's')).toBe(true);
    // The server's tree, the same as the one kept before: cleared all the same.
    space.offline(false);
    await space.load();
    expect(spaceRefused(space.ctx, 's')).toBe(false);
    space.stop();
  });

  it('follows only the space’s own tree query', async () => {
    const ctx = session();
    const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const stop = followTrees(queries.getQueryCache(), ctx);
    noteSpaceRefused(ctx, 's', tick());
    // The served tree's query, with a tree the server gave since.
    const tree = { pages: [] };
    noteAsked(tree, tick());
    await queries.fetchQuery({ queryKey: ['tree', 's', 'served'], queryFn: async () => tree });
    expect(spaceRefused(ctx, 's')).toBe(true);
    stop();
  });
});

it('tells a tree the server gave from what is kept, through what React Query keeps of it', () => {
  const [served, kept, stored] = [{ pages: [1] }, { pages: [] }, { pages: [1] }];
  noteAsked(served, tick());
  carryAsked(served, stored);
  expect([served, stored, kept].map(servedTree)).toEqual([true, true, false]);
});
