// What a page or folder's sheet does (#1241), as the web's menus do it:
// through the page writer, so offline, or after a change waiting on this
// phone, each waits in the queue (ADR 0009, decision 7), or online through
// the server's own operation; then a notice says what happened, with Undo.
import type { QueryClient } from '@tanstack/react-query';
import type { PositionWrite } from '@wikistow/client';
import { ApiError, noAnswer } from '@wikistow/client/api';
import type { FolderId, PageId, SpaceId } from '@wikistow/contracts';
import {
  moveRoute,
  ordered,
  waitingFor,
  type Destination,
  type Entry,
  type Shown,
} from '../manage';
import { isolated, shown as shownText, type Tree } from '../pages';
import { filled } from '../words';
import { showNotice } from './Notice';
import { inTrash } from './TrashScreen';
import { live, reloaded, treeChanged, type PagesTools } from './PagesTab';

/** What the sheet acts on: a page or folder in a space's tree, by the name its row shows. */
export type Acting = {
  spaceId: SpaceId;
  id: PageId | FolderId;
  kind: 'folder' | 'page';
  name: string;
  parentId: FolderId | null;
};

/** The session's tools, the tree as shown, and what waits on this phone. */
export type Here = {
  tools: PagesTools;
  queries: QueryClient;
  tree: Tree;
  entries: readonly Entry[];
};

/** Something changed meanwhile, so nothing happened: the tree loads again. */
export class Changed extends Error {}

/** Another action in the trash still runs: nothing was sent. */
class Busy extends Error {}

/** Whether a refusal is someone's change meanwhile, as the web's `isStale`. */
const stale = (error: unknown) =>
  error instanceof ApiError &&
  (error.code === 'stale-head' ||
    error.code === 'key-version' ||
    error.code === 'permission-version');

/** What a failure says in the person's words; null once the session ended (the caller signs out). */
export function failureText(tools: PagesTools, error: unknown): string | null {
  if (error instanceof ApiError && error.code === 'unauthenticated') return null;
  if (error instanceof Changed || stale(error)) return tools.words.manage.changed;
  if (error instanceof ApiError && error.code === 'not-found') return tools.words.manage.gone;
  if (error instanceof ApiError && error.code === 'forbidden') return tools.words.trash.forbidden;
  if (noAnswer(error)) return filled(tools.words.pages.unreachable, { server: tools.server });
  return tools.words.trash.failed;
}

/** What changed: the space's tree, the trash, what's kept of the space, and the queue. */
async function reload({ tools, queries }: Here, spaceId: SpaceId) {
  await Promise.all([
    treeChanged(queries, spaceId),
    reloaded(queries, ['trash']),
    reloaded(queries, ['queue']),
  ]);
  // Kept afresh from the server, online; offline the queue's landing does it.
  if (live(tools)) tools.keepSpace(spaceId);
}

const writer = (tools: PagesTools) => tools.library.pageWriter(tools.ctx, () => live(tools));

/** A name put in a sentence: shown safely, and isolated so its direction can't carry. */
const named = (name: string) => isolated(shownText(name));

/** The folder's name, or the space's for its top, for a change waiting here to name. */
function placeName(here: Here, parentId: FolderId | null): string {
  const { tree, tools } = here;
  if (parentId === null) {
    const opened = tree.space?.metadata?.opened;
    return opened?.kind === 'current' ? opened.metadata.name : tools.words.pages.space;
  }
  const folder = tree.folders.find((each) => each.id === parentId);
  const opened = folder?.metadata?.opened;
  return opened?.kind === 'current' ? opened.metadata.name : tools.words.pages.unreadableFolder;
}

/**
 * Rename a folder (the web's `FolderRenameDialog`): only its name, on top
 * of its metadata as the tree shows it; on the server, or waiting here.
 * Someone's change meanwhile is `Changed`: nothing changed, the tree loads
 * again, and the person saves again.
 */
export async function renameFolder(here: Here, acting: Acting, name: string): Promise<void> {
  // On the folder as the tree has it now, as the web's rename reads it each time (#1303).
  const folder = here.tree.folders.find((each) => each.id === acting.id);
  if (!folder?.metadata || folder.metadata.opened.kind !== 'current') throw new Changed();
  if (folder.metadata.opened.metadata.name === name) return;
  try {
    await writer(here.tools).renameFolder({
      spaceId: acting.spaceId,
      folderId: acting.id as FolderId,
      current: folder.metadata,
      changes: { name },
    });
  } catch (error) {
    if (stale(error)) {
      await reload(here, acting.spaceId);
      throw new Changed();
    }
    throw error;
  }
  await reload(here, acting.spaceId);
}

/**
 * Delete a page or folder (the web's `DeleteButton`): into the trash, or
 * waiting here to go, or, made offline and not sent, gone for good. Put in
 * the trash, a notice says so, with Undo, which restores it.
 */
export async function deleteNode(here: Here, acting: Acting): Promise<void> {
  const { tools } = here;
  const deleted = await writer(tools).deleteNode({
    spaceId: acting.spaceId,
    nodeId: acting.id,
    node: acting.kind,
    name: acting.name,
  });
  await reload(here, acting.spaceId);
  if (deleted !== 'trashed') return;
  showNotice({
    ctx: tools.ctx,
    message: filled(tools.words.manage.trashed, { name: named(acting.name) }),
    undo: async () => {
      // The trash is the server's: offline nothing is sent.
      if (!live(tools)) throw new ApiError(0, 'network', 'Offline');
      // One action in the session's trash at a time, as the trash screen's.
      const ran = await inTrash(tools.ctx, () =>
        tools.library.manage.restoreDeleted(tools.ctx, acting.id).then(() => {}),
      );
      if (!ran) throw new Busy();
      await reload(here, acting.spaceId);
    },
    undoFailed: (error) => failureText(tools, error),
    signedOut: tools.signedOut,
  });
}

/** The server takes this many positions at once. */
const BATCH = 1000;

/**
 * Write positions in `parentId` (the web's `writePositions`): on the
 * server, or on this phone offline, or while the folder or any of them has
 * a change waiting, all in one change to the folder.
 */
async function writePositions(
  here: Here,
  spaceId: SpaceId,
  parentId: FolderId | null,
  writes: readonly PositionWrite[],
) {
  if (writes.length === 0) return;
  const { tools, entries } = here;
  const waits =
    waitingFor(entries, parentId ?? spaceId) !== 'none' ||
    writes.some((write) => waitingFor(entries, write.nodeId) !== 'none');
  if (live(tools) && !waits) {
    for (let at = 0; at < writes.length; at += BATCH) {
      await tools.library.manage.arrange(tools.ctx, {
        spaceId,
        parentId,
        positions: writes.slice(at, at + BATCH),
      });
    }
  } else {
    await writer(tools).order({
      spaceId,
      parentId,
      name: placeName(here, parentId),
      positions: writes,
    });
  }
  await reload(here, spaceId);
}

/** Move up (-1) or Move down (1) among `children`, the folder's in the order shown, as the web's say nothing. */
export async function step(
  here: Here,
  acting: Acting,
  children: readonly Shown[],
  by: -1 | 1,
): Promise<void> {
  const waiting = (id: string) => waitingFor(here.entries, id);
  const writes = here.tools.library.manage.stepping(ordered(children, waiting), acting.id, by);
  if (!writes) return;
  await writePositions(here, acting.spaceId, acting.parentId, writes);
}

/**
 * Sort by name (the web's `sortByName`): everything in the folder lists by
 * name again, on the server, then a notice with Undo, which writes back the
 * positions it had.
 */
export async function sortByName(
  here: Here,
  acting: { spaceId: SpaceId; name: string },
  /** The folder, or null for the top of the space (#1300). */
  folderId: FolderId | null,
  inside: readonly Shown[],
): Promise<void> {
  const { tools } = here;
  const back = inside.flatMap(({ id, position }) =>
    position === null ? [] : [{ nodeId: id, position } as PositionWrite],
  );
  await tools.library.manage.sortByName(tools.ctx, { spaceId: acting.spaceId, parentId: folderId });
  await reload(here, acting.spaceId);
  showNotice({
    ctx: tools.ctx,
    message: filled(tools.words.manage.sorted, { name: named(acting.name) }),
    undo: () => writePositions(here, acting.spaceId, folderId, back),
    undoFailed: (error) => failureText(tools, error),
    signedOut: tools.signedOut,
  });
}

/**
 * Move to… (the web's `MoveHere`), within the share it is in: on this
 * phone, sent after what waits, offline, while it has a change waiting, or
 * into a folder made offline; otherwise on the server, worked out first
 * (`previewMove`), which refuses one that would cross a shared folder's
 * edge after all, as the tree changed meanwhile (`Changed`). A notice says
 * where it went, with Undo, which moves it back where it was.
 */
export async function moveTo(
  here: Here,
  acting: Acting,
  to: Destination,
  /** The place as the person reads it, for the notice. */
  where: string,
): Promise<void> {
  const { tools, entries } = here;
  const { library, ctx } = tools;
  const route = moveRoute(
    !live(tools),
    waitingFor(entries, acting.id),
    waitingFor(entries, to.parentId),
  );
  const node =
    acting.kind === 'folder'
      ? here.tree.folders.find((each) => each.id === acting.id)
      : here.tree.pages.find((each) => each.id === acting.id);
  if (!node) throw new Changed();
  // Where it is now, as the tree shows it, which Undo puts it back to: not
  // where it was when its sheet opened, as someone may have moved it since.
  const from = node.parentId;
  const back = { parentId: from, position: node.position };
  /** On the server, from `expected`, where it must still be: else someone moved it meanwhile. */
  const onServer = async (
    expected: FolderId | null,
    parentId: FolderId | null,
    position?: string | null,
  ) => {
    const preview = await library.manage.previewMove(ctx, {
      spaceId: acting.spaceId,
      nodeId: acting.id,
      parentId,
      ...(position !== undefined && { position: position as never }),
    });
    // Who can read it would change: not on the phone yet, and not unasked.
    // Moved meanwhile from where the tree shows it: looked at again.
    if (preview.crossing || preview.fromParentId !== expected) throw new Changed();
    try {
      await library.manage.moveNode(ctx, { preview });
    } catch (error) {
      if (stale(error)) throw new Changed();
      throw error;
    }
  };
  const onDevice = (parentId: FolderId | null, position?: string | null) =>
    writer(tools).moveNode({
      spaceId: acting.spaceId,
      nodeId: acting.id,
      node: acting.kind,
      name: acting.name,
      parentId,
      ...(position !== undefined && { position: position as never }),
    });
  try {
    if (route === 'device') await onDevice(to.parentId);
    else await onServer(from, to.parentId);
  } catch (error) {
    if (error instanceof Changed) await reload(here, acting.spaceId);
    throw error;
  }
  await reload(here, acting.spaceId);
  showNotice({
    ctx,
    message: filled(tools.words.manage.moved, { name: named(acting.name), place: where }),
    undo: async () => {
      // Back as it went: on this phone if it waits here, else on the server.
      if (route === 'device') await onDevice(back.parentId, back.position);
      else await onServer(to.parentId, back.parentId, back.position);
      await reload(here, acting.spaceId);
    },
    undoFailed: (error) => failureText(tools, error),
    signedOut: tools.signedOut,
  });
}
