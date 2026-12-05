import { describe, expect, it } from 'vite-plus/test';
import {
  ancestorsOf,
  folderChain,
  folderPath,
  folderPlaces,
  foldersById,
  idsUp,
  spacesToOffer,
  unreadableFolder,
} from '../src/lib/folder-paths.ts';
import { publishSpaces } from '../src/page/publish-model.ts';
import { accessPlaces } from '../src/plugins/access-places.ts';

// The server keeps folders at most this deep (MAX_DEPTH in packages/server/src/content/access.ts).
const DEPTH = 256;

// f1 at the top, then f2 in it, down to f256.
const deep = Array.from({ length: DEPTH }, (_, i) => ({
  id: `f${i + 1}`,
  parentId: i === 0 ? null : `f${i}`,
  name: `Folder ${i + 1}`,
}));
const names = deep.map((f) => f.name);

// a in b, b in c, c in a: no top. And d in c.
const loop = [
  { id: 'a', parentId: 'b', name: 'A' },
  { id: 'b', parentId: 'c', name: 'B' },
  { id: 'c', parentId: 'a', name: null },
  { id: 'd', parentId: 'c', name: 'D' },
];

describe('folder paths', () => {
  it('keeps every folder of a chain as deep as the server allows', () => {
    const byId = foldersById(deep);
    expect(folderPath(byId, `f${DEPTH}`)).toEqual(names);
    expect(folderChain(byId, `f${DEPTH}`)[0]).toBe(deep[0]);
    expect(ancestorsOf(deep, `f${DEPTH}`)).toEqual(
      deep
        .slice(0, -1)
        .map((f) => f.id)
        .reverse(),
    );
    expect(idsUp((id) => byId.get(id)?.parentId, `f${DEPTH}`)).toHaveLength(DEPTH);
  });

  it('stops at a parent loop, passing each folder once', () => {
    const byId = foldersById(loop);
    expect(idsUp((id) => byId.get(id)?.parentId, 'd')).toEqual(['d', 'c', 'a', 'b']);
    expect(folderPath(byId, 'd')).toEqual(['B', 'A', unreadableFolder(), 'D']);
    expect(ancestorsOf(loop, 'a')).toEqual(['b', 'c']);
    // No folder of a loop reaches the top.
    expect(folderChain(byId, 'a')[0]?.parentId).not.toBeNull();
  });

  it('ends where a parent is missing, and at the top of the space', () => {
    const folders = foldersById([{ id: 'x', parentId: 'gone', name: 'X' }]);
    expect(idsUp((id) => folders.get(id)?.parentId, 'x')).toEqual(['x', 'gone']);
    expect(folderPath(folders, 'x')).toEqual(['X']);
    expect(folderPath(folders, null)).toEqual([]);
    expect(ancestorsOf([], 'gone')).toEqual([]);
  });

  it('offers named places in path order, the top only when its name opened', () => {
    const folders = [
      { id: 'b', parentId: null, name: 'Beans' },
      { id: 'a', parentId: null, name: 'Apples' },
      { id: 'u', parentId: null, name: null },
      { id: 'k', parentId: 'u', name: 'Kept' },
    ];
    const all = () => true;
    expect(folderPlaces({ space: { opened: true }, folders }, all)).toEqual([
      { parentId: null, path: [] },
      { parentId: 'a', path: ['Apples'] },
      { parentId: 'b', path: ['Beans'] },
      { parentId: 'k', path: [unreadableFolder(), 'Kept'] },
    ]);
    expect(
      folderPlaces({ space: { opened: false }, folders }, (id) => id !== 'b').map(
        (p) => p.parentId,
      ),
    ).toEqual(['a', 'k']);
  });

  it('offers spaces by the role a copy or a publication needs', () => {
    const lists = {
      spaces: [
        { id: 'home', name: 'Home', role: 'owner' as const },
        { id: 'read', name: 'Read only', role: 'reader' as const },
        { id: 'club', name: null, role: 'editor' as const },
      ],
      shared: [
        { spaceId: 'club', rootName: 'Club notes', role: 'editor' as const },
        { spaceId: 'aunt', rootName: 'Recipes', role: 'reader' as const },
      ],
    };
    expect(spacesToOffer(lists, 'read', 'editor').map((s) => s.name)).toEqual([
      'Read only',
      'Club notes',
      'Home',
    ]);
    expect(spacesToOffer(lists, 'home', 'reader')).toEqual([
      { spaceId: 'home', name: 'Home', folderOnly: false },
      { spaceId: 'club', name: 'Club notes', folderOnly: true },
      { spaceId: 'read', name: 'Read only', folderOnly: false },
      { spaceId: 'aunt', name: 'Recipes', folderOnly: true },
    ]);
    // A publication never goes to its own space.
    expect(publishSpaces(lists, 'home').map((s) => s.spaceId)).toEqual(['club', 'read', 'aunt']);
  });
});

describe('plugin page access places', () => {
  it('names a deep folder by its whole path, top folders included', () => {
    const [, ...folders] = accessPlaces([{ spaceId: 's', top: 'Work', folders: deep }]);
    expect(folders.at(-1)).toEqual({
      value: `s:f${DEPTH}`,
      label: ['Work', ...names].join(' / '),
      spaceId: 's',
      folderId: `f${DEPTH}`,
    });
  });

  it('offers the whole space only to whoever holds it', () => {
    const folders = [{ id: 'r', parentId: null, name: 'Shared' }];
    expect(accessPlaces([{ spaceId: 's', top: null, folders }])).toEqual([
      { value: 's:r', label: 'Shared', spaceId: 's', folderId: 'r' },
    ]);
    expect(accessPlaces([{ spaceId: 's', top: 'Work', folders }]).map((p) => p.label)).toEqual([
      'Work (whole space)',
      'Work / Shared',
    ]);
  });
});
