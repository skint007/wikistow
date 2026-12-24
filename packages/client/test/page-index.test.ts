import { describe, expect, it } from 'vite-plus/test';
import { sealOnDevice } from '../src/device-seal.ts';
import { canonical, utf8 } from '../src/encoding.ts';
import { headingSource } from '../src/markdown/heading-source.ts';
import { headingTexts, indexHeadings } from '../src/reader/reading.ts';
import {
  FolderId,
  generateIdentity,
  HeadingNames,
  IdentityId,
  InstallationId,
  PageId,
  RevisionId,
  searchOperations,
  SpaceId,
  type ClientContext,
} from '../src/index.ts';

const { PageIndex, keptPages, openKept, sealKept } = searchOperations;

const home = SpaceId.parse('home');
const work = SpaceId.parse('work');
const recipes = FolderId.parse('recipes');
const soups = FolderId.parse('soups');

/** A page in `spaceId`, in the folders `folderIds`, outermost first. */
function page(
  spaceId: SpaceId,
  id: string,
  folderIds: FolderId[],
  markdown: string,
): [searchOperations.SearchPage, { title: string; markdown: string }] {
  return [
    {
      spaceId,
      pageId: PageId.parse(id),
      revisionId: RevisionId.parse(`${id}-r1`),
      parentId: folderIds.at(-1) ?? null,
      folderIds,
      path: folderIds,
      draft: false,
      unpublished: false,
    },
    { title: id, markdown },
  ];
}

function indexOf(...pages: ReturnType<typeof page>[]) {
  const index = new PageIndex();
  for (const [doc, content] of pages) index.add(doc, content);
  return index;
}

// Whom a kept index is sealed for.
const installationId = InstallationId.parse('test-installation');
const identity = generateIdentity({ id: IdentityId.parse('alice'), kind: 'human' });
const ctx = { installationId, identity } as unknown as ClientContext;

const ids = (entries: readonly { pageId: string }[]) => entries.map(({ pageId }) => pageId);

describe('a page index', () => {
  const index = indexOf(
    page(home, 'readme', [], 'No properties.'),
    page(home, 'bean-soup', [recipes, soups], '---\ntags: [soup]\ncook_time: 40\n---\n'),
    page(home, 'bread', [recipes], '---\nCook time: 30\nservings: 2\ntags: bread\n---\n'),
    page(home, 'pie', [recipes], '---\nservings: 6\ntags: [Soup]\n---\n'),
    page(work, 'notes', [], '---\ntags: soup\n---\n'),
  );

  it('finds a page it holds, with its title and properties', () => {
    expect(index.page(home, PageId.parse('bread'))).toMatchObject({
      spaceId: home,
      pageId: 'bread',
      revisionId: 'bread-r1',
      parentId: recipes,
      title: 'bread',
      properties: [
        { key: 'Cook time', type: 'number', value: 30 },
        { key: 'servings', type: 'number', value: 2 },
        { key: 'tags', type: 'text', value: 'bread' },
      ],
    });
    expect(index.page(work, PageId.parse('bread'))).toBeUndefined();
    expect(index.page(home, PageId.parse('gone'))).toBeUndefined();
  });

  it('lists a space’s pages, those directly in a folder or under it, and those with a tag', () => {
    // By title, whatever order the tree lists them in.
    expect(ids(index.list({ spaceId: home }))).toEqual(['bean-soup', 'bread', 'pie', 'readme']);
    expect(ids(index.list({ spaceId: home, folderId: null }))).toEqual(['readme']);
    expect(ids(index.list({ spaceId: home, folderId: recipes }))).toEqual(['bread', 'pie']);
    expect(ids(index.list({ spaceId: home, folderId: recipes, nested: true }))).toEqual([
      'bean-soup',
      'bread',
      'pie',
    ]);
    expect(ids(index.list({ spaceId: home, folderId: null, nested: true }))).toHaveLength(4);
    expect(ids(index.list({ spaceId: home, tag: 'soup' }))).toEqual(['bean-soup', 'pie']);
    expect(ids(index.list({ spaceId: home, folderId: recipes, tag: 'soup' }))).toEqual(['pie']);
    expect(ids(index.list({ spaceId: work, tag: 'soup' }))).toEqual(['notes']);
    expect(index.list({ spaceId: SpaceId.parse('other') })).toEqual([]);
  });

  it('gives the keys pages use, each once as first written, in the order they appear', () => {
    expect(index.keys({ spaceId: home, folderId: recipes })).toEqual([
      'Cook time',
      'servings',
      'tags',
    ]);
    // `cook_time` and `Cook time` are one key, as a reference reads them.
    expect(index.keys({ spaceId: home, folderId: recipes, nested: true })).toEqual([
      'tags',
      'cook_time',
      'servings',
    ]);
    expect(index.keys({ spaceId: home, folderId: null })).toEqual([]);
  });

  it('lists pages with the same title by ID', () => {
    const same = new PageIndex();
    for (const id of ['c', 'a', 'b']) {
      const [doc] = page(home, id, [], '');
      same.add(doc, { title: 'Notes', markdown: '' });
    }
    expect(ids(same.list({ spaceId: home }))).toEqual(['a', 'b', 'c']);
  });

  it('lists pages added after it was read', () => {
    const growing = indexOf(page(home, 'one', [], '---\na: 1\n---\n'));
    expect(ids(growing.list({ spaceId: home }))).toEqual(['one']);
    growing.add(...page(home, 'two', [], '---\nb: 2\n---\n'));
    expect(ids(growing.list({ spaceId: home }))).toEqual(['one', 'two']);
    expect(growing.page(home, PageId.parse('two'))?.title).toBe('two');
    expect(growing.keys({ spaceId: home })).toEqual(['a', 'b']);
  });
});

// What `[[Page#` offers (#1355): each heading as the reader names it, which
// is what a link to it names (`headingId`), read when the index is built
// (`readHeadings`) and held with the page.
describe('a page’s headings', () => {
  it('reads them as the reader’s heading function does, past the frontmatter', () => {
    const markdown = [
      '---',
      'notes: |',
      '  # not a heading',
      '---',
      '# user_id',
      '## Q&A: what’s next? ##',
      '### 🌱 Sowing *seeds*',
      '~~~',
      '    ~~~',
      '# In code',
      '~~~',
      '$$',
      '# In math',
      '$$',
      'Alpha  ',
      '\u00a0Beta',
      '===',
      '> # Quoted',
      '',
      '# `__`',
      '# See [docs]',
      '',
      '[docs]: https://example.com',
    ].join('\n');
    expect(indexHeadings(markdown)).toEqual(headingTexts(markdown));
    expect(indexHeadings(markdown)).toEqual([
      'user_id',
      'Q&A: what’s next?',
      '🌱 Sowing seeds',
      'Alpha\u00a0Beta',
      'Quoted',
      '__',
      'See docs',
    ]);
  });

  it('reads only as far as its limit, cut at a line’s end, so it only leaves headings out', () => {
    const markdown = '# First\n\nSetext\n===\n\n# Last';
    const cut = markdown.indexOf('===');
    expect(indexHeadings(markdown, cut + 1)).toEqual(['First']);
    expect(indexHeadings(markdown, markdown.length)).toEqual(['First', 'Setext', 'Last']);
    expect(indexHeadings('# One line', 3)).toEqual([]);
    // A definition past the cut could change what a bracket reads as.
    const linked = `# See [^1](notes)\n\n# Plain\n\n${'x'.repeat(100)}\n\n[^1]: Footnote`;
    expect(indexHeadings(linked, 40)).toEqual(['Plain']);
    expect(indexHeadings(linked)).toEqual(headingTexts(linked));
  });

  // An index reading them later holds only that until then.
  it('takes only the body, as far as its limit, to read them from later', () => {
    const body = `# First\n\n${'x'.repeat(50)}\n\n# Past`;
    expect(headingSource(`---\na: 1\n---\n${body}`, 20)).toEqual({ body: '# First\n', cut: true });
    expect(headingSource(`---\na: 1\n---\n${body}`)).toEqual({ body, cut: false });
  });

  it('reads them once the index is ready, giving way between pages, and shares what it read', async () => {
    const asked: string[] = [];
    // Each read takes a moment, by this clock.
    let clock = 0;
    const read = async (markdown: string) => {
      asked.push(markdown);
      clock += 1;
      return markdown === 'fails' ? Promise.reject(new Error('unreadable')) : [markdown];
    };
    const index = new PageIndex();
    const docs = ['a', 'b', 'c', 'fails'].map((id) => page(home, id, [], '')[0]);
    for (const doc of docs) {
      index.addText(doc, {
        title: doc.pageId,
        text: '',
        headingNames: new HeadingNames(null, () => read(doc.pageId)),
      });
    }
    // Nothing is read as it's built: a page's are null until read.
    expect(asked).toEqual([]);
    expect(index.headings(home, PageId.parse('a'))).toBeNull();
    // A page at a time, giving way once each slice is spent: here, two pages.
    const ways: string[][] = [];
    const reading = index.readHeadings({
      sliceMs: 2,
      now: () => clock,
      giveWay: async () => void ways.push([...asked]),
    });
    expect(await reading).toBe(4);
    expect(asked).toEqual(['a', 'b', 'c', 'fails']);
    expect(ways).toEqual([['a', 'b']]);
    expect(index.headings(home, PageId.parse('a'))).toEqual(['a']);
    // One that can't be read has none.
    expect(index.headings(home, PageId.parse('fails'))).toEqual([]);
    // An index derived from it, or built from what it kept, reads nothing again.
    const derived = index.with([[docs[0]!]]);
    expect(await derived.readHeadings()).toBe(0);
    expect(asked).toHaveLength(4);
  });

  it('reads one page’s first when a link asks for it', async () => {
    const asked: string[] = [];
    const index = new PageIndex();
    const docs = ['a', 'b'].map((id) => page(home, id, [], '')[0]);
    for (const doc of docs) {
      index.addText(doc, {
        title: doc.pageId,
        text: '',
        headingNames: new HeadingNames(null, async () => (asked.push(doc.pageId), [doc.pageId])),
      });
    }
    expect(await index.readHeadingsOf(home, PageId.parse('b'))).toBe(true);
    expect(index.headings(home, PageId.parse('b'))).toEqual(['b']);
    // Read once, and read since: not read again. None for a page it doesn't hold.
    expect(await index.readHeadingsOf(home, PageId.parse('b'))).toBe(true);
    expect(await index.readHeadingsOf(work, PageId.parse('b'))).toBe(false);
    expect(await index.readHeadings()).toBe(1);
    expect(asked).toEqual(['b', 'a']);
  });

  it('stops reading once its signal aborts, and the next index reads what was left', async () => {
    const index = new PageIndex();
    const stop = new AbortController();
    const docs = ['a', 'b'].map((id) => page(home, id, [], '')[0]);
    for (const doc of docs) {
      index.addText(doc, {
        title: doc.pageId,
        text: '',
        headingNames: new HeadingNames(null, async () => {
          stop.abort();
          return [doc.pageId];
        }),
      });
    }
    expect(await index.readHeadings({ signal: stop.signal })).toBe(1);
    expect(index.headings(home, PageId.parse('b'))).toBeNull();
    // Still to read in what it kept, which isn't sealed till read.
    const kept = keptPages(index);
    expect([...openKept(ctx, sealKept(ctx, kept, '1.0.0'), '1.0.0')!.keys()]).toEqual(['a-r1']);
    const next = new PageIndex();
    for (const doc of docs) next.addText(doc, kept.get(doc.revisionId)!);
    expect(await next.readHeadings()).toBe(1);
    expect(next.headings(home, PageId.parse('b'))).toEqual(['b']);
  });

  it('holds what was read, for the version it holds, and none for a page it doesn’t hold', () => {
    const [doc] = page(home, 'plan', [], '');
    const index = new PageIndex();
    index.addText(doc, { title: 'plan', text: 'A', headings: [0], headingNames: ['A'] });
    expect(index.headings(home, doc.pageId)).toEqual(['A']);
    expect(index.headings(work, doc.pageId)).toEqual([]);
    expect(indexOf(page(home, 'plan', [], '# A')).headings(home, doc.pageId)).toEqual([]);
  });
});

describe('the pages linking to a page', () => {
  /** A page whose links are given as the index keeps them, titled `title`. */
  const linking = (
    id: string,
    links: { key: string; pageId: string | null }[],
    { title = id, folderIds = [] }: { title?: string; folderIds?: FolderId[] } = {},
  ) => {
    const [doc] = page(home, id, folderIds, '');
    return [doc, { title, text: '', links }] as const;
  };
  const index = new PageIndex();
  for (const [doc, content] of [
    // A link to itself isn't listed.
    linking('router', [{ key: 'router', pageId: null }]),
    linking('by-title', [{ key: 'router', pageId: null }]),
    // Its table entry follows a rename.
    linking('renamed', [{ key: 'old router', pageId: 'router' }]),
    linking('twin-1', [], { title: 'Twin', folderIds: [recipes] }),
    linking('twin-2', [], { title: 'Twin', folderIds: [soups] }),
    // Ambiguous: only an entry counts.
    linking('unpicked', [{ key: 'twin', pageId: null }]),
    linking('picked', [{ key: 'twin', pageId: 'twin-2' }]),
    linking('in-folder', [{ key: 'soups/twin', pageId: null }]),
    // Missing, and an entry for a page this index doesn't hold.
    linking('nowhere', [
      { key: 'later', pageId: null },
      { key: 'router', pageId: 'hidden' },
    ]),
    linking('elsewhere', []),
  ])
    index.addText(doc, content);
  const linksTo = (from: searchOperations.PageIndex, id: string) =>
    ids(from.linksTo(home, PageId.parse(id)));

  it('resolves each link as the reader does', () => {
    expect(linksTo(index, 'router')).toEqual(['by-title', 'nowhere', 'renamed']);
    expect(linksTo(index, 'twin-2')).toEqual(['in-folder', 'picked']);
    expect(linksTo(index, 'twin-1')).toEqual([]);
    expect(index.linksTo(work, PageId.parse('router'))).toEqual([]);
  });

  it('follows the pages it holds as it changes', () => {
    // Read first, so the new index is read from this one's lists.
    expect(linksTo(index, 'router')).toHaveLength(3);
    const [laterDoc, later] = linking('later-page', [], { title: 'Later' });
    const [byTitle] = linking('by-title', []);
    const next = index.with([
      [laterDoc, later],
      [
        { ...byTitle, revisionId: RevisionId.parse('by-title-r2') },
        { title: 'by-title', text: '' },
      ],
    ]);
    expect(linksTo(next, 'later-page')).toEqual(['nowhere']);
    expect(linksTo(next, 'router')).toEqual(['nowhere', 'renamed']);
    // The index it came from is as it was.
    expect(linksTo(index, 'router')).toEqual(['by-title', 'nowhere', 'renamed']);
  });
});

describe('a kept index', () => {
  const kept = keptPages(
    indexOf(page(home, 'bean-soup', [recipes], '---\ntags: [soup, [hot]]\nservings: 4\n---\nB')),
  );

  it('keeps each page’s headings', () => {
    const [entry] = keptPages(
      indexOf(page(home, 'soup', [], 'Intro\n\n# Method\n\nBoil.')),
    ).values();
    expect(entry?.headings).toEqual([6]);
    const sealed = sealKept(ctx, keptPages(indexOf(page(home, 'soup', [], '# A\n\nb'))), '1.0.0');
    expect([...(openKept(ctx, sealed, '1.0.0')?.values() ?? [])][0]?.headings).toEqual([0]);
    // And as an index derived from another takes a page, or keeps one.
    const [doc] = page(home, 'stew', [], '');
    const next = indexOf(page(home, 'soup', [], '# A\n\nb')).with([
      [doc, { title: 'Stew', text: 'Intro\nMethod', headings: [6] }],
    ]);
    expect(next.pages().map(({ headings }) => headings)).toEqual([[0], [6]]);
  });

  it('keeps each page’s properties, for its person and build', () => {
    expect([...kept.values()][0]?.properties).toEqual([
      { key: 'tags', type: 'list', value: ['soup', ['hot']] },
      { key: 'servings', type: 'number', value: 4 },
    ]);
    const sealed = sealKept(ctx, kept, '1.0.0');
    expect(openKept(ctx, sealed, '1.0.0')).toEqual(kept);
    expect(openKept(ctx, sealed, '1.0.1')).toBeNull();
  });

  it('keeps when each version was saved, or that it isn’t known', () => {
    const [doc, content] = page(home, 'bread', [], 'B');
    const index = new PageIndex();
    index.addText(doc, { title: content.title, text: 'B', updated: '2026-11-13T09:30:00.000Z' });
    index.addText(
      { ...doc, pageId: PageId.parse('pie'), revisionId: RevisionId.parse('pie-r1') },
      {
        title: 'pie',
        text: 'P',
      },
    );
    const times = keptPages(index);
    expect([...times.values()].map(({ updated }) => updated)).toEqual([
      '2026-11-13T09:30:00.000Z',
      null,
    ]);
    expect(openKept(ctx, sealKept(ctx, times, '1.0.0'), '1.0.0')).toEqual(times);
  });

  it('keeps whose key signed each version, or that none is checked (#1345)', () => {
    const [doc] = page(home, 'bread', [], '');
    const index = new PageIndex();
    const by = [
      { authorId: IdentityId.parse('sam'), keyVersion: 2, signer: 'sam-k2' },
      // Kept before keys were noted, and text this person wrote here.
      { authorId: IdentityId.parse('sam'), keyVersion: 1 },
      null,
    ];
    for (const [i, signed] of by.entries()) {
      const id = `bread-${i}`;
      index.addText(
        { ...doc, pageId: PageId.parse(id), revisionId: RevisionId.parse(`${id}-r1`) },
        { title: id, text: 'B', signed },
      );
    }
    const kept = keptPages(index);
    expect([...kept.values()].map(({ signed }) => signed)).toEqual(by);
    expect(openKept(ctx, sealKept(ctx, kept, '1.0.0'), '1.0.0')).toEqual(kept);
    // And an index derived from it, where the page moved.
    const [first] = index.pages();
    const moved = index.with([[{ ...first!.doc, path: ['Elsewhere'] }]]);
    expect(moved.pages().find(({ title }) => title === 'bread-0')?.signed).toEqual(by[0]);
  });

  it('keeps each page’s heading names, which a page kept before them opens without', () => {
    const [soup] = page(home, 'soup', [], '');
    const held = new PageIndex();
    held.addText(soup, { title: 'soup', text: 'b', headingNames: ['user_id', 'Hot soup'] });
    const sealed = sealKept(ctx, keptPages(held), '1.0.0');
    expect([...(openKept(ctx, sealed, '1.0.0')?.values() ?? [])][0]?.headingNames).toEqual([
      'user_id',
      'Hot soup',
    ]);
    // An index derived from another keeps them, or takes a page's new ones.
    const [doc] = page(home, 'soup', [], '');
    const index = new PageIndex();
    index.addText(doc, { title: 'soup', text: 'A', headings: [0], headingNames: ['A'] });
    expect(index.headings(home, doc.pageId)).toEqual(['A']);
    expect(index.with([[doc]]).headings(home, doc.pageId)).toEqual(['A']);
    const newer = { ...doc, revisionId: RevisionId.parse('soup-r2') };
    const next = index.with([
      [newer, { title: 'soup', text: 'B', headings: [0], headingNames: ['B'] }],
    ]);
    expect(next.headings(home, doc.pageId)).toEqual(['B']);
  });

  it('opens as nothing when kept before headings, their names, properties, links, times or signers were, even by the same build', () => {
    // As `sealKept` seals, with the rows an earlier build wrote.
    const seal = (rows: unknown[][]) =>
      sealOnDevice(
        identity,
        'search-index-key/v1',
        canonical('search-index/v1', [installationId, identity.public.id, '1.0.0']),
        utf8(JSON.stringify(rows)),
      );
    const row = ['bean-soup-r1', home, 'bean-soup', 'Bean soup', 'text'];
    expect(openKept(ctx, seal([[...row, [0], ['A'], [], [], null, null]]), '1.0.0')?.size).toBe(1);
    expect(openKept(ctx, seal([[...row, [0], ['A'], [], [], null]]), '1.0.0')).toBeNull();
    expect(openKept(ctx, seal([[...row, [0], [], [], null]]), '1.0.0')).toBeNull();
    expect(openKept(ctx, seal([[...row, [0], [], []]]), '1.0.0')).toBeNull();
    expect(openKept(ctx, seal([[...row, [], []]]), '1.0.0')).toBeNull();
    expect(openKept(ctx, seal([[...row, []]]), '1.0.0')).toBeNull();
    expect(openKept(ctx, seal([row]), '1.0.0')).toBeNull();
    expect(openKept(ctx, seal([[...row, [-1], [], [], [], null, null]]), '1.0.0')).toBeNull();
    expect(
      openKept(
        ctx,
        seal([[...row, [], [], [{ key: 'a', type: 'map', value: 1 }], [], null, null]]),
        '1.0.0',
      ),
    ).toBeNull();
  });
});
