import {
  copyOperations,
  moveOperations,
  sharingOperations,
  spaceOperations,
  type ClientContext,
  type FolderId,
  type PageId,
  orderOperations,
  type Position,
  type PositionWrite,
  type Region,
  type SpaceId,
} from '@wikistow/client';
import { ApiError, outcomeUnknown, refusedForNow } from '@wikistow/client/api';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { Fragment, type ReactNode } from 'react';
import { Trans } from 'react-i18next';
import { Name } from '@/components/name';
import { runCommand } from '../commands/command';
import { copyNode, moveNode } from '../commands/page-commands';
import { requirementsHere } from '../commands/ui-commands';
import { contentChanged } from '../data/content-changed';
import { pageWriter } from '../data/offline-changes';
import { fetchLatest, refreshAccess, spacesQuery, trashQuery, treeQuery } from '../data/queries';
import { errorMessage } from '../errors';
import { UnreadableCommentFix } from '../comments/unreadable';
import { isStale, unreadableCommentMessage } from '../sharing/messages';
import { pageTitle } from '../shell/sidebar';
import { nameOf, shareName } from '../sharing/names';
import { useAvailability } from '../shell/availability';
import { childrenOf, landing, writePositions } from '../shell/tree-order';
import { i18n, useT } from '../i18n';
import { PLAIN, useClient } from '../vault/store';
import type { Chosen } from './confirm-copy';
import { READ_BUDGET_MS } from './markdown-worker';
import { copyMessage, FinishUnknown, moveMessage, namedPages, PagesRefused } from './messages';
import { moveRoute, type Moving } from './move-dialog';
import { pageReader } from './page-reader';
import { showNotice, whileUnderway, type Notice } from './undo-notice';
import { listedNodes } from './listed-nodes';
import { Named } from './named';

type Tree = Awaited<ReturnType<typeof spaceOperations.loadTree>>;

/**
 * The two things a move or copy says (#376), each only when it applies: who
 * will be able to read it that can't now, by the shared folder or space it
 * goes into, and what the move ends. Losing access goes unsaid.
 */
export type MoveNotes = {
  reaches: { who: 'members' | 'owners'; name: string; folder: boolean } | null;
  ends: Ends | null;
};

type Ends = {
  shares: string[];
  agents: string[];
  publicLinks: string[];
  publications: { page: string; space: string }[];
  /** Pages that arrive without their published version, as the mover can't publish there. */
  unpublished: string[];
  /** Earlier versions, which a move into another space leaves out. */
  history: boolean;
};

const NO_ENDS: Ends = {
  shares: [],
  agents: [],
  publicLinks: [],
  publications: [],
  unpublished: [],
  history: false,
};

const untitled = () => i18n.t('untitled', { ns: 'page' });
const titleOf = (title: string | null) => (title?.trim() ? title : untitled());

// Who reads `region` of `tree`: the owners of the space, or a share's members, by its folder or space.
function readersOf(
  tree: Tree | undefined,
  region: Region,
  spaceName: string,
): MoveNotes['reaches'] {
  if (region.kind === 'owner') return { who: 'owners', name: spaceName, folder: false };
  const rootId = tree?.shares.find((s) => s.shareId === region.shareId)?.rootId ?? null;
  return rootId === null
    ? { who: 'members', name: spaceName, folder: false }
    : { who: 'members', name: shareName(tree, rootId), folder: true };
}

/** What a move within one space says: who gains access to it, and agents whose folder ends. */
export const moveNotes = (
  tree: Tree | undefined,
  preview: moveOperations.MovePreview,
  spaceName: string,
): MoveNotes => ({
  reaches: preview.gains.length > 0 ? readersOf(tree, preview.to, spaceName) : null,
  ends:
    preview.endingPicks.length > 0
      ? { ...NO_ENDS, agents: preview.endingPicks.map((agent) => agent.name) }
      : null,
});

/**
 * What a copy, or a move into another space, says: who can read it there
 * that can't now, or everyone there when that can't be told, and for a move,
 * what it ends, earlier versions always among them.
 */
export function copyNotes(
  tree: Tree | undefined,
  preview: copyOperations.CopyPreview,
  spaceName: string,
  spaces: readonly { id: string; metadata: Parameters<typeof nameOf>[0] }[] | undefined,
): MoveNotes {
  const names = new Map(preview.nodes.map((n) => [n.sourceId, titleOf(n.name)]));
  const named = (id: string) => names.get(id) ?? untitled();
  const { ends } = preview;
  return {
    reaches:
      preview.gains === null || preview.gains.length > 0
        ? readersOf(tree, preview.destination.region, spaceName)
        : null,
    ends: ends && {
      shares: ends.shares.map((share) => named(share.rootId)),
      agents: ends.agentPicks.map((agent) => agent.name),
      publicLinks: ends.publicLinks.map(named),
      publications: ends.publications.map(({ pageId, spaceId }) => ({
        page: named(pageId),
        space:
          nameOf(spaces?.find((s) => s.id === spaceId)?.metadata) ??
          i18n.t('notes.anotherSpace', { ns: 'page' }),
      })),
      unpublished: preview.unpublished
        .filter((page) => !ends.publicLinks.includes(page.pageId))
        .map((page) => titleOf(page.title)),
      history: true,
    },
  };
}

/** The notes that apply, one line each, under the place chosen or in the notice after a drop. */
export function MoveNotesLines({ notes }: { notes: MoveNotes | null }) {
  const { t } = useT('page');
  if (!notes) return null;
  const { reaches, ends } = notes;
  // One of a kind by its name, or how many.
  const one = (
    names: string[],
    key: 'share' | 'agent' | 'publicLink' | 'unpublished',
  ): ReactNode[] =>
    names.length === 0
      ? []
      : names.length === 1
        ? [
            <Trans
              key={key}
              t={t}
              i18nKey={`notes.ends.${key}`}
              components={{ name: <Named text={names[0] ?? ''} /> }}
            />,
          ]
        : [t(`notes.ends.${key}Many`, { count: names.length })];
  const publication = ends?.publications.length === 1 ? ends.publications[0] : undefined;
  const ended = ends
    ? [
        ...one(ends.shares, 'share'),
        ...one(ends.agents, 'agent'),
        ...one(ends.publicLinks, 'publicLink'),
        ...(publication
          ? [
              <Trans
                key="publication"
                t={t}
                i18nKey="notes.ends.publication"
                components={{
                  name: <Named text={publication.page} />,
                  space: <Named text={publication.space} />,
                }}
              />,
            ]
          : ends.publications.length > 1
            ? [t('notes.ends.publicationMany', { count: ends.publications.length })]
            : []),
        ...one(ends.unpublished, 'unpublished'),
      ]
    : [];
  return (
    <>
      {reaches && (
        <p className="text-sm">
          <Trans
            t={t}
            i18nKey={
              reaches.who === 'owners'
                ? 'notes.reaches.owners'
                : reaches.folder
                  ? 'notes.reaches.membersFolder'
                  : 'notes.reaches.members'
            }
            components={{ name: <Named text={reaches.name} /> }}
          />
        </p>
      )}
      {ends && (ended.length > 0 || ends.history) && (
        <p className="text-sm">
          {ended.length === 0 ? (
            t('notes.history')
          ) : (
            <Trans
              t={t}
              i18nKey={ends.history ? 'notes.endsAndHistory' : 'notes.endsOnly'}
              components={{ list: <>{listedNodes(ended)}</> }}
            />
          )}
        </p>
      )}
    </>
  );
}

/** Where it went, as a notice says it: in this space by its folder, or in another by the space too. */
function PlaceLabel({ to, sameSpace }: { to: Chosen; sameSpace: boolean }) {
  const { t } = useT('page');
  const path = to.place.path.map((folder, i) => (
    <Fragment key={i}>
      {i > 0 && ' › '}
      <Name>{folder}</Name>
    </Fragment>
  ));
  if (sameSpace) {
    return to.place.parentId === null ? (
      <Trans t={t} i18nKey="notice.top" components={{ space: <Named text={to.spaceName} /> }} />
    ) : (
      path
    );
  }
  return (
    <>
      <Name>{to.spaceName}</Name>
      {to.place.path.length > 0 && ' › '}
      {path}
    </>
  );
}

/** What a notice says once a move or copy is done. */
function MovedMessage({
  name,
  to,
  sameSpace,
  copy,
}: Omit<Moved, 'moving' | 'undo'> & { name: string }) {
  const { t } = useT('page');
  return (
    <Trans
      t={t}
      i18nKey={copy ? 'notice.copied' : 'notice.moved'}
      components={{
        name: <Named text={name} />,
        place: <PlaceLabel to={to} sameSpace={sameSpace} />,
      }}
    />
  );
}

/** Who alone can take back a move or copy into a space the person doesn't own. */
function OwnerOnly({ spaceName, copy }: { spaceName: string; copy: boolean }) {
  const { t } = useT('page');
  return (
    <Trans
      t={t}
      i18nKey={copy ? 'notice.ownerDeletes' : 'notice.ownerMoves'}
      components={{ space: <Named text={spaceName} /> }}
    />
  );
}

/** What a notice says while a drop's move or copy runs. */
function MovingMessage({ name, copy }: { name: string; copy: boolean }) {
  const { t } = useT('page');
  return (
    <Trans
      t={t}
      i18nKey={copy ? 'notice.copying' : 'notice.moving'}
      components={{ name: <Named text={name} /> }}
    />
  );
}

/**
 * Move it on this device, sent once the server answers (#331), to
 * `position` there if given (#400).
 */
export const moveOnDevice = (
  ctx: ClientContext,
  spaceId: SpaceId,
  moving: Pick<Moving, 'id' | 'kind' | 'name'>,
  parentId: FolderId | null,
  position?: Position | null,
) =>
  pageWriter(ctx).moveNode({
    spaceId,
    nodeId: moving.id,
    node: moving.kind,
    name: moving.name,
    parentId,
    ...(position !== undefined && { position }),
  });

/** Where a move is taken back to: the folder it was in, and its place there. */
type Back = {
  spaceId: SpaceId;
  moving: Moving;
  parentId: FolderId | null;
  position?: Position | null | undefined;
};

// What a move changes: who has access to what, and where pages are.
export const refreshMoved = (queryClient: QueryClient, ctx: ClientContext) =>
  Promise.all([
    refreshAccess(queryClient, ctx),
    queryClient.invalidateQueries({ queryKey: [PLAIN, 'page'] }),
    queryClient.invalidateQueries({ queryKey: [PLAIN, 'history'] }),
  ]);

/**
 * How many items a move across a share's edge would give access to that
 * this app can't read: it won't move those across, since nobody checked them.
 */
export const unreadableIn = (preview: moveOperations.MovePreview) =>
  preview.crossing
    ? preview.folders.filter((f) => nameOf(f.metadata) === null).length +
      preview.pages.filter((p) => p.title === null).length
    : 0;

export const unreadableMessage = (count: number) =>
  i18n.t('notes.unreadable', { ns: 'page', count });

/** A refusal this app makes itself, in its own words. */
export class MoveRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MoveRefused';
  }
}

/** Make a move within one space, as worked out: it changes keys when it crosses a share's edge. */
export async function moveNow(
  ctx: ClientContext,
  preview: moveOperations.MovePreview,
  onProgress?: (progress: { records: number; total: number | null }) => void,
) {
  const unreadable = unreadableIn(preview);
  if (unreadable > 0) throw new MoveRefused(unreadableMessage(unreadable));
  await runCommand(
    moveNode,
    { preview },
    { satisfies: requirementsHere(), ctx, ...(onProgress && { onProgress }) },
  );
}

/**
 * Make a copy, or a move into another space, as worked out. A finish whose
 * answer was lost may have made it (`FinishUnknown`); a refusal naming
 * pages says which and why (`PagesRefused`). Stopped by `signal` before
 * its finish was sent, it throws `copyOperations.CopyStopped`.
 */
export async function copyNow(
  ctx: ClientContext,
  preview: copyOperations.CopyPreview,
  {
    onProgress,
    signal,
  }: { onProgress?: (progress: copyOperations.CopyProgress) => void; signal?: AbortSignal } = {},
): Promise<copyOperations.MadeCopy> {
  let made: copyOperations.MadeCopy | null = null;
  try {
    await runCommand(
      copyNode,
      { preview },
      {
        satisfies: requirementsHere(),
        ctx,
        ...(onProgress && { onProgress }),
        ...(signal && { signal }),
        onMade: (copied) => {
          made = copied;
        },
      },
    );
  } catch (caught) {
    // Left for its finish, whose answer was lost or which stayed busy.
    if (caught instanceof copyOperations.CopyKept) throw new FinishUnknown();
    const pageIds = namedPages(caught);
    if (!pageIds) throw caught;
    // Both refusals naming pages are `forbidden`: a page the source's
    // tree lists with no version has nothing to copy.
    const { pages } = await spaceOperations
      .loadTree(ctx, preview.source.spaceId)
      .catch(() => ({ pages: [] }));
    const empty = pages.filter((p) => p.draftHead === null && p.publishedHead === null);
    throw new PagesRefused(
      pageIds.every((id) => empty.some((p) => p.id === id))
        ? 'nothing-to-copy'
        : 'published-elsewhere',
      pageIds,
    );
  }
  if (!made) throw new Error(i18n.t('notice.madeNothing', { ns: 'page' }));
  return made;
}

/** Both trees, after a copy or a move into another space, and who has access, after a move. */
export async function refreshCopied(
  queryClient: QueryClient,
  ctx: ClientContext,
  preview: copyOperations.CopyPreview,
  made: copyOperations.MadeCopy,
) {
  await contentChanged(queryClient, ctx, [
    { spaceId: preview.source.spaceId },
    { spaceId: made.spaceId },
  ]);
  if (preview.kind !== 'move') return;
  void refreshAccess(queryClient, ctx);
  // A page open where it was is gone now: loaded again, it follows its old address.
  void queryClient.invalidateQueries({ queryKey: [PLAIN, 'page'] });
}

/** Work out a copy, or a move into another space, reading links off the page's thread. */
export const previewCopy = (
  ctx: ClientContext,
  {
    kind,
    spaceId,
    nodeId,
    to,
    signal,
  }: {
    kind: 'copy' | 'move';
    spaceId: SpaceId;
    nodeId: FolderId | PageId | null;
    to: { spaceId: SpaceId; parentId: FolderId | null };
    signal?: AbortSignal;
  },
) =>
  copyOperations.previewCopy(ctx, {
    kind,
    source: { spaceId, nodeId },
    destination: to,
    read: (markdown) =>
      pageReader.run('links', markdown, { budgetMs: READ_BUDGET_MS, ...(signal && { signal }) }),
  });

/** How a move or copy is taken back, and what its failure says. */
export type Undo = { run: () => Promise<void>; message: (error: unknown) => string };

type Moved = {
  moving: Pick<Moving, 'name'>;
  to: Chosen;
  sameSpace: boolean;
  copy: boolean;
  /**
   * Null in a space the person doesn't own: only its owners move things out
   * of it, or delete them.
   */
  undo: Undo | null;
  /** After a drop, which no dialog showed them before. */
  notes?: MoveNotes | null;
};

const movedNotice = (
  ctx: ClientContext,
  { moving, to, sameSpace, copy, undo, notes }: Moved,
): Notice => ({
  ctx,
  message: <MovedMessage name={moving.name} to={to} sameSpace={sameSpace} copy={copy} />,
  ...((notes || !undo) && {
    notes: (
      <>
        <MoveNotesLines notes={notes ?? null} />
        {!undo && (
          <p className="text-sm">
            <OwnerOnly spaceName={to.spaceName} copy={copy} />
          </p>
        )}
      </>
    ),
  }),
  ...(undo && { undo: undo.run, undoMessage: undo.message }),
});

/** Say where a move or copy went, with Undo (`UndoNotice`). */
export const noteMoved = (ctx: ClientContext, moved: Moved) => showNotice(movedNotice(ctx, moved));

/**
 * Take back a move within one space: move it back where it was, and to its
 * place there, worked out afresh.
 */
export function undoMove(
  ctx: ClientContext,
  queryClient: QueryClient,
  { spaceId, moving, parentId, position }: Back,
): Undo {
  return {
    run: async () => {
      const preview = await moveOperations.previewMove(ctx, {
        spaceId,
        nodeId: moving.id,
        parentId,
        ...(position !== undefined && { position }),
      });
      await moveNow(ctx, preview);
      await refreshMoved(queryClient, ctx);
    },
    message: (caught) =>
      caught instanceof MoveRefused ? caught.message : moveMessage(caught, moving.kind),
  };
}

/** Take back a move waiting on this device: it waits to go back where it was instead. */
export const undoOnDevice = (
  ctx: ClientContext,
  { spaceId, moving, parentId, position }: Back,
): Undo => ({
  run: () => moveOnDevice(ctx, spaceId, moving, parentId, position),
  message: (caught) => moveMessage(caught, moving.kind),
});

/**
 * Take back a copy, by putting the copy in the trash, or a move into
 * another space, by moving it back where it was: its old addresses follow
 * it there (ADR 0007, decision 9), and its public links come back with it.
 * Only an owner of a space moves things out of it (decision 2) or deletes
 * them, so nothing made in a space the person doesn't own has Undo (null).
 */
export function undoCopy(
  ctx: ClientContext,
  queryClient: QueryClient,
  {
    preview,
    made,
    moving,
    fromParentId,
    ownsDestination,
  }: {
    preview: copyOperations.CopyPreview;
    made: copyOperations.MadeCopy;
    moving: Moving;
    /** Where what moved was. */
    fromParentId: FolderId | null;
    /** Whether the person owns the space it went to. */
    ownsDestination: boolean;
  },
): Undo | null {
  if (!ownsDestination) return null;
  if (preview.kind === 'copy') {
    return {
      run: async () => {
        await pageWriter(ctx).deleteNode({
          spaceId: made.spaceId,
          nodeId: made.nodeId,
          node: moving.kind,
          name: moving.name,
        });
        await Promise.all([
          contentChanged(queryClient, ctx, { spaceId: made.spaceId }),
          queryClient.invalidateQueries({ queryKey: trashQuery(ctx).queryKey }),
        ]);
      },
      message: errorMessage,
    };
  }
  return {
    run: async () => {
      const back = await previewCopy(ctx, {
        kind: 'move',
        spaceId: made.spaceId,
        nodeId: made.nodeId,
        to: { spaceId: preview.source.spaceId, parentId: fromParentId },
      });
      const returned = await copyNow(ctx, back);
      await refreshCopied(queryClient, ctx, back, returned);
    },
    message: (caught) => copyMessage(caught, false, 'dropped'),
  };
}

/** Where a page or folder is in `tree`, for Undo to put it back. */
export const parentIn = (tree: Tree, moving: Pick<Moving, 'id'>) =>
  (tree.folders.find((f) => f.id === moving.id) ?? tree.pages.find((p) => p.id === moving.id))
    ?.parentId ?? null;

/**
 * A page or folder dropped where it goes, to move or copy there without a
 * dialog. Dropped on a line between rows, it lands just before `before`
 * there, or last for null (#400); else as anything moved in.
 */
export type Drop = {
  spaceId: SpaceId;
  moving: Moving;
  action: 'move' | 'copy';
  to: Chosen;
  before?: string | null;
};

/**
 * Where a move or copy into a folder lands, dropped on a line there: its
 * own position, and `restore`, which puts back the others' (#400). `clear`,
 * for a copy that gave the folder an order of its own by landing there,
 * takes its own position off, before Undo puts it in the trash: positions
 * there count, so the folder would keep that order (#1652).
 */
export type Landed = {
  position: Position | null;
  restore: () => Promise<void>;
  clear?: () => Promise<void>;
};

/**
 * Where a move into `parentId` lands, dropped just before `before`: its own
 * position, once the others there that need one have theirs, which this
 * writes first. Nothing for a drop that wasn't on a line. A move that then
 * fails, or is taken back, calls `restore`, so the folder lists as before.
 */
export async function landWhereDropped(
  ctx: ClientContext,
  availability: Pick<ReturnType<typeof useAvailability>, 'offline' | 'waiting'>,
  {
    tree,
    spaceId,
    nodeId,
    parentId,
    before,
  }: {
    tree: Tree;
    spaceId: SpaceId;
    nodeId: string;
    parentId: FolderId | null;
    before: string | null | undefined;
  },
): Promise<Landed | undefined> {
  if (before === undefined) return undefined;
  const { own, others } = landing(tree, availability, { nodeId, parentId, before });
  // Its move would be refused, with the others placed already.
  await ctx.heldChanges?.refuse([nodeId]);
  await orderOperations.refusePlacing(ctx, { spaceId, parentId, positions: [own, ...others] });
  const shown = childrenOf(tree, parentId).map(({ node }) => ({
    id: node.id,
    position: node.position,
  }));
  const write = (
    writes: readonly PositionWrite[],
    again?: Pick<Parameters<typeof writePositions>[1], 'taken' | 'keyOf'>,
  ) =>
    writePositions(ctx, {
      tree,
      spaceId,
      parentId,
      writes,
      offline: availability.offline,
      waiting: availability.waiting,
      ...again,
    });
  await write(others);
  // What is still to put back: less as the server takes it, so a try after a
  // failure writes over nothing placed since.
  let left = orderOperations.undoing(shown, others);
  // Nor does one whose answer was lost, as the same request keeps its key.
  const keys = new Map<string, string>();
  const keyOf = (positions: readonly PositionWrite[]) => {
    const request = JSON.stringify(positions);
    const key = keys.get(request) ?? `order:${crypto.randomUUID()}`;
    keys.set(request, key);
    return key;
  };
  const putBack = () => {
    const writes = left;
    const taken = (count: number) => {
      left = writes.slice(count);
    };
    return write(writes, { taken, keyOf });
  };
  const restore = async () => {
    try {
      await putBack();
    } catch (caught) {
      const refused =
        caught instanceof ApiError && (caught.code === 'stale-head' || caught.code === 'not-found');
      if (!refused) throw caught;
      // The server takes all of a request or none: one moved or deleted since
      // has no place here to put back, so the rest go without it. As the
      // server lists them, not as kept here, or with changes waiting here.
      const now = await spaceOperations.loadStructure(ctx, spaceId);
      const here = new Set<string>(
        [...now.folders, ...now.pages]
          .filter((node) => node.parentId === parentId)
          .map((node) => node.id),
      );
      const still = left.filter(({ nodeId }) => here.has(nodeId));
      if (still.length === left.length) throw caught;
      left = still;
      await putBack();
    }
  };
  return { position: own.position, restore };
}

/**
 * A copy just made in this space, dropped on a line there: it goes there
 * too, in the tree as it is now with the copy in it (`landWhereDropped`).
 * Nothing if that fails: the copy is made, so it stays where the server put
 * it, with Undo, rather than said to have failed (#1606).
 */
export async function landCopy(
  ctx: ClientContext,
  queryClient: QueryClient,
  availability: Pick<ReturnType<typeof useAvailability>, 'offline' | 'waiting'>,
  {
    made,
    parentId,
    before,
  }: {
    made: copyOperations.MadeCopy;
    parentId: FolderId | null;
    before: string | null | undefined;
  },
): Promise<Landed | undefined> {
  if (before === undefined) return undefined;
  try {
    // A load this joins may start over, as for a change in the offline queue,
    // or have begun before the copy was made: then it is read once more.
    const read = () => fetchLatest(queryClient, treeQuery(ctx, made.spaceId));
    const copyIn = (tree: Tree) =>
      [...tree.folders, ...tree.pages].find((node) => node.id === made.nodeId);
    let tree = await read();
    if (!copyIn(tree)) tree = await read();
    const copy = copyIn(tree);
    // Not listed, as in a tree kept for offline: it stays where the server put it.
    if (!copy) return undefined;
    const where = { tree, spaceId: made.spaceId, parentId };
    const landed = await landWhereDropped(ctx, availability, {
      ...where,
      nodeId: made.nodeId,
      before,
    });
    if (!landed) return undefined;
    await orRestore(landed, () =>
      writePositions(ctx, {
        ...where,
        writes: [{ nodeId: made.nodeId, position: landed.position }],
        offline: availability.offline,
        waiting: availability.waiting,
      }).catch((caught: unknown) => {
        // It may be on its line, so the others stay as that needs; Undo puts them back.
        if (!outcomeUnknown(caught)) throw caught;
      }),
    );
    // The server gives a copy a place in a folder with an order of its own,
    // its trash's included, and none in one listed by name.
    if (copy.position !== null) return landed;
    return {
      ...landed,
      // On the server at once, never on this device: an order sent from here
      // after the copy is in the trash leaves it out (`OfflineQueue`).
      clear: () =>
        orderOperations
          .arrange(ctx, {
            spaceId: made.spaceId,
            parentId,
            positions: [{ nodeId: made.nodeId, position: null }],
          })
          .catch((caught: unknown) => {
            // The server refused, as for a copy moved or deleted since: Undo goes
            // on. Else nothing is undone yet, and Undo can be pressed again.
            const refused =
              caught instanceof ApiError && !outcomeUnknown(caught) && !refusedForNow(caught);
            if (!refused) throw caught;
          }),
    };
  } catch {
    return undefined;
  }
}

/**
 * `undo`, then the order of the folder it went into as it was (`Landed`).
 * Pressed again after the order failed, it goes on from there: what it took
 * back already can't be taken back twice (#1675).
 */
export function restoring<U extends Undo | null>(undo: U, landed: Landed | undefined): U {
  if (!undo || !landed) return undo;
  let undone = false;
  return {
    ...undo,
    run: async () => {
      if (!undone) {
        await landed.clear?.();
        await undo.run();
        undone = true;
      }
      await landed.restore();
    },
  };
}

/** Run `work`; if it fails, put the folder's order back first (`Landed`). */
export async function orRestore<T>(landed: Landed | undefined, work: () => Promise<T>) {
  try {
    return await work();
  } catch (caught) {
    await landed?.restore().catch(() => {});
    throw caught;
  }
}

/**
 * Move or copy a drop at once (#376): no dialog, and a notice in the
 * corner says how it's going, then what happened, the notes that apply and
 * Undo, or why it couldn't. Something changed meanwhile is worked out again
 * once. Rewrapping, or copying, can take a while: the notice stays until
 * it's done.
 */
export function useQuietMove() {
  const ctx = useClient();
  const queryClient = useQueryClient();
  const availability = useAvailability();
  return (drop: Drop) => {
    const { moving, action, to, spaceId } = drop;
    const sameSpace = to.spaceId === spaceId;
    const copy = action === 'copy';
    const notice = showNotice({
      ctx,
      message: <MovingMessage name={moving.name} copy={copy} />,
      running: true,
    });
    // Said even after a later notice took the corner, so neither its notes nor a failure are missed.
    const say = (next: Notice) => {
      if (!notice.update(next)) showNotice(next);
    };
    const done = (notes: MoveNotes | null, undo: Undo | null) =>
      say(movedNotice(ctx, { moving, to, sameSpace, copy, undo, notes }));
    const failed = (message: string, notes?: ReactNode) =>
      say({ ctx, message, failed: true, ...(notes ? { notes } : {}) });

    async function moveHere() {
      const tree = await queryClient.ensureQueryData(treeQuery(ctx, spaceId));
      const node =
        tree.folders.find((f) => f.id === moving.id) ?? tree.pages.find((p) => p.id === moving.id);
      if (!node) throw new MoveRefused(i18n.t('notice.gone', { ns: 'page' }));
      const back = { spaceId, moving, parentId: node.parentId, position: node.position };
      const route = moveRoute(tree, moving, to.place.parentId, availability);
      if (route.route === null)
        throw new MoveRefused(route.hint ?? i18n.t('notice.cantMoveNow', { ns: 'page' }));
      const landed = await landWhereDropped(ctx, availability, {
        tree,
        spaceId,
        nodeId: moving.id,
        parentId: to.place.parentId,
        before: drop.before,
      });
      const position = landed?.position;
      if (route.route === 'device') {
        await orRestore(landed, () =>
          moveOnDevice(ctx, spaceId, moving, to.place.parentId, position),
        );
        return done(null, restoring(undoOnDevice(ctx, back), landed));
      }
      const work = () =>
        moveOperations.previewMove(ctx, {
          spaceId,
          nodeId: moving.id,
          parentId: to.place.parentId,
          ...(position !== undefined && { position }),
        });
      const preview = await orRestore(landed, async () => {
        let worked = await work();
        try {
          await moveNow(ctx, worked);
        } catch (caught) {
          if (!isStale(caught)) throw caught;
          // Worked out again, once: nothing was shown to go stale.
          worked = await work();
          await moveNow(ctx, worked);
        }
        return worked;
      });
      await refreshMoved(queryClient, ctx);
      done(
        moveNotes(tree, preview, to.spaceName),
        restoring(undoMove(ctx, queryClient, back), landed),
      );
    }

    async function copyThere() {
      const [source, tree, spaces] = await Promise.all([
        queryClient.ensureQueryData(treeQuery(ctx, spaceId)),
        queryClient.ensureQueryData(treeQuery(ctx, to.spaceId)),
        queryClient.ensureQueryData(spacesQuery(ctx)).catch(() => undefined),
      ]);
      const preview = await previewCopy(ctx, {
        kind: action,
        spaceId,
        nodeId: moving.id,
        to: { spaceId: to.spaceId, parentId: to.place.parentId },
      });
      const made = await copyNow(ctx, preview);
      // Dropped on a line in this space: the copy lands there too.
      const landed = sameSpace
        ? await landCopy(ctx, queryClient, availability, {
            made,
            parentId: to.place.parentId,
            before: drop.before,
          })
        : undefined;
      await refreshCopied(queryClient, ctx, preview, made);
      done(
        copyNotes(tree, preview, to.spaceName, spaces),
        restoring(
          undoCopy(ctx, queryClient, {
            preview,
            made,
            moving,
            fromParentId: parentIn(source, moving),
            ownsDestination: tree.space?.role === 'owner',
          }),
          landed,
        ),
      );
    }

    const within = !copy && sameSpace;
    // A comment that stops a move is named by its page, whose comments have Delete.
    const commentPage = (pageId: string) => {
      const listed = queryClient
        .getQueryData(treeQuery(ctx, spaceId).queryKey)
        ?.pages.find((p) => p.id === pageId);
      return listed ? pageTitle(listed.title) : null;
    };
    const work = within ? moveHere() : copyThere();
    whileUnderway(work);
    void work.catch((caught: unknown) => {
      if (caught instanceof sharingOperations.UnreadableComment) {
        failed(
          unreadableCommentMessage(caught, commentPage(caught.pageId)),
          <UnreadableCommentFix failure={caught} spaceId={spaceId} />,
        );
        return;
      }
      failed(
        caught instanceof MoveRefused
          ? caught.message
          : within
            ? moveMessage(caught, moving.kind)
            : copyMessage(caught, copy, 'dropped'),
      );
    });
  };
}
