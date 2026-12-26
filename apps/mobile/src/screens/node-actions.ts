// What a page or folder's sheet does (#1241), as the web's menus do it:
// through the page writer, so offline, or after a change waiting on this
// phone, each waits in the queue (ADR 0009, decision 7), or online through
// the server's own operation; then a notice says what happened, with Undo.
import type { QueryClient } from '@tanstack/react-query';
import type { copyOperations, moveOperations, PositionWrite } from '@wikistow/client';
import { ApiError, noAnswer } from '@wikistow/client/api';
import type { FolderId, PageId, SpaceId } from '@wikistow/contracts';
import {
  moveRoute,
  ordered,
  renameWay,
  waitingFor,
  type Destination,
  type Entry,
  type Shown,
} from '../manage';
import { chosenText, saidText, unreadableText, type Chosen } from '../moves';
import { isolated, openedName, shown as shownText, shownChildren, type Tree } from '../pages';
import { unreadableIn } from '../sharing';
import { heldText } from '../publishing';
import { filled } from '../words';
import { showNotice, type Notice } from './Notice';
import { inTrash } from './TrashScreen';
import { live, reloaded, treeChanged, type PagesTools } from './PagesTab';

/** What the sheet acts on: a page or folder in a space's tree, by the name its row shows. */
export type Acting = {
  spaceId: SpaceId;
  id: PageId | FolderId;
  kind: 'folder' | 'page';
  name: string;
  parentId: FolderId | null;
  /**
   * What the phone trusted as a page's `name`, its tree's title, was
   * checked (`titled`): the notices after name it only while the phone
   * still does (#1479). Without it, while it trusts what it did as the
   * action began.
   */
  trustAt?: number;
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

/** Someone changed the folder meanwhile, so it wasn't renamed: its name now, to show before the next Save. */
export class Renamed extends Error {
  readonly to: string;
  constructor(to: string) {
    super('The folder changed meanwhile');
    this.to = to;
  }
}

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
  if (error instanceof Renamed) return tools.words.manage.renameStale;
  // Told the trash, but it goes for good: nothing went, and Delete again asks saying so (#1618).
  if (error instanceof tools.library.manage.DropsForGood) return tools.words.manage.madeHere;
  if (error instanceof Changed || stale(error)) return tools.words.manage.changed;
  if (error instanceof ApiError && error.code === 'not-found') return tools.words.manage.gone;
  if (error instanceof ApiError && error.code === 'forbidden') return tools.words.trash.forbidden;
  if (noAnswer(error)) return filled(tools.words.pages.unreachable, { server: tools.server });
  return heldText(tools.words, error) ?? tools.words.trash.failed;
}

/** What changed: the space's tree, the trash, what's kept of the space, and the queue. */
async function reload({ tools, queries }: Pick<Here, 'tools' | 'queries'>, spaceId: SpaceId) {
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

/**
 * A notice's words naming `acting` (`say`): a page by its tree's title
 * only while the phone trusts what it did as that was checked, its note
 * or else `began`, as the action began; after a narrowing, Untitled, as
 * the tree then names it (#1479). A folder's name stays.
 */
export function naming(
  tools: PagesTools,
  acting: Pick<Acting, 'kind' | 'name' | 'trustAt'>,
  began: number,
  say: (name: string) => string,
): Pick<Notice, 'message' | 'named'> {
  const message = say(named(acting.name));
  if (acting.kind !== 'page') return { message };
  return {
    message,
    named: { trustAt: acting.trustAt ?? began, untitled: say(named(tools.words.pages.untitled)) },
  };
}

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
 * of its metadata as the tree has it; on the server, or waiting here.
 * `shown` is its name as the form last showed it: someone's rename since,
 * in the tree already or refused by the server, is `Renamed`, naming what
 * they made it. Nothing changed then, and the form shows that name before
 * the person saves again (#1303).
 */
export async function renameFolder(
  here: Here,
  acting: Acting,
  name: string,
  shown: string,
): Promise<void> {
  const folder = here.tree.folders.find((each) => each.id === acting.id);
  if (!folder?.metadata || folder.metadata.opened.kind !== 'current') throw new Changed();
  const now = folder.metadata.opened.metadata.name;
  const way = renameWay(name, shown, now);
  if (way === 'done') return;
  if (way === 'changed') throw new Renamed(now);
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
      const tree = here.queries.getQueryData<Tree>(['tree', acting.spaceId]);
      const theirs = openedName(
        tree?.folders.find((each) => each.id === acting.id)?.metadata ?? null,
      );
      throw theirs === null ? new Changed() : new Renamed(theirs);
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
export async function deleteNode(
  here: Here,
  acting: Acting,
  {
    dropChanges,
    mayDrop,
  }: {
    /**
     * For a page with changes waiting here: drop them, as the person chose
     * (`dropOffered`), rather than send them first, as the web's dialog offers.
     */
    dropChanges: boolean;
    /**
     * Whether the person was told it goes for good. If not, one that would
     * stays, and it fails (`DropsForGood`), to ask again saying so: what
     * waits here may have been unreadable when asked (#1618).
     */
    mayDrop: boolean;
  },
): Promise<void> {
  const { tools } = here;
  const began = tools.ctx.trust.narrowed;
  const deleted = await writer(tools).deleteNode({
    spaceId: acting.spaceId,
    nodeId: acting.id,
    node: acting.kind,
    name: acting.name,
    dropChanges,
    mayDrop,
  });
  await reload(here, acting.spaceId);
  if (deleted !== 'trashed') return;
  showNotice({
    ctx: tools.ctx,
    ...naming(tools, acting, began, (name) => filled(tools.words.manage.trashed, { name })),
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
    await tools.library.manage.refusePlacing(tools.ctx, { spaceId, parentId, positions: writes });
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
 * How a move or copy tells how it goes: how far it has got, where the
 * Move screen still shows it, and then how it went, in a notice, which is
 * said over whatever notice is shown then, so nothing is missed.
 */
export type Running = {
  /** How far it has got; `stoppable` false once it no longer stops, as its finish is sent. */
  progress(message: string, stoppable?: boolean): void;
  /** How it went. */
  finish(next: Notice): void;
};

/** A move that goes on behind its screen, as the web's quiet moves: a running notice, then how it went. */
export function running(
  tools: PagesTools,
  message: string,
  /** Where it names a page by its title (`naming`). */
  titled?: Notice['named'],
): Running {
  showNotice({ ctx: tools.ctx, message, ...(titled && { named: titled }), running: true });
  return { progress: () => {}, finish: (next) => showNotice(next) };
}

/** A move across a share's edge would give access to items this app can't read: nothing moved. */
export class Unreadable extends Error {
  readonly count: number;
  constructor(count: number) {
    super('Unreadable items');
    this.count = count;
  }
}

/** How many items of a move across a share's edge this app can't read (`unreadableIn`): none for any other. */
export const unreadableOf = (preview: moveOperations.MovePreview) =>
  preview.crossing ? unreadableIn(preview) : 0;

/**
 * What a failed move within its space says, as the web's `moveMessage`;
 * null once the session ended (the caller signs out).
 */
export function moveFailureText(
  tools: PagesTools,
  error: unknown,
  kind: 'folder' | 'page',
): string | null {
  if (error instanceof ApiError && error.code === 'unauthenticated') return null;
  if (error instanceof Changed) return tools.words.moves.changed;
  if (error instanceof Unreadable) return unreadableText(tools.words, error.count);
  if (noAnswer(error)) return filled(tools.words.pages.unreachable, { server: tools.server });
  const held = heldText(tools.words, error);
  if (held) return held;
  const said = tools.library.manage.moveSaid(error, kind);
  return saidText(tools.words, said, error, tools.library.sharing);
}

/**
 * What a failed copy, or move into another space, says, as the web's
 * `copyMessage` for one with no screen left to look again in; null once
 * the session ended. `tried` is false for a preview that failed.
 */
export function copyFailureText(
  tools: PagesTools,
  error: unknown,
  copy: boolean,
  tried: boolean | 'dropped' = 'dropped',
): string | null {
  if (error instanceof ApiError && error.code === 'unauthenticated') return null;
  if (noAnswer(error)) return filled(tools.words.pages.unreachable, { server: tools.server });
  const { library, words } = tools;
  const held = heldText(words, error);
  if (held) return held;
  const text = saidText(words, library.manage.copySaid(error, copy, tried), error, library.sharing);
  return text;
}

/**
 * Move to… within its own space (the web's `MoveHere`): on this phone, sent
 * after what waits, offline, while it has a change waiting, or into a
 * folder made offline; otherwise on the server. One across a shared
 * folder's edge goes as `shown` worked it out, the preview whose notes the
 * person saw, rewrapping keys, `notice` saying how far it has got. Any
 * other is worked out now (`previewMove`), and one that crosses after all,
 * which the tree didn't show, is `Changed`: its notes come first. So is
 * one moved meanwhile from where the tree shows it. A notice says where it
 * went, with Undo, which moves it back where it was.
 */
export async function moveTo(
  here: Here,
  acting: Acting,
  to: Destination,
  /** The place as the person reads it, for the notice. */
  where: string,
  {
    shown,
    notice,
  }: {
    /** The preview shown, for a move across a share's edge. */
    shown?: moveOperations.MovePreview | undefined;
    notice: Running;
  },
): Promise<void> {
  const { tools, entries } = here;
  const { library, ctx, words } = tools;
  const began = ctx.trust.narrowed;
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
  const across = shown?.crossing === true;
  /**
   * On the server, from `expected`, where it must still be: else someone
   * moved it meanwhile. `worked` is the preview shown; without one, a move
   * that crosses is refused, unless `crosses` allows it, as Undo moves one
   * back across the edge it crossed.
   */
  const onServer = async (
    expected: FolderId | null,
    parentId: FolderId | null,
    {
      worked,
      crosses = false,
      position,
    }: {
      worked?: moveOperations.MovePreview | undefined;
      crosses?: boolean;
      position?: string | null;
    } = {},
  ) => {
    const preview =
      worked ??
      (await library.manage.previewMove(ctx, {
        spaceId: acting.spaceId,
        nodeId: acting.id,
        parentId,
        ...(position !== undefined && { position: position as never }),
      }));
    // Who can read it would change, unasked: looked at again.
    // Moved meanwhile from where the tree shows it: looked at again.
    if ((preview.crossing && !worked && !crosses) || preview.fromParentId !== expected) {
      throw new Changed();
    }
    // Nobody checked what this app can't read, so it isn't moved across.
    const unreadable = unreadableOf(preview);
    if (unreadable > 0) throw new Unreadable(unreadable);
    try {
      await library.manage.moveNode(ctx, {
        preview,
        ...(preview.crossing && {
          onProgress: ({ records, total }: { records: number; total: number }) =>
            notice.progress(
              filled(words.moves.moveCounted, {
                done: records.toLocaleString(),
                total: total.toLocaleString(),
              }),
            ),
        }),
      });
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
  // Keys changed: the page, as it is shown, loads again, with who can read it now.
  const reloadAll = async () => {
    await reload(here, acting.spaceId);
    if (across) await reloaded(here.queries, ['page', acting.spaceId]);
  };
  try {
    if (route === 'device' && !across) await onDevice(to.parentId);
    else {
      if (across) notice.progress(words.moves.moveStarted);
      await onServer(from, to.parentId, { worked: shown });
    }
  } catch (error) {
    if (error instanceof Changed) await reload(here, acting.spaceId);
    throw error;
  }
  await reloadAll();
  notice.finish({
    ctx,
    ...naming(tools, acting, began, (name) => filled(words.manage.moved, { name, place: where })),
    undo: async () => {
      // Back as it went: on this phone if it waits here, else on the server.
      if (route === 'device' && !across) await onDevice(back.parentId, back.position);
      else {
        await onServer(to.parentId, back.parentId, { crosses: across, position: back.position });
      }
      await reloadAll();
    },
    undoFailed: (error) => moveFailureText(tools, error, acting.kind),
    signedOut: tools.signedOut,
  });
}

/** The person stopped a copy before its finish was sent: nothing was made. */
export class Stopped extends Error {}

/**
 * Make a copy or move as `worked` worked it out, `notice` saying how far it
 * has got, and `stopping` stopping it until its finish is sent (`Stopped`).
 * A failure is the web's (`copyFailure`): a finish that may have made it,
 * or a refusal naming pages.
 */
async function makeCopy(
  tools: PagesTools,
  worked: copyOperations.CopyPreview,
  notice: Pick<Running, 'progress'>,
  stopping?: AbortSignal,
): Promise<copyOperations.MadeCopy> {
  const { library, ctx, words } = tools;
  const counted = worked.kind === 'copy' ? words.moves.copyCounted : words.moves.moveAcrossCounted;
  // Once its finish is sent, it no longer stops: the finish decides.
  const onProgress = ({ stage, sent, total }: copyOperations.CopyProgress) =>
    stage === 'finishing'
      ? notice.progress(words.moves.finishing, false)
      : notice.progress(
          filled(counted, { done: sent.toLocaleString(), total: total.toLocaleString() }),
        );
  try {
    return await library.manage.makeCopy(ctx, worked, {
      onProgress,
      ...(stopping && { signal: stopping }),
    });
  } catch (caught) {
    if (caught instanceof library.manage.CopyStopped) throw new Stopped();
    throw await library.manage.copyFailure(
      caught,
      async () => (await library.loadTree(ctx, worked.source.spaceId)).pages,
    );
  }
}

/**
 * Copy to…, or Move to… into another space (the web's `ConfirmCopy`): the
 * copy or move as `preview` worked it out, whose notes the person saw,
 * sealed again for where it goes and sent, `notice` saying how far it has
 * got, and `signal` stopping it until its finish is sent (`Stopped`). Then
 * the notice
 * says where it went, with Undo where the person owns that space, as only
 * its owners delete things there or move them out (ADR 0007, decision 2):
 * a copy goes to the trash, and a move goes back where it was. A failure is
 * the web's (`copyFailure`): a finish that may have made it, or a refusal
 * naming pages, which the notice names.
 */
export async function copyTo(
  here: Here,
  acting: Acting,
  preview: copyOperations.CopyPreview,
  to: Chosen,
  {
    notice,
    signal,
    ownsDestination,
  }: {
    notice: Running;
    /** Stop: aborted, it stops before the next node is sealed or sent. */
    signal: AbortSignal;
    /** Whether the person owns the space it goes to, who alone takes it back from there. */
    ownsDestination: boolean;
  },
): Promise<void> {
  const { tools } = here;
  const { library, ctx, words } = tools;
  const began = ctx.trust.narrowed;
  const copy = preview.kind === 'copy';
  const source = preview.source.spaceId;
  // Where it was, for Undo to put it back.
  const fromParentId =
    (acting.kind === 'folder'
      ? here.tree.folders.find((each) => each.id === acting.id)
      : here.tree.pages.find((each) => each.id === acting.id)
    )?.parentId ?? null;
  const make = (worked: copyOperations.CopyPreview, stopping?: AbortSignal) =>
    makeCopy(tools, worked, notice, stopping);
  // Both spaces' trees, and after a move, the page where it was, which follows it.
  const reloadBoth = async (spaces: readonly SpaceId[], moved: boolean) => {
    await Promise.all(spaces.map((spaceId) => reload(here, spaceId)));
    if (moved)
      await Promise.all(spaces.map((spaceId) => reloaded(here.queries, ['page', spaceId])));
  };
  const made = await make(preview, signal);
  await reloadBoth([...new Set([source, made.spaceId])], !copy);
  const sameSpace = to.spaceId === source;
  const place = chosenText(words, to, sameSpace);
  const said = (end: string) =>
    naming(
      tools,
      acting,
      began,
      (name) => `${filled(copy ? words.moves.copied : words.manage.moved, { name, place })}${end}`,
    );
  if (!ownsDestination) {
    const ownerOnly = filled(copy ? words.moves.ownerDeletes : words.moves.ownerMoves, {
      space: isolated(to.spaceName),
    });
    notice.finish({ ctx, ...said(` ${ownerOnly}`) });
    return;
  }
  notice.finish({
    ctx,
    ...said(''),
    undo: copy
      ? async () => {
          // The copy goes to the trash, where its space's owners can restore it.
          await writer(tools).deleteNode({
            spaceId: made.spaceId,
            nodeId: made.nodeId,
            node: acting.kind,
            name: acting.name,
          });
          await reload(here, made.spaceId);
        }
      : async () => {
          // Moved back where it was: its old addresses follow it there (ADR 0007, decision 9).
          const backPreview = await library.manage.previewCopy(ctx, {
            kind: 'move',
            source: { spaceId: made.spaceId, nodeId: made.nodeId },
            destination: { spaceId: source, parentId: fromParentId },
          });
          await make(backPreview);
          await reloadBoth([...new Set([source, made.spaceId])], true);
        },
    undoFailed: (error) =>
      copy ? failureText(tools, error) : copyFailureText(tools, error, false, 'dropped'),
    signedOut: tools.signedOut,
  });
}

/**
 * Everything in a space, copied or moved into another (#1368), as the web's
 * `ConfirmCopy` for no node: as `preview` worked it out, whose notes the
 * person saw, `notice` saying how far it has got, and `signal` stopping it
 * until its finish is sent (`Stopped`). Where it went has an order of its
 * own, what arrived goes last there, in the order shown, as one item would
 * (`filling`). Then both spaces' trees load again, and after a move, the
 * pages that were in it, which follow it. No Undo: a move into another
 * space can't be undone, and the screen says so before it runs.
 */
export async function copySpaceTo(
  here: Omit<Here, 'tree'>,
  preview: copyOperations.CopyPreview,
  { notice, signal }: { notice: Pick<Running, 'progress'>; signal: AbortSignal },
): Promise<copyOperations.MadeCopy> {
  const { tools } = here;
  const { library, ctx, words } = tools;
  const made = await makeCopy(tools, preview, notice, signal);
  const { parentId } = preview.destination;
  try {
    const tree = await library.loadTree(ctx, made.spaceId);
    const waiting = (id: string) => waitingFor(here.entries, id);
    const unnamed = {
      space: words.pages.space,
      folder: words.pages.unreadableFolder,
      page: words.pages.untitled,
    };
    // A reorder of it waiting on this phone isn't in the server's tree: listed as the server places them instead.
    const reordering = here.entries.some(
      (entry) => entry.kind === 'order' && entry.id === (parentId ?? made.spaceId),
    );
    const writes = reordering
      ? null
      : library.manage.filling(ordered(shownChildren(tree, parentId, library, unnamed), waiting));
    if (writes) await writePositions({ ...here, tree }, made.spaceId, parentId, writes);
  } catch {
    // Listed by name there instead, as the web leaves it.
  }
  const source = preview.source.spaceId;
  await Promise.all([source, made.spaceId].map((spaceId) => reload(here, spaceId)));
  if (preview.kind === 'move') await reloaded(here.queries, ['page', source]);
  return made;
}
