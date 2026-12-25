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
/** Home as listed: Recipes, with Soups in it, and Notes. */
const HOME = [folder(recipes, null), folder(soups, recipes), folder(notes, null)];
const tree = (folders: unknown[] = HOME) =>
  ({
    space: null,
    shares: [{ shareId: 'whole', rootId: null, role: 'owner', canPublish: true }],
    folders,
  }) as unknown as searchOperations.IndexedTree;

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
function indexOf(docs: searchOperations.SearchPage[], listed = tree()) {
  const index = new searchOperations.PageIndex();
  index.addTree(home, listed);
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
const search = (entries: Entry[], of = index) => found(searchOperations.asQueued(of, entries));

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
    expect(searchOperations.asQueued(index, [])).toBe(index);
    expect(searchOperations.asQueued(index, [typed])).toBe(index);
    // A folder with nothing in it renamed changes no page either.
    const bare = FolderId.parse('bare');
    const more = indexOf([doc('bread', [recipes])], tree([...HOME, folder(bare, null)]));
    expect(searchOperations.asQueued(more, [renamed(bare, 'New')])).toBe(more);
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

  it('follows its space’s folders as listed again, one with no page in it too', () => {
    // A folder made here landed, as a move into it and a delete of the page's old one wait.
    const made = FolderId.parse('made');
    const waiting = [moved('bread', made), deleted(recipes)];
    const { bread: _bread, leek: _leek, ...left } = ALL;
    expect(search(waiting)).toEqual(left);
    const again = (folders: unknown[]) =>
      index.with(
        index.pages().flatMap(({ doc: held }) => (held.spaceId === home ? [[held] as const] : [])),
        { spaces: [home], trees: new Map([[home, tree(folders)]]) },
      );
    // Listed with the same folders, it is the same index.
    expect(again([...HOME])).toBe(index);
    const listed = again([...HOME, { ...folder(made, notes), metadata: named('Made') }]);
    expect(listed).not.toBe(index);
    expect(found(listed)).toEqual(ALL);
    expect(search(waiting, listed)).toEqual({ ...left, bread: 'Home/Notes/Made' });
    // Changes to its pages alone, or from it, keep the folders; a space gone takes its own.
    const shown = searchOperations.asQueued(listed, waiting);
    expect(
      [listed.without(({ doc: held }) => held.pageId === 'todo'), shown].map((each) =>
        each.tree(home)?.folders.map(({ id }) => id as string),
      ),
    ).toEqual([
      ['recipes', 'soups', 'notes', 'made'],
      ['recipes', 'soups', 'notes', 'made'],
    ]);
    expect(listed.with([], { spaces: [home], trees: new Map() }).tree(home)).toBeUndefined();
  });

  it('finds by meaning only what the index given shows, and where it shows it', () => {
    const queued = searchOperations.asQueued(index, [deleted('bread'), renamed(notes, 'Ideas')]);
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

describe('a space listed again', () => {
  const again = (listed: searchOperations.IndexedTree) =>
    index.with([], { spaces: [], trees: new Map([[home, listed]]) });

  it('is the same index whatever order its folders and shares come in', () => {
    const shares = ['whole', 'soups'].map((shareId) => ({ shareId, rootId: null, role: 'owner' }));
    const listed = { ...tree(), shares } as unknown as searchOperations.IndexedTree;
    const held = again(listed);
    const turned = { ...tree(HOME.toReversed()), shares: shares.toReversed() };
    expect(
      held.with([], {
        spaces: [],
        trees: new Map([[home, turned as unknown as searchOperations.IndexedTree]]),
      }),
    ).toBe(held);
  });

  it('is another once a folder is renamed or moved', () => {
    const [first, second, third] = HOME;
    expect(again(tree([first, second, { ...third, metadata: named('Ideas') }]))).not.toBe(index);
    expect(again(tree([first, { ...second, parentId: null }, third]))).not.toBe(index);
  });
});
