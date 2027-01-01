import { describe, expect, it } from 'vite-plus/test';
import { FolderId, inTreeOrder, PageId, queueOperations, SpaceId } from '../src/index.ts';

// A space's tree, with what the queue shows of a folder's order changed offline (#400).
type Tree = Parameters<typeof queueOperations.withQueued>[0];

const spaceId = SpaceId.parse('space');
const folder = FolderId.parse('folder');
const page = (id: string, position: string | null) => ({
  id: PageId.parse(id),
  parentId: folder,
  permissionVersion: 1,
  draftHead: null,
  publishedHead: null,
  draftChanges: false,
  position,
  title: id,
  emoji: null,
  icon: null,
  symbol: null,
  region: null,
});
const tree = {
  space: null,
  shares: [],
  folders: [{ id: folder, parentId: null, permissionVersion: 1, position: null, metadata: null }],
  pages: [page('a', 'a0'), page('b', 'a1')],
  agentActivity: null,
} as unknown as Tree;

const order = (positions: Record<string, string | null>, at: number) =>
  ({
    kind: 'order',
    id: folder,
    spaceId,
    parentId: folder,
    name: 'Folder',
    positions,
    failure: null,
    at,
  }) as queueOperations.QueueEntry;

const move = (position: string, at: number) =>
  ({
    kind: 'move',
    id: PageId.parse('a'),
    node: 'page',
    spaceId,
    name: 'a',
    parentId: folder,
    position,
    failure: null,
    at,
  }) as queueOperations.QueueEntry;

const positionOf = (shown: Tree, id: string) => shown.pages.find((p) => p.id === id)?.position;

describe('withQueued and a folder’s order', () => {
  it('shows the positions an order waiting there gives', () => {
    const shown = queueOperations.withQueued(tree, spaceId, [order({ a: 'a2' }, 1)]);
    expect(positionOf(shown, 'a')).toBe('a2');
    expect(positionOf(shown, 'b')).toBe('a1');
  });

  it('shows where a later drop put it, over an earlier order', () => {
    const shown = queueOperations.withQueued(tree, spaceId, [order({ a: 'a2' }, 1), move('a3', 2)]);
    expect(positionOf(shown, 'a')).toBe('a3');
  });

  it('shows a later order over an earlier drop', () => {
    const shown = queueOperations.withQueued(tree, spaceId, [move('a3', 1), order({ a: 'a2' }, 2)]);
    expect(positionOf(shown, 'a')).toBe('a2');
  });

  it('shows a move in with no place given last, with no key a reorder would keep', () => {
    const elsewhere = {
      ...tree,
      folders: [...tree.folders, { ...tree.folders[0]!, id: FolderId.parse('other') }],
      pages: [...tree.pages, { ...page('x', 'a9'), parentId: FolderId.parse('other') }],
    } as unknown as Tree;
    const inbound = {
      kind: 'move',
      id: PageId.parse('x'),
      node: 'page',
      spaceId,
      name: 'x',
      parentId: folder,
      failure: null,
      at: 2,
    } as queueOperations.QueueEntry;
    const shown = queueOperations.withQueued(elsewhere, spaceId, [order({ a: 'a5' }, 1), inbound]);
    expect(positionOf(shown, 'x')).toBeNull();
    const listed = inTreeOrder(
      shown.pages
        .filter((p) => p.parentId === folder)
        .map((p) => ({ id: p.id, kind: 'page' as const, position: p.position, label: p.id })),
    ).map((p) => p.id);
    expect(listed.at(-1)).toBe('x');
  });
});

// A folder and a page in `folder` that may be on the server already, as the
// connection dropped while they were made, each moved since (#1962).
describe('withQueued and a move of what may not have been made', () => {
  const plans = FolderId.parse('plans');
  const withPlans = {
    ...tree,
    space: { id: spaceId, role: 'owner' },
    folders: [...tree.folders, { ...tree.folders[0]!, id: plans }],
  } as unknown as Tree;
  // `folder`, deleted elsewhere since.
  const withoutFolder = {
    ...withPlans,
    folders: withPlans.folders.filter(({ id }) => id !== folder),
    pages: [],
  } as unknown as Tree;
  const payload = {
    format: { major: 1, minor: 0 },
    title: 'Lisbon',
    markdown: '',
    attachments: [],
    extensions: {},
  };
  const common = { spaceId, failure: null, at: 1 };
  const made = {
    folder: {
      ...common,
      kind: 'folder',
      id: FolderId.parse('trip'),
      parentId: folder,
      metadata: { format: { major: 1, minor: 0 }, name: 'Trip', extensions: {} },
      head: 'h1',
      tried: true,
    },
    page: {
      ...common,
      kind: 'page',
      id: PageId.parse('lisbon'),
      newPage: { parentId: folder, revisionId: 'r1' },
      basedOn: null,
      payload,
      sending: { revisionId: 'r1', version: 1, payload, partial: false },
    },
  } as unknown as Record<'folder' | 'page', queueOperations.QueueEntry>;
  const moved = (node: 'folder' | 'page', to: FolderId | null, more = {}) =>
    ({
      ...common,
      kind: 'move',
      id: made[node].id,
      node,
      name: 'Moved',
      parentId: to,
      at: 2,
      ...more,
    }) as queueOperations.QueueEntry;
  const find = (shown: Tree, id: string) =>
    [...shown.folders, ...shown.pages].filter((node) => node.id === id);

  for (const node of ['folder', 'page'] as const) {
    const { id } = made[node];

    it(`shows a ${node} where it was moved, in its place there`, () => {
      const top = queueOperations.withQueued(withPlans, spaceId, [
        made[node],
        moved(node, null, { position: 'a4' }),
      ]);
      expect(find(top, id)).toMatchObject([{ parentId: null, position: 'a4' }]);
      const inPlans = queueOperations.withQueued(withPlans, spaceId, [
        made[node],
        moved(node, plans),
      ]);
      expect(find(inPlans, id)).toMatchObject([{ parentId: plans, position: null }]);
    });

    it(`shows a ${node} where it was moved, out of a folder deleted since`, () => {
      const shown = queueOperations.withQueued(withoutFolder, spaceId, [
        made[node],
        moved(node, plans),
      ]);
      expect(find(shown, id)).toMatchObject([{ parentId: plans }]);
    });

    it(`shows who can read a ${node} by where it was moved`, () => {
      const share = { shareId: 'share', rootId: plans, spaceId };
      const shared = { ...withPlans, shares: [share] } as unknown as Tree;
      const shown = queueOperations.withQueued(shared, spaceId, [made[node], moved(node, plans)]);
      const [found] = find(shown, id);
      const region = found && ('region' in found ? found.region : found.metadata?.region);
      expect(region).toMatchObject({ kind: 'share', shareId: 'share' });
    });

    it(`shows a ${node} moved out of a folder whose delete waits`, () => {
      const trash = {
        ...common,
        kind: 'delete',
        id: folder,
        node: 'folder',
        name: 'Folder',
        at: 3,
      };
      const shown = queueOperations.withQueued(withPlans, spaceId, [
        made[node],
        moved(node, plans),
        trash as queueOperations.QueueEntry,
      ]);
      expect(find(shown, folder)).toEqual([]);
      expect(find(shown, id)).toMatchObject([{ parentId: plans }]);
    });

    it(`shows a ${node} where it was made while its move stopped, or goes nowhere the tree has`, () => {
      for (const move of [
        moved(node, plans, { failure: { kind: 'gone' } }),
        moved(node, FolderId.parse('unknown')),
      ]) {
        const shown = queueOperations.withQueued(withPlans, spaceId, [made[node], move]);
        expect(find(shown, id)).toMatchObject([{ parentId: folder }]);
      }
    });
  }

  it('shows what was made in a folder with it, where it was moved', () => {
    const inside = {
      ...made.page,
      newPage: { parentId: made.folder.id, revisionId: 'r1' },
      sending: null,
    } as queueOperations.QueueEntry;
    const shown = queueOperations.withQueued(withoutFolder, spaceId, [
      made.folder,
      inside,
      moved('folder', plans),
    ]);
    expect(find(shown, made.folder.id)).toMatchObject([{ parentId: plans }]);
    expect(find(shown, inside.id)).toMatchObject([{ parentId: made.folder.id }]);
  });

  it('shows folders moved into each other, the later move left out', () => {
    const other = { ...made.folder, id: FolderId.parse('other') } as queueOperations.QueueEntry;
    const shown = queueOperations.withQueued(withPlans, spaceId, [
      made.folder,
      other,
      moved('folder', FolderId.parse('other')),
      { ...moved('folder', FolderId.parse('trip'), { at: 3 }), id: other.id } as never,
    ]);
    expect(find(shown, made.folder.id)).toMatchObject([{ parentId: other.id }]);
    expect(find(shown, other.id)).toMatchObject([{ parentId: folder }]);
  });
});

describe('withQueued and a draft changed offline', () => {
  // Listed as a discard left it: the publication restored, on the server's word (#978).
  const restored = {
    ...tree,
    pages: [
      {
        ...page('a', null),
        draftHead: 'd1',
        publishedHead: 'p1',
        draftChanges: true,
        draftRestored: true,
        region: { kind: 'owner' },
      },
    ],
  } as unknown as Tree;
  const draft = {
    kind: 'page',
    id: PageId.parse('a'),
    spaceId,
    payload: {
      format: { major: 1, minor: 0 },
      title: 'Changed',
      markdown: 'changed',
      attachments: [],
      extensions: {},
    },
    failure: null,
    at: 1,
  } as unknown as queueOperations.QueueEntry;

  it('shows its change, whatever the server said of the draft before', () => {
    const [shown] = queueOperations.withQueued(restored, spaceId, [draft]).pages;
    expect(shown).toMatchObject({ title: 'Changed', draftChanges: true, draftRestored: false });
  });

  it('adds nothing to a tree listed without it', () => {
    const [listed] = restored.pages;
    if (!listed) throw new Error('expected the page');
    const { draftRestored: _, ...plain } = listed;
    const [shown] = queueOperations.withQueued({ ...restored, pages: [plain] }, spaceId, [
      draft,
    ]).pages;
    expect(shown).not.toHaveProperty('draftRestored');
  });
});

describe('withQueued and a waiting move that would loop', () => {
  const named = (id: string, parentId: string | null) => ({
    ...tree.folders[0]!,
    id: FolderId.parse(id),
    parentId: parentId === null ? null : FolderId.parse(parentId),
  });
  const treeOf = (...folders: ReturnType<typeof named>[]) =>
    ({ ...tree, folders, pages: [{ ...page('in-a', null), parentId: 'a' }] }) as unknown as Tree;
  const moveTo = (id: string, parentId: string | null, at: number) =>
    ({
      kind: 'move',
      id: FolderId.parse(id),
      node: 'folder',
      spaceId,
      name: id,
      parentId: parentId === null ? null : FolderId.parse(parentId),
      failure: null,
      at,
    }) as queueOperations.QueueEntry;
  const placesOf = (shown: Tree) =>
    Object.fromEntries([...shown.folders, ...shown.pages].map((node) => [node.id, node.parentId]));

  it('keeps the server’s place for a folder whose destination went inside it meanwhile', () => {
    const loaded = treeOf(named('a', null), named('b', 'a'));
    const shown = queueOperations.withQueued(loaded, spaceId, [moveTo('a', 'b', 1)]);
    expect(placesOf(shown)).toEqual({ a: null, b: 'a', 'in-a': 'a' });
  });

  it('keeps it where the destination is deeper inside, and shows the other moves', () => {
    const loaded = treeOf(named('a', null), named('b', 'a'), named('c', 'b'), named('d', null));
    const shown = queueOperations.withQueued(loaded, spaceId, [
      moveTo('a', 'c', 1),
      moveTo('d', 'a', 2),
    ]);
    expect(placesOf(shown)).toEqual({ a: null, b: 'a', c: 'b', d: 'a', 'in-a': 'a' });
  });

  it('shows a move into a folder an earlier waiting move took out of it', () => {
    const loaded = treeOf(named('a', null), named('b', 'a'));
    const shown = queueOperations.withQueued(loaded, spaceId, [
      moveTo('b', null, 1),
      moveTo('a', 'b', 2),
    ]);
    expect(placesOf(shown)).toEqual({ a: 'b', b: null, 'in-a': 'a' });
  });

  const madeIn = (id: string, parentId: string | null, at: number) =>
    ({
      kind: 'folder',
      id: FolderId.parse(id),
      spaceId,
      parentId: parentId === null ? null : FolderId.parse(parentId),
      metadata: { name: id },
      head: `${id}-name`,
      failure: null,
      at,
    }) as unknown as queueOperations.QueueEntry;

  it('shows a move that goes only after the folders made offline above it are made', () => {
    // `b` leaves `a` first, as `a` waits for `f`, and `f` for `g`, made last.
    const loaded = treeOf(named('a', null), named('b', 'a'));
    const shown = queueOperations.withQueued(loaded, spaceId, [
      madeIn('f', 'g', 1),
      moveTo('a', 'f', 2),
      moveTo('b', null, 3),
      madeIn('g', 'b', 4),
    ]);
    expect(placesOf(shown)).toEqual({ a: 'f', b: null, f: 'g', g: 'b', 'in-a': 'a' });
  });

  it('shows the rest of the tree beside folders made offline that went into each other', () => {
    // As two tabs that each moved one of them leave them (#1547).
    const loaded = treeOf(named('a', null), named('c', null));
    const shown = queueOperations.withQueued(loaded, spaceId, [
      moveTo('c', 'y', 1),
      madeIn('x', 'y', 2),
      madeIn('y', 'x', 3),
      madeIn('z', 'a', 4),
    ]);
    expect(placesOf(shown)).toEqual({ a: null, c: null, z: 'a', 'in-a': 'a' });
  });

  it('puts back the later of two moves into each other, as two tabs can leave them', () => {
    const loaded = treeOf(named('a', null), named('b', null));
    const shown = queueOperations.withQueued(loaded, spaceId, [
      moveTo('a', 'b', 1),
      moveTo('b', 'a', 2),
    ]);
    expect(placesOf(shown)).toEqual({ a: 'b', b: null, 'in-a': 'a' });
  });

  it('shows a move that fits once another is put back', () => {
    // Another device put both destinations inside `a`.
    const loaded = treeOf(named('a', null), named('b', 'a'), named('c', 'a'));
    const shown = queueOperations.withQueued(loaded, spaceId, [
      moveTo('a', 'b', 1),
      moveTo('b', 'c', 2),
    ]);
    expect(placesOf(shown)).toEqual({ a: null, b: 'c', c: 'a', 'in-a': 'a' });
  });

  it('tries a move again once a later one that fits made room for it', () => {
    // Another device put `b` inside `a`, and `d` inside `c`: `a` fits only once `b` left it.
    const loaded = treeOf(named('a', null), named('b', 'a'), named('c', null), named('d', 'c'));
    const shown = queueOperations.withQueued(loaded, spaceId, [
      moveTo('a', 'b', 1),
      moveTo('b', 'c', 2),
      moveTo('c', 'd', 3),
    ]);
    expect(placesOf(shown)).toEqual({ a: 'b', b: 'c', c: null, d: 'c', 'in-a': 'a' });
  });

  it('shows a move into a folder whose own move went into a loop', () => {
    const loaded = treeOf(named('a', null), named('c', null));
    const shown = queueOperations.withQueued(loaded, spaceId, [
      madeIn('x', 'y', 1),
      madeIn('y', 'x', 2),
      moveTo('a', 'x', 3),
      moveTo('c', 'a', 4),
    ]);
    expect(placesOf(shown)).toEqual({ a: null, c: 'a', 'in-a': 'a' });
  });

  it('shows a move into a folder made offline that was refused, in one moved out since', () => {
    const loaded = treeOf(named('a', null), named('b', 'a'), named('c', null));
    const refused = { ...madeIn('f', 'b', 1), failure: { kind: 'refused', message: 'Later' } };
    const shown = queueOperations.withQueued(loaded, spaceId, [
      refused as queueOperations.QueueEntry,
      moveTo('a', 'f', 2),
      moveTo('b', 'c', 3),
    ]);
    expect(placesOf(shown)).toEqual({ a: 'f', b: 'c', c: null, f: 'b', 'in-a': 'a' });
  });

  it('shows the rest of a tree the server gives with a loop in it', () => {
    const loaded = treeOf(named('a', null), named('b', 'c'), named('c', 'b'));
    const shown = queueOperations.withQueued(loaded, spaceId, [
      moveTo('a', 'b', 1),
      madeIn('d', null, 2),
    ]);
    expect(placesOf(shown)).toEqual({ a: null, b: 'c', c: 'b', d: null, 'in-a': 'a' });
  });

  it('ends on a tree the server gives with a loop in it', () => {
    const loaded = treeOf(named('a', null), named('b', 'c'), named('c', 'b'));
    const shown = queueOperations.withQueued(loaded, spaceId, [
      moveTo('a', 'b', 1),
      moveTo('c', null, 2),
    ]);
    expect(placesOf(shown)).toEqual({ a: 'b', b: 'c', c: null, 'in-a': 'a' });
  });

  it('leaves out a folder deleted here with what is in it, and shows both once that stopped (#1535)', () => {
    const loaded = treeOf(named('a', null), named('b', 'a'), named('c', null));
    const remove = (failure: unknown) =>
      ({
        kind: 'delete',
        id: FolderId.parse('a'),
        node: 'folder',
        spaceId,
        name: 'a',
        failure,
        at: 1,
      }) as queueOperations.QueueEntry;
    expect(placesOf(queueOperations.withQueued(loaded, spaceId, [remove(null)]))).toEqual({
      c: null,
    });
    const stopped = remove({ kind: 'refused', message: 'Still in it' });
    expect(placesOf(queueOperations.withQueued(loaded, spaceId, [stopped]))).toEqual({
      a: null,
      b: 'a',
      c: null,
      'in-a': 'a',
    });
  });

  it('keeps the server’s place for a folder made offline that the server has already', () => {
    // Made in `b`, its answer lost, then someone moved it to the top, and `b` into it.
    const made = {
      kind: 'folder',
      id: FolderId.parse('a'),
      spaceId,
      parentId: FolderId.parse('b'),
      tried: true,
      failure: null,
      at: 1,
    } as unknown as queueOperations.QueueEntry;
    const loaded = treeOf(named('a', null), named('b', 'a'));
    const shown = queueOperations.withQueued(loaded, spaceId, [made]);
    expect(placesOf(shown)).toEqual({ a: null, b: 'a', 'in-a': 'a' });
  });
});
