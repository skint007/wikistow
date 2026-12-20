import { describe, expect, it } from 'vite-plus/test';
import {
  CheckedDraws,
  KEPT_DRAWS,
  maySwap,
  replaceDrawFor,
  replaceShows,
  type ReplaceSeen,
} from '../src/screens/search-replaced.ts';

// What a plugin replacing Search's results is to draw (#1270), as the app
// alone decides it: what the plugin may be given now, numbered afresh only
// as that changes.

const result = (pageId: string) => ({ spaceId: 's1', pageId, title: pageId, draft: false });

/** Plugins that give `finder` what it is asked for, unless `refused` names a page in it. */
const pluginsGiving = (refused: string[] = []) =>
  ({
    searchResultsFor: async (
      pluginId: string,
      inputs: { query: string; results: { pageId: string }[] },
    ) =>
      pluginId === 'finder' && inputs.results.every(({ pageId }) => !refused.includes(pageId))
        ? { props: inputs, binding: 'v1' }
        : null,
  }) as never;

describe('what a plugin replacing the search results draws', () => {
  it('numbers what it is given afresh only as that changes', async () => {
    let gens = 0;
    const next = () => (gens += 1);
    const ask = (results: ReturnType<typeof result>[]) => ({
      plugins: pluginsGiving(),
      replacer: 'finder',
      inputs: { query: 'soup', results },
    });
    const first = await replaceDrawFor(ask([result('a'), result('b')]), null, next);
    expect(first).toEqual({
      pluginId: 'finder',
      binding: 'v1',
      props: { query: 'soup', results: [result('a'), result('b')] },
      gen: 1,
    });
    // The same again, as the index built again: kept, with its number.
    expect(await replaceDrawFor(ask([result('a'), result('b')]), first, next)).toBe(first);
    // Checked for another version of the plugin: drawn afresh, numbered anew.
    const other = {
      plugins: {
        searchResultsFor: async (_id: string, inputs: unknown) => ({
          props: inputs,
          binding: 'v2',
        }),
      } as never,
      replacer: 'finder',
      inputs: { query: 'soup', results: [result('a'), result('b')] },
    };
    expect(await replaceDrawFor(other, first, () => 99)).toMatchObject({ binding: 'v2', gen: 99 });
    // One result taken away: drawn afresh, numbered anew.
    const second = await replaceDrawFor(ask([result('a')]), first, next);
    expect(second).toMatchObject({ props: { results: [result('a')] }, gen: 2 });
  });

  it('draws nothing where it can’t read every result, for another plugin, or with nothing asked', async () => {
    const next = () => 1;
    const inputs = { query: 'soup', results: [result('a'), result('hidden')] };
    expect(
      await replaceDrawFor(
        { plugins: pluginsGiving(['hidden']), replacer: 'finder', inputs },
        null,
        next,
      ),
    ).toBeNull();
    expect(
      await replaceDrawFor({ plugins: pluginsGiving(), replacer: 'other', inputs }, null, next),
    ).toBeNull();
    expect(await replaceDrawFor(null, null, next)).toBeNull();
  });

  const drawOf = (gen: number, results = [result('a')]) => ({
    pluginId: 'finder',
    binding: 'v1',
    props: { query: `q${gen}`, results },
    gen,
  });
  /** What is seen with draws 1 (result a) and 2 (result b) checked in epoch e1. */
  const seenWith = (more: Partial<ReplaceSeen> = {}): ReplaceSeen => {
    const checked = new CheckedDraws();
    checked.settled(drawOf(1), 'e1', 1, null);
    checked.settled(drawOf(2, [result('b')]), 'e1', 2, null);
    return {
      draw: drawOf(1),
      settled: true,
      epoch: 'e1',
      checkedIn: checked.checkedIn,
      mayShow: () => true,
      ...more,
    };
  };
  const allowed =
    (...ids: string[]) =>
    (results: readonly { pageId: string }[]) =>
      results.every(({ pageId }) => ids.includes(pageId));

  it('shows the view once it drew for the draw given now, while every result may be shown', () => {
    expect(replaceShows(1, null, seenWith())).toBe(true);
    // Nothing in view, as before it drew or after it failed.
    expect(replaceShows(null, null, seenWith())).toBe(false);
    // Nothing may be drawn now, as a result it can't read.
    expect(replaceShows(1, null, seenWith({ draw: null }))).toBe(false);
    // A result it drew may no longer be shown, as the keeper took it away.
    expect(replaceShows(1, null, seenWith({ mayShow: () => false }))).toBe(false);
  });

  it('keeps the view drawn for the query before while the next is checked and drawn (#1467)', () => {
    const second = drawOf(2, [result('b')]);
    // A new query typed, still checked: the one before stays.
    expect(replaceShows(1, null, seenWith({ settled: false, mayShow: allowed('a') }))).toBe(true);
    // Checked and drawing, hidden in its page: the one before stays.
    expect(replaceShows(1, null, seenWith({ draw: second, mayShow: allowed('a') }))).toBe(true);
    // A result of the one in view taken away meanwhile: covered at once.
    expect(replaceShows(1, null, seenWith({ draw: second, mayShow: allowed('b') }))).toBe(false);
    // Anything else changed since it was checked (the plugins, the index): covered at once.
    expect(replaceShows(1, null, seenWith({ settled: false, epoch: 'e2' }))).toBe(false);
    // One the app no longer knows: covered.
    expect(replaceShows(7, null, seenWith({ draw: second }))).toBe(false);
  });

  it('lets a drawing ready in its page take the place only once checked, judging both meanwhile', () => {
    const second = drawOf(2, [result('b')]);
    // Ready for the draw settled now, every result allowed: it may.
    expect(maySwap(2, seenWith({ draw: second, mayShow: allowed('b') }))).toBe(true);
    // Not while that draw is still worked out, for an older one, or with a result taken away.
    expect(maySwap(2, seenWith({ draw: second, settled: false }))).toBe(false);
    expect(maySwap(1, seenWith({ draw: second }))).toBe(false);
    expect(maySwap(2, seenWith({ draw: second, mayShow: allowed('a') }))).toBe(false);
    // Let take the place, not yet said taken: both must still be allowed.
    expect(replaceShows(1, 2, seenWith({ draw: second, mayShow: allowed('a', 'b') }))).toBe(true);
    expect(replaceShows(1, 2, seenWith({ draw: second, mayShow: allowed('a') }))).toBe(false);
    expect(replaceShows(1, 2, seenWith({ draw: second, mayShow: allowed('b') }))).toBe(false);
    // Said taken: only it counts.
    expect(replaceShows(2, 2, seenWith({ draw: second, mayShow: allowed('b') }))).toBe(true);
  });

  it('shows no draw from before one that settled on nothing, for a later query either', () => {
    const checked = new CheckedDraws();
    checked.settled(drawOf(1), 'e1', 1, null);
    expect(checked.checkedIn(1)).not.toBeNull();
    // A query it can't read: nothing to draw.
    checked.settled(null, 'e1', 1, 1);
    const seen = (more: Partial<ReplaceSeen>) =>
      ({
        draw: null,
        settled: false,
        epoch: 'e1',
        checkedIn: checked.checkedIn,
        mayShow: () => true,
        ...more,
      }) as ReplaceSeen;
    // The next query is worked out: the one from before stays covered.
    expect(replaceShows(1, null, seen({}))).toBe(false);
    // The next draw is numbered anew, and shows once checked.
    checked.settled(drawOf(2), 'e1', 2, 1);
    expect(replaceShows(2, null, seen({ draw: drawOf(2), settled: true }))).toBe(true);
    expect(replaceShows(1, null, seen({ draw: drawOf(2), settled: true }))).toBe(false);
  });

  it('keeps the draw in view however many newer ones are worked out', () => {
    const checked = new CheckedDraws();
    checked.settled(drawOf(1), 'e1', 1, null);
    for (let gen = 2; gen <= KEPT_DRAWS + 4; gen += 1) checked.settled(drawOf(gen), 'e1', gen, 1);
    expect(checked.checkedIn(1)?.draw.gen).toBe(1);
    expect(checked.checkedIn(2)).toBeNull();
    expect(checked.checkedIn(KEPT_DRAWS + 4)?.draw.gen).toBe(KEPT_DRAWS + 4);
  });
});
