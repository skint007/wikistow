// Search with the changes waiting on this device applied (#1312): the index
// shows its pages where the app's tree does (`asQueued`, `withQueued`).
import { describe, expect, it } from 'vite-plus/test';
import {
  FolderId,
  newFolderMetadata,
  PageId,
  queueOperations,
  RevisionId,
  searchOperations,
  SpaceId,
  type ClientContext,
} from '../src/index.ts';
import { meaningScan, type MeaningSource } from '../src/meaning-search/index.ts';

type Entry = queueOperations.QueueEntry;

const home = SpaceId.parse('home');
const work = SpaceId.parse('work');
const [recipes, soups, notes] = ['recipes', 'soups', 'notes'].map((id) => FolderId.parse(id)) as [
  FolderId,
  FolderId,
  FolderId,
];
const NAMES: Record<string, string> = { recipes: 'Recipes', soups: 'Soups', notes: 'Notes' };

const node = (id: string, parentId: FolderId | null) => ({
  id,
  parentId,
  permissionVersion: 1,
  position: null,
});
const named = (name: string) => ({
  head: 'm1',
  opened: { kind: 'current', metadata: newFolderMetadata(name) },
  region: { kind: 'owner' },
});
const folder = (id: FolderId, parentId: FolderId | null) => ({
  ...node(id, parentId),
  metadata: named(NAMES[id] ?? id),
});
/** Home as the device keeps it: Recipes, with Soups in it, and Notes. */
const tree = (pages: Record<string, FolderId | null>) => ({
  space: null,
  shares: [{ shareId: 'whole', rootId: null, role: 'owner', canPublish: true }],
  folders: [folder(recipes, null), folder(soups, recipes), folder(notes, null)],
  pages: Object.entries(pages).map(([id, parentId]) => ({
    ...node(id, parentId),
    draftHead: null,
    publishedHead: `${id}-r1`,
    draftChanges: false,
  })),
  agentActivity: null,
});
const PAGES = { bread: recipes, leek: soups, todo: notes, plain: null };
const context = (kept: unknown = tree(PAGES)) =>
  ({
    keptContent: { space: (id: SpaceId) => (kept && id === home ? { tree: kept } : undefined) },
  }) as unknown as ClientContext;

const doc = (id: string, folderIds: FolderId[], spaceId = home): searchOperations.SearchPage => ({
  spaceId,
  pageId: PageId.parse(id),
  revisionId: RevisionId.parse(`${id}-r1`),
  parentId: folderIds.at(-1) ?? null,
  folderIds,
  path: ['Home', ...folderIds.map((folderId) => NAMES[folderId] ?? null)],
  draft: false,
  unpublished: false,
});
function indexOf(docs: searchOperations.SearchPage[]) {
  const index = new searchOperations.PageIndex();
  for (const each of docs) index.add(each, { title: each.pageId, markdown: 'stock' });
  return index;
}
const index = indexOf([
  doc('bread', [recipes]),
  doc('leek', [recipes, soups]),
  doc('todo', [notes]),
  doc('plain', []),
  doc('elsewhere', [], work),
]);

let at = 0;
const waits = (entry: object) =>
  ({ spaceId: home, name: '', failure: null, at: ++at, ...entry }) as unknown as Entry;
const deleted = (id: string) => waits({ kind: 'delete', id, node: 'page' });
const moved = (id: string, parentId: FolderId | null, more: object = {}) =>
  waits({ kind: 'move', id, node: 'page', parentId, ...more });
const renamed = (id: FolderId, name: string, more: object = {}) =>
  waits({ kind: 'rename', id, changes: { name }, sending: null, ...more });

/** What a search finds, each page with its path. */
const found = (held: searchOperations.PageIndex) =>
  Object.fromEntries(held.search('stock').map((hit) => [hit.doc.pageId, hit.doc.path.join('/')]));
const search = (entries: Entry[], ctx = context(), of = index) =>
  found(searchOperations.asQueued(ctx, of, entries));

describe('search with the changes waiting on this device (#1312)', () => {
  const ALL = {
    bread: 'Home/Recipes',
    leek: 'Home/Recipes/Soups',
    todo: 'Home/Notes',
    plain: 'Home',
    elsewhere: 'Home',
  };

  it('is the index itself while nothing waiting changes where pages are', () => {
    const typed = waits({ kind: 'page', id: 'bread', newPage: null });
    expect(searchOperations.asQueued(context(), index, [])).toBe(index);
    expect(searchOperations.asQueued(context(), index, [typed])).toBe(index);
    // A folder with nothing in it renamed changes no page either.
    const empty = context({
      ...tree(PAGES),
      folders: [...tree(PAGES).folders, folder(work as never, null)],
    });
    expect(searchOperations.asQueued(empty, index, [renamed(work as never, 'New')])).toBe(index);
  });

  it('leaves out a page deleted here, and those under a folder deleted here', () => {
    const { bread: _bread, ...rest } = ALL;
    expect(search([deleted('bread')])).toEqual(rest);
    expect(search([deleted(recipes)])).toEqual({
      todo: 'Home/Notes',
      plain: 'Home',
      elsewhere: 'Home',
    });
    // The index it was read from still has them, for when the change is discarded.
    expect(found(index)).toEqual(ALL);
  });

  it('shows the path of what was moved or renamed here, with all that is in it', () => {
    expect(search([moved(soups, notes, { node: 'folder' }), renamed(notes, 'Ideas')])).toEqual({
      ...ALL,
      leek: 'Home/Ideas/Soups',
      todo: 'Home/Ideas',
    });
    expect(search([moved('plain', soups), renamed(recipes, 'Food')])).toEqual({
      ...ALL,
      bread: 'Home/Food',
      leek: 'Home/Food/Soups',
      plain: 'Home/Food/Soups',
    });
    // Into a folder made here, which the server doesn't have.
    const made = FolderId.parse('made');
    const making = waits({
      kind: 'folder',
      id: made,
      parentId: notes,
      metadata: newFolderMetadata('Made'),
      head: 'm1',
    });
    expect(search([making, moved('bread', made)])).toEqual({ ...ALL, bread: 'Home/Notes/Made' });
  });

  it('follows a move and a delete together, as the tree does', () => {
    // Moved out of a folder then deleted, and into one.
    const { leek: _leek, todo: _todo, ...left } = ALL;
    expect(search([moved('bread', notes), moved('todo', soups), deleted(recipes)])).toEqual({
      ...left,
      bread: 'Home/Notes',
    });
  });

  it('shows what the server has of a move or rename that stopped', () => {
    const failure = { kind: 'conflict' };
    expect(search([moved('bread', notes, { failure }), renamed(notes, 'X', { failure })])).toEqual(
      ALL,
    );
  });

  it('takes the index’s word for a page the tree kept has elsewhere, or not at all', () => {
    // Someone moved Todo out of Recipes, and made New there, since the tree was kept.
    const { todo: _todo, ...others } = PAGES;
    const behind = context(tree({ ...others, todo: recipes }));
    const newer = indexOf([doc('todo', [notes]), doc('new', [recipes])]);
    expect(search([deleted(recipes)], behind, newer)).toEqual({ todo: 'Home/Notes' });
    expect(search([renamed(recipes, 'Food')], behind, newer)).toEqual({
      todo: 'Home/Notes',
      new: 'Home/Food',
    });
  });

  it('applies a change over where the index has things, when the tree kept is behind it', () => {
    // Someone moved Todo from Recipes to Notes since the tree was kept, as
    // this device queued a move of it to Soups.
    const behind = context(tree({ ...PAGES, todo: recipes }));
    const move = moved('todo', soups);
    expect(search([move], behind)).toEqual({ ...ALL, todo: 'Home/Recipes/Soups' });
    expect(search([move, deleted(soups)], behind)['todo']).toBeUndefined();

    // Someone moved Soups from Recipes into Notes, renamed since.
    const elsewhere = indexOf([
      { ...doc('leek', [notes, soups]), path: ['Home', 'Ideas', 'Soups'] },
      doc('bread', [recipes]),
    ]);
    const all = { leek: 'Home/Ideas/Soups', bread: 'Home/Recipes' };
    expect(search([deleted(notes)], context(), elsewhere)).toEqual({ bread: all.bread });
    expect(search([deleted(recipes)], context(), elsewhere)).toEqual({ leek: all.leek });
    expect(search([renamed(soups, 'Stews')], context(), elsewhere)).toEqual({
      ...all,
      leek: 'Home/Ideas/Stews',
    });
    // One in a folder the tree kept doesn't have at all.
    const made = FolderId.parse('made');
    const newer = indexOf([{ ...doc('new', [recipes, made]), path: ['Home', 'Recipes', 'Made'] }]);
    expect(search([moved(made, notes, { node: 'folder' })], context(), newer)).toEqual({
      new: 'Home/Notes/Made',
    });
  });

  it('leaves out what was deleted in a space whose tree isn’t kept', () => {
    expect(Object.keys(search([deleted('plain'), deleted(soups)], context(null)))).toEqual([
      'bread',
      'elsewhere',
      'todo',
    ]);
  });

  it('finds by meaning only what the index given shows, and where it shows it', () => {
    const queued = searchOperations.asQueued(context(), index, [
      deleted('bread'),
      renamed(notes, 'Ideas'),
    ]);
    // A source that follows the index as built, as the queue of vectors does.
    const source = {
      nearest: (
        _index: unknown,
        _vector: unknown,
        limit: number,
        include: (entry: searchOperations.IndexedEntry) => boolean,
      ) =>
        index
          .pages()
          .filter(({ doc: { spaceId, pageId } }) => include(index.page(spaceId, pageId)!))
          .slice(0, limit)
          .map((page) => ({ ...page.doc, page, passage: {}, current: true, score: 1 })),
    } as unknown as MeaningSource;
    const hits = meaningScan(source, queued, [1], ({ spaceId }) => spaceId === home)(10);
    expect(hits.map(({ page }) => page.doc.path.join('/')).sort()).toEqual([
      'Home',
      'Home/Ideas',
      'Home/Recipes/Soups',
    ]);
  });
});
