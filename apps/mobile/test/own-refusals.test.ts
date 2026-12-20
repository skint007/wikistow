// Each page query's own refusals (#1417), recorded from React Query's
// cache as each load settles, from the moment the client is made.
import { hashKey, QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vite-plus/test';
import { followRefusals, onRefusals, refusalsOf } from '../src/own-refusals.ts';

class Refused extends Error {}
const refusedBy = (error: unknown) => error instanceof Refused;
const KEY = ['page', 's', 'a', null];

function setup() {
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const cache = queries.getQueryCache();
  followRefusals(cache, refusedBy);
  let answer: () => unknown = () => 'page';
  const load = (queryKey: unknown[] = KEY) =>
    queries
      .fetchQuery({ queryKey, queryFn: async () => answer(), staleTime: 0 })
      .catch(() => undefined);
  return {
    queries,
    load,
    answer: (next: () => unknown) => (answer = next),
    now: (queryKey: unknown[] = KEY) => refusalsOf(cache, hashKey(queryKey)),
    cache,
  };
}
const refuse = () => {
  throw new Refused('404');
};
const busy = () => {
  throw new Error('429');
};

describe('a page query’s refusals', () => {
  it('stand through a load that merely fails, and a write by hand, until a load opens it', async () => {
    const page = setup();
    await page.load();
    expect(page.now()).toEqual({ refused: false, count: 0 });
    page.answer(refuse);
    await page.load();
    expect(page.now()).toEqual({ refused: true, count: 1 });
    page.answer(busy);
    await page.load();
    expect(page.now()).toEqual({ refused: true, count: 1 });
    page.queries.setQueryData(KEY, 'set');
    expect(page.now()).toEqual({ refused: true, count: 1 });
    page.answer(() => 'page');
    await page.load();
    expect(page.now()).toEqual({ refused: false, count: 1 });
  });

  it('are recorded before a screen looks, a refusal replaced by a 429 since included', async () => {
    const page = setup();
    page.answer(refuse);
    await page.load();
    page.answer(busy);
    await page.load();
    // A screen opening now, on the 429, finds the refusal standing.
    expect(page.now().refused).toBe(true);
  });

  it('count each refusal, one already standing too, so each closes what is open', async () => {
    const page = setup();
    let told = 0;
    const stop = onRefusals(page.cache, () => (told += 1));
    page.answer(refuse);
    await page.load();
    await page.load();
    expect(page.now()).toEqual({ refused: true, count: 2 });
    expect(told).toBe(2);
    stop();
  });

  it('are each query’s own, as another visit’s of the draft', async () => {
    const page = setup();
    page.answer(refuse);
    await page.load(['page', 's', 'a', 'draft']);
    expect(page.now()).toEqual({ refused: false, count: 0 });
    expect(page.now(['page', 's', 'a', 'draft']).refused).toBe(true);
    // Not other queries' at all.
    await page.load(['tree', 's']);
    expect(page.now(['tree', 's'])).toEqual({ refused: false, count: 0 });
  });

  it('go with their query', async () => {
    const page = setup();
    page.answer(refuse);
    await page.load();
    page.queries.removeQueries({ queryKey: KEY, exact: true });
    expect(page.now()).toEqual({ refused: false, count: 0 });
  });
});
