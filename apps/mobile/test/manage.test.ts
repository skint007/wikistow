import { describe, expect, it } from 'vite-plus/test';
import {
  canStep,
  nodeName,
  deleteKind,
  stoppedFolders,
  editsAt,
  importsAt,
  moveDestinations,
  moveRoute,
  offeredFor,
  ordersAt,
  renameWay,
  spaceWaitsIn,
  topTransfers,
  waitingFor,
  type Node,
} from '../src/manage.ts';
import type { Tree } from '../src/pages.ts';

const named = (name: string) => ({
  head: 'm1',
  opened: { kind: 'current', metadata: { format: { major: 1, minor: 0 }, name, extensions: {} } },
  region: { kind: 'owner' },
});
const folder = (id: string, name: string | null, parentId: string | null = null) => ({
  id,
  parentId,
  permissionVersion: 0,
  position: null,
  metadata: name === null ? null : named(name),
});
const page = (id: string, parentId: string | null = null) => ({
  id,
  parentId,
  permissionVersion: 0,
  position: null,
  draftHead: 'r1',
  publishedHead: null,
  draftChanges: false,
  title: id,
  emoji: null,
});
type Role = 'reader' | 'editor' | 'owner';
const tree = ({
  role = 'owner' as Role | null,
  spaceName = 'Home' as string | null,
  shares = [] as { shareId: string; rootId: string | null; role: Role; canPublish?: boolean }[],
  folders = [] as object[],
  pages = [] as object[],
}): Tree =>
  ({
    space:
      role === null
        ? null
        : {
            id: 's1',
            role,
            canPublish: true,
            permissionVersion: 0,
            metadata: spaceName === null ? null : named(spaceName),
          },
    shares: shares.map((share) => ({ spaceId: 's1', canPublish: true, ...share })),
    folders,
    pages,
    agentActivity: null,
  }) as unknown as Tree;

const at = (id: string, kind: Node['kind'], parentId: string | null = null): Node =>
  ({ id, kind, parentId }) as Node;

describe('waitingFor', () => {
  it('says what waits on this phone for an item, as the web does', () => {
    const entries = [
      { kind: 'page', id: 'made', newPage: { parentId: null } },
      { kind: 'folder', id: 'folder' },
      { kind: 'page', id: 'edited', newPage: null },
      { kind: 'move', id: 'moved' },
    ];
    expect(waitingFor(entries, 'made')).toBe('made');
    expect(waitingFor(entries, 'folder')).toBe('made');
    expect(waitingFor(entries, 'edited')).toBe('changed');
    expect(waitingFor(entries, 'moved')).toBe('changed');
    expect(waitingFor(entries, 'other')).toBe('none');
    expect(waitingFor(entries, null)).toBe('none');
  });
});

describe('who may do what where', () => {
  const shared = tree({
    role: 'reader',
    shares: [{ shareId: 'sh', rootId: 'f', role: 'editor' }],
    folders: [folder('f', 'Garden'), folder('g', 'Beds', 'f'), folder('o', 'Other')],
  });

  it('goes by the share covering a place, else the space', () => {
    expect(editsAt(shared, 'g')).toBe(true);
    expect(editsAt(shared, 'f')).toBe(true);
    expect(editsAt(shared, 'o')).toBe(false);
    expect(editsAt(shared, null)).toBe(false);
  });

  it('orders the top only of a space whose name opened', () => {
    expect(ordersAt(tree({}), null)).toBe(true);
    expect(ordersAt(tree({ spaceName: null }), null)).toBe(false);
    // Someone who holds only folders: the top isn't a place of the space.
    expect(
      ordersAt(
        tree({
          role: null,
          shares: [{ shareId: 'sh', rootId: 'f', role: 'editor' }],
          folders: [folder('f', 'G')],
        }),
        null,
      ),
    ).toBe(false);
  });
});

const owner = { owner: true };

describe('moveDestinations', () => {
  const plain = tree({
    folders: [
      folder('a', 'Alpha'),
      folder('b', 'Beta', 'a'),
      folder('c', 'Gamma'),
      folder('x', null),
    ],
  });

  it('offers anywhere they edit but where it is, itself and what is under it, by path', () => {
    expect(moveDestinations(plain, at('a', 'folder'), owner).map((each) => each.parentId)).toEqual([
      'c',
    ]);
    const forPage = moveDestinations(plain, at('p', 'page', 'b'), owner);
    expect(forPage.map((each) => each.path.join(' / '))).toEqual([
      'Home',
      'Home / Alpha',
      'Home / Gamma',
    ]);
  });

  it('never offers a folder whose name, or whose folders’ names, didn’t open', () => {
    const under = tree({ folders: [folder('x', null), folder('y', 'Inside', 'x')] });
    expect(
      moveDestinations(under, at('p', 'page', null), owner).map((each) => each.parentId),
    ).toEqual([]);
  });

  it('lets an owner move across a shared folder’s edge, and anyone else only within it', () => {
    const withShare = tree({
      shares: [{ shareId: 'sh', rootId: 's', role: 'owner' }],
      folders: [folder('s', 'Shared'), folder('t', 'Inside', 's'), folder('o', 'Own')],
    });
    // An owner, in the share: out of it too, which changes keys (`moveWay` says how it goes).
    expect(
      moveDestinations(withShare, at('p', 'page', 't'), owner).map((each) => each.parentId),
    ).toEqual([null, 'o', 's']);
    // Outside it: into it too.
    expect(
      moveDestinations(withShare, at('q', 'page', 'o'), owner).map((each) => each.parentId),
    ).toEqual([null, 's', 't']);
    // Anyone else, in the share: only within it.
    expect(
      moveDestinations(withShare, at('p', 'page', 't'), { owner: false }).map(
        (each) => each.parentId,
      ),
    ).toEqual(['s']);
  });
});

describe('moveDestinations, by the web’s rules', () => {
  const withShare = tree({
    shares: [{ shareId: 'sh', rootId: 's', role: 'owner' }],
    folders: [folder('s', 'Shared'), folder('o', 'Own'), folder('n', 'Nested', 'o')],
  });

  it('moves a shared folder itself between unshared places, keeping its share', () => {
    expect(
      moveDestinations(withShare, at('s', 'folder'), owner).map((each) => each.parentId),
    ).toEqual(['o', 'n']);
  });

  it('never puts a folder holding a share into one', () => {
    const holds = tree({
      shares: [
        { shareId: 'a', rootId: 'a', role: 'owner' },
        { shareId: 'b', rootId: 'b', role: 'owner' },
      ],
      folders: [folder('o', 'Outer'), folder('a', 'A', 'o'), folder('b', 'B')],
    });
    expect(moveDestinations(holds, at('o', 'folder'), owner).map((each) => each.parentId)).toEqual(
      [],
    );
  });

  it('keeps someone who doesn’t act as an owner within the share it is in', () => {
    const page = at('p', 'page', 'o');
    expect(moveDestinations(withShare, page, { owner: false })).toEqual([]);
    const inShare = tree({
      shares: [{ shareId: 'sh', rootId: 's', role: 'owner' }],
      folders: [folder('s', 'Shared'), folder('t', 'Inside', 's')],
    });
    expect(
      moveDestinations(inShare, at('q', 'page', 't'), { owner: false }).map((e) => e.parentId),
    ).toEqual(['s']);
  });

  it('never offers a folder whose creation the server refused, nor one made in it', () => {
    const plain = tree({ folders: [folder('a', 'Alpha'), folder('b', 'Beta', 'a')] });
    const stopped = stoppedFolders([
      { kind: 'folder', id: 'a', parentId: null, failure: { kind: 'refused' } },
      { kind: 'folder', id: 'b', parentId: 'a', failure: null },
    ]);
    expect([...stopped].sort()).toEqual(['a', 'b']);
    expect(
      moveDestinations(plain, at('p', 'page', null), { owner: true, stopped }).map(
        (each) => each.parentId,
      ),
    ).toEqual([]);
  });
});

describe('deleteKind', () => {
  const plain = tree({
    folders: [folder('f', 'Made')],
    pages: [page('moved', 'f'), page('p')],
  });
  const dropped = (entry: { kind: string; id: string; sending?: unknown }) =>
    entry.kind === 'folder' || (entry.kind === 'page' && entry.sending === null);

  it('goes to the trash unless made here and never sent', () => {
    expect(deleteKind(plain, at('p', 'page'), [], dropped)).toBe('trash');
    // Its creation may have landed: it goes to the trash, as the writer sends it.
    expect(
      deleteKind(plain, at('p', 'page'), [{ kind: 'page', id: 'p', sending: {} }], dropped),
    ).toBe('trash');
    expect(
      deleteKind(plain, at('p', 'page'), [{ kind: 'page', id: 'p', sending: null }], dropped),
    ).toBe('made');
  });

  it('says what was moved into a folder made here goes to the trash', () => {
    const entries = [
      { kind: 'folder', id: 'f' },
      { kind: 'move', id: 'moved' },
    ];
    expect(deleteKind(plain, at('f', 'folder'), entries, dropped)).toBe('madeMoved');
    expect(deleteKind(plain, at('f', 'folder'), entries.slice(0, 1), dropped)).toBe('made');
  });
});

describe('moveRoute', () => {
  it('waits on this phone offline, after a change waiting, or into a folder made here', () => {
    expect(moveRoute(false, 'none', 'none')).toBe('server');
    expect(moveRoute(true, 'none', 'none')).toBe('device');
    expect(moveRoute(false, 'changed', 'none')).toBe('device');
    expect(moveRoute(false, 'none', 'made')).toBe('device');
    expect(moveRoute(false, 'none', 'changed')).toBe('server');
  });
});

describe('canStep', () => {
  const children = [
    { id: 'a', position: 'a0' },
    { id: 'made', position: null },
    { id: 'b', position: 'a1' },
  ];
  const waiting = (id: string) => (id === 'made' ? 'made' : 'none');

  it('steps among what this phone orders, never past the ends', () => {
    expect(canStep(children, waiting, 'a', -1)).toBe(false);
    expect(canStep(children, waiting, 'a', 1)).toBe(true);
    expect(canStep(children, waiting, 'b', 1)).toBe(false);
    // One made here isn't ordered until the server places it.
    expect(canStep(children, waiting, 'made', 1)).toBe(false);
  });
});

describe('offeredFor', () => {
  const home = tree({ folders: [folder('a', 'Alpha'), folder('c', 'Gamma')], pages: [page('p')] });
  const children = [
    { id: 'a', position: null },
    { id: 'c', position: null },
    { id: 'p', position: null },
  ];
  const none = () => 'none' as const;
  const base = {
    children,
    inside: [],
    waiting: none as (id: string | null) => 'none' | 'changed' | 'made',
    sortWaits: false,
    offline: false,
    deleter: true,
    named: true,
  };

  it('offers a folder Rename, Emoji and colour, Move down, Move to, Copy to, Export, Import and Delete, in the web’s order', () => {
    expect(offeredFor(home, at('a', 'folder'), base).map((each) => each.action)).toEqual([
      'rename',
      'restyle',
      'moveDown',
      'move',
      'copy',
      'export',
      'import',
      'delete',
    ]);
  });

  it('holds Copy to for the connection, and while something waits here for it', () => {
    const copyOf = (options: Partial<typeof base>) =>
      offeredFor(home, at('a', 'folder'), { ...base, ...options }).find(
        (each) => each.action === 'copy',
      )?.held;
    expect(copyOf({})).toBe(null);
    expect(copyOf({ offline: true })).toBe('needsConnection');
    expect(copyOf({ waiting: (id) => (id === 'a' ? 'changed' : 'none') })).toBe('sendsFirst');
  });

  it('offers Move to anyone who edits there, with nowhere in the space, as the web does', () => {
    const alone = tree({ pages: [page('p')] });
    expect(
      offeredFor(alone, at('p', 'page'), { ...base, children: [] }).map((each) => each.action),
    ).toContain('move');
  });

  it('offers Sort by name only where the folder has an order of its own, online', () => {
    const inside = [{ id: 'z', position: 'a0' }];
    const online = offeredFor(home, at('a', 'folder'), { ...base, inside });
    expect(online.find((each) => each.action === 'sortByName')).toEqual({
      action: 'sortByName',
      held: null,
    });
    const offline = offeredFor(home, at('a', 'folder'), { ...base, inside, offline: true });
    expect(offline.find((each) => each.action === 'sortByName')?.held).toBe('needsConnection');
    // A move waiting to go to a place in it, which nothing else waits for (#1656).
    const moving = offeredFor(home, at('a', 'folder'), { ...base, inside, sortWaits: true });
    expect(moving.filter((each) => each.held).map((each) => [each.action, each.held])).toEqual([
      ['sortByName', 'sendsFirst'],
    ]);
  });

  it('holds what waits for a folder made here, and leaves Delete to those who may', () => {
    const made = offeredFor(home, at('c', 'folder'), {
      ...base,
      inside: [{ id: 'z', position: 'a0' }],
      waiting: (id) => (id === 'c' ? 'made' : 'none'),
      sortWaits: true,
      deleter: false,
    });
    expect(made.map((each) => [each.action, each.held])).toEqual([
      ['rename', null],
      ['restyle', null],
      ['sortByName', 'sendsFirst'],
      ['move', null],
      ['copy', 'sendsFirst'],
      ['export', 'sendsFirst'],
      ['import', 'sendsFirst'],
    ]);
  });

  it('offers Export to anyone, and Import only where they may edit and publish, both online', () => {
    const transfers = (on: Tree, options: Partial<typeof base> = {}) =>
      offeredFor(on, at('a', 'folder'), { ...base, ...options })
        .filter((each) => each.action === 'export' || each.action === 'import')
        .map((each) => [each.action, each.held]);
    expect(transfers(home, { offline: true })).toEqual([
      ['export', 'needsConnection'],
      ['import', 'needsConnection'],
    ]);
    // A reader exports; an editor who may not publish there can't import, as the web's `canImportAt`.
    const reading = tree({ role: 'reader', folders: [folder('a', 'Alpha')] });
    expect(transfers(reading)).toEqual([['export', null]]);
    const noPublish = tree({
      role: 'reader',
      shares: [{ shareId: 'sh', rootId: 'a', role: 'editor', canPublish: false }],
      folders: [folder('a', 'Alpha')],
    });
    expect(importsAt(noPublish, 'a')).toBe(false);
    expect(transfers(noPublish)).toEqual([['export', null]]);
    // Nor into a folder whose name didn't open: what it makes would sit under no name.
    expect(transfers(home, { named: false })).toEqual([['export', null]]);
  });

  it('offers a page Move up, Move to, Copy to and Delete; nothing to a reader', () => {
    expect(offeredFor(home, at('p', 'page'), base).map((each) => each.action)).toEqual([
      'moveUp',
      'move',
      'copy',
      'delete',
    ]);
    const reading = tree({ role: 'reader', folders: [folder('a', 'Alpha')], pages: [page('p')] });
    expect(offeredFor(reading, at('p', 'page'), { ...base, deleter: false })).toEqual([]);
  });
});

describe('topTransfers', () => {
  it('offers the space’s Export, and Import to one who may publish at its top, whose name opened', () => {
    const actions = (on: Tree, offline = false) =>
      topTransfers(on, offline).map((each) => [each.action, each.held]);
    expect(actions(tree({}))).toEqual([
      ['export', null],
      ['import', null],
    ]);
    expect(actions(tree({}), true)).toEqual([
      ['export', 'needsConnection'],
      ['import', 'needsConnection'],
    ]);
    expect(actions(tree({ role: 'reader' }))).toEqual([['export', null]]);
    expect(spaceWaitsIn([{ kind: 'page', id: 'p', spaceId: 's1' } as never], 's1')).toBe(true);
    expect(spaceWaitsIn([{ kind: 'page', id: 'p', spaceId: 's2' } as never], 's1')).toBe(false);
    expect(actions(tree({ spaceName: null }))).toEqual([['export', null]]);
    // Someone who holds only a folder of it: the top isn't theirs to import into.
    const folderOnly = tree({
      role: null,
      shares: [{ shareId: 'sh', rootId: 'f', role: 'editor' }],
      folders: [folder('f', 'G')],
    });
    expect(actions(folderOnly)).toEqual([['export', null]]);
  });
});

describe('nodeName', () => {
  const home = tree({ folders: [folder('a', 'Alpha'), folder('x', null)], pages: [page('p')] });
  const unnamed = { folder: 'Unreadable folder', page: 'Untitled' };

  it('names it as the tree shows it now, and nothing once the tree lists it no more', () => {
    expect(nodeName(home, at('a', 'folder'), unnamed)).toBe('Alpha');
    expect(nodeName(home, at('x', 'folder'), unnamed)).toBe('Unreadable folder');
    expect(nodeName(home, at('p', 'page'), unnamed)).toBe('p');
    expect(nodeName(home, at('gone', 'page'), unnamed)).toBeNull();
    expect(nodeName(undefined, at('a', 'folder'), unnamed)).toBeNull();
  });
});

describe('renameWay', () => {
  it('goes over the name the form showed, and shows any other first (#1303)', () => {
    expect(renameWay('Flower beds', 'Beds', 'Beds')).toBe('save');
    expect(renameWay('Flower beds', 'Beds', 'Raised beds')).toBe('changed');
    // Shown since, the next Save goes.
    expect(renameWay('Flower beds', 'Raised beds', 'Raised beds')).toBe('save');
    // The old name back, on purpose, once theirs was shown.
    expect(renameWay('Beds', 'Raised beds', 'Raised beds')).toBe('save');
  });

  it('changes nothing where the name was left, or is that already', () => {
    expect(renameWay('Beds', 'Beds', 'Beds')).toBe('done');
    expect(renameWay('Beds', 'Beds', 'Raised beds')).toBe('done');
    expect(renameWay('Raised beds', 'Beds', 'Raised beds')).toBe('done');
  });
});
