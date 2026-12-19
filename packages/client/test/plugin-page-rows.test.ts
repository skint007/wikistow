import { FolderId, PageId, RevisionId, SpaceId } from '@wikistow/contracts';
import type { PropertyData } from '../src/markdown/properties.ts';
import * as searchOperations from '../src/operations/search.ts';
import { PluginError } from '@wikistow/plugin-sdk';
import { describe, expect, it } from 'vite-plus/test';
import {
  indexChanges,
  pageRows,
  queryRows,
  readableSpace,
  readPluginQuery,
} from '../src/plugin-host/page-rows.ts';

// What `host.pages.index` and `host.pages.query` give a plugin (#401),
// from the person's search index and the app's tree.

const spaceId = SpaceId.parse('s-home');
const recipes = FolderId.parse('f-recipes');
const soups = FolderId.parse('f-soups');
const diary = FolderId.parse('f-diary');

type Page = [id: string, title: string, properties: PropertyData[], folderIds: FolderId[]];

const SAVED = '2026-11-13T09:30:00.000Z';

const docOf = ([id, , , folderIds]: Page, revision = 1): searchOperations.SearchPage => ({
  spaceId,
  pageId: PageId.parse(id),
  revisionId: RevisionId.parse(`r-${id}-${revision}`),
  parentId: folderIds.at(-1) ?? null,
  folderIds,
  path: folderIds.map((folder) => folder.slice(2)),
  draft: false,
  unpublished: false,
});

function indexOf(pages: Page[]) {
  const index = new searchOperations.PageIndex();
  for (const page of pages)
    index.addText(docOf(page), { title: page[1], text: '', properties: page[2], updated: SAVED });
  return index;
}

const PAGES: Page[] = [
  [
    'p-bread',
    'Garlic bread',
    [
      { key: 'Tags', type: 'list', value: ['#Bread', 'quick', 'bread', 2] },
      { key: 'servings', type: 'number', value: 4 },
      { key: 'tried', type: 'boolean', value: true },
    ],
    [recipes],
  ],
  [
    'p-soup',
    'Tomato soup',
    [
      { key: 'tag', type: 'text', value: 'soup' },
      { key: 'tags', type: 'list', value: ['tomato'] },
      { key: 'servings', type: 'number', value: 6 },
      { key: 'tried', type: 'boolean', value: true },
    ],
    [recipes, soups],
  ],
  ['p-tart', 'Lemon tart', [{ key: 'tried', type: 'boolean', value: false }], [recipes]],
  ['p-secret', 'Secret', [{ key: 'tried', type: 'boolean', value: true }], [diary]],
  ['p-gone', 'Gone', [], [recipes]],
];

const TREE = {
  folders: [
    { id: recipes, parentId: null, name: 'Recipes' },
    { id: soups, parentId: recipes, name: 'Soups' },
    { id: diary, parentId: null, name: 'Diary' },
  ],
  // `p-gone` is in the index, but no longer in the tree.
  pages: PAGES.filter(([id]) => id !== 'p-gone').map(([id, , , folderIds]) => ({
    id,
    parentId: folderIds.at(-1) ?? null,
  })),
};

const INDEX = indexOf(PAGES);

/** What a plugin given `granted` (folder IDs) can read: those folders, and what is under them. */
const grantedTo = (granted: string[]) => {
  const parents = new Map<string, string | null>([
    ...TREE.folders.map(({ id, parentId }) => [id, parentId] as const),
    ...PAGES.map((page) => [page[0], page[3].at(-1) ?? null] as const),
  ]);
  return (nodeId: string) => {
    for (let id: string | null = nodeId; id !== null; id = parents.get(id) ?? null)
      if (granted.includes(id)) return true;
    return false;
  };
};

const recipesOnly = readableSpace(INDEX.list({ spaceId }), TREE, grantedTo([recipes]));
const soupsOnly = readableSpace(INDEX.list({ spaceId }), TREE, grantedTo([soups]));

describe('a space’s rows', () => {
  it('lists the pages the plugin can read in the tree, by title, each with its properties', () => {
    const rows = pageRows(recipesOnly);
    expect(rows.map(({ title }) => title)).toEqual(['Garlic bread', 'Lemon tart', 'Tomato soup']);
    expect(rows[0]).toEqual({
      page: { spaceId, pageId: 'p-bread' },
      title: 'Garlic bread',
      folderId: recipes,
      path: ['Recipes'],
      tags: ['Bread', 'quick', '2'],
      properties: { Tags: ['#Bread', 'quick', 'bread', 2], servings: 4, tried: true },
      revision: 'r-p-bread-1',
      draft: false,
      updated: SAVED,
    });
    // Obsidian's older `tag` too, as `from: #tag` finds it.
    expect(rows[2]?.tags).toEqual(['tomato', 'soup']);
    expect(rows[2]?.path).toEqual(['Recipes', 'Soups']);
  });

  it('names no folder the plugin can’t read', () => {
    const [soup] = pageRows(soupsOnly);
    expect(soup).toMatchObject({ title: 'Tomato soup', folderId: soups, path: ['Soups'] });
    expect(pageRows(soupsOnly)).toHaveLength(1);
  });

  it('leaves out a copy unpublished where it is, and puts each page where the tree has it', () => {
    const index = indexOf([PAGES[0] as Page]);
    const copy = docOf(['p-copy', 'Copy', [], [recipes]]);
    index.addText({ ...copy, unpublished: true }, { title: 'Copy', text: '' });
    const space = readableSpace(
      index.list({ spaceId }),
      {
        folders: TREE.folders,
        // The tree has the bread in Soups now, before the index does.
        pages: [
          { id: 'p-bread', parentId: soups },
          { id: 'p-copy', parentId: recipes },
        ],
      },
      grantedTo([recipes]),
    );
    expect(pageRows(space)).toMatchObject([
      { title: 'Garlic bread', folderId: soups, path: ['Recipes', 'Soups'] },
    ]);
  });

  it('gives null for when a version was saved when the index doesn’t know', () => {
    const index = new searchOperations.PageIndex();
    index.addText(docOf(['p-bread', 'Garlic bread', [], [recipes]]), {
      title: 'Garlic bread',
      text: '',
    });
    const space = readableSpace(index.list({ spaceId }), TREE, grantedTo([recipes]));
    expect(pageRows(space).map(({ updated }) => updated)).toEqual([null]);
  });

  it('gives a property’s list as a copy', () => {
    const tags = pageRows(recipesOnly)[0]?.properties['Tags'];
    if (!Array.isArray(tags)) throw new Error('No tags');
    (tags as unknown[]).push('changed');
    expect(pageRows(recipesOnly)[0]?.properties['Tags']).toEqual(['#Bread', 'quick', 'bread', 2]);
  });
});

describe('a query', () => {
  const run = (query: Parameters<typeof readPluginQuery>[0], space = recipesOnly) =>
    queryRows(readPluginQuery(query), space);

  it('lists what a query block would, among the pages the plugin can read', () => {
    const result = run({ spaceId, where: 'tried = true', sort: 'servings desc', limit: 1 });
    expect(result.total).toBe(2);
    expect(result.rows.map(({ title }) => title)).toEqual(['Tomato soup']);
    expect(run({ spaceId, from: 'Recipes/Soups' }).rows.map(({ title }) => title)).toEqual([
      'Tomato soup',
    ]);
    expect(run({ spaceId, from: '#bread' }).rows.map(({ title }) => title)).toEqual([
      'Garlic bread',
    ]);
    // The whole space, as far as it can read.
    expect(run({ spaceId }).total).toBe(3);
  });

  it('sorts and filters by when each version was saved, as saved or Dataview’s file.mtime (#427)', () => {
    const [bread, soup, tart] = PAGES as [Page, Page, Page];
    // Saved at SAVED, later, and at a time not known.
    const untimed = new searchOperations.PageIndex();
    for (const [page, updated] of [
      [bread, SAVED],
      [soup, '2026-11-14T08:00:00.000Z'],
      [tart, null],
    ] as const)
      untimed.addText(docOf(page), { title: page[1], text: '', updated });
    const space = readableSpace(untimed.list({ spaceId }), TREE, grantedTo([recipes]));
    const titles = (query: Omit<Parameters<typeof readPluginQuery>[0], 'spaceId'>) =>
      run({ spaceId, ...query }, space).rows.map(({ title }) => title);
    expect(titles({ sort: 'saved desc' })).toEqual(['Tomato soup', 'Garlic bread', 'Lemon tart']);
    expect(titles({ sort: 'file.mtime desc' })).toEqual(titles({ sort: 'saved desc' }));
    expect(titles({ sort: 'File.mtime' })).toEqual(['Garlic bread', 'Tomato soup', 'Lemon tart']);
    expect(titles({ where: 'file.mtime > 2026-11-13' })).toEqual(['Tomato soup']);
    expect(titles({ where: 'saved < 2026-11-14' })).toEqual(['Garlic bread']);
    // <= and > compare with the end of the day written, as a block's do (#649).
    expect(titles({ where: 'file.mtime > 2026-11-14' })).toEqual([]);
    expect(titles({ where: 'saved <= 2026-11-14' })).toEqual(['Garlic bread', 'Tomato soup']);
    // A property named updated is like any other: none has one.
    expect(titles({ where: 'updated < 2026-11-14' })).toEqual([]);
    // = holds for the whole minute, or day, it is written to, as a block's does (#459).
    expect(titles({ where: 'file.mtime = 2026-11-13T09:30Z' })).toEqual(['Garlic bread']);
    expect(titles({ where: 'saved = 2026-11-14' })).toEqual(['Tomato soup']);
    expect(titles({ where: 'saved != 2026-11-14' })).toEqual(['Garlic bread', 'Lemon tart']);
  });

  it('finds a folder only among those the plugin can read', () => {
    expect(() => run({ spaceId, from: 'Diary' })).toThrow('No folder here is at Diary.');
    // Its granted folder is the top of what it sees.
    expect(run({ spaceId, from: 'Soups' }, soupsOnly).total).toBe(1);
  });

  it('refuses a query that doesn’t read, saying why as the block would', () => {
    const refused = (query: Parameters<typeof readPluginQuery>[0], message: string) => {
      let error: unknown;
      try {
        readPluginQuery(query);
      } catch (thrown) {
        error = thrown;
      }
      expect(error).toBeInstanceOf(PluginError);
      expect(error).toMatchObject({ code: 'invalid', message });
    };
    refused(
      { spaceId, where: 'tried' },
      '“tried” isn’t a condition: a property name, then =, !=, <, <=, >, >= or has, then a value.',
    );
    refused({ spaceId, where: 'tried = true\nlimit: 2' }, 'where is one line of text');
    refused({ spaceId, sort: 4 as unknown as string }, 'sort is one line of text');
    refused({ spaceId, limit: 501 }, 'limit is a whole number from 1 to 500');
    refused({ spaceId, limit: 1.5 }, 'limit is a whole number from 1 to 500');
    refused({ spaceId, from: '' }, 'from: takes a folder’s path, or a #tag.');
  });
});

describe('what changed in the index', () => {
  it('names the pages whose rows may differ, where they are and were', () => {
    expect(indexChanges(INDEX, INDEX)).toEqual([]);
    const [bread, soup, , secret] = PAGES as [Page, Page, Page, Page];
    // The bread changed, the soup moved to the diary, the secret went.
    const next = INDEX.with(
      [
        [docOf(bread, 2), { title: 'Garlic bread', text: '' }],
        [docOf([soup[0], soup[1], soup[2], [diary]]), { title: 'Tomato soup', text: '' }],
        ...PAGES.filter((page) => ![bread, soup, secret].includes(page)).map(
          (page) => [docOf(page)] as const,
        ),
      ],
      { spaces: [spaceId] },
    );
    expect(indexChanges(INDEX, next)).toEqual(
      expect.arrayContaining([
        { spaceId, folderIds: [recipes] },
        { spaceId, folderIds: [diary] },
        { spaceId, folderIds: [recipes, soups] },
      ]),
    );
    expect(indexChanges(INDEX, next)).toHaveLength(4);
    // The first index: every page.
    expect(indexChanges(undefined, INDEX)).toHaveLength(PAGES.length);
  });

  it('names a page given the time it lacked, which keeps what the index held of it', () => {
    const [bread] = PAGES as [Page];
    const doc = docOf(bread);
    const untimed = new searchOperations.PageIndex();
    // As a change typed on this device over the version, waiting to be sent.
    untimed.addText(doc, { title: 'Garlic bread, typed here', text: 'typed', properties: [] });
    const timed = untimed.with([[doc, { updated: SAVED }]]);
    expect(timed.page(spaceId, doc.pageId)).toMatchObject({
      title: 'Garlic bread, typed here',
      updated: SAVED,
    });
    expect(indexChanges(untimed, timed)).toEqual([{ spaceId, folderIds: doc.folderIds }]);
    // Listed otherwise now, as readers see it while the change waits, with
    // the time or still without it: what was typed stays.
    for (const updated of [SAVED, null]) {
      const listed = untimed.with([[{ ...doc, draft: !doc.draft }, { updated }]]);
      expect(listed.page(spaceId, doc.pageId)).toMatchObject({
        title: 'Garlic bread, typed here',
        draft: !doc.draft,
        updated,
      });
    }
    // Given again, its time alone or with nothing new, it stays as it is.
    expect(untimed.with([[doc, { updated: null }]])).toBe(untimed);
    expect(timed.with([[doc, { updated: SAVED }]])).toBe(timed);
    expect(timed.with([[doc, { title: 'Garlic bread', text: '' }]])).toBe(timed);
  });

  it('names a page typed over on this device, the same version as before (#423)', () => {
    const [bread] = PAGES as [Page];
    const doc = docOf(bread);
    const typed = INDEX.with([
      [
        doc,
        {
          title: 'Garlic bread, typed here',
          text: '',
          properties: [{ key: 'servings', type: 'number', value: 6 }],
          updated: SAVED,
          waiting: true,
        },
      ],
    ]);
    expect(indexChanges(INDEX, typed)).toEqual([{ spaceId, folderIds: doc.folderIds }]);
    // And back to the version's own, once the change goes.
    const own = typed.with([
      [doc, { title: bread[1], text: '', properties: bread[2], updated: SAVED }],
    ]);
    expect(own.page(spaceId, doc.pageId)?.title).toBe(bread[1]);
    expect(indexChanges(typed, own)).toEqual([{ spaceId, folderIds: doc.folderIds }]);
  });
});
