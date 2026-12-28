import { childrenInOrder, showsDraftChanges } from '@wikistow/client';
import { describe, expect, it } from 'vite-plus/test';
import type { Tree } from '../src/pages.ts';
import { treeRows } from '../src/tree-rows.ts';

const UNNAMED = { space: 'Space', folder: 'Unreadable folder', page: 'Untitled' };
const library = { childrenInOrder, showsDraftChanges };

const named = (name: string) => ({
  head: 'm1',
  opened: {
    kind: 'current',
    metadata: { format: { major: 1, minor: 0 }, name, extensions: {} },
  },
  region: { kind: 'owner' },
});
const folder = (id: string, parentId: string | null, name: string) => ({
  id,
  parentId,
  permissionVersion: 1,
  position: null,
  metadata: named(name),
});
type Heads = { draftChanges?: boolean; draftRestored?: boolean; publishedHead?: string | null };
const page = (id: string, parentId: string | null, title: string | null, heads: Heads = {}) => ({
  id,
  parentId,
  title,
  emoji: null,
  position: null,
  draftHead: 'd1',
  publishedHead: 'p1',
  draftChanges: false,
  draftRestored: false,
  ...heads,
});

const garden = (role: string, shares: object[] = [], pages: object[] = []) =>
  ({
    space: { id: 's1', role, metadata: named('Garden') },
    shares,
    folders: [
      folder('f-veg', null, 'Vegetables'),
      folder('f-roots', 'f-veg', 'Roots'),
      folder('f-herbs', null, 'Herbs'),
    ],
    pages: [
      page('p-carrots', 'f-roots', 'Carrots'),
      page('p-beets', 'f-roots', 'Beetroot'),
      page('p-plan', null, 'Planting plan'),
      page('p-basil', 'f-herbs', 'Basil'),
      page('p-blank', null, null),
      ...pages,
    ],
  }) as unknown as Tree;

const ids = (rows: { id: string }[]) => rows.map((row) => row.id);

describe('treeRows', () => {
  it('lists what is directly in the place shown when nothing is typed', () => {
    const rows = treeRows(garden('owner'), null, '  ', library, UNNAMED, []);
    expect(ids(rows)).toEqual(['f-herbs', 'f-veg', 'p-plan', 'p-blank']);
    expect(rows.every((row) => row.level === 0 && row.parentId === null)).toBe(true);
  });

  it('lists matching pages under the place, whatever their case, with the folders around them', () => {
    const rows = treeRows(garden('owner'), null, 'CARROT', library, UNNAMED, []);
    expect(rows.map(({ id, level, parentId }) => ({ id, level, parentId }))).toEqual([
      { id: 'f-veg', level: 0, parentId: null },
      { id: 'f-roots', level: 1, parentId: 'f-veg' },
      { id: 'p-carrots', level: 2, parentId: 'f-roots' },
    ]);
  });

  it('looks only under the folder shown', () => {
    expect(ids(treeRows(garden('owner'), 'f-veg' as never, 'b', library, UNNAMED, []))).toEqual([
      'f-roots',
      'p-beets',
    ]);
    expect(treeRows(garden('owner'), 'f-veg' as never, 'basil', library, UNNAMED, [])).toEqual([]);
  });

  it('finds a page without a title by the word it shows', () => {
    expect(ids(treeRows(garden('owner'), null, 'untit', library, UNNAMED, []))).toEqual([
      'p-blank',
    ]);
  });

  it('ends a walk that meets a folder again, in a tree that lies about its folders', () => {
    const looped = {
      space: { id: 's1', role: 'owner', metadata: named('Garden') },
      shares: [],
      folders: [folder('f-a', 'f-b', 'A'), folder('f-b', 'f-a', 'B')],
      pages: [page('p-x', 'f-b', 'Leek')],
    } as unknown as Tree;
    expect(ids(treeRows(looped, 'f-a' as never, 'leek', library, UNNAMED, []))).toEqual([
      'f-b',
      'p-x',
    ]);
  });

  it('marks what waits on this phone, folders and pages, made or changed here', () => {
    const entries = [
      { kind: 'folder', id: 'f-herbs' },
      { kind: 'page', id: 'p-plan' },
      { kind: 'rename', id: 'p-blank' },
    ];
    const rows = treeRows(garden('owner'), null, '', library, UNNAMED, entries);
    expect(rows.filter((row) => row.onDevice).map((row) => row.id)).toEqual([
      'f-herbs',
      'p-plan',
      'p-blank',
    ]);
  });

  it('marks what stopped here apart, until the person chooses (#1728)', () => {
    const entries = [
      { kind: 'page', id: 'p-plan', failure: null },
      { kind: 'move', id: 'p-plan', failure: { kind: 'gone' } },
      { kind: 'rename', id: 'p-blank', failure: null },
    ];
    const rows = treeRows(garden('owner'), null, '', library, UNNAMED, entries);
    expect(rows.filter((row) => row.stopped).map((row) => row.id)).toEqual(['p-plan']);
    expect(rows.find((row) => row.id === 'p-blank')).toMatchObject({
      onDevice: true,
      stopped: false,
    });
  });

  it('marks unpublished changes as the page shows them, for those who edit there', () => {
    const extra = [
      page('p-changed', null, 'Changed', { draftChanges: true }),
      // A discard left the draft as the publication (#978).
      page('p-restored', null, 'Restored', { draftChanges: true, draftRestored: true }),
      page('p-new', null, 'Never published', { publishedHead: null }),
    ];
    const marked = (role: string, shares: object[] = []) =>
      treeRows(garden(role, shares, extra), null, '', library, UNNAMED, [])
        .filter((row) => row.unpublished)
        .map((row) => row.id);
    expect(marked('editor')).toEqual(['p-changed', 'p-new']);
    expect(marked('owner')).toEqual(['p-changed', 'p-new']);
    expect(marked('reader')).toEqual([]);
    // A reader of the space who edits a shared folder sees the marks there only.
    const share = [{ shareId: 'sh', rootId: 'f-roots', role: 'editor', spaceId: 's1' }];
    const deep = garden('reader', share, [
      page('p-deep', 'f-roots', 'Deep', { draftChanges: true }),
    ]);
    expect(
      treeRows(deep, 'f-roots' as never, '', library, UNNAMED, [])
        .filter((row) => row.unpublished)
        .map((row) => row.id),
    ).toEqual(['p-deep']);
    expect(marked('reader', share)).toEqual([]);
  });

  it('opens the folders named open in place, what is in them indented under them (#1501)', () => {
    const rows = treeRows(garden('owner'), null, '', library, UNNAMED, [], new Set(['f-veg']));
    expect(rows.map(({ id, level, open }) => ({ id, level, open }))).toEqual([
      { id: 'f-herbs', level: 0, open: false },
      { id: 'f-veg', level: 0, open: true },
      { id: 'f-roots', level: 1, open: false },
      { id: 'p-plan', level: 0, open: false },
      { id: 'p-blank', level: 0, open: false },
    ]);
    // A folder named open inside one that isn't stays out of sight.
    expect(
      ids(treeRows(garden('owner'), null, '', library, UNNAMED, [], new Set(['f-roots']))),
    ).toEqual(['f-herbs', 'f-veg', 'p-plan', 'p-blank']);
    expect(
      ids(treeRows(garden('owner'), null, '', library, UNNAMED, [], new Set(['f-veg', 'f-roots']))),
    ).toEqual(['f-herbs', 'f-veg', 'f-roots', 'p-beets', 'p-carrots', 'p-plan', 'p-blank']);
  });

  it('opens the folders around a filter’s matches, whatever is named open', () => {
    const rows = treeRows(garden('owner'), null, 'basil', library, UNNAMED, [], new Set(['f-veg']));
    expect(rows.map(({ id, open }) => ({ id, open }))).toEqual([
      { id: 'f-herbs', open: true },
      { id: 'p-basil', open: false },
    ]);
  });

  it('counts the pages under each folder, at any depth', () => {
    const rows = treeRows(garden('owner'), null, '', library, UNNAMED, [], new Set(['f-veg']));
    expect(Object.fromEntries(rows.map((row) => [row.id, row.pages]))).toEqual({
      'f-herbs': 1,
      'f-veg': 2,
      'f-roots': 2,
      'p-plan': 0,
      'p-blank': 0,
    });
  });

  it('never opens a folder met again, in a tree that lies about its folders', () => {
    const looped = {
      space: { id: 's1', role: 'owner', metadata: named('Garden') },
      shares: [],
      folders: [folder('f-a', 'f-b', 'A'), folder('f-b', 'f-a', 'B')],
      pages: [page('p-x', 'f-b', 'Leek')],
    } as unknown as Tree;
    const rows = treeRows(
      looped,
      'f-a' as never,
      '',
      library,
      UNNAMED,
      [],
      new Set(['f-a', 'f-b']),
    );
    expect(rows.map(({ id, open, pages }) => ({ id, open, pages }))).toEqual([
      { id: 'f-b', open: true, pages: 1 },
      // Met again under the folder it holds: closed, and counted as nothing.
      { id: 'f-a', open: false, pages: 0 },
      { id: 'p-x', open: false, pages: 0 },
    ]);
  });

  it('marks a page never published as a draft, for those who edit there', () => {
    const extra = [
      page('p-changed', null, 'Changed', { draftChanges: true }),
      page('p-new', null, 'Never published', { publishedHead: null }),
    ];
    const drafts = (role: string) =>
      treeRows(garden(role, [], extra), null, '', library, UNNAMED, [])
        .filter((row) => row.draft)
        .map((row) => row.id);
    expect(drafts('editor')).toEqual(['p-new']);
    expect(drafts('reader')).toEqual([]);
  });
});
