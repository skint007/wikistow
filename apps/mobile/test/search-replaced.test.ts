import { describe, expect, it } from 'vite-plus/test';
import { replaceDrawFor } from '../src/screens/search-replaced.ts';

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
});
