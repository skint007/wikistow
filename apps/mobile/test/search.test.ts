import {
  foldTerm,
  isTagFilter,
  parseSearch,
  propertyData,
  searchFilter,
  searchOperations,
  searchTerms,
  tagProperties,
  toggleSearchFilter,
} from '@wikistow/client';
import type { PageId, SpaceId } from '@wikistow/contracts';
import { describe, expect, it } from 'vite-plus/test';
import {
  found,
  looksFor,
  MOST_TAGS,
  oneLine,
  runs,
  tagChips,
  tagShortcuts,
} from '../src/search.ts';
import { openSpace, spaceName } from '../src/search-scope.ts';

const WORDS = { untitled: 'Untitled', unreadableFolder: 'Unreadable folder' };

const page = (pageId: string, title: string, text: string, path: (string | null)[]) => ({
  doc: {
    spaceId: 'space-1' as SpaceId,
    pageId: pageId as PageId,
    revisionId: `rev-${pageId}` as never,
    parentId: null,
    folderIds: [],
    path,
    draft: false,
    unpublished: false,
  },
  content: { title, text },
});

function indexOf(...pages: ReturnType<typeof page>[]) {
  const index = new searchOperations.PageIndex();
  for (const { doc, content } of pages) index.addText(doc, content as never);
  return index;
}

describe('what the Search tab finds', () => {
  it('finds the pages with the words, with where they are and what matched', () => {
    const index = indexOf(
      page('a', 'Beds', 'Peas and beans in the north bed.', ['Home', 'Garden']),
      page('b', 'Kitchen', 'Nothing to see.', ['Home']),
    );
    const hits = found(index, 'peas', WORDS);
    expect(hits.map((hit) => hit.pageId)).toEqual(['a']);
    expect(hits[0]?.place).toBe('Home / Garden');
    const matched = runs(hits[0]!.snippet()).filter((run) => run.match);
    expect(matched.map((run) => run.text.toLowerCase())).toContain('peas');
  });

  it('opens a draft match on the draft, one a discard left as the publication too', () => {
    const draft = page('d', 'Plan', 'Peas in the draft.', ['Home']);
    const restored = page('r', 'Notes', 'Peas again.', ['Home']);
    const index = indexOf(
      { ...draft, doc: { ...draft.doc, draft: true } },
      { ...restored, doc: { ...restored.doc, draft: true, restored: true } as never },
    );
    const hits = new Map(found(index, 'peas', WORDS).map((hit) => [hit.pageId, hit]));
    // The badge is the server's word on a restore, for display only; the version opened isn't.
    expect([hits.get('d' as PageId)?.draft, hits.get('d' as PageId)?.inDraft]).toEqual([
      true,
      true,
    ]);
    expect([hits.get('r' as PageId)?.draft, hits.get('r' as PageId)?.inDraft]).toEqual([
      false,
      true,
    ]);
  });

  it('names an untitled page and an unreadable folder in the person’s words', () => {
    const index = indexOf(page('c', '', 'Seed list', ['Home', null]));
    const [hit] = found(index, 'seed', WORDS);
    expect(hit?.title.text).toBe('Untitled');
    expect(hit?.place).toBe('Home / Unreadable folder');
  });

  it('marks nothing where a name shows a character otherwise, rather than mark the wrong text', () => {
    const index = indexOf(page('d', 'Peas‮ list', 'Text', ['Home']));
    const [hit] = found(index, 'peas', WORDS);
    expect(hit?.title.text).toContain('[U+202E]');
    expect(hit?.title.highlights).toEqual([]);
  });

  it('finds nothing the server took away since the index was built', () => {
    const index = indexOf(
      page('a', 'Beds', 'Peas', ['Home']),
      page('b', 'Peas notes', 'More', ['Home']),
    );
    const hits = found(index, 'peas', WORDS, (doc) => doc.pageId !== 'b');
    expect(hits.map((hit) => hit.pageId)).toEqual(['a']);
  });
});

const HINTS = {
  parseSearch,
  searchTerms,
  tagProperties,
  searchFilter,
  foldTerm,
  toggleSearchFilter,
  isTagFilter,
};

describe('the Search tab’s hints', () => {
  it('waits for something to look for, as with a filter half typed', () => {
    expect(looksFor('', HINTS)).toBe(false);
    expect(looksFor('  ', HINTS)).toBe(false);
    expect(looksFor('tag:', HINTS)).toBe(false);
    expect(looksFor('tag:soup', HINTS)).toBe(true);
    expect(looksFor('status:"in progress"', HINTS)).toBe(true);
    expect(looksFor('peas', HINTS)).toBe(true);
  });

  // A page with these properties written as its frontmatter, as the index reads them.
  const tagged = (pageId: string, frontmatter: string) => {
    const made = page(pageId, pageId, '', ['Home']);
    return {
      ...made,
      content: { ...made.content, properties: propertyData(`---\n${frontmatter}\n---\n`) },
    };
  };

  it('offers the tags in use, most used first, each once whatever its case, and finds them', () => {
    const index = indexOf(
      tagged('a', 'tags: [Soup, bread, "in season"]'),
      tagged('b', 'tags: [soup, Soup, "#Bread"]'),
      tagged('c', 'tag: soup\n'),
      tagged('d', 'tags: [42, "", "#"]'),
      tagged('e', 'status: soup'),
    );
    const offered = tagShortcuts(index, HINTS);
    expect(offered).toEqual([
      { tag: 'Soup', query: 'tag:Soup' },
      { tag: 'bread', query: 'tag:bread' },
      { tag: '42', query: 'tag:42' },
      { tag: 'in season', query: 'tag:"in season"' },
    ]);
    // Each opens what the tag's search finds.
    expect(found(index, offered[0]!.query, WORDS).map((hit) => hit.pageId)).toEqual([
      'a',
      'b',
      'c',
    ]);
    expect(found(index, offered[3]!.query, WORDS).map((hit) => hit.pageId)).toEqual(['a']);
  });

  it('offers only the tags of pages this person may see now, and a few of them', () => {
    const index = indexOf(
      tagged('a', 'tags: [secret]'),
      tagged(
        'b',
        `tags: [${Array.from({ length: 20 }, (_, i) => `t${String(i).padStart(2, '0')}`).join(', ')}]`,
      ),
    );
    const offered = tagShortcuts(index, HINTS, (doc) => doc.pageId !== 'a');
    expect(offered).toHaveLength(MOST_TAGS);
    expect(offered.map((each) => each.tag)).not.toContain('secret');
    expect(offered[0]).toEqual({ tag: 't00', query: 'tag:t00' });
  });

  it('counts a tag as search finds it, whatever its accents', () => {
    const index = indexOf(
      tagged('a', 'tags: [Cafe]'),
      tagged('b', 'tags: [cafe]'),
      tagged('c', 'tags: [Café]'),
      tagged('d', 'tags: [café]'),
      tagged('e', 'tags: [brunch]'),
      tagged('f', 'tags: [brunch]'),
      tagged('g', 'tags: [brunch]'),
    );
    const offered = tagShortcuts(index, HINTS);
    expect(offered.map((each) => each.tag)).toEqual(['Cafe', 'brunch']);
    expect(found(index, offered[0]!.query, WORDS)).toHaveLength(4);
  });

  it('counts the tags search finds, in a list in the tags too', () => {
    const index = indexOf(
      tagged('a', 'tags: [soup]'),
      tagged('b', 'tags: [[soup], salad]'),
      tagged('c', 'tags: [[soup], salad, true]'),
    );
    const offered = tagShortcuts(index, HINTS);
    expect(offered.map((each) => each.tag)).toEqual(['soup', 'salad', 'true']);
    expect(found(index, 'tag:soup', WORDS)).toHaveLength(3);
    expect(found(index, 'tag:salad', WORDS)).toHaveLength(2);
    expect(found(index, 'tag:true', WORDS)).toHaveLength(1);
  });

  it('leaves out a tag that shows otherwise, whose pill would hide what it says', () => {
    const index = indexOf(tagged('a', 'tags: ["pay\u202Eroll", plain]'));
    expect(tagShortcuts(index, HINTS).map((each) => each.tag)).toEqual(['plain']);
  });
});

describe('the Search tab’s chips and rows (#1503)', () => {
  const tagged = (pageId: string, title: string, tags: string, spaceId = 'space-1') => {
    const made = page(pageId, title, 'A recipe.', [spaceId === 'space-1' ? 'Kitchen' : 'Garden']);
    return {
      doc: { ...made.doc, spaceId: spaceId as SpaceId },
      content: { ...made.content, properties: propertyData(`---\ntags: ${tags}\n---\n`) },
    };
  };
  const kitchen = () =>
    indexOf(
      tagged('a', 'Tomato soup', '[soup, winter]'),
      tagged('b', 'Chili', '[winter, spicy]'),
      tagged('c', 'Garlic bread', '[bread]'),
      tagged('d', 'Pea soup', '[soup]', 'space-2'),
    );

  it('offers the tags of what was found, and toggles each in the field', () => {
    const index = kitchen();
    const query = 'recipe';
    const chips = tagChips(index, found(index, query, WORDS), query, HINTS);
    expect(chips).toEqual([
      { tag: 'soup', on: false },
      { tag: 'winter', on: false },
      { tag: 'bread', on: false },
      { tag: 'spicy', on: false },
    ]);
    const narrowed = toggleSearchFilter(query, 'tag', 'winter');
    expect(narrowed).toBe('recipe tag:winter');
    expect(
      found(index, narrowed, WORDS)
        .map((hit) => hit.pageId)
        .sort(),
    ).toEqual(['a', 'b']);
    // The tag filtered by is on, and toggles off again.
    const on = tagChips(index, found(index, narrowed, WORDS), narrowed, HINTS);
    expect(on[0]).toEqual({ tag: 'winter', on: true });
    expect(on.filter((chip) => chip.tag === 'winter')).toHaveLength(1);
    expect(toggleSearchFilter(narrowed, 'tag', on[0]!.tag)).toBe('recipe');
  });

  it('keeps a tag filtered by as a chip, as written, when nothing is found', () => {
    const index = kitchen();
    const query = 'tag:#Nothing tags:nothing';
    expect(tagChips(index, found(index, query, WORDS), query, HINTS)).toEqual([
      { tag: '#Nothing', on: true },
    ]);
    expect(toggleSearchFilter(query, 'tag', '#Nothing')).toBe('');
  });

  it('narrows what is found to the space open in Pages', () => {
    const index = kitchen();
    const inKitchen = (doc: { spaceId: SpaceId }) => doc.spaceId === 'space-1';
    expect(found(index, 'soup', WORDS, inKitchen).map((hit) => hit.pageId)).toEqual(['a']);
    expect(
      found(index, 'soup', WORDS)
        .map((hit) => hit.pageId)
        .sort(),
    ).toEqual(['a', 'd']);
    expect(tagShortcuts(index, HINTS, inKitchen).map((each) => each.tag)).toEqual([
      'winter',
      'bread',
      'soup',
      'spicy',
    ]);
    expect(spaceName(index.pages(), 'space-2' as SpaceId)).toBe('Garden');
    expect(spaceName(index.pages(), 'space-3' as SpaceId)).toBeNull();
    // A folder shared alone: its place starts at the folder, not the space.
    const shared = page('s', 'Notes', '', ['Shared folder']);
    const folderOnly = indexOf({
      ...shared,
      doc: { ...shared.doc, spaceId: 'space-4' as SpaceId, folderIds: ['f' as never] },
    });
    expect(spaceName(folderOnly.pages(), 'space-4' as SpaceId)).toBeNull();
  });

  it('reads the space open in Pages from the topmost screen in a space', () => {
    const tabs = (routes: { name: string; params?: object }[], index?: number) => ({
      routes: [{ name: 'Pages', state: { routes, index } }, { name: 'Search' }],
    });
    expect(openSpace(undefined)).toBeNull();
    expect(openSpace({ routes: [{ name: 'Pages' }] })).toBeNull();
    expect(openSpace(tabs([{ name: 'Places' }]))).toBeNull();
    expect(
      openSpace(
        tabs([
          { name: 'Places' },
          { name: 'Tree', params: { spaceId: 's1', folderId: null } },
          { name: 'Page', params: { spaceId: 's2', pageId: 'p' } },
          { name: 'PluginView', params: { pluginId: 'x', viewId: 'y' } },
        ]),
      ),
    ).toBe('s2');
    // Not a screen past the one shown.
    expect(
      openSpace(
        tabs(
          [
            { name: 'Places' },
            { name: 'Tree', params: { spaceId: 's1', folderId: null } },
            { name: 'Page', params: { spaceId: 's2', pageId: 'p' } },
          ],
          1,
        ),
      ),
    ).toBe('s1');
  });

  it('shows a snippet’s match on one line, from a word shortly before it', () => {
    const text = 'Start with a long run of words before the garlic goes in.';
    const at = text.indexOf('garlic');
    const line = oneLine({ text, highlights: [{ start: at, end: at + 6 }] });
    expect(line.text).toBe('…before the garlic goes in.');
    const [mark] = line.highlights;
    expect(line.text.slice(mark!.start, mark!.end)).toBe('garlic');
    // Near the start, or with no match, as it is.
    const near = { text: '…the garlic goes in.', highlights: [{ start: 5, end: 11 }] };
    expect(oneLine(near)).toBe(near);
    const none = { text, highlights: [] };
    expect(oneLine(none)).toBe(none);
  });
});
