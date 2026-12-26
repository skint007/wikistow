import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { FolderId, SpaceId } from '@wikistow/contracts';
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import {
  deleteKind,
  hasOwnOrder,
  nodeName,
  offeredFor,
  ordersAt,
  topTransfers,
  waitingFor,
  type RunAction,
  type Offered,
  type Action,
} from '../manage';
import { shownChildren, type Tree, type Unnamed } from '../pages';
import * as act from './node-actions';
import { NodeSheet, type ExtraItem } from './NodeSheet';
import { useOwnerStanding } from './sharing-parts';
import { titleTrust } from '../trust-checked';
import { queueQuery, shownData, treeOptions, useOwnerActs, type PagesTools } from './PagesTab';

/** What a sheet acts on: a page or folder of the tree, or the top of the space (#1300). */
export type Target = { kind: 'node'; acting: act.Acting } | { kind: 'top'; spaceId: SpaceId };

const unnamedIn = (tools: PagesTools): Unnamed => ({
  space: tools.words.pages.space,
  folder: tools.words.pages.unreadableFolder,
  page: tools.words.pages.untitled,
});

/** The node a target names, as the tree lists it now; null for the top, undefined once it lists it no more. */
function nodeOf(tree: Tree, target: Target) {
  if (target.kind === 'top') return null;
  const { acting } = target;
  return acting.kind === 'folder'
    ? tree.folders.find((each) => each.id === acting.id)
    : tree.pages.find((each) => each.id === acting.id);
}

/**
 * What the person may do to pages and folders of a space now, by the web's
 * rules (`offeredFor`), from the space's tree as the tree screen shows it
 * and what waits on this phone: for the tree's rows (#1241), the folder a
 * tree screen shows and the top of the space (#1300), and a page's menu.
 */
export function useManage(tools: PagesTools, spaceId: SpaceId) {
  const query = useQuery(treeOptions(tools, spaceId));
  const queue = useQuery(queueQuery(tools));
  const tree = shownData(query);
  const owner = useOwnerActs(tools, spaceId, tree?.space?.role === 'owner');
  // Who may share a folder from its sheet (#1260), as the web's folder menu.
  const sharer = useOwnerStanding(tools, spaceId, tree) === 'owner';
  const online = useSyncExternalStore(
    tools.connection.subscribe,
    () => tools.connection.get().online,
  );
  const offline = !(online && tools.confirmed);
  const entries = queue.data ?? [];
  // Worked out once for each target while the tree, the queue and who acts
  // here stay as they are: a page's screen asks on every render, and Move
  // to… weighs every folder of the space.
  const cache = useMemo(
    () => new Map<string, Offered[]>(),
    [tree, queue.data, owner, offline, sharer],
  );
  /** What the sheet for `target` offers, in the web's order; none while the tree isn't shown. */
  const offersFor = (target: Target): Offered[] => {
    const key = target.kind === 'top' ? 'top' : `${target.acting.kind}:${target.acting.id}`;
    const known = cache.get(key);
    if (known) return known;
    const found = workOut(target);
    cache.set(key, found);
    return found;
  };
  const workOut = (target: Target): Offered[] => {
    if (!tree) return [];
    const unnamed = unnamedIn(tools);
    if (target.kind === 'top') {
      // The space's header offers Sort by name, as the web's does, where the
      // top has an order of its own; it needs the server.
      const top = shownChildren(tree, null, tools.library, unnamed);
      // Export… and Import… first, as the web's space menu lists them (#1273).
      const transfers = topTransfers(tree, offline);
      return ordersAt(tree, null) && hasOwnOrder(top)
        ? [
            ...transfers,
            {
              action: 'sortByName',
              // A reorder of the top waiting here goes first: sorted on the
              // server before it, it would put the old order back on landing.
              held: offline
                ? 'needsConnection'
                : entries.some(
                      (entry) =>
                        entry.kind === 'order' &&
                        entry.spaceId === spaceId &&
                        (entry as { parentId?: string | null }).parentId === null,
                    )
                  ? 'sendsFirst'
                  : null,
            },
          ]
        : transfers;
    }
    const node = nodeOf(tree, target);
    if (!node) return [];
    const { acting } = target;
    const named =
      acting.kind === 'folder' && 'metadata' in node && node.metadata?.opened.kind === 'current';
    return offeredFor(
      tree,
      { id: acting.id, kind: acting.kind, parentId: node.parentId },
      {
        children: shownChildren(tree, node.parentId, tools.library, unnamed),
        inside:
          acting.kind === 'folder'
            ? shownChildren(tree, acting.id as FolderId, tools.library, unnamed)
            : [],
        waiting: (id) => waitingFor(entries, id),
        offline,
        // Delete only once what waits here is known: it decides what goes for good.
        deleter: owner && queue.data !== undefined,
        named,
        sharer,
      },
    );
  };
  return { tree, entries, offline, offersFor, signedOutBy: query.error };
}

/**
 * The sheet of actions for `target` (`NodeSheet`), as a long press on a
 * row, the tree screen's "…" (#1300) or a page's menu opens it: worked out
 * from the tree as it is now, closing once the tree lists it no more. Each
 * action runs on the node as the tree has it now, where it is now.
 */
export function ManageSheet({
  tools,
  target,
  close,
  moveTo,
  share,
  restyle,
  transfer,
  done,
  filtered = false,
  extra,
  start,
}: {
  tools: PagesTools;
  target: Target;
  /**
   * Opened from a row while **Filter pages** hides the rows around it
   * (#1245): Move up and Move down aren't offered, as on the web, since
   * they would step past rows not shown.
   */
  filtered?: boolean;
  /**
   * More actions, as the space's own at its top (#1243), or Open folder on
   * a folder's sheet in the space's tree (#1501).
   */
  extra?: readonly ExtraItem[];
  /** Chosen already, in iOS's header menu (`NodeSheet`). */
  start?: Action | undefined;
  close: () => void;
  /** Move to…, or Copy to… for `copy`, opens its screen for the node, as the tree lists it now. */
  moveTo: (acting: act.Acting, copy: boolean) => void;
  /** Share… opens the folder's Share screen (#1260), for the folder as the tree lists it now. */
  share: (acting: act.Acting) => void;
  /** Emoji and colour… opens the folder's screen (#1244), for the folder as the tree lists it now. */
  restyle: (acting: act.Acting) => void;
  /**
   * Export… or Import… opens its screen (#1273) for the folder as the tree
   * lists it now, or for the space, at its top (`top`).
   */
  transfer: (action: 'export' | 'import', acting: act.Acting, top: boolean) => void;
  /** An action ran to its end, as a Delete, which the screen may follow by leaving. */
  done?: (action: RunAction) => void;
}) {
  const spaceId = target.kind === 'top' ? target.spaceId : target.acting.spaceId;
  const queries = useQueryClient();
  const { tree, entries, offline, offersFor } = useManage(tools, spaceId);
  const node = tree ? nodeOf(tree, target) : undefined;
  // Gone from the tree, as deleted elsewhere, or the tree no longer shown,
  // as a space unavailable offline: its sheet goes too, and doesn't come
  // back by itself.
  const gone = tree === undefined || node === undefined;
  useEffect(() => {
    if (gone) close();
  }, [gone, close]);
  if (!tree || node === undefined) return null;
  const unnamed = unnamedIn(tools);
  const spaceName =
    tree.space?.metadata?.opened.kind === 'current'
      ? tree.space.metadata.opened.metadata.name
      : tools.words.pages.space;
  // As the tree has it now: its place, and its name.
  const acting: act.Acting =
    target.kind === 'top'
      ? {
          spaceId,
          id: spaceId as unknown as FolderId,
          kind: 'folder',
          name: spaceName,
          parentId: null,
        }
      : {
          ...target.acting,
          parentId: node?.parentId ?? null,
          name: nodeName(tree, target.acting, unnamed) ?? target.acting.name,
          // What the phone trusted as the tree gave that name (#1479).
          ...titleTrust(tree),
        };
  const here = { tools, queries, tree, entries };
  const folderName =
    target.kind === 'node' &&
    node !== null &&
    'metadata' in node &&
    node.metadata?.opened.kind === 'current'
      ? node.metadata.opened.metadata.name
      : null;
  const run = async (
    action: RunAction,
    typed?: string,
    options: { dropChanges?: boolean; mayDrop?: boolean; shown?: string } = {},
  ) => {
    switch (action) {
      case 'rename':
        await act.renameFolder(here, acting, typed ?? '', options.shown ?? acting.name);
        break;
      case 'delete':
        await act.deleteNode(here, acting, {
          dropChanges: options.dropChanges ?? false,
          mayDrop: options.mayDrop ?? false,
        });
        break;
      case 'sortByName': {
        const folderId = target.kind === 'top' ? null : (acting.id as FolderId);
        await act.sortByName(
          here,
          acting,
          folderId,
          shownChildren(tree, folderId, tools.library, unnamed),
        );
        break;
      }
      case 'moveUp':
      case 'moveDown':
        await act.step(
          here,
          acting,
          shownChildren(tree, acting.parentId, tools.library, unnamed),
          action === 'moveUp' ? -1 : 1,
        );
        break;
    }
    done?.(action);
  };
  return (
    <NodeSheet
      key={target.kind === 'top' ? `top-${spaceId}` : acting.id}
      tools={tools}
      acting={acting}
      offline={offline}
      deleteKind={async () => {
        const now = (await tools.ctx.keptContent?.queue.entries()) ?? [];
        return {
          kind: deleteKind(tree, acting, now, tools.library.manage.droppedOnDelete),
          drop: acting.kind === 'page' && tools.library.manage.dropOffered(now, acting.id),
        };
      }}
      folderName={folderName}
      currentName={acting.name}
      offered={
        filtered
          ? offersFor(target).filter(
              (each) => each.action !== 'moveUp' && each.action !== 'moveDown',
            )
          : offersFor(target)
      }
      run={run}
      moveTo={(copy) => {
        close();
        moveTo(acting, copy);
      }}
      share={() => {
        close();
        share(acting);
      }}
      restyle={() => {
        close();
        restyle(acting);
      }}
      transfer={(action) => {
        close();
        transfer(action, acting, target.kind === 'top');
      }}
      close={close}
      {...(extra && { extra })}
      start={start}
    />
  );
}
