import { describe, expect, it } from 'vite-plus/test';
import { searchResultsProps } from '../src/plugin-host/replaced.ts';

// What a plugin replacing `search.results` is given (#1270), as the web and
// the phone work it out: everything, or nothing so none goes missing.

const result = (pageId: string) => ({ spaceId: 's1', pageId, title: pageId, draft: false });
const reach = (pages: string[], spaces: unknown[] = [{ spaceId: 's1' }]) => ({
  spaces: async () => spaces,
  pages: {
    tree: async () =>
      pages.map((pageId) => ({
        kind: 'page' as const,
        spaceId: 's1',
        pageId,
        title: pageId,
        parentId: null,
      })),
  },
});

describe('what a plugin replacing the search results is given', () => {
  it('gives the query and results where it can read every result', async () => {
    const inputs = { query: 'soup', results: [result('a'), result('b')] };
    expect(await searchResultsProps(reach(['a', 'b', 'c']), inputs)).toEqual(inputs);
  });

  it('gives nothing where it can’t read one, or reads no space', async () => {
    const inputs = { query: 'soup', results: [result('a'), result('b')] };
    expect(await searchResultsProps(reach(['a']), inputs)).toBeNull();
    expect(await searchResultsProps(reach(['a', 'b'], []), inputs)).toBeNull();
  });
});
