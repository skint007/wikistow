// Folders made offline moved into each other, as from two tabs (#1547): none
// of them can be made before the others, so nothing in them is ever sent.
import { describe, expect, it } from 'vite-plus/test';
import {
  FolderId,
  generateIdentity,
  IdentityId,
  InsideItself,
  InstallationId,
  keptOperations,
  memoryKeptStore,
  moveSaid,
  newFolderMetadata,
  newId,
  PageId,
  SpaceId,
} from '../src/index.ts';

async function device() {
  const { queue } = await keptOperations.KeptContent.open(memoryKeptStore(), {
    identity: generateIdentity({ kind: 'human', id: newId(IdentityId) }),
    installationId: newId(InstallationId),
  });
  const spaceId = newId(SpaceId);
  return {
    queue,
    spaceId,
    make: async (name: string, parentId: FolderId | null = null, folderId = newId(FolderId)) =>
      (await queue.newFolder({ spaceId, parentId, folderId, metadata: newFolderMetadata(name) }))
        .id,
    move: (id: FolderId | PageId, parentId: FolderId | null, node: 'folder' | 'page' = 'folder') =>
      queue.move({ spaceId, id, node, name: 'Moved', parentId }),
    drop: (id: FolderId) => queue.delete({ spaceId, id, node: 'folder', name: 'Dropped' }),
    left: async () => (await queue.entries()).map(({ kind, id }) => `${kind} ${id}`).toSorted(),
  };
}

describe('folders made offline moved into each other (#1547)', () => {
  it('refuses the Undo of a move, once another tab moved its folder into this one', async () => {
    const { queue, make, move } = await device();
    const b = await make('B');
    const a = await make('A', b);
    await move(a, null);
    await move(b, a);
    const refused = await move(a, b).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(InsideItself);
    expect(moveSaid(refused, 'folder')).toEqual({
      kind: 'said',
      keys: ['copy.moved.binding-mismatch'],
    });
    expect(await queue.entry(a)).toMatchObject({ parentId: null });
    expect(await queue.entry(b)).toMatchObject({ parentId: a });
  });

  it('refuses one through others, or through a folder the server has that waits to move', async () => {
    const { queue, make, move } = await device();
    const [first, onServer] = [await make('First'), newId(FolderId)];
    const second = await make('Second', first);
    const third = await make('Third', second);
    await expect(move(first, third)).rejects.toBeInstanceOf(InsideItself);
    await expect(move(first, first)).rejects.toBeInstanceOf(InsideItself);

    // The server's folder is to go into one made here, which would go into it.
    await move(onServer, third);
    await expect(move(second, onServer)).rejects.toBeInstanceOf(InsideItself);
    expect(await queue.entry(second)).toMatchObject({ parentId: first });

    // One made here inside it already keeps it out, the other way round.
    const inside = await make('Inside', onServer);
    await move(onServer, null);
    await expect(move(onServer, inside)).rejects.toBeInstanceOf(InsideItself);
  });

  it('moves everything else, pages into any folder too', async () => {
    const { queue, make, move } = await device();
    const [a, b] = [await make('A'), await make('B')];
    await move(a, b);
    await move(a, null);
    await move(b, a);
    const page = newId(PageId);
    await move(page, b, 'page');
    expect(await queue.entry(b)).toMatchObject({ parentId: a });
    expect((await queue.waiting(page))[0]).toMatchObject({ kind: 'move', parentId: b });
  });

  it('deletes an unrelated folder beside such a loop, left by an older app', async () => {
    const { make, drop, left } = await device();
    const [x, y] = [newId(FolderId), newId(FolderId)];
    await make('X', y, x);
    await make('Y', x, y);
    const z = await make('Z');
    expect(await drop(z)).toBe('dropped');
    expect(await left()).toEqual([`folder ${x}`, `folder ${y}`].toSorted());
    // One of them, deleted, takes the other with it.
    expect(await drop(x)).toBe('dropped');
    expect(await left()).toEqual([]);
  });

  it('lets go of the move of a folder the server has into one inside it, and never trashes it', async () => {
    const { queue, spaceId, make, move, drop, left } = await device();
    const [a, page] = [newId(FolderId), newId(PageId)];
    // As an app from before left them: A into X, which was put back inside A.
    const x = newId(FolderId);
    await move(a, x);
    await make('X', a, x);
    await move(page, x, 'page');
    expect(await drop(x)).toBe('dropped');
    // A stays where the server has it; the page moved in goes with X, as before.
    expect(await left()).toEqual([`delete ${page}`]);
    expect((await queue.entries())[0]).toMatchObject({ spaceId, node: 'page' });
  });
});
