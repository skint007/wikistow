import {
  childrenInOrder,
  orderOperations,
  type ClientContext,
  type FolderId,
  type PageId,
  type PositionWrite,
  type SpaceId,
  type spaceOperations,
} from '@wikistow/client';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { NameTag } from '@/components/name';
import { contentChanged } from '../data/content-changed';
import { pageWriter } from '../data/offline-changes';
import { errorMessage } from '../errors';
import { showNotice, whileUnderway } from '../page/undo-notice';
import { useClient } from '../vault/store';
import { useAvailability, type Waiting } from './availability';
import { Trans } from 'react-i18next';
import { useT } from '../i18n';
import { shellText } from '../lib/shell-text';

// A folder's own order in the sidebar (#400): reordering by drag, Move up
// and Move down, and Sort by name. The order is the folder's, shared by
// everyone who sees it (protocol section 10, Order). Online, positions go to the
// server at once; offline, or while one of them has a change waiting, each
// waits on this device as a move to where it is already (ADR 0009).

type Tree = Awaited<ReturnType<typeof spaceOperations.loadTree>>;

/** What a folder and a page are listed by where names decide the order, as the sidebar shows them. */
export const treeLabels = {
  folder: (folder: Tree['folders'][number]) =>
    folder.metadata?.opened.kind === 'current'
      ? folder.metadata.opened.metadata.name
      : shellText('sidebar.unreadableFolder'),
  // As the sidebar names an untitled page, in the language shown.
  page: (page: Tree['pages'][number]) =>
    page.title?.trim() ? page.title : shellText('sidebar.untitled'),
};

/** The folders and pages in `parentId`, or at the top, in the order the sidebar lists them. */
export const childrenOf = (tree: Tree, parentId: FolderId | null) =>
  childrenInOrder(tree, parentId, treeLabels);

type Child = ReturnType<typeof childrenOf>[number];

/**
 * Every folder's children, and the top's, in order (`childrenOf`), each
 * folder sorted once: for what asks of many rows at a time, such as the
 * sidebar's menus, which a large folder would otherwise sort for each row.
 */
export function orderOfTree(tree: Tree): (parentId: FolderId | null) => readonly Child[] {
  const groups = new Map<FolderId | null, { folders: Tree['folders']; pages: Tree['pages'] }>();
  const group = (parentId: FolderId | null) => {
    let found = groups.get(parentId);
    if (!found) groups.set(parentId, (found = { folders: [], pages: [] }));
    return found;
  };
  for (const folder of tree.folders) group(folder.parentId).folders.push(folder);
  for (const page of tree.pages) group(page.parentId).pages.push(page);
  const sorted = new Map<FolderId | null, readonly Child[]>();
  return (parentId) => {
    let children = sorted.get(parentId);
    if (!children) {
      children = childrenInOrder(group(parentId), parentId, treeLabels);
      sorted.set(parentId, children);
    }
    return children;
  };
}

type Waits = { waiting: (id: PageId | FolderId | SpaceId | null) => Waiting };

// The children whose order this app writes: not one made offline, which
// the server places as it is made.
const ordered = (tree: Tree, parentId: FolderId | null, { waiting }: Waits) =>
  childrenOf(tree, parentId).flatMap(({ node }) =>
    waiting(node.id) === 'made' ? [] : [{ id: node.id, position: node.position }],
  );

/**
 * Where `nodeId` lands in `parentId` just before `before`, or at the end for
 * null: its own position, and the others' to write first.
 */
export function landing(
  tree: Tree,
  waits: Waits,
  {
    nodeId,
    parentId,
    before,
  }: { nodeId: string; parentId: FolderId | null; before: string | null },
) {
  const children = ordered(tree, parentId, waits);
  // Before one made offline, which isn't ordered yet: before the next that is.
  const shown: string[] = childrenOf(tree, parentId).map(({ node }) => node.id);
  const ids = new Set<string>(children.map((child) => child.id));
  const from = before === null ? -1 : shown.indexOf(before);
  const next = from < 0 ? before : (shown.slice(from).find((id) => ids.has(id)) ?? null);
  return orderOperations.placing(children, nodeId, next);
}

/**
 * Whether Move up (-1) or Move down (1) can move `nodeId` among `children`,
 * its folder's in order: it isn't first or last of what this app orders there.
 */
export function canStep(
  children: readonly Child[],
  { waiting }: Waits,
  nodeId: string,
  step: -1 | 1,
) {
  const ids: string[] = children.flatMap(({ node }) =>
    waiting(node.id) === 'made' ? [] : [node.id],
  );
  const at = ids.indexOf(nodeId);
  return at >= 0 && at + step >= 0 && at + step < ids.length;
}

// The folder's name, or the space's for its top, for a change made offline to name.
const placeName = (tree: Tree, parentId: FolderId | null) => {
  if (parentId === null) {
    const opened = tree.space?.metadata?.opened;
    return opened?.kind === 'current' ? opened.metadata.name : shellText('sidebar.space');
  }
  const folder = tree.folders.find((f) => f.id === parentId);
  return folder ? treeLabels.folder(folder) : shellText('sidebar.folder');
};

/** The server takes this many positions at once. */
const BATCH = 1000;

/**
 * Write positions in `parentId`: on the server, or on this device offline,
 * or while any of them, or the folder, has a change waiting, so they go
 * after it, all in one change to the folder (`OfflineQueue.order`).
 */
export async function writePositions(
  ctx: ClientContext,
  {
    tree,
    spaceId,
    parentId,
    writes,
    offline,
    waiting,
    taken,
    keyOf,
  }: {
    tree: Tree;
    spaceId: SpaceId;
    parentId: FolderId | null;
    writes: readonly PositionWrite[];
    offline: boolean;
    /** Told how many of `writes`, from the first, the server has taken by now. */
    taken?: (count: number) => void;
    /** The key each request goes with, for one sent again after a lost answer to be done once. */
    keyOf?: (positions: readonly PositionWrite[]) => string;
  } & Waits,
) {
  if (writes.length === 0) return;
  // The folder's own changes, or for the top, the space's: an order waiting there.
  const waits =
    waiting(parentId ?? spaceId) !== 'none' ||
    writes.some((write) => waiting(write.nodeId as PageId) !== 'none');
  if (!offline && !waits) {
    await orderOperations.refusePlacing(ctx, { spaceId, parentId, positions: writes });
    for (let i = 0; i < writes.length; i += BATCH) {
      const positions = writes.slice(i, i + BATCH);
      await orderOperations.arrange(ctx, {
        spaceId,
        parentId,
        positions,
        ...(keyOf && { idempotencyKey: keyOf(positions) }),
      });
      taken?.(Math.min(i + BATCH, writes.length));
    }
    return;
  }
  await pageWriter(ctx).order({
    spaceId,
    parentId,
    name: placeName(tree, parentId),
    positions: writes,
  });
}

/**
 * In a folder with an order of its own, give what has no position yet one,
 * in the order shown, after the rest, so what comes later goes after it:
 * for a whole space copied in, whose top the server places by ID alone.
 */
export async function fillOrder(
  ctx: ClientContext,
  {
    tree,
    spaceId,
    parentId,
    offline,
    waiting,
  }: { tree: Tree; spaceId: SpaceId; parentId: FolderId | null; offline: boolean } & Waits,
) {
  const writes = orderOperations.filling(ordered(tree, parentId, { waiting }));
  if (!writes) return;
  await writePositions(ctx, { tree, spaceId, parentId, writes, offline, waiting });
}

const reloaded = (queryClient: QueryClient, ctx: ClientContext, spaceId: SpaceId) =>
  contentChanged(queryClient, ctx, { spaceId });

/**
 * Reordering in the sidebar: `place` puts a page or folder where it was
 * dropped in its own folder, with a notice that offers Undo; `step` is Move
 * up and Move down, which say nothing, as the other undoes it; `sortByName`
 * lists a folder by name again, with Undo.
 */
export function useReorder(spaceId: SpaceId) {
  const { t } = useT('shell');
  const ctx = useClient();
  const queryClient = useQueryClient();
  const availability = useAvailability();
  const write = (tree: Tree, parentId: FolderId | null, writes: readonly PositionWrite[]) => {
    const work = writePositions(ctx, {
      tree,
      spaceId,
      parentId,
      writes,
      offline: availability.offline,
      waiting: availability.waiting,
    }).then(() => reloaded(queryClient, ctx, spaceId));
    whileUnderway(work);
    return work;
  };
  const shown = (tree: Tree, parentId: FolderId | null) =>
    childrenOf(tree, parentId).map(({ node }) => ({ id: node.id, position: node.position }));
  const failed = (caught: unknown) =>
    showNotice({ ctx, message: errorMessage(caught), failed: true });

  return {
    place(
      tree: Tree,
      {
        nodeId,
        name,
        parentId,
        before,
      }: { nodeId: string; name: string; parentId: FolderId | null; before: string | null },
    ) {
      const { own, others } = landing(tree, availability, { nodeId, parentId, before });
      const writes = [...others, own];
      const back = orderOperations.undoing(shown(tree, parentId), writes);
      void write(tree, parentId, writes).then(
        () =>
          showNotice({
            ctx,
            message: (
              <Trans t={t} i18nKey="treeOrder.moved" components={{ 1: <NameTag text={name} /> }} />
            ),
            undo: () => write(tree, parentId, back),
            undoMessage: errorMessage,
          }),
        failed,
      );
    },

    /** Move up or Move down; resolves once it is written. */
    async step(tree: Tree, nodeId: string, parentId: FolderId | null, by: -1 | 1) {
      const writes = orderOperations.stepping(ordered(tree, parentId, availability), nodeId, by);
      if (!writes) return;
      await write(tree, parentId, writes).catch(failed);
    },

    sortByName(tree: Tree, parentId: FolderId | null, name: string) {
      const back = shown(tree, parentId).flatMap(({ id, position }) =>
        position === null ? [] : [{ nodeId: id, position } as PositionWrite],
      );
      const work = orderOperations
        .sortByName(ctx, { spaceId, parentId })
        .then(() => reloaded(queryClient, ctx, spaceId));
      whileUnderway(work);
      void work.then(
        () =>
          showNotice({
            ctx,
            message: (
              <Trans t={t} i18nKey="treeOrder.sorted" components={{ 1: <NameTag text={name} /> }} />
            ),
            undo: () => write(tree, parentId, back),
            undoMessage: errorMessage,
          }),
        failed,
      );
    },
  };
}
