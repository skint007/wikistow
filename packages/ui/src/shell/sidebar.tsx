import {
  hasOwnOrder,
  pageOperations,
  spaceOperations,
  type FolderId,
  type PageId,
  type SpaceId,
} from '@wikistow/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { ChevronDown, ChevronRight, CloudUpload, FolderPlus, Plus } from 'lucide-react';
import { TodaysNoteButton } from '../daily/todays-note';
import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { submitData } from '@/components/form/submit';
import { IconImage } from '@/components/icon-image';
import { SymbolIcon } from '@/components/symbol-icon';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Name, NameTag, plainText } from '@/components/name';
import { cn } from '@/lib/utils';
import { AgentActivityCard } from '../agents/activity-card';
import { contentChanged } from '../data/content-changed';
import { publicLinksQuery, spaceOrderQuery, treeQuery } from '../data/queries';
import { pageWriter } from '../data/offline-changes';
import { decryptedQuery } from '../page/attachments';
import {
  DeleteButton,
  DeletePageDialog,
  deleteNote,
  useDroppedOnDelete,
  useMovedInto,
} from '../page/delete-dialog';
import {
  copyDestinationsIn,
  destinationsIn,
  MoveDialog,
  moveRoute,
  useStartMove,
  type Moving,
} from '../page/move-dialog';
import type { Destination } from '../page/move-model';
import { showsDraftChanges } from '../page/view-model';
import { PublicLinkDialog, PublicMarker } from '../page/public-link';
import { PublishDialog } from '../page/publish-dialog';
import { UnpublishDialog } from '../page/unpublish-dialog';
import { errorMessage } from '../errors';
import { shareCovering } from '../sharing/model';
import { mayDelete, movesAsOwner, useOwnerCheck } from '../sharing/owner-standing';
import { ShareDialog } from '../sharing/share-dialog';
import { Replaceable } from '../plugins/places';
import { useClient } from '../vault/store';
import { useExpandedFolders } from './expanded-folders';
import { ExportDialog, type Exporting } from './export-dialog';
import { ImportDialog, type Importing } from './import-dialog';
import {
  DEFAULT_CHOICE,
  FolderLookDialog,
  FolderLookFields,
  FolderTile,
  folderLook,
  pickedIcon,
  type LookChoice,
} from './folder-look';
import { useFavourites } from './favourites';
import { FolderRenameDialog } from './folder-rename';
import { PageRenameDialog } from './page-rename';
import { SidebarLists } from './sidebar-lists';
import { SpaceHeader } from './space-header';
import { TemplateDialog } from './template-dialog';
import {
  FolderMenu,
  folderActions,
  FolderMenuItems,
  PageMenu,
  PageMenuItems,
  RowMenu,
  shownVersion,
  type Ordering,
  type PageAction,
  type PageInfo,
} from './tree-menus';
import { useAvailability } from './availability';
import { copying, NODE_DRAG_TYPE, nodeDrag } from './node-drag';
import { canStep, childrenOf, orderOfTree, useReorder } from './tree-order';
import { ErrorLine } from '@/components/use-action';
import { Trans } from 'react-i18next';
import { useT } from '../i18n';
import { shellText } from '../lib/shell-text';

type Tree = Awaited<ReturnType<typeof spaceOperations.loadTree>>;

/** One visible row of the tree, in display order. */
type Row =
  | {
      kind: 'folder';
      id: FolderId;
      parentId: FolderId | null;
      level: number;
      name: string;
      emoji: string;
      tint: string;
      metadata: spaceOperations.LoadedMetadata | null;
      count: number;
      expanded: boolean;
    }
  | {
      kind: 'page';
      id: PageId;
      parentId: FolderId | null;
      level: number;
      title: string;
      emoji: string | null;
      icon: pageOperations.PageIcon | null;
      symbol: string | null;
      unpublished: boolean;
    };

/** A page's title, or what a page without one is called, in the language shown. */
export const pageTitle = (title: string | null) =>
  title?.trim() ? title : shellText('sidebar.untitled');

/** A folder's name and look, or what stands for one this app couldn't read. */
export function folderName(folder: Tree['folders'][number]) {
  const opened = folder.metadata?.opened;
  return opened?.kind === 'current'
    ? { name: opened.metadata.name, ...folderLook(opened.metadata) }
    : { name: shellText('sidebar.unreadableFolder'), emoji: '⚠️', tint: 'orange' };
}

/**
 * The rows shown, each folder's in its order (#400): its own, or by name,
 * folders first. A filter shows matching pages with the folders around
 * them opened.
 */
function visibleRows(tree: Tree, expanded: ReadonlySet<string>, filter: string): Row[] {
  const needle = filter.trim().toLowerCase();
  const matches = (title: string | null) =>
    !needle || pageTitle(title).toLowerCase().includes(needle);
  const rows: Row[] = [];
  const hasMatch = (folderId: FolderId): boolean =>
    tree.pages.some((p) => p.parentId === folderId && matches(p.title)) ||
    tree.folders.some((f) => f.parentId === folderId && hasMatch(f.id));
  const walk = (parentId: FolderId | null, level: number) => {
    for (const child of childrenOf(tree, parentId)) {
      if (child.kind === 'folder') {
        const folder = child.node;
        if (needle && !hasMatch(folder.id)) continue;
        const { name, emoji, tint } = folderName(folder);
        const open = needle ? true : expanded.has(folder.id);
        const count =
          tree.folders.filter((f) => f.parentId === folder.id).length +
          tree.pages.filter((p) => p.parentId === folder.id).length;
        rows.push({
          kind: 'folder',
          id: folder.id,
          parentId,
          level,
          name,
          emoji,
          tint,
          metadata: folder.metadata,
          count,
          expanded: open,
        });
        if (open) walk(folder.id, level + 1);
        continue;
      }
      const page = child.node;
      if (!matches(page.title)) continue;
      rows.push({
        kind: 'page',
        id: page.id,
        parentId,
        level,
        title: pageTitle(page.title),
        emoji: page.emoji,
        icon: page.icon,
        symbol: page.symbol,
        // As the page itself shows it: not after a discard left the draft as the publication (#978).
        unpublished: showsDraftChanges(page) || page.publishedHead === null,
      });
    }
  };
  walk(null, 1);
  return rows;
}

/**
 * Where a drag is pointing: into a folder, or the top of the space for
 * null, as before (#376); or, on a line between rows, into `parentId` just
 * before `before`, or last there for null (#400). The line is drawn on
 * `rowId`'s top or bottom edge, indented to `level`.
 */
type Target =
  | { kind: 'into'; parentId: FolderId | null }
  | {
      kind: 'line';
      parentId: FolderId | null;
      before: string | null;
      rowId: string;
      edge: 'top' | 'bottom';
      level: number;
    };

/** What a drop on a target does: a move or copy there (`Destination`), or a reorder where it is. */
type Landing = { kind: 'reorder' } | { kind: 'move' | 'copy'; destination: Destination<FolderId> };

/** Everything inside a folder, for the delete confirmation. */
function contentsOf(tree: Tree, folderId: FolderId) {
  let folders = 0;
  let pages = 0;
  const walk = (id: FolderId) => {
    pages += tree.pages.filter((p) => p.parentId === id).length;
    for (const child of tree.folders.filter((f) => f.parentId === id)) {
      folders += 1;
      walk(child.id);
    }
  };
  walk(folderId);
  return { folders, pages };
}

/**
 * A page row's image as a 20px rounded square, or its icon, or its emoji,
 * which also shows while either loads or if it fails to.
 */
export function PageRowIcon({
  page,
  emoji,
  icon,
  symbol,
}: {
  page: pageOperations.PageRef;
  emoji: string | null;
  icon: pageOperations.PageIcon | null;
  symbol: string | null;
}) {
  const ctx = useClient();
  const { data: url } = useQuery(
    decryptedQuery({ ctx, page, audience: icon?.audience ?? 'published' }, icon?.ref),
  );
  const shown = emoji && (
    // Clipped to its own line, whatever the emoji draws.
    <span aria-hidden className="max-w-[1.5em] shrink-0 overflow-hidden leading-none">
      {emoji}
    </span>
  );
  return (
    <IconImage
      src={url ?? null}
      className="size-5 shrink-0 rounded-[6px]"
      fallback={symbol ? <SymbolIcon name={symbol} fallback={shown} /> : shown}
    />
  );
}

type Creating = { kind: 'page' | 'folder'; parentId: FolderId | null } | null;

/**
 * A page's Rename, Publish to another space, Share public link, Unpublish or
 * Delete chosen in its row's menu, with the page's info loaded then. Kept
 * while its dialog closes.
 */
type PageDialog = {
  action: Exclude<PageAction, 'move' | 'copy'>;
  pageId: PageId;
  title: string;
  info: PageInfo;
  open: boolean;
};

/**
 * A page or folder being dragged in the tree, where it can be moved, and
 * copied while Ctrl is held (Option on a Mac), and the place it is over
 * now, if it can go there.
 */
type Dragging = {
  moving: Moving;
  /** Where it is now. */
  parentId: FolderId | null;
  to: Map<FolderId | null, Destination<FolderId>>;
  copyTo: Map<FolderId | null, Destination<FolderId>>;
  /** Where it would go: a folder highlighted, or a line between rows. */
  over: Target | null;
};

/**
 * A space's sidebar, at every size, the phone's drawer too: its name and
 * menu, New page, and its page tree, which a plugin can draw instead
 * (`space.sidebar`), given the tree again as it changes.
 */
export function Sidebar({ spaceId, onNavigate }: { spaceId: SpaceId; onNavigate?: () => void }) {
  const { t, i18n } = useT('shell');
  const ctx = useClient();
  const { data: tree, dataUpdatedAt } = useQuery(treeQuery(ctx, spaceId));
  const { data: links } = useQuery(publicLinksQuery(ctx, spaceId));
  const publicPages = useMemo(() => new Set(links?.map((link) => link.pageId)), [links]);
  // Offline, and pages and folders with a change made offline not sent yet (ADR 0009, decisions 7 and 8).
  const availability = useAvailability();
  const params = useParams({ strict: false });
  const navigate = useNavigate();
  const [expanded, setExpanded] = useExpandedFolders(spaceId);
  const [filter, setFilter] = useState('');
  const [creating, setCreating] = useState<Creating>(null);
  // Where a page from a template goes, while that dialog is open.
  const [fromTemplate, setFromTemplate] = useState<FolderId | null | undefined>(undefined);
  const [deleting, setDeleting] = useState<FolderId | null>(null);
  const { dropped: droppedOnDelete, found: foundDropped } = useDroppedOnDelete(deleting);
  const movedInto = useMovedInto(spaceId, deleting);
  const [renaming, setRenaming] = useState<FolderId | null>(null);
  const [restyling, setRestyling] = useState<FolderId | null>(null);
  const [sharing, setSharing] = useState<{ rootId: FolderId | null } | null>(null);
  const [moving, setMoving] = useState<Moving | null>(null);
  const startMove = useStartMove((_, next) => setMoving(next));
  const [exporting, setExporting] = useState<Exporting | null>(null);
  const [importing, setImporting] = useState<Importing | null>(null);
  const [pageDialog, setPageDialog] = useState<PageDialog | null>(null);
  const [dragging, setDragging] = useState<Dragging | null>(null);
  // The header shows both, appearing once the tree has loaded: from here,
  // so it doesn't read them again as it does (#943).
  const { standing, keys: ownerKeys } = useOwnerCheck(spaceId);
  const { data: order } = useQuery(spaceOrderQuery(ctx));
  const reorder = useReorder(spaceId);
  const { action: starOf } = useFavourites();
  const [focused, setFocused] = useState<string | null>(null);
  const itemRefs = useRef(new Map<string, HTMLElement>());

  // Again in another language: rows without a title or a readable name are named in it.
  const language = i18n.language;
  const rows = useMemo(
    () => (tree && language ? visibleRows(tree, expanded, filter) : []),
    [tree, expanded, filter, language],
  );
  // Each folder's children in order, sorted once for each tree, for every row's menu.
  // A drop place worked out in another language's order is pointed at again.
  useEffect(() => setDragging((current) => current && { ...current, over: null }), [language]);
  // Again in another language too: names an unreadable folder by it, which can move it.
  const orderIn = useMemo(
    () => (tree && language ? orderOfTree(tree) : () => []),
    [tree, language],
  );
  // While filtering, every folder shows open, and the kept state waits
  // unchanged for the filter to clear. Saving drops folders the tree no
  // longer has, deleted or out of reach.
  const filtering = filter.trim() !== '';
  const toggle = (id: string, open?: boolean) => {
    if (filtering) return;
    setExpanded((current) => {
      const next = new Set(
        tree ? [...current].filter((kept) => tree.folders.some((f) => f.id === kept)) : current,
      );
      if (open ?? !next.has(id)) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  if (!tree) return <SidebarCard>{null}</SidebarCard>;
  // Someone who holds only folders in the space sees no space name: their
  // tree starts at each shared folder (section 7.7).
  const opened = tree.space?.metadata?.opened;
  const spaceName = tree.space
    ? opened?.kind === 'current'
      ? opened.metadata.name
      : t('sidebar.space')
    : null;
  // Sharing and deleting folders wait until a new owner has confirmed who added them.
  const sharer = standing === 'owner';
  const deleter = mayDelete(standing, availability.offline);
  // Whether the person can change what is under `parentId`: their role in
  // the share that holds it, or in the space.
  const canEditAt = (parentId: FolderId | null) => {
    const role = shareCovering(tree, parentId)?.role ?? tree.space?.role;
    return role === 'editor' || role === 'owner';
  };
  // Nothing can be written or shared at the top of a space whose own name
  // failed its checks; one in a newer format still opened.
  const topOpened = tree.space?.metadata !== null;
  const canEdit = canEditAt(null) && topOpened;
  // Whether the person can put things in order in `parentId`, or at the
  // top: they can edit there, and it is a place of the space, not the top of
  // folders shared with them, whose places are among folders they don't see.
  const canOrderAt = (parentId: FolderId | null) =>
    canEditAt(parentId) && (parentId !== null || (tree.space !== null && topOpened));
  // Move up and Move down for a row, each only where it can go (#400). Not
  // while filtering, which hides the rows around it.
  const orderingOf = (row: Row): Ordering | null => {
    if (filtering || !canOrderAt(row.parentId)) return null;
    const step = (by: -1 | 1) =>
      canStep(orderIn(row.parentId), availability, row.id, by)
        ? () => void reorder.step(tree, row.id, row.parentId, by)
        : undefined;
    return { onMoveUp: step(-1), onMoveDown: step(1) };
  };
  // Sort by name, for a folder, or the top, with an order of its own.
  const sortsAt = (parentId: FolderId | null) =>
    canOrderAt(parentId) && hasOwnOrder(orderIn(parentId).map((child) => child.node));
  // Importing publishes what it makes, so it needs publish rights there too.
  const canImportAt = (parentId: FolderId | null) =>
    canEditAt(parentId) && ((shareCovering(tree, parentId) ?? tree.space)?.canPublish ?? false);
  const focusId =
    focused && rows.some((r) => r.id === focused)
      ? focused
      : (params.pageId ?? params.folderId ?? rows[0]?.id);

  const openPage = (pageId: PageId) => {
    onNavigate?.();
    void navigate({ to: '/s/$spaceId/p/$pageId', params: { spaceId, pageId } });
  };
  // Opening a folder shows its pages, and opens it in the tree too; only
  // its chevron, or the arrow keys, close it.
  const openFolder = (folderId: FolderId) => {
    toggle(folderId, true);
    onNavigate?.();
    void navigate({ to: '/s/$spaceId/f/$folderId', params: { spaceId, folderId } });
  };
  const focusRow = (row: Row | undefined) => {
    if (!row) return;
    setFocused(row.id);
    itemRefs.current.get(row.id)?.focus();
  };

  // The WAI-ARIA tree pattern: arrows move, Left and Right fold, Enter opens
  // a page or a folder's view.
  function onKeyDown(event: KeyboardEvent<HTMLUListElement>) {
    // Only keys pressed on a row. A folder's menu and its button sit inside
    // the tree in React, so their keys bubble here too; they handle their own.
    if (!(event.target instanceof HTMLElement) || event.target.role !== 'treeitem') return;
    const index = rows.findIndex((r) => r.id === focusId);
    const row = rows[index];
    if (!row) return;
    const handled = () => event.preventDefault();
    switch (event.key) {
      case 'ArrowDown':
        handled();
        return focusRow(rows[index + 1]);
      case 'ArrowUp':
        handled();
        return focusRow(rows[index - 1]);
      case 'Home':
        handled();
        return focusRow(rows[0]);
      case 'End':
        handled();
        return focusRow(rows.at(-1));
      case 'ArrowRight':
        handled();
        if (row.kind === 'folder' && !row.expanded) return toggle(row.id, true);
        if (row.kind === 'folder') return focusRow(rows[index + 1]);
        return;
      case 'ArrowLeft':
        handled();
        if (row.kind === 'folder' && row.expanded && !filtering) return toggle(row.id, false);
        return focusRow(rows.find((r) => r.id === row.parentId));
      case 'Enter':
        handled();
        return row.kind === 'folder' ? openFolder(row.id) : openPage(row.id);
      default:
        // Type-ahead: jump to the next row starting with that letter.
        if (event.key.length === 1 && /\S/.test(event.key)) {
          const label = (r: Row) => (r.kind === 'folder' ? r.name : r.title).toLowerCase();
          const after = [...rows.slice(index + 1), ...rows.slice(0, index + 1)];
          focusRow(after.find((r) => label(r).startsWith(event.key.toLowerCase())));
        }
    }
  }

  // Drag and drop moves, for a mouse, at once, or copies with Ctrl held
  // (Option on a Mac), and a notice offers Undo (#376). While **Ask before
  // moving** is on, a drop opens Move to… on the place dropped on instead.
  // Keyboard users have Move to…, Move up and Move down in the menus. The
  // middle of a folder's row is a drop into it, at the end; the edges of any
  // row, a line between rows, are a drop just there (#400): in its own folder,
  // that puts it in order there, and into another, it moves and lands there.
  // One below the rows is at the top of the space. A drop on another space in
  // the rail is the rail's, from what `nodeDrag` holds (#338). A drag whose
  // row went away meanwhile, moved or deleted elsewhere, is over: the row's
  // dragend never reaches the tree.
  if (dragging && !rows.some((r) => r.id === dragging.moving.id)) {
    setDragging(null);
    nodeDrag.set(null);
  }
  const startDrag = (event: DragEvent, moving: Moving, parentId: FolderId | null) => {
    event.dataTransfer.effectAllowed = 'copyMove';
    event.dataTransfer.setData(NODE_DRAG_TYPE, '');
    // Where Move to… offers: offline, only within its share (`moveRoute`).
    const owner = movesAsOwner(standing, availability.offline);
    const places = destinationsIn(tree, moving, owner).filter(
      (d) => moveRoute(tree, moving, d.parentId, availability).route !== null,
    );
    // Where Copy to… offers in this space: a copy needs the server.
    const copyHint = availability.of(moving.id).hint('copy');
    const copies =
      copyHint === null
        ? copyDestinationsIn(tree, moving).filter((d) => availability.of(d.parentId).can('into'))
        : [];
    setDragging({
      moving,
      parentId,
      to: new Map(places.map((d) => [d.parentId, d])),
      copyTo: new Map(copies.map((d) => [d.parentId, d])),
      over: null,
    });
    // Into another space, as Move to… offers it: a move for an owner of this space, else a copy.
    const movesAcross = tree.space?.role === 'owner';
    const across = availability.move(moving.id, null, { across: true });
    nodeDrag.set({
      spaceId,
      moving,
      movesAcross,
      hints: {
        move: across.route === null ? across.hint : null,
        copy: copyHint,
      },
    });
  };
  const pointAt = (over: Target | null) =>
    setDragging((current) =>
      current && !sameTarget(current.over, over) ? { ...current, over } : current,
    );
  // The child after `id` in its folder's order, or null for the last.
  const nextOf = (id: string, parentId: FolderId | null) => {
    const children = orderIn(parentId);
    const at = children.findIndex((child) => child.node.id === id);
    return children[at + 1]?.node.id ?? null;
  };
  // What a drop on `target` would do, if anything: only a drag from this
  // tree, and only where Move to… or Copy to… would offer, a move not onto
  // itself, inside itself, or where it is; or a reorder in its own folder
  // that changes something.
  const landingAt = (event: DragEvent, target: Target): Landing | null => {
    if (!dragging || !event.dataTransfer.types.includes(NODE_DRAG_TYPE)) return null;
    const copy = copying(event);
    const { parentId } = target;
    if (target.kind === 'line' && !copy && parentId === dragging.parentId) {
      const { id } = dragging.moving;
      const still = target.before === id || target.before === nextOf(id, parentId);
      const can = canOrderAt(parentId) && availability.of(id).can('reorder');
      return can && !still ? { kind: 'reorder' } : null;
    }
    const destination = (copy ? dragging.copyTo : dragging.to).get(parentId);
    return destination ? { kind: copy ? 'copy' : 'move', destination } : null;
  };
  // For dragenter as well as dragover: a browser takes a drop on whatever
  // took either last, and moving onto a new element fires only dragenter.
  const dragOver = (event: DragEvent, target: Target) => {
    event.stopPropagation();
    const landing = landingAt(event, target);
    pointAt(landing ? target : null);
    if (!landing) return;
    event.preventDefault();
    // The copy cursor while Ctrl is held; letting go of it makes it a move again.
    event.dataTransfer.dropEffect = landing.kind === 'copy' ? 'copy' : 'move';
  };
  const drop = (event: DragEvent, target: Target) => {
    event.preventDefault();
    event.stopPropagation();
    const landing = landingAt(event, target);
    if (dragging && landing?.kind === 'reorder' && target.kind === 'line') {
      reorder.place(tree, {
        nodeId: dragging.moving.id,
        name: dragging.moving.name,
        parentId: target.parentId,
        before: target.before,
      });
    } else if (dragging && landing && landing.kind !== 'reorder') {
      startMove({
        spaceId,
        moving: dragging.moving,
        action: landing.kind,
        to: { spaceId, spaceName: spaceName ?? t('sidebar.thisSpace'), place: landing.destination },
        ...(target.kind === 'line' && { before: target.before }),
      });
    }
    setDragging(null);
    nodeDrag.set(null);
  };
  // Where on a row the pointer is: its top or bottom edge is a line before
  // or after it, the bottom of an open folder's the line before what is
  // first in it, and the middle of a folder's row, the folder. A page's row
  // is all edges. While filtering, rows hide what is between them: only
  // drops into folders.
  const targetOf = (event: DragEvent, row: Row, index: number): Target => {
    const into = row.kind === 'folder' ? row.id : row.parentId;
    if (filtering) return { kind: 'into', parentId: into };
    const { top, height } = event.currentTarget.getBoundingClientRect();
    const at = height > 0 ? (event.clientY - top) / height : 0.5;
    const edge = row.kind === 'folder' ? 0.25 : 0.5;
    if (at > edge && at < 1 - edge) return { kind: 'into', parentId: into };
    const line = { kind: 'line' as const, rowId: row.id, level: row.level };
    if (at <= edge) return { ...line, parentId: row.parentId, before: row.id, edge: 'top' };
    const first = rows[index + 1];
    if (row.kind === 'folder' && row.expanded && first?.parentId === row.id) {
      return { ...line, parentId: row.id, before: first.id, edge: 'bottom', level: row.level + 1 };
    }
    return {
      ...line,
      parentId: row.parentId,
      before: nextOf(row.id, row.parentId),
      edge: 'bottom',
    };
  };
  // Below the rows: the top of the space, or, for something already at the
  // top and not copied, the end of it, with the line under the last row, so
  // it can go after an open folder there.
  const belowRows = (event: DragEvent): Target => {
    const last = rows.at(-1);
    return dragging?.parentId === null && last && !filtering && !copying(event)
      ? {
          kind: 'line',
          parentId: null,
          before: null,
          rowId: last.id,
          edge: 'bottom',
          level: 1,
        }
      : { kind: 'into', parentId: null };
  };
  const lineOn = (row: Row) =>
    dragging?.over?.kind === 'line' && dragging.over.rowId === row.id ? dragging.over : null;
  const into = (parentId: FolderId | null) =>
    dragging?.over?.kind === 'into' && dragging.over.parentId === parentId;

  const deletingContents = deleting ? contentsOf(tree, deleting) : null;
  const deletingName = rows.find((r) => r.id === deleting);

  return (
    <SidebarCard>
      <SpaceHeader
        key={spaceId}
        spaceId={spaceId}
        standing={standing}
        ownerKeys={ownerKeys}
        homeId={order?.homeId}
        name={spaceName}
        metadata={tree.space?.metadata}
        onShare={topOpened ? () => setSharing({ rootId: null }) : undefined}
        onExport={() =>
          setExporting({ folderId: null, name: spaceName ?? t('sidebar.sharedWithYou') })
        }
        onImport={
          canImportAt(null) && topOpened && spaceName !== null
            ? () => setImporting({ folderId: null, name: spaceName })
            : undefined
        }
        onSortByName={
          sortsAt(null) && spaceName !== null
            ? () => reorder.sortByName(tree, null, spaceName)
            : undefined
        }
      />
      {canEdit && (
        <div className="flex gap-2">
          <div className="flex flex-1">
            <Button
              className="flex-1 rounded-l-control rounded-r-none"
              // Made on this device offline (ADR 0009, decision 7).
              onClick={() => setCreating({ kind: 'page', parentId: null })}
            >
              <Plus strokeWidth={1.75} /> {t('sidebar.newPage')}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  size="icon"
                  aria-label={t('sidebar.moreWays')}
                  className="w-8 rounded-l-none rounded-r-control border-l border-primary-foreground/25"
                >
                  <ChevronDown strokeWidth={1.75} />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  {...availability.of(null).select('server', () => setFromTemplate(null))}
                >
                  {t('sidebar.newFromTemplate')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          <Button
            variant="secondary"
            size="icon"
            aria-label={t('sidebar.newFolder')}
            className="rounded-control"
            onClick={() => setCreating({ kind: 'folder', parentId: null })}
          >
            <FolderPlus strokeWidth={1.75} />
          </Button>
        </div>
      )}
      <TodaysNoteButton />
      <SidebarLists onNavigate={onNavigate} />
      <div className="flex min-h-0 flex-1 flex-col">
        <Replaceable name="space.sidebar" inputs={{ spaceId }} stamp={dataUpdatedAt}>
          <div className="flex min-h-0 flex-1 flex-col gap-3">
            <Input
              aria-label={t('sidebar.filter')}
              placeholder={t('sidebar.filter')}
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              className="rounded-row border-0 bg-muted"
            />
            <ul
              role="tree"
              aria-label={
                spaceName === null
                  ? t('sidebar.treeShared')
                  : t('sidebar.tree', { space: plainText(spaceName) })
              }
              onKeyDown={onKeyDown}
              // Between rows, the place last pointed at holds.
              onDragEnter={(event) => dragging?.over && dragOver(event, dragging.over)}
              onDragOver={(event) => dragging?.over && dragOver(event, dragging.over)}
              onDrop={(event) => dragging?.over && drop(event, dragging.over)}
              onDragLeave={(event) => {
                const to = event.relatedTarget;
                if (!(to instanceof Node) || !event.currentTarget.contains(to)) pointAt(null);
              }}
              onDragEnd={() => {
                setDragging(null);
                nodeDrag.set(null);
              }}
              className={cn(
                // `relative` keeps the rows' sr-only text inside the scroller: placed
                // by the page instead, it stretched the window to the hidden rows.
                'relative -mx-1 flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto rounded-control px-1',
                into(null) && 'bg-primary-soft/60 ring-2 ring-primary ring-inset',
              )}
            >
              {rows.map((row, index) => {
                const indent = {
                  paddingLeft: `${(row.level - 1) * 20 + (row.kind === 'page' ? 18 : 4)}px`,
                };
                const common = {
                  role: 'treeitem',
                  'aria-level': row.level,
                  tabIndex: row.id === focusId ? 0 : -1,
                  ref: (element: HTMLLIElement | null) => {
                    if (element) itemRefs.current.set(row.id, element);
                    else itemRefs.current.delete(row.id);
                  },
                  onFocus: () => setFocused(row.id),
                  onDragEnter: (event: DragEvent) => dragOver(event, targetOf(event, row, index)),
                  onDragOver: (event: DragEvent) => dragOver(event, targetOf(event, row, index)),
                  onDrop: (event: DragEvent) => drop(event, targetOf(event, row, index)),
                } as const;
                const line = lineOn(row);
                const dropLine = line && <DropLine edge={line.edge} level={line.level} />;
                if (row.kind === 'folder') {
                  // One list for both menus, so they can't differ.
                  const actions = folderActions({
                    onOpen: () => openFolder(row.id),
                    star: starOf({ kind: 'folder', id: row.id, spaceId }),
                    editing: canEditAt(row.id)
                      ? {
                          onNewPage: () => setCreating({ kind: 'page', parentId: row.id }),
                          onNewFromTemplate: () => setFromTemplate(row.id),
                          onNewFolder: () => setCreating({ kind: 'folder', parentId: row.id }),
                          onRename: () => setRenaming(row.id),
                          onRestyle: () => setRestyling(row.id),
                          onSortByName: sortsAt(row.id)
                            ? () => reorder.sortByName(tree, row.id, row.name)
                            : undefined,
                          toSort: availability.toSort(spaceId, row.id),
                          ordering: orderingOf(row),
                          onMove: () => setMoving({ id: row.id, kind: 'folder', name: row.name }),
                          onCopy: () =>
                            setMoving({
                              id: row.id,
                              kind: 'folder',
                              name: row.name,
                              action: 'copy',
                            }),
                          onShare: sharer ? () => setSharing({ rootId: row.id }) : undefined,
                          onDelete: deleter ? () => setDeleting(row.id) : undefined,
                        }
                      : null,
                    onExport: () => setExporting({ folderId: row.id, name: row.name }),
                    onImport: canImportAt(row.id)
                      ? () => setImporting({ folderId: row.id, name: row.name })
                      : undefined,
                  });
                  const shown = params.folderId === row.id;
                  return (
                    <RowMenu
                      key={row.id}
                      items={
                        <FolderMenuItems actions={actions} waiting={availability.waiting(row.id)} />
                      }
                    >
                      <li
                        {...common}
                        aria-expanded={row.expanded}
                        aria-selected={shown}
                        onClick={() => openFolder(row.id)}
                        draggable={canEditAt(row.id) && availability.of(row.id).can('drag')}
                        onDragStart={(event) =>
                          startDrag(
                            event,
                            { id: row.id, kind: 'folder', name: row.name },
                            row.parentId,
                          )
                        }
                        className={cn(
                          'group relative flex cursor-pointer items-center gap-2 rounded-control py-1 pr-1 outline-offset-[-2px] hover:tint active:tint-strong has-[button:active]:bg-none aria-selected:hover:bg-none aria-selected:active:bg-none',
                          shown && 'bg-primary-soft text-primary-ink',
                          into(row.id) && 'bg-primary-soft ring-2 ring-primary ring-inset',
                        )}
                        style={{ ...indent, paddingLeft: `${(row.level - 1) * 20}px` }}
                      >
                        {/* Opens or closes the folder in the tree only, for a pointer.
                      Hidden from assistive technology and not a tab stop: the
                      row's arrow keys do the same, and its aria-expanded says it. */}
                        <button
                          type="button"
                          tabIndex={-1}
                          aria-hidden
                          // The focus stays on the row, whose keys move through the tree.
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={(event) => {
                            event.stopPropagation();
                            toggle(row.id);
                            focusRow(row);
                          }}
                          className="-mr-1.5 grid size-6 shrink-0 place-items-center rounded-row text-muted-foreground hover:tint hover:text-foreground active:tint-strong pointer-coarse:size-8"
                        >
                          <ChevronRight
                            aria-hidden
                            className={cn(
                              'size-3.5 transition-transform',
                              row.expanded && 'rotate-90',
                            )}
                            strokeWidth={1.75}
                          />
                        </button>
                        <FolderTile
                          metadata={row.metadata}
                          emoji={row.emoji}
                          tint={row.tint}
                          className="size-7 text-sm"
                        />
                        <span className="min-w-0 flex-1 truncate font-extrabold">
                          <Name>{row.name}</Name>
                        </span>
                        {availability.waiting(row.id) !== 'none' && <OnDeviceMarker />}
                        <span className="rounded-full bg-muted px-2 text-xs font-bold text-muted-foreground">
                          {row.count}
                        </span>
                        <FolderMenu
                          name={row.name}
                          actions={actions}
                          waiting={availability.waiting(row.id)}
                        />
                        {dropLine}
                      </li>
                    </RowMenu>
                  );
                }
                const selected = params.pageId === row.id;
                const pageMenu = {
                  pageId: row.id,
                  star: starOf({ kind: 'page', id: row.id, spaceId }),
                  deleter,
                  ordering: orderingOf(row),
                  onOpen: () => openPage(row.id),
                  onAction: (action: PageAction, info: PageInfo) =>
                    action === 'move' || action === 'copy'
                      ? setMoving({ id: row.id, kind: 'page', name: row.title, action })
                      : setPageDialog({
                          action,
                          pageId: row.id,
                          title: row.title,
                          info,
                          open: true,
                        }),
                };
                return (
                  <RowMenu key={row.id} items={<PageMenuItems {...pageMenu} />}>
                    <li
                      {...common}
                      aria-selected={selected}
                      onClick={() => openPage(row.id)}
                      draggable={canEditAt(row.parentId) && availability.of(row.id).can('drag')}
                      onDragStart={(event) =>
                        startDrag(
                          event,
                          { id: row.id, kind: 'page', name: row.title },
                          row.parentId,
                        )
                      }
                      className={cn(
                        'group relative flex cursor-pointer items-center gap-2 rounded-row py-1.5 pr-1 text-subtle-foreground outline-offset-[-2px] hover:tint active:tint-strong has-[button:active]:bg-none aria-selected:hover:bg-none aria-selected:active:bg-none',
                        selected && 'bg-primary-soft font-bold text-primary-ink',
                      )}
                      style={indent}
                    >
                      <PageRowIcon
                        page={{ spaceId, pageId: row.id }}
                        emoji={row.emoji}
                        icon={row.icon}
                        symbol={row.symbol}
                      />
                      <span className="min-w-0 flex-1 truncate">
                        <Name>{row.title}</Name>
                      </span>
                      {publicPages.has(row.id) && <PublicMarker />}
                      {availability.waiting(row.id) !== 'none' && <OnDeviceMarker />}
                      {canEditAt(row.parentId) && row.unpublished && (
                        <span className="size-[7px] shrink-0 rounded-full bg-draft-dot">
                          <span className="sr-only">{t('sidebar.unpublished')}</span>
                        </span>
                      )}
                      <PageMenu {...pageMenu} title={row.title} />
                      {dropLine}
                    </li>
                  </RowMenu>
                );
              })}
              {rows.length === 0 && (
                <li className="px-2 py-4 text-sm text-muted-foreground">
                  {filter ? t('sidebar.noMatch') : t('sidebar.empty')}
                </li>
              )}
              <li
                aria-hidden
                className="min-h-10 flex-1"
                onDragEnter={(event) => dragOver(event, belowRows(event))}
                onDragOver={(event) => dragOver(event, belowRows(event))}
                onDrop={(event) => drop(event, belowRows(event))}
              />
            </ul>
          </div>
        </Replaceable>
      </div>
      {tree.agentActivity && (
        <AgentActivityCard
          ctx={ctx}
          activity={tree.agentActivity}
          title={pageTitle(
            tree.pages.find((p) => p.id === tree.agentActivity?.pageId)?.title ?? null,
          )}
          onOpen={() => {
            const pageId = tree.agentActivity?.pageId;
            if (!pageId) return;
            onNavigate?.();
            void navigate({
              to: '/s/$spaceId/p/$pageId',
              params: { spaceId, pageId },
              search: tree.agentActivity?.draftOnly ? { view: 'draft' } : {},
            });
          }}
        />
      )}
      <CreateDialog
        spaceId={spaceId}
        creating={creating}
        onClose={() => setCreating(null)}
        onCreatedFolder={(folderId, parentId) => {
          if (parentId) toggle(parentId, true);
          toggle(folderId, true);
        }}
        onCreatedPage={openPage}
      />
      <TemplateDialog
        spaceId={spaceId}
        tree={tree}
        parentId={fromTemplate}
        onClose={() => setFromTemplate(undefined)}
        onCreated={(pageId) => {
          setFromTemplate(undefined);
          openPage(pageId);
        }}
      />
      <FolderRenameDialog
        spaceId={spaceId}
        folderId={renaming}
        onOpenChange={(open) => !open && setRenaming(null)}
      />
      <FolderLookDialog
        spaceId={spaceId}
        folderId={restyling}
        onOpenChange={(open) => !open && setRestyling(null)}
      />
      <MoveDialog
        spaceId={spaceId}
        moving={moving}
        onOpenChange={(open) => !open && setMoving(null)}
      />
      <ExportDialog
        spaceId={spaceId}
        exporting={exporting}
        onOpenChange={(open) => !open && setExporting(null)}
      />
      <ImportDialog
        spaceId={spaceId}
        importing={importing}
        onOpenChange={(open) => !open && setImporting(null)}
      />
      {pageDialog && (
        <PageRowDialog
          spaceId={spaceId}
          dialog={pageDialog}
          onClose={() => setPageDialog({ ...pageDialog, open: false })}
        />
      )}
      {sharer && (
        <ShareDialog
          spaceId={spaceId}
          rootId={sharing?.rootId ?? null}
          open={sharing !== null}
          onOpenChange={(open) => !open && setSharing(null)}
        />
      )}
      <Dialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {deletingName?.kind === 'folder' ? (
                <Trans
                  t={t}
                  i18nKey="sidebar.deleteFolder.title"
                  components={{ 1: <NameTag text={deletingName.name} /> }}
                />
              ) : (
                t('sidebar.deleteFolder.titleUnnamed')
              )}
            </DialogTitle>
            <DialogDescription>
              {droppedOnDelete ? (
                deleteNote({ made: true, offline: availability.offline, moved: movedInto })
              ) : (
                <>
                  {t('sidebar.deleteFolder.body', {
                    folders: t('sidebar.deleteFolder.folders', {
                      count: deletingContents?.folders ?? 0,
                    }),
                    pages: t('sidebar.deleteFolder.pages', { count: deletingContents?.pages ?? 0 }),
                  })}
                  {availability.offline && ` ${t('sidebar.deleteFolder.offline')}`}
                </>
              )}
            </DialogDescription>
          </DialogHeader>
          <DeleteButton
            spaceId={spaceId}
            nodeId={deleting}
            node="folder"
            dropped={droppedOnDelete}
            onDropped={foundDropped}
            name={deletingName?.kind === 'folder' ? deletingName.name : t('sidebar.folder')}
            onDone={() => {
              setDeleting(null);
              const current = tree.pages.find((p) => p.id === params.pageId);
              const shownIn = current ? current.parentId : (params.folderId ?? null);
              if (deleting && isInside(tree, shownIn, deleting)) {
                void navigate({ to: '/s/$spaceId', params: { spaceId } });
              }
            }}
          />
        </DialogContent>
      </Dialog>
    </SidebarCard>
  );
}

const sameTarget = (a: Target | null, b: Target | null) =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.kind === b.kind &&
    a.parentId === b.parentId &&
    (a.kind === 'into' ||
      (b.kind === 'line' && a.before === b.before && a.rowId === b.rowId && a.edge === b.edge)));

/**
 * Where a drop puts a page or folder among the rows (#400): a 2px line on a
 * row's top or bottom edge, indented to the level it lands at, as the rail
 * draws one between its tiles. A folder dropped on is highlighted instead.
 */
function DropLine({ edge, level }: { edge: 'top' | 'bottom'; level: number }) {
  return (
    <span
      aria-hidden
      data-drop-line={edge}
      className={cn(
        'pointer-events-none absolute right-1 h-0.5 rounded-full bg-primary',
        edge === 'top' ? '-top-px' : '-bottom-px',
      )}
      style={{ left: `${(level - 1) * 20 + 4}px` }}
    />
  );
}

/** A page or folder whose change made offline is saved on this device, not sent yet. */
function OnDeviceMarker() {
  const { t } = useT('shell');
  const hint = t('sidebar.onDevice');
  return (
    <span data-hint={hint} className="shrink-0 text-muted-foreground">
      <CloudUpload aria-hidden className="size-3.5" strokeWidth={1.75} />
      <span className="sr-only">{hint}</span>
    </span>
  );
}

function isInside(tree: Tree, folderId: FolderId | null, ancestor: FolderId): boolean {
  if (folderId === null) return false;
  if (folderId === ancestor) return true;
  return isInside(tree, tree.folders.find((f) => f.id === folderId)?.parentId ?? null, ancestor);
}

function SidebarCard({ children }: { children: React.ReactNode }) {
  return (
    <aside className="flex h-full min-h-0 flex-col gap-3 rounded-card bg-card p-3.5 shadow-card">
      {children}
    </aside>
  );
}

function CreateDialog({
  spaceId,
  creating,
  onClose,
  onCreatedFolder,
  onCreatedPage,
}: {
  spaceId: SpaceId;
  creating: Creating;
  onClose: () => void;
  onCreatedFolder: (folderId: FolderId, parentId: FolderId | null) => void;
  onCreatedPage: (pageId: PageId) => void;
}) {
  const { t } = useT('shell');
  const ctx = useClient();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [look, setLook] = useState<LookChoice>(DEFAULT_CHOICE);
  const kind = creating?.kind ?? 'page';
  const close = () => {
    setLook(DEFAULT_CHOICE);
    onClose();
  };

  async function submit(form: FormData) {
    const name = form.get('name');
    if (!creating || typeof name !== 'string' || !name.trim()) return;
    setError(null);
    try {
      if (creating.kind === 'folder') {
        const folderId = await pageWriter(ctx).newFolder({
          spaceId,
          parentId: creating.parentId,
          name: name.trim(),
          look: { emoji: look.emoji, tint: look.tint },
          picture: { icon: pickedIcon(look), symbol: look.symbol },
        });
        onCreatedFolder(folderId, creating.parentId);
      } else {
        const pageId = await pageWriter(ctx).newPage({
          spaceId,
          parentId: creating.parentId,
          title: name.trim(),
        });
        onCreatedPage(pageId);
      }
      await contentChanged(queryClient, ctx, { spaceId });
      close();
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }

  return (
    <Dialog open={creating !== null} onOpenChange={(open) => !open && close()}>
      <DialogContent>
        <form onSubmit={submitData(submit)} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>
              {kind === 'folder' ? t('create.folderTitle') : t('create.pageTitle')}
            </DialogTitle>
            <DialogDescription>
              {kind === 'folder' ? t('create.folderNote') : t('create.pageNote')}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor="create-name">
              {kind === 'folder' ? t('create.name') : t('create.title')}
            </Label>
            <Input id="create-name" name="name" required autoFocus maxLength={200} />
          </div>
          {kind === 'folder' && (
            <FolderLookFields spaceId={spaceId} look={look} kept={null} onChange={setLook} />
          )}
          <ErrorLine error={error} />
          <DialogFooter>
            <Button type="submit">
              {kind === 'folder' ? t('create.folderSubmit') : t('create.pageSubmit')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Rename, Publish to another space, Share public link, Unpublish or Delete
 * for a page from its row's menu: the dialogs its own page's menu opens,
 * with the info loaded when the row's menu opened.
 */
function PageRowDialog({
  spaceId,
  dialog,
  onClose,
}: {
  spaceId: SpaceId;
  dialog: PageDialog;
  onClose: () => void;
}) {
  const params = useParams({ strict: false });
  const search = useSearch({ strict: false });
  const navigate = useNavigate();
  const { action, pageId, title, info, open } = dialog;
  const page = { spaceId, pageId };
  const onOpenChange = (next: boolean) => !next && onClose();
  // Whether the page is the one open, which then shows what's left, as its own menu does.
  const here = params.pageId === pageId;
  const { publishedHead } = info.heads;
  // The open page publishes the version on screen, as from its own menu.
  const version = shownVersion(info, here ? search : {});
  if (action === 'rename') {
    return (
      <PageRenameDialog
        page={page}
        title={title}
        info={info}
        open={open}
        onOpenChange={onOpenChange}
      />
    );
  }
  if (action === 'publish') {
    return (
      version && (
        <PublishDialog
          page={page}
          title={title}
          version={version}
          open={open}
          onOpenChange={onOpenChange}
        />
      )
    );
  }
  if (action === 'public-link') {
    return <PublicLinkDialog page={page} title={title} open={open} onOpenChange={onOpenChange} />;
  }
  if (action === 'unpublish') {
    return (
      publishedHead && (
        <UnpublishDialog
          page={page}
          title={title}
          publishedHead={publishedHead}
          copy={info.heads.draftHead === null}
          permissionVersion={info.permissionVersion}
          open={open}
          onOpenChange={onOpenChange}
          onDone={async () => {
            if (here)
              await navigate({
                to: '/s/$spaceId/p/$pageId',
                params: page,
                search: { view: 'draft' },
              });
          }}
        />
      )
    );
  }
  return (
    <DeletePageDialog
      page={page}
      title={title}
      open={open}
      onOpenChange={onOpenChange}
      onDone={() => {
        onClose();
        if (here) void navigate({ to: '/s/$spaceId', params: { spaceId } });
      }}
    />
  );
}
