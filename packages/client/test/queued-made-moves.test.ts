import { describe, expect, it } from 'vite-plus/test';
import { folderSymbolChange, queueOperations, SpaceId } from '../src/index.ts';

// A folder or page made offline whose request may have landed waits for a
// move in a move entry (`OfflineQueue.move`): the tree shows it where that
// puts it, as what is made in it goes there too (#1292).
type Tree = Parameters<typeof queueOperations.withQueued>[0];
type Entry = queueOperations.QueueEntry;

const spaceId = SpaceId.parse('space');
const tree = {
  space: null,
  shares: [],
  folders: [{ id: 'there', parentId: null, permissionVersion: 1, position: null, metadata: null }],
  pages: [],
  agentActivity: null,
} as unknown as Tree;
const made = {
  kind: 'folder',
  id: 'made',
  spaceId,
  parentId: null,
  metadata: { format: { major: 1, minor: 0 }, name: 'Made', extensions: {} },
  head: 'm1',
  tried: true,
  failure: null,
  at: 1,
} as unknown as Entry;
const page = {
  kind: 'page',
  id: 'page',
  spaceId,
  newPage: { parentId: null, revisionId: 'r1' },
  basedOn: null,
  region: null,
  payload: { title: 'Page', markdown: '', extensions: {}, attachments: [] },
  version: 1,
  sending: {
    revisionId: 'r1',
    version: 1,
    payload: { title: 'Page', markdown: '', extensions: {}, attachments: [] },
    partial: false,
  },
  picks: {},
  failure: null,
  at: 2,
} as unknown as Entry;
const move = (id: string, failure: Entry['failure'] = null, at = 3) =>
  ({
    kind: 'move',
    id,
    node: id === 'page' ? 'page' : 'folder',
    spaceId,
    name: id,
    parentId: 'there',
    failure,
    at,
  }) as unknown as Entry;

const parentOf = (shown: Tree, id: string) =>
  [...shown.folders, ...shown.pages].find((node) => node.id === id)?.parentId;

describe('withQueued and a move of what was made offline', () => {
  it('shows a folder or page made offline where its move waiting puts it', () => {
    const shown = queueOperations.withQueued(tree, spaceId, [
      made,
      page,
      move('made'),
      move('page', null, 4),
    ]);
    expect(parentOf(shown, 'made')).toBe('there');
    expect(parentOf(shown, 'page')).toBe('there');
  });

  it('shows one whose move stopped where it is made', () => {
    const shown = queueOperations.withQueued(tree, spaceId, [made, move('made', { kind: 'gone' })]);
    expect(parentOf(shown, 'made')).toBeNull();
  });

  it('shows one moved to the top there', () => {
    const inThere = { ...made, parentId: 'there' } as Entry;
    const top = { ...move('made'), parentId: null } as Entry;
    expect(parentOf(queueOperations.withQueued(tree, spaceId, [inThere, top]), 'made')).toBeNull();
  });

  it('lets go of the move that closes a loop, as the server refuses it, and keeps the rest', () => {
    // `there` moved into `made`, which is made in `there`: refused when
    // sent, as nothing moves into itself. What is in either, and what is
    // beside them, shows where it is.
    const inThere = { ...made, parentId: 'there' } as Entry;
    const loop = { ...move('there'), parentId: 'made' } as Entry;
    const withChild = {
      ...tree,
      folders: [
        ...tree.folders,
        { id: 'child', parentId: 'there', permissionVersion: 1, position: null, metadata: null },
        { id: 'beside', parentId: null, permissionVersion: 1, position: null, metadata: null },
      ],
    } as unknown as Tree;
    const shown = queueOperations.withQueued(withChild, spaceId, [inThere, loop]);
    expect(Object.fromEntries(shown.folders.map((folder) => [folder.id, folder.parentId]))).toEqual(
      { there: null, child: 'there', beside: null, made: 'there' },
    );
  });

  it('starts one the server lists from where it has it now, not where it was made', () => {
    // `a` made at the top, its answer lost, and moved under `d` since by
    // another device. Then `d` moved into `f`, made offline, and `f` into
    // `a`: sent in turn, the second is refused, as `a` is in `f` by then.
    const a = { ...made, id: 'a', parentId: null } as Entry;
    const f = { ...made, id: 'f', parentId: null, at: 2 } as Entry;
    const listed = {
      ...tree,
      folders: [
        { id: 'd', parentId: null, permissionVersion: 1, position: null, metadata: null },
        { id: 'a', parentId: 'd', permissionVersion: 1, position: null, metadata: null },
      ],
    } as unknown as Tree;
    const shown = queueOperations.withQueued(listed, spaceId, [
      a,
      f,
      { ...move('d', null, 3), parentId: 'f' } as Entry,
      { ...move('f', null, 4), parentId: 'a' } as Entry,
    ]);
    expect(Object.fromEntries(shown.folders.map((folder) => [folder.id, folder.parentId]))).toEqual(
      { d: 'f', a: 'd', f: null },
    );
  });

  it('lets go of a move that closes a loop as it goes, though a later move opens it again', () => {
    // `f` made in `d`, then `d` moved into `f`: refused as it goes, as `f`
    // is in `d` then. Then `f` moved to the top: both end at the top.
    const listed = {
      ...tree,
      folders: [
        { id: 'd', parentId: null, permissionVersion: 1, position: null, metadata: null },
        { id: 'x', parentId: null, permissionVersion: 1, position: null, metadata: null },
      ],
    } as unknown as Tree;
    const shown = queueOperations.withQueued(listed, spaceId, [
      { ...made, id: 'f', parentId: 'd' } as Entry,
      { ...move('d', null, 3), parentId: 'f' } as Entry,
      { ...move('f', null, 4), parentId: null } as Entry,
    ]);
    expect(Object.fromEntries(shown.folders.map((folder) => [folder.id, folder.parentId]))).toEqual(
      { d: null, x: null, f: null },
    );
  });

  it('places by an order only what is in its folder as it goes, as `#sendOrder` does', () => {
    // An order of `there` that names `made`, from before its move there
    // was replaced by one to the top and back with no place: last there.
    const order = {
      kind: 'order',
      id: 'there',
      spaceId,
      parentId: 'there',
      name: 'there',
      positions: { made: 'a0' },
      failure: null,
      at: 2,
    } as unknown as Entry;
    const shown = queueOperations.withQueued(tree, spaceId, [made, order, move('made', null, 3)]);
    expect(shown.folders.find((folder) => folder.id === 'made')).toMatchObject({
      parentId: 'there',
      position: null,
    });
    // One there as it goes takes its place.
    const after = { ...order, at: 4 } as Entry;
    const placed = queueOperations.withQueued(tree, spaceId, [made, move('made', null, 3), after]);
    expect(placed.folders.find((folder) => folder.id === 'made')?.position).toBe('a0');
  });

  it('leaves where it is one whose move now crosses into a share, as the sender stops it', () => {
    // `there` shared by another device since the move was queued.
    const shared = {
      ...tree,
      shares: [{ spaceId, shareId: 'share-there', rootId: 'there' }],
    } as unknown as Tree;
    const shown = queueOperations.withQueued(shared, spaceId, [made, move('made')]);
    expect(parentOf(shown, 'made')).toBeNull();
    // A share root keeps its own share wherever it goes: it moves.
    const root = {
      ...shared,
      folders: [
        ...shared.folders,
        { id: 'top', parentId: null, permissionVersion: 1, position: null, metadata: null },
      ],
      shares: [{ spaceId, shareId: 'share-top', rootId: 'top' }],
    } as unknown as Tree;
    const moved = queueOperations.withQueued(root, spaceId, [move('top')]);
    expect(parentOf(moved, 'top')).toBe('there');
  });

  it('puts one made offline where its move waiting places it, as the sender does', () => {
    const at = (position?: string) =>
      ({ ...move('page', null, 4), ...(position !== undefined && { position }) }) as Entry;
    const positionOf = (shown: Tree) => shown.pages.find((node) => node.id === 'page')?.position;
    expect(positionOf(queueOperations.withQueued(tree, spaceId, [page, at('a0V')]))).toBe('a0V');
    expect(positionOf(queueOperations.withQueued(tree, spaceId, [page, at()]))).toBeNull();
    const folder = queueOperations
      .withQueued(tree, spaceId, [made, { ...move('made'), position: 'a1' } as Entry])
      .folders.find((node) => node.id === 'made');
    expect(folder?.position).toBe('a1');
  });

  it('names one the server lists, made offline and renamed since, as its entry does', () => {
    const listed = {
      ...tree,
      folders: [
        ...tree.folders,
        {
          id: 'made',
          parentId: null,
          permissionVersion: 1,
          position: null,
          metadata: {
            head: 'm0',
            opened: {
              kind: 'current',
              metadata: { format: { major: 1, minor: 0 }, name: 'Old', extensions: {} },
            },
            region: { kind: 'owner' },
          },
        },
      ],
    } as unknown as Tree;
    const shown = queueOperations.withQueued(listed, spaceId, [made]);
    const metadata = shown.folders.find((folder) => folder.id === 'made')?.metadata;
    expect(metadata?.opened.kind === 'current' && metadata.opened.metadata.name).toBe('Made');
  });

  it('keeps what the server holds that the entry leaves, as its rename is sent on top of it', () => {
    // Another device gave it a book since; the entry's rename keeps it.
    const book = folderSymbolChange('book');
    const listed = {
      ...tree,
      folders: [
        {
          id: 'made',
          parentId: null,
          permissionVersion: 1,
          position: null,
          metadata: {
            head: 'm0',
            opened: {
              kind: 'current',
              metadata: { format: { major: 1, minor: 0 }, name: 'Old', extensions: book },
            },
            region: { kind: 'owner' },
          },
        },
      ],
    } as unknown as Tree;
    const shown = queueOperations.withQueued(listed, spaceId, [made]);
    const metadata = shown.folders.find((folder) => folder.id === 'made')?.metadata;
    expect(metadata?.opened.kind === 'current' && metadata.opened.metadata).toMatchObject({
      name: 'Made',
      extensions: book,
    });
  });
});
