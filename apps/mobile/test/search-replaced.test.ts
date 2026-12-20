import { describe, expect, it } from 'vite-plus/test';
import { keepShowing, replaceDrawFor } from '../src/screens/search-replaced.ts';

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

  it('keeps the view drawn before as only the query typed changes, and covers it otherwise', () => {
    const draw = (gen: number, binding = 'v1', pluginId = 'finder') => ({
      pluginId,
      binding,
      props: { query: `q${gen}`, results: [] },
      gen,
    });
    const context = '["finder",0,1]';
    const held = { gen: 1, pluginId: 'finder', binding: 'v1', context, results: [] };
    const holds = (gen: number, yes = true) => ({ gen, holds: yes });
    const base = { context, drawContext: context, held, mayShow: () => true };
    // Drawn for what is given now.
    expect(keepShowing({ ...base, draw: draw(1), settled: true, holding: holds(1) })).toBe(true);
    // A pause gave it a new query: kept while that is checked, then while it draws.
    expect(keepShowing({ ...base, draw: draw(1), settled: false, holding: holds(1) })).toBe(true);
    expect(keepShowing({ ...base, draw: draw(2), settled: true, holding: holds(1) })).toBe(true);
    // The new one drew nothing: covered.
    expect(keepShowing({ ...base, draw: draw(2), settled: true, holding: holds(2, false) })).toBe(
      false,
    );
    // Nothing may be drawn for the new query, as a result it can't read.
    expect(keepShowing({ ...base, draw: null, settled: true, holding: holds(1) })).toBe(false);
    // Another version or access, or another plugin: covered until it draws.
    expect(keepShowing({ ...base, draw: draw(2, 'v2'), settled: true, holding: holds(1) })).toBe(
      false,
    );
    expect(
      keepShowing({ ...base, draw: draw(2, 'v1', 'other'), settled: true, holding: holds(1) }),
    ).toBe(false);
    // The plugins changed, the index was built again, something was taken
    // away or a search asked for: covered while it is checked again.
    const later = '["finder",1,1]';
    expect(
      keepShowing({ ...base, context: later, draw: draw(1), settled: false, holding: holds(1) }),
    ).toBe(false);
    expect(
      keepShowing({
        ...base,
        context: later,
        drawContext: later,
        draw: draw(2),
        settled: true,
        holding: holds(1),
      }),
    ).toBe(false);
    // A result it drew may no longer be shown: covered, kept or not.
    const gone = { ...base, mayShow: () => false };
    expect(keepShowing({ ...gone, draw: draw(1), settled: true, holding: holds(1) })).toBe(false);
    expect(keepShowing({ ...gone, draw: draw(1), settled: false, holding: holds(1) })).toBe(false);
    // Drawn and said while the next query is checked: kept in its turn.
    expect(
      keepShowing({
        ...base,
        held: { ...held, gen: 2 },
        draw: draw(2),
        settled: false,
        holding: holds(2),
      }),
    ).toBe(true);
    // Nothing drawn before: covered until the first draws.
    expect(
      keepShowing({ ...base, held: null, draw: draw(1), settled: false, holding: holds(1) }),
    ).toBe(false);
  });
});
