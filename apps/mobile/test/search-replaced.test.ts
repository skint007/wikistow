import { describe, expect, it } from 'vite-plus/test';
import { replaceDrawFor, replaceShows } from '../src/screens/search-replaced.ts';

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

  it('shows the view once it drew for the draw given now, while every result may be shown', () => {
    const draw = (gen: number, results = [result('a')]) => ({
      pluginId: 'finder',
      binding: 'v1',
      props: { query: `q${gen}`, results },
      gen,
    });
    const checked = new Map([
      [1, { draw: draw(1), epoch: 'e1' }],
      [2, { draw: draw(2, [result('b')]), epoch: 'e1' }],
    ]);
    const base = {
      mayShow: () => true,
      epoch: 'e1',
      checkedIn: (gen: number) => checked.get(gen) ?? null,
    };
    expect(replaceShows({ ...base, draw: draw(1), settled: true, shown: 1 })).toBe(true);
    // Nothing in view, as before it drew or after it failed.
    expect(replaceShows({ ...base, draw: draw(1), settled: true, shown: null })).toBe(false);
    // Nothing may be drawn now, as a result it can't read.
    expect(replaceShows({ ...base, draw: null, settled: true, shown: 1 })).toBe(false);
    // A result it drew may no longer be shown, as the keeper took it away.
    expect(
      replaceShows({ ...base, mayShow: () => false, draw: draw(1), settled: true, shown: 1 }),
    ).toBe(false);
  });

  it('keeps the view drawn for the query before while the next is checked and drawn (#1467)', () => {
    const draw = (gen: number, results = [result('a')]) => ({
      pluginId: 'finder',
      binding: 'v1',
      props: { query: `q${gen}`, results },
      gen,
    });
    const checked = new Map([
      [1, { draw: draw(1), epoch: 'e1' }],
      [2, { draw: draw(2, [result('b')]), epoch: 'e1' }],
    ]);
    const base = { epoch: 'e1', checkedIn: (gen: number) => checked.get(gen) ?? null };
    const allowed =
      (...ids: string[]) =>
      (results: { pageId: string }[]) =>
        results.every(({ pageId }) => ids.includes(pageId));
    // A new query typed, still checked: the one before stays.
    expect(
      replaceShows({ ...base, mayShow: allowed('a'), draw: draw(1), settled: false, shown: 1 }),
    ).toBe(true);
    // Checked and drawing, hidden in its page: the one before stays.
    expect(
      replaceShows({
        ...base,
        mayShow: allowed('a', 'b'),
        draw: checked.get(2)!.draw,
        settled: true,
        shown: 1,
      }),
    ).toBe(true);
    // Its page swapped it in: the new one shows, judged by its own results.
    expect(
      replaceShows({
        ...base,
        mayShow: allowed('b'),
        draw: checked.get(2)!.draw,
        settled: true,
        shown: 2,
      }),
    ).toBe(true);
    // A result of the one in view taken away meanwhile: covered at once.
    expect(
      replaceShows({
        ...base,
        mayShow: allowed('b'),
        draw: checked.get(2)!.draw,
        settled: true,
        shown: 1,
      }),
    ).toBe(false);
    // Anything else changed since it was checked (the plugins, the index): covered at once.
    expect(
      replaceShows({
        ...base,
        epoch: 'e2',
        mayShow: allowed('a', 'b'),
        draw: draw(1),
        settled: false,
        shown: 1,
      }),
    ).toBe(false);
    // One the app no longer knows: covered.
    expect(
      replaceShows({
        ...base,
        mayShow: () => true,
        draw: checked.get(2)!.draw,
        settled: true,
        shown: 7,
      }),
    ).toBe(false);
  });
});
