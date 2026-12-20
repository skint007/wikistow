// One Page screen's own refusals of the version it shows (#1417), from
// React Query's cache as each load settles.
import { hashKey, QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vite-plus/test';
import { watchRefusals, type OwnRefusals } from '../src/own-refusals.ts';

class Refused extends Error {}
const refusedBy = (error: unknown) => error instanceof Refused;

function setup() {
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const key = ['page', 's', 'a', null];
  const hash = hashKey(key);
  const seen: OwnRefusals[] = [];
  let answer: () => unknown = () => 'page';
  const load = (queryKey = key) =>
    queries
      .fetchQuery({ queryKey, queryFn: async () => answer(), staleTime: 0 })
      .catch(() => undefined);
  const stop = watchRefusals(
    queries.getQueryCache(),
    hash,
    refusedBy,
    { hash, refused: false, count: 0 },
    (next) => seen.push(next),
  );
  return {
    queries,
    seen,
    load,
    answer: (next: () => unknown) => (answer = next),
    last: () => seen.at(-1),
    stop,
  };
}

describe('a screen’s own refusals of its version', () => {
  it('stand through a load that merely fails, until one opens it', async () => {
    const screen = setup();
    await screen.load();
    expect(screen.seen).toEqual([]);
    screen.answer(() => {
      throw new Refused('404');
    });
    await screen.load();
    expect(screen.last()).toMatchObject({ refused: true, count: 1 });
    // Try again, answered 429.
    screen.answer(() => {
      throw new Error('429');
    });
    await screen.load();
    expect(screen.last()).toMatchObject({ refused: true, count: 1 });
    screen.answer(() => 'page');
    await screen.load();
    expect(screen.last()).toMatchObject({ refused: false, count: 1 });
    screen.stop();
  });

  it('count each refusal, one already standing too, so each closes what is open', async () => {
    const screen = setup();
    screen.answer(() => {
      throw new Refused('404');
    });
    await screen.load();
    await screen.load();
    expect(screen.last()).toMatchObject({ refused: true, count: 2 });
    screen.stop();
  });

  it('never count another query’s refusal, as another visit’s of the draft', async () => {
    const screen = setup();
    screen.answer(() => {
      throw new Refused('404');
    });
    await screen.load(['page', 's', 'a', 'draft']);
    expect(screen.seen).toEqual([]);
    // Nor what was written into the cache by hand.
    screen.queries.setQueryData(['page', 's', 'a', null], 'set');
    expect(screen.seen).toEqual([]);
    screen.stop();
  });

  it('start afresh for another query, keeping the count', () => {
    const queries = new QueryClient();
    const seen: OwnRefusals[] = [];
    const stop = watchRefusals(
      queries.getQueryCache(),
      hashKey(['page', 's', 'b', null]),
      refusedBy,
      { hash: hashKey(['page', 's', 'a', null]), refused: true, count: 3 },
      (next) => seen.push(next),
    );
    expect(seen).toEqual([{ hash: hashKey(['page', 's', 'b', null]), refused: false, count: 3 }]);
    stop();
  });
});
