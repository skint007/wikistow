// What is refused while a change waits on the device that would undo it
// once sent, where that hangs on more than the item itself: the changes a
// session couldn't take up (`ClientContext.heldChanges`, #1549), and, for
// what goes to the server at once however much waits (#1656), those in its
// own queue.
import {
  pageRoutes,
  structureRoutes,
  type FolderId,
  type PageId,
  type SpaceId,
} from '@wikistow/contracts';
import { stoppedForMove, type QueueEntry } from './queue.ts';
import type { ClientContext } from './session.ts';

/**
 * A change made on this device waits to be sent, and would undo what was
 * asked, so it goes first. The operation refused sent nothing.
 */
export class SendsFirst extends Error {
  constructor() {
    super('A change made on this device waits to be sent, and goes first');
    this.name = 'SendsFirst';
  }
}

/**
 * A delete that takes its item to the trash once sent, or tried again: not
 * one stopped as its item is gone, nor a folder's stopped for what may still
 * be inside (`stoppedForMove`), which goes only once the person has looked:
 * holding for it would keep them from putting back what lets them settle it.
 */
const takes = (entry: QueueEntry): boolean =>
  entry.kind === 'delete' && entry.failure?.kind !== 'gone' && stoppedForMove(entry) === null;

/**
 * Whether `entry` holds back Sort by name of `parentId`, or the top of
 * `spaceId` for null: a change to the folder itself, as an order of it, or
 * a move to a place among what is in it, which gives it an order of its own
 * again. Not a move that stopped, which never goes again, nor one into it
 * with no place, which a folder sorted by name lists by name.
 */
export const undoesSort = (
  entry: QueueEntry,
  spaceId: SpaceId,
  parentId: FolderId | null,
): boolean =>
  !(entry.kind === 'move' && entry.failure !== null) &&
  (entry.id === (parentId ?? spaceId) ||
    (entry.kind === 'move' &&
      entry.spaceId === spaceId &&
      entry.parentId === parentId &&
      entry.position != null));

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
  const tree = await treeOf(ctx, spaceId);
  const path = pathsOf(tree)(parentId).path;
  await ctx.heldChanges.refuse(path, ['delete']);
  // Where a move waiting takes one of them can't be told: it may be into a
  // folder whose delete goes after it.
  if (await ctx.heldChanges.holds(path, ['move'])) {
    await ctx.heldChanges.refuse(
      tree.folders.map((folder) => folder.id),
      ['delete'],
    );
  }
}

/**
 * For a folder or page of `tree`, itself and each folder it is in; a loop
 * ends it. `lost`: the server leaves out a folder it can't serve, and what is
 * above one isn't known.
 */
function pathsOf({ folders, pages }: Awaited<ReturnType<typeof treeOf>>) {
  const above = new Map<string, FolderId | null>(
    [...folders, ...pages].map((node) => [node.id, node.parentId]),
  );
  return (nodeId: FolderId | PageId): { path: (FolderId | PageId)[]; lost: boolean } => {
    const path = new Set<FolderId | PageId>();
    let lost = false;
    for (let id: FolderId | PageId | null = nodeId; id !== null && !path.has(id);) {
      path.add(id);
      lost = !above.has(id);
      id = above.get(id) ?? null;
    }
    return { path: [...path], lost };
  };
}

/**
 * Writing `nodeId`, a page or a folder, or into it, on the server at once:
 * refused while a delete waits that would take it to the trash after, its
 * own or that of a folder it is in, where the server has it or where a move
 * waiting puts it. For null, the top of the space, which nothing takes.
 */
export async function refuseTaken(
  ctx: ClientContext,
  spaceId: SpaceId,
  nodeId: FolderId | PageId | null,
): Promise<void> {
  if (ctx.heldChanges) {
    if (nodeId === null) return ctx.heldChanges.refuse([]);
    // A move waiting may put it in a folder whose delete waits, even one the
    // server doesn't have yet, which no tree lists to ask about by name.
    const { path, lost } = pathsOf(await treeOf(ctx, spaceId))(nodeId);
    await ctx.heldChanges.refuse(path, ['delete', 'move']);
    return lost ? ctx.heldChanges.refuseAny() : undefined;
  }
  const queue = ctx.keptContent?.queue;
  if (!queue || nodeId === null) return;
  const entries = (await queue.entriesNow()).filter((entry) => entry.spaceId === spaceId);
  const deletes = entries.filter(takes);
  const going = new Set<string>(deletes.map((entry) => entry.id));
  if (going.size === 0) return;
  const folderGoes = deletes.some((entry) => entry.kind === 'delete' && entry.node === 'folder');
  const { folders, pages } = await treeOf(ctx, spaceId);
  // Each place a node is in, on the server and once what waits goes, in a
  // folder made here too: any of them deleted holds it, whichever moves are
  // refused meanwhile.
  const places = [
    ...[...folders, ...pages].map(({ id, parentId }) => ({ id: id as string, parentId })),
    ...entries.flatMap((entry) =>
      entry.kind === 'folder' || (entry.kind === 'move' && entry.failure === null)
        ? [{ id: entry.id as string, parentId: entry.parentId }]
        : [],
    ),
  ];
  const above = Map.groupBy(places, (place) => place.id);
  // Where the server has it, or where it is made, never sent yet: a move alone
  // doesn't say what it moves out of, nor a folder that may be made already
  // where it is since.
  const known = new Set<string>([
    ...[...folders, ...pages].map((node) => node.id),
    ...entries.flatMap((entry) => (entry.kind === 'folder' && !entry.tried ? [entry.id] : [])),
  ]);
  const seen = new Set<string>([nodeId]);
  // Added to as it is walked, each once, so folders in a loop end it.
  for (const id of seen) {
    if (going.has(id)) throw new SendsFirst();
    // The server leaves out a folder it can't serve: any delete may be of one above it.
    if (!known.has(id) && folderGoes) throw new SendsFirst();
    for (const { parentId } of above.get(id) ?? []) if (parentId !== null) seen.add(parentId);
  }
}

/**
 * A change by a session of its own with no queue, as an assistant's that
 * this person approved (#1655): moving `moved`, if anything, and writing
 * `place` or into it, the page edited, or the folder something goes into
 * (null: the top). Refused while a change to what moves waits here, which
 * sent after would undo it, or a delete that would take `place`
 * (`refuseTaken`). `ctx` is the person's own session.
 */
export async function refuseApproved(
  ctx: ClientContext,
  {
    spaceId,
    moved,
    place,
  }: { spaceId: SpaceId; moved: FolderId | PageId | null; place: FolderId | PageId | null },
): Promise<void> {
  if (moved !== null) {
    await ctx.heldChanges?.refuse([moved]);
    const waiting = (await ctx.keptContent?.queue.waitingNow(moved)) ?? [];
    if (waiting.length > 0) throw new SendsFirst();
  }
  await refuseTaken(ctx, spaceId, place);
}

/** Sort by name, of `parentId` or the top: refused while a change waits that would undo it (`undoesSort`). */
export async function refuseSort(
  ctx: ClientContext,
  spaceId: SpaceId,
  parentId: FolderId | null,
): Promise<void> {
  const entries = (await ctx.keptContent?.queue.entriesNow()) ?? [];
  if (entries.some((entry) => undoesSort(entry, spaceId, parentId))) throw new SendsFirst();
  // Any of those may be a move to a place in this folder, even of something
  // the server doesn't have yet, which no tree lists to ask about by name.
  await ctx.heldChanges?.refuseAny();
}

/**
 * Before `trashId` is put back from the trash: refused while the delete of
 * any folder in its space waits, as nothing says which folder it goes back
 * into until it has, and that folder's delete would take it again. A delete
 * of the item itself that waits, or stopped, is let go of: it has nothing
 * left to do, the item being in the trash, and sent after, or tried again,
 * it would undo the restore.
 */
export async function readyRestore(ctx: ClientContext, trashId: string): Promise<void> {
  const queue = ctx.keptContent?.queue;
  const going = ((await queue?.entriesNow()) ?? []).filter((entry) => entry.kind === 'delete');
  if (going.length === 0 && !ctx.heldChanges) return;
  const { items } = await ctx.api.call(pageRoutes.listTrash);
  const item = items.find((each) => each.trashId === trashId);
  // Gone from the trash meanwhile, which the server says.
  if (!item) return;
  const own = going.find((entry) => entry.id === item.nodeId);
  const held = going.some(
    (entry) =>
      entry !== own && takes(entry) && entry.node === 'folder' && entry.spaceId === item.spaceId,
  );
  if (held) throw new SendsFirst();
  // That one only, never one made since, as in another tab that restored it meanwhile.
  if (own) await queue?.discard(own, { at: own.at });
  // Any of those may take it, or the folder it goes back into, which the
  // trash doesn't say, nor does the tree list every folder to ask about by name.
  await ctx.heldChanges?.refuseAny();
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
 * any move in its space, which may take something out of it, or text of a
 * page in it, or in a folder the server leaves out, which would stop as its
 * page is gone (#2003). One made here, never sent, no tree lists to ask
 * about by name.
 */
export async function refuseDelete(
  ctx: ClientContext,
  spaceId: SpaceId,
  nodeId: FolderId | PageId,
) {
  if (!ctx.heldChanges) return;
  await ctx.heldChanges.refuse([nodeId]);
  const tree = await treeOf(ctx, spaceId);
  const { folders, pages } = tree;
  if (!folders.some((folder) => folder.id === nodeId)) return;
  await ctx.heldChanges.refuse(
    [...folders, ...pages].map((node) => node.id),
    ['move'],
  );
  const pathOf = pathsOf(tree);
  const inside = pages.filter((page) => {
    const { path, lost } = pathOf(page.id);
    return lost || path.includes(nodeId);
  });
  await ctx.heldChanges.refuse(
    inside.map((page) => page.id),
    ['page'],
  );
}
