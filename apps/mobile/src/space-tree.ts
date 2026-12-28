// A space's tree as the phone shows it, with the changes waiting on this
// phone. Pure but for React Query's client, so Node's tests run it.
import type { QueryClient } from '@tanstack/react-query';
import type { ClientContext, queueOperations } from '@wikistow/client';
import { followUnreadChanges, type MayLackChanges } from '@wikistow/client/unread-changes';
import type { SpaceId } from '@wikistow/contracts';
import { tick } from './access';
import { orKept, type PagesLibrary, type Tree } from './pages';
import { carryAsked } from './space-refusals';
import { carryChecked } from './trust-checked';

/** What reading a tree needs of the tabs' tools (`PagesTools`). */
interface TreeTools {
  ctx: ClientContext;
  library: Pick<PagesLibrary, 'loadTree' | 'keptTree' | 'keptSpaceList' | 'withQueued' | 'NotKept'>;
}

/**
 * A space's tree as the phone shows it. `changesUnread`: without the
 * changes waiting on this phone, which couldn't be listed as it loaded.
 * They are laid over it once they can (`followUnreadTrees`, #1650).
 */
export type SpaceTree = Tree & MayLackChanges;

/** Whether, and when, a tree's read asked the server itself. */
export type ServedTree = { asked: number; served: boolean };

/** Every change waiting on this phone, or null while they can't be listed. */
const waiting = async (ctx: ClientContext): Promise<queueOperations.QueueEntry[] | null> => {
  const queue = ctx.keptContent?.queue;
  return queue ? queue.entriesOrFail().catch(() => null) : [];
};

/**
 * A space's tree as the phone shows it: from the server (`fromServer`), or
 * what's kept, with the changes waiting on this phone (`withQueued`), as the
 * web's `treeQuery` shows them, folders and pages made here and not sent
 * yet included (#1240). A space the phone never kept the tree of, with
 * something made in it here, is a tree of its own with that in it
 * (`bareTree`). The Pages tab's tree and the editor's links both read it so.
 * Marked `changesUnread` where the changes waiting couldn't be listed.
 */
export async function spaceTree(
  tools: TreeTools,
  spaceId: SpaceId,
  fromServer: boolean,
  /** Told when the server was asked, and whether it answered. */
  read?: ServedTree,
): Promise<SpaceTree> {
  const { ctx, library } = tools;
  // Null: a queue that can't be listed shows the tree as the server has it.
  const entries = await waiting(ctx);
  const tree = await orKept(
    fromServer,
    async () => {
      if (read) read.asked = tick();
      const loaded = await library.loadTree(ctx, spaceId);
      if (read) read.served = true;
      return loaded;
    },
    async () => {
      try {
        return await library.keptTree(ctx, spaceId);
      } catch (error) {
        // Not kept yet, as a space listed just before the phone went
        // offline: what was made in it here still shows, in a tree of its own.
        const bare =
          error instanceof library.NotKept ? bareTree(tools, spaceId, entries ?? []) : null;
        if (bare) return bare;
        throw error;
      }
    },
    library,
  );
  const shown = (await ctx.heldChanges?.shown(tree)) ?? tree;
  return entries ? library.withQueued(shown, spaceId, entries) : { ...shown, changesUnread: true };
}

/**
 * A space's tree with nothing in it but the space, as the kept space list
 * has it, for one whose tree the phone never kept: only where something was
 * made in it on this phone, which the queue then puts in it. Null otherwise.
 */
function bareTree(
  tools: TreeTools,
  spaceId: SpaceId,
  entries: readonly { kind: string; spaceId: string; newPage?: unknown }[],
): Tree | null {
  const made = entries.some(
    (entry) =>
      entry.spaceId === spaceId &&
      (entry.kind === 'folder' || (entry.kind === 'page' && entry.newPage)),
  );
  if (!made) return null;
  let space;
  try {
    space = tools.library.keptSpaceList(tools.ctx).spaces.find((each) => each.id === spaceId);
  } catch {
    return null;
  }
  if (!space) return null;
  const { id, role, canPublish, permissionVersion, metadata } = space;
  return {
    space: { id, role, canPublish, permissionVersion, metadata },
    shares: [],
    folders: [],
    pages: [],
    agentActivity: null,
  };
}

/** `tree`, shown without the changes waiting, with `entries`, those waiting now, laid over it. */
function laidOver(
  { library }: TreeTools,
  tree: SpaceTree,
  spaceId: SpaceId,
  entries: queueOperations.QueueEntry[],
): SpaceTree {
  const laid = { ...library.withQueued(tree, spaceId, entries), changesUnread: false };
  // Its titles are the ones checked before, so they stay (`recheckOnNarrowing`).
  carryChecked(tree, laid);
  // And it is from the server still, if it was.
  carryAsked(tree, laid);
  return laid;
}

/**
 * Until the returned function is called, lay the changes waiting on this
 * phone over the trees on screen that loaded while those couldn't be
 * listed, as the web does (`followUnreadChanges`).
 */
export const followUnreadTrees = (queries: QueryClient, tools: TreeTools): (() => void) =>
  followUnreadChanges(
    () =>
      queries
        .getQueryCache()
        .findAll({ queryKey: ['tree'], type: 'active', fetchStatus: 'idle' })
        .map((query) => {
          const { state } = query;
          const tree = state.data as SpaceTree;
          return {
            tree,
            state,
            lay: (entries) =>
              query.setState({
                data: laidOver(tools, tree, query.queryKey[1] as SpaceId, entries),
              }),
          };
        }),
    () => waiting(tools.ctx),
  );

/**
 * As `followUnreadTrees`, for the tree a screen reads for itself, as the
 * editor does for its links: `held` is another object once that tree is
 * asked for or taken again, and `take` shows it.
 */
export const followUnreadTree = (
  tools: () => TreeTools,
  spaceId: SpaceId,
  held: () => { tree: SpaceTree | null },
  take: (tree: SpaceTree) => void,
): (() => void) =>
  followUnreadChanges(
    () => {
      const state = held();
      const { tree } = state;
      if (!tree) return [];
      return [{ tree, state, lay: (entries) => take(laidOver(tools(), tree, spaceId, entries)) }];
    },
    () => waiting(tools().ctx),
  );
