// What a session refuses while changes wait that it couldn't take up
// (`ClientContext.heldChanges`, #1549), where that hangs on the space's tree.
import { structureRoutes, type FolderId, type PageId, type SpaceId } from '@wikistow/contracts';
import type { ClientContext } from './session.ts';

const treeOf = (ctx: ClientContext, spaceId: SpaceId) =>
  ctx.api.call(structureRoutes.tree, { params: { spaceId }, query: {} });

/**
 * Putting something new into `parentId`, or moving it there: refused while a
 * delete of that folder, or of one above it, waits, which would take it to
 * the trash too, or while one of them may move into a folder whose delete
 * waits. The queue would show the folder as gone.
 */
export async function refuseInto(
  ctx: ClientContext,
  spaceId: SpaceId,
  parentId: FolderId | null,
): Promise<void> {
  if (!ctx.heldChanges) return;
  // Nothing above the top: refused only where what waits can't be told, so
  // an import stops before its first folder, not in it.
  if (parentId === null) return ctx.heldChanges.refuse([]);
  const { folders } = await treeOf(ctx, spaceId);
  const above = new Map(folders.map((folder) => [folder.id, folder.parentId]));
  const path = new Set<FolderId>();
  for (let id: FolderId | null = parentId; id !== null && !path.has(id);) {
    path.add(id);
    id = above.get(id) ?? null;
  }
  await ctx.heldChanges.refuse([...path], ['delete']);
  // Where a move waiting takes one of them can't be told: it may be into a
  // folder whose delete goes after it.
  if (await ctx.heldChanges.holds([...path], ['move'])) {
    await ctx.heldChanges.refuse(
      folders.map((folder) => folder.id),
      ['delete'],
    );
  }
}

/**
 * Copying into `parentId`, or the top: refused where placing the copy after
 * would be (`arrange`), as the copy would be made by then.
 */
export async function refuseLanding(
  ctx: ClientContext,
  spaceId: SpaceId,
  parentId: FolderId | null,
) {
  if (!ctx.heldChanges) return;
  await refuseInto(ctx, spaceId, parentId);
  await ctx.heldChanges.refuse([parentId ?? spaceId], ['order']);
  const { folders, pages } = await treeOf(ctx, spaceId);
  const there = [...folders, ...pages].filter((node) => node.parentId === parentId);
  await ctx.heldChanges.refuse(
    there.map((node) => node.id),
    ['move'],
  );
}

/**
 * Deleting `nodeId`: refused while a change to it waits, or for a folder,
 * any move in its space, which may take something out of it.
 */
export async function refuseDelete(
  ctx: ClientContext,
  spaceId: SpaceId,
  nodeId: FolderId | PageId,
) {
  if (!ctx.heldChanges) return;
  await ctx.heldChanges.refuse([nodeId]);
  const { folders, pages } = await treeOf(ctx, spaceId);
  if (!folders.some((folder) => folder.id === nodeId)) return;
  await ctx.heldChanges.refuse(
    [...folders, ...pages].map((node) => node.id),
    ['move'],
  );
}
