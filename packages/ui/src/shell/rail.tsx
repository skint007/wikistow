import { spaceOperations, type SpaceId } from '@wikistow/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import type { DesktopUpdate } from '@wikistow/contracts';
import {
  Bot,
  Clock,
  ExternalLink,
  Lock,
  LogOut,
  Megaphone,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Shield,
  Star,
  Trash2,
  Users,
} from 'lucide-react';
import { createContext, use, useCallback, useId, useState, type DragEvent } from 'react';
import { Trans } from 'react-i18next';
import { Avatar } from '@/components/avatar';
import { submitData } from '@/components/form/submit';
import { plainText } from '@/components/name';
import { Button } from '@/components/ui/button';
import { ContextMenuItem } from '@/components/ui/context-menu';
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
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';
import { AccountItems, OpenServer, switchingAccounts } from '../account/accounts-here';
import { meQuery } from '../api';
import { runCommand } from '../commands/command';
import { lockVault, requirementsHere } from '../commands/ui-commands';
import { authClient } from '../auth/client';
import { whileSigningOut, type SigningOutMark } from '../auth/signing-out';
import { desktop, desktopServerQuery, desktopUpdateQuery, linkHint } from '../desktop';
import { changesNotSent, forgetKept, signOutWarning } from '../data/kept-store';
import { connection } from '../data/connection';
import { useNeedsConnection } from './availability';
import {
  lookForNewVersion,
  NewVersionText,
  reloadForNewVersion,
  useNewVersion,
} from './new-version';
import { useStartMove } from '../page/move-dialog';
import { showNotice, whileUnderway } from '../page/undo-notice';
import { copying, NODE_DRAG_TYPE, nodeDrag, type DraggedNode } from './node-drag';
import { DropMoveOpener } from './space-moves';
import { nameOf } from '../sharing/names';
import { OfflinePill } from './offline-pill';
import { spaceOrderQuery, spacesQuery } from '../data/queries';
import { newCommentsQuery } from '../comments/queries';
import { errorMessage } from '../errors';
import { Place, Replaceable } from '../plugins/places';
import { isApple } from './search-model';
import { SpaceIcon } from './space-look';
import { RowMenu } from './tree-menus';
import { lockOtherTabs, otherTabsOpen } from '../vault/other-tabs';
import { passphraseOutcome } from '../vault/passphrase-outcome';
import { useVault, vaultStore, type LockLimit, type VaultState } from '../vault/store';
import { takeHeldSearch } from './search-link';
import { ErrorLine } from '@/components/use-action';
import { useT } from '../i18n';
import { shellText } from '../lib/shell-text';

// The running build's version, set by the web app's Vite config.
declare const __APP_VERSION__: string;

type RailProps = {
  onNavigate?: () => void;
  /**
   * Opens a space for its tile, in place of the tile's own link and
   * `onNavigate`, so the phone drawer can stay open on that space's
   * sidebar (#694).
   */
  onSpace?: (spaceId: SpaceId) => void;
  onSignOut: () => Promise<void>;
  onSearch: () => void;
};

/**
 * Space tiles, then navigation, then the account. Labels stay visible.
 * `onSignOut` and `onSearch` come from the shell (see `useSignOut`), which
 * outlives the phone drawer this may be in. Offline, the rail shows the
 * Offline pill only in a wide browser: the desktop app's titlebar has it,
 * and on phones the top bar, outside the drawer (#693). A plugin can draw the rail
 * instead (`rail`), at every size: then safe mode is the way back to
 * Settings (its keys, `?safe-mode` in a browser, or Open without plugins
 * as the vault is unlocked), whose banner links there.
 */
export function Rail(props: RailProps) {
  return (
    <Replaceable name="rail" inputs={NO_INPUTS}>
      <OwnRail {...props} />
    </Replaceable>
  );
}

const NO_INPUTS = {};

function OwnRail({ onNavigate, onSpace, onSignOut, onSearch }: RailProps) {
  const { t } = useT('shell');
  const vault = useVault();
  const needs = useNeedsConnection();
  return (
    <nav
      aria-label={t('rail.label')}
      data-region="rail"
      // Scrolls itself when the window is too short for every item.
      className="flex h-full flex-col items-center gap-2 overflow-y-auto py-3.5"
    >
      {/* Only the drawer's rail has `onNavigate`, to close it. */}
      {!desktop && !onNavigate && <OfflinePill />}
      {vault.status === 'unlocked' ? (
        <>
          <SpaceTiles vault={vault} onNavigate={onNavigate} onSpace={onSpace} />
          <button
            type="button"
            onClick={() => {
              onNavigate?.();
              onSearch();
            }}
            aria-keyshortcuts={isApple() ? 'Meta+K' : 'Control+K'}
            className="flex w-14 flex-col items-center gap-1 rounded-control py-1.5 text-center text-[10px] leading-tight font-bold break-words hyphens-auto text-subtle-foreground hover:tint active:tint-strong aria-[current=page]:hover:bg-none aria-[current=page]:active:bg-none"
          >
            <Search className="size-4" strokeWidth={1.75} />
            {t('rail.search')}
          </button>
          {/* Both open offline, so neither waits for the server. */}
          <Link
            to="/favorites"
            onClick={onNavigate}
            className="flex w-14 flex-col items-center gap-1 rounded-control py-1.5 text-center text-[10px] leading-tight font-bold break-words hyphens-auto text-subtle-foreground hover:tint active:tint-strong aria-[current=page]:hover:bg-none aria-[current=page]:active:bg-none"
            activeProps={{ className: 'text-primary-ink bg-primary-soft' }}
          >
            <Star className="size-4" strokeWidth={1.75} />
            {t('favourites.title')}
          </Link>
          <Link
            to="/recent"
            onClick={onNavigate}
            className="flex w-14 flex-col items-center gap-1 rounded-control py-1.5 text-center text-[10px] leading-tight font-bold break-words hyphens-auto text-subtle-foreground hover:tint active:tint-strong aria-[current=page]:hover:bg-none aria-[current=page]:active:bg-none"
            activeProps={{ className: 'text-primary-ink bg-primary-soft' }}
          >
            <Clock className="size-4" strokeWidth={1.75} />
            {t('recent.title')}
          </Link>
          <SharedLinkHere vault={vault} onNavigate={onNavigate} />
          <Link
            to="/trash"
            // Its list and everything in it are the server's (ADR 0009, decision 8).
            {...needs.click(() => onNavigate?.())}
            className="flex w-14 flex-col items-center gap-1 rounded-control py-1.5 text-center text-[10px] leading-tight font-bold break-words hyphens-auto text-subtle-foreground hover:tint active:tint-strong aria-[current=page]:hover:bg-none aria-[current=page]:active:bg-none aria-disabled:opacity-50"
            activeProps={{ className: 'text-primary-ink bg-primary-soft' }}
          >
            <Trash2 className="size-4" strokeWidth={1.75} />
            {t('rail.trash')}
          </Link>
          <CommentsLink vault={vault} onNavigate={onNavigate} />
        </>
      ) : (
        <SharedLink here={false} onNavigate={onNavigate} />
      )}
      <Link
        to="/agents"
        {...needs.click(() => onNavigate?.())}
        className="flex w-14 flex-col items-center gap-1 rounded-control py-1.5 text-center text-[10px] leading-tight font-bold break-words hyphens-auto text-subtle-foreground hover:tint active:tint-strong aria-[current=page]:hover:bg-none aria-[current=page]:active:bg-none aria-disabled:opacity-50"
        activeProps={{ className: 'text-primary-ink bg-primary-soft' }}
      >
        <Bot className="size-4" strokeWidth={1.75} />
        {t('rail.agents')}
      </Link>
      <Place name="rail" onNavigate={onNavigate} />
      <div className="flex-1" />
      <Link
        to="/settings"
        onClick={onNavigate}
        className="flex w-14 flex-col items-center gap-1 rounded-control py-1.5 text-center text-[10px] leading-tight font-bold break-words hyphens-auto text-subtle-foreground hover:tint active:tint-strong aria-[current=page]:hover:bg-none aria-[current=page]:active:bg-none"
        activeProps={{ className: 'text-primary-ink bg-primary-soft' }}
      >
        <Settings className="size-4" strokeWidth={1.75} />
        {t('rail.settings')}
      </Link>
      <AccountMenu onNavigate={onNavigate} onSignOut={onSignOut} />
    </nav>
  );
}

/**
 * Shared with me. It also stands for a space open now that has no tile:
 * one someone shared only folders of, opened from Shared with me.
 */
function SharedLink({ here, onNavigate }: { here: boolean; onNavigate: (() => void) | undefined }) {
  const { t } = useT('shell');
  return (
    <Link
      to="/shared"
      onClick={onNavigate}
      aria-current={here ? 'page' : undefined}
      className={cn(
        'flex w-14 flex-col items-center gap-1 rounded-control py-1.5 text-center text-[10px] leading-tight font-bold break-words hyphens-auto text-subtle-foreground hover:tint active:tint-strong aria-[current=page]:hover:bg-none aria-[current=page]:active:bg-none',
        here && 'bg-primary-soft text-primary-ink',
      )}
      activeProps={{ className: 'text-primary-ink bg-primary-soft' }}
    >
      <Users className="size-4" strokeWidth={1.75} />
      {t('rail.shared')}
    </Link>
  );
}

/**
 * New comments (ADR 0014, decision 8), with a dot while any thread that
 * concerns this person has a comment from someone else they haven't seen.
 */
function CommentsLink({
  vault,
  onNavigate,
}: {
  vault: Extract<VaultState, { status: 'unlocked' }>;
  onNavigate: (() => void) | undefined;
}) {
  const { t } = useT('shell');
  const needs = useNeedsConnection();
  const { data: rows } = useQuery({ ...newCommentsQuery(vault.ctx), enabled: !needs.offline });
  const fresh = !!rows && rows.length > 0;
  return (
    <Link
      to="/comments"
      aria-label={fresh ? t('rail.commentsNew') : t('rail.comments')}
      {...needs.click(() => onNavigate?.())}
      className="relative flex w-14 flex-col items-center gap-1 rounded-control py-1.5 text-center text-[10px] leading-tight font-bold break-words hyphens-auto text-subtle-foreground hover:tint active:tint-strong aria-[current=page]:hover:bg-none aria-[current=page]:active:bg-none aria-disabled:opacity-50"
      activeProps={{ className: 'text-primary-ink bg-primary-soft' }}
    >
      <MessageSquare className="size-4" strokeWidth={1.75} />
      {t('rail.comments')}
      {fresh && <UpdateDot />}
    </Link>
  );
}

function SharedLinkHere({
  vault,
  onNavigate,
}: {
  vault: Extract<VaultState, { status: 'unlocked' }>;
  onNavigate: (() => void) | undefined;
}) {
  const { data: spaces } = useQuery(spacesQuery(vault.ctx));
  const { spaceId } = useParams({ strict: false });
  const here = spaceId !== undefined && !!spaces && !spaces.some((space) => space.id === spaceId);
  return <SharedLink here={here} onNavigate={onNavigate} />;
}

// What a space tile carries while dragged, so other drags aren't taken for one.
const SPACE_DRAG_TYPE = 'application/x-wikistow-space';

/** `ids` with the one at `from` moved to sit before what was at `to` (or last, at its length). */
function moved<T>(ids: T[], from: number, to: number) {
  const next = [...ids];
  next.splice(to > from ? to - 1 : to, 0, ...next.splice(from, 1));
  return next;
}

/**
 * The person's spaces in their order, home space first. A mouse drags any
 * other tile to a new place; the tile menu's Move up and Move down do the
 * same from the keyboard. The rail shows the new order at once, and puts the
 * old one back if saving it fails. A page or folder dragged from the sidebar
 * onto another space where the person can make pages moves to its top, or
 * copies there (#338, #376), as the sidebar's drops do.
 */
function SpaceTiles({
  vault,
  onNavigate,
  onSpace,
}: {
  vault: Extract<VaultState, { status: 'unlocked' }>;
  onNavigate: (() => void) | undefined;
  onSpace: ((spaceId: SpaceId) => void) | undefined;
}) {
  const { t } = useT('shell');
  const queryClient = useQueryClient();
  const query = spacesQuery(vault.ctx);
  const { data: spaces = [] } = useQuery(query);
  const { data: order } = useQuery(spaceOrderQuery(vault.ctx));
  const params = useParams({ strict: false });
  const [creating, setCreating] = useState(false);
  const needs = useNeedsConnection();
  // The tile being dragged, and the place it would land: before the tile at that index.
  const [dragging, setDragging] = useState<{ from: number; to: number | null } | null>(null);
  // The tile a page or folder from the sidebar is over, and why it can't go there now, if not.
  const [nodeOver, setNodeOver] = useState<{
    spaceId: SpaceId;
    hint: { text: string; top: number; left: number } | null;
  } | null>(null);
  const startMove = useStartMove(use(DropMoveOpener));
  // Nothing goes above the home space.
  const first = order && spaces[0]?.id === order.homeId ? 1 : 0;

  async function move(from: number, to: number) {
    const before = queryClient.getQueryData(query.queryKey);
    if (!before) return;
    const after = moved(before, from, to);
    queryClient.setQueryData(query.queryKey, after);
    try {
      const saving = spaceOperations.saveSpaceOrder(
        vault.ctx,
        after.map((space) => space.id),
      );
      whileUnderway(saving);
      await saving;
    } catch {
      queryClient.setQueryData(query.queryKey, before);
      // The phone drawer would cover the notice.
      onNavigate?.();
      showNotice({ ctx: vault.ctx, message: t('rail.orderFailed'), failed: true });
      void queryClient.invalidateQueries({ queryKey: query.queryKey });
    }
  }

  // Only a drag from these tiles, and only to a place that changes something.
  const dropAt = (event: DragEvent, to: number) => {
    if (!dragging || !event.dataTransfer.types.includes(SPACE_DRAG_TYPE)) return;
    const place = to === dragging.from || to === dragging.from + 1 ? null : to;
    if (place !== dragging.to) setDragging({ ...dragging, to: place });
    if (place === null) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
  };
  // Over a tile, the place is above it or below it, whichever half the pointer is in.
  const placeOver = (event: DragEvent<HTMLElement>, index: number) => {
    const { top, height } = event.currentTarget.getBoundingClientRect();
    return Math.max(first, event.clientY < top + height / 2 ? index : index + 1);
  };
  const drop = (event: DragEvent) => {
    event.preventDefault();
    if (dragging?.to != null) void move(dragging.from, dragging.to);
    setDragging(null);
  };

  // A page or folder from the sidebar, which another space takes, at its
  // top, where the person can make pages at all.
  const nodeFor = (event: DragEvent, space: (typeof spaces)[number]) => {
    const node = nodeDrag.get();
    if (!node || !event.dataTransfer.types.includes(NODE_DRAG_TYPE)) return null;
    const takes =
      space.id !== node.spaceId &&
      (space.role === 'owner' || space.role === 'editor') &&
      nameOf(space.metadata) !== null;
    return takes ? node : null;
  };
  // A move for an owner of the space it's in, else a copy, and a copy with Ctrl held (#376).
  const actionOf = (event: DragEvent, node: DraggedNode) =>
    copying(event) || !node.movesAcross ? 'copy' : 'move';
  // For dragenter as well as dragover, as in the sidebar.
  const nodeDragOver = (event: DragEvent<HTMLElement>, space: (typeof spaces)[number]) => {
    const node = nodeFor(event, space);
    if (!node) return setNodeOver(null);
    const action = actionOf(event, node);
    const hint = node.hints[action];
    if (hint === null) {
      event.preventDefault();
      event.dataTransfer.dropEffect = action;
    }
    if (nodeOver?.spaceId === space.id && (nodeOver.hint?.text ?? null) === hint) return;
    // Hints show on hover, which a drag doesn't fire, so this one is drawn here.
    const { top, height, right } = event.currentTarget.getBoundingClientRect();
    setNodeOver({
      spaceId: space.id,
      hint: hint === null ? null : { text: hint, top: top + height / 2, left: right + 8 },
    });
  };
  // It goes to the top of that space at once, or while asking before moves, opens Move to… there.
  const nodeDrop = (event: DragEvent, space: (typeof spaces)[number]) => {
    const node = nodeFor(event, space);
    setNodeOver(null);
    if (!node) return;
    const action = actionOf(event, node);
    if (node.hints[action] !== null) return;
    event.preventDefault();
    nodeDrag.set(null);
    startMove({
      spaceId: node.spaceId,
      moving: node.moving,
      action,
      to: {
        spaceId: space.id,
        spaceName: nameOf(space.metadata) ?? t('rail.space'),
        place: { parentId: null, path: [] },
      },
    });
  };

  return (
    <>
      <ul
        className="flex flex-col items-center gap-2"
        // Between tiles, the place last pointed at holds.
        onDragOver={(event) => dragging?.to != null && dropAt(event, dragging.to)}
        onDrop={drop}
        onDragLeave={(event) => {
          const to = event.relatedTarget;
          if (dragging && (!(to instanceof Node) || !event.currentTarget.contains(to))) {
            setDragging({ ...dragging, to: null });
          }
        }}
        onDragEnd={() => setDragging(null)}
      >
        {spaces.map((space, index) => {
          const name =
            space.metadata?.opened.kind === 'current' ? space.metadata.opened.metadata.name : '?';
          const active = params.spaceId === space.id;
          const movable = index >= first;
          const items = [
            movable && index > first && (
              <ContextMenuItem key="up" {...needs.select(() => void move(index, index - 1))}>
                {t('rail.moveUp')}
              </ContextMenuItem>
            ),
            movable && index < spaces.length - 1 && (
              <ContextMenuItem key="down" {...needs.select(() => void move(index, index + 2))}>
                {t('rail.moveDown')}
              </ContextMenuItem>
            ),
          ].filter(Boolean);
          const tile = (
            <Link
              to="/s/$spaceId"
              params={{ spaceId: space.id }}
              // A click that opens a new tab or window leaves this one, and its drawer, as they are.
              onClick={(event) => {
                if (!onSpace) {
                  onNavigate?.();
                  return;
                }
                const plain =
                  event.button === 0 &&
                  !event.metaKey &&
                  !event.ctrlKey &&
                  !event.shiftKey &&
                  !event.altKey;
                if (!plain) return;
                event.preventDefault();
                onSpace(space.id);
              }}
              aria-label={plainText(name)}
              aria-current={active ? 'page' : undefined}
              data-hint={plainText(name)}
              data-hint-side="right"
              // The order is the server's to keep (ADR 0009, decision 8).
              draggable={movable && needs.can('server')}
              onDragStart={(event) => {
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData(SPACE_DRAG_TYPE, '');
                setDragging({ from: index, to: null });
              }}
              className={cn(
                'grid size-11 place-items-center overflow-hidden rounded-tile bg-muted text-sm font-extrabold text-foreground hover:tint active:tint-strong aria-[current=page]:hover:bg-none aria-[current=page]:active:bg-none',
                active && 'bg-primary-soft ring-2 ring-primary',
                dragging?.from === index && 'opacity-50',
                nodeOver?.spaceId === space.id &&
                  nodeOver.hint === null &&
                  'bg-primary-soft ring-2 ring-primary',
              )}
            >
              <SpaceIcon metadata={space.metadata} name={name} />
            </Link>
          );
          return (
            <li
              key={space.id}
              className="relative"
              onDragEnter={(event) => nodeDragOver(event, space)}
              onDragOver={(event) => {
                event.stopPropagation();
                if (event.dataTransfer.types.includes(NODE_DRAG_TYPE))
                  return nodeDragOver(event, space);
                dropAt(event, placeOver(event, index));
              }}
              onDragLeave={(event) => {
                const to = event.relatedTarget;
                if (!(to instanceof Node) || !event.currentTarget.contains(to)) setNodeOver(null);
              }}
              onDrop={(event) => {
                if (!event.dataTransfer.types.includes(NODE_DRAG_TYPE)) return;
                event.stopPropagation();
                nodeDrop(event, space);
              }}
            >
              {active && (
                <span aria-hidden className="absolute top-2 -left-3 h-7 w-1 rounded-r bg-primary" />
              )}
              {dragging?.to === index && <DropLine className="-top-[5px]" />}
              {dragging?.to === spaces.length && index === spaces.length - 1 && (
                <DropLine className="-bottom-[5px]" />
              )}
              {items.length > 0 ? <RowMenu items={items}>{tile}</RowMenu> : tile}
            </li>
          );
        })}
      </ul>
      <button
        type="button"
        {...needs.click(() => setCreating(true))}
        aria-label={t('rail.newSpace')}
        className="grid size-11 place-items-center rounded-tile border-2 border-dashed border-border text-muted-foreground hover:tint active:tint-strong aria-disabled:opacity-50"
      >
        <Plus className="size-4" strokeWidth={1.75} />
      </button>
      <span aria-hidden className="my-1 h-px w-7 bg-border" />
      <NewSpaceDialog open={creating} onOpenChange={setCreating} vault={vault} />
      {nodeOver?.hint && (
        <span
          aria-hidden
          className="pointer-events-none fixed z-50 w-max -translate-y-1/2 max-w-80 rounded-row border bg-popover px-2.5 py-1.5 text-xs text-popover-foreground shadow-md"
          style={{ top: nodeOver.hint.top, left: nodeOver.hint.left }}
        >
          {nodeOver.hint.text}
        </span>
      )}
    </>
  );
}

/** Where a dragged space tile would land, in the gap above or below a tile. */
function DropLine({ className }: { className: string }) {
  return (
    <span
      aria-hidden
      className={cn('absolute right-0 left-0 h-0.5 rounded-full bg-primary', className)}
    />
  );
}

function NewSpaceDialog({
  open,
  onOpenChange,
  vault,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  vault: Extract<VaultState, { status: 'unlocked' }>;
}) {
  const { t } = useT('shell');
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  async function submit(form: FormData) {
    const name = form.get('name');
    if (typeof name !== 'string' || !name.trim()) return;
    setError(null);
    try {
      const spaceId = await spaceOperations.createSpace(vault.ctx, { name: name.trim() });
      await queryClient.invalidateQueries({ queryKey: spacesQuery(vault.ctx).queryKey });
      onOpenChange(false);
      await navigate({ to: '/s/$spaceId', params: { spaceId } });
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={submitData(submit)} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{t('newSpace.title')}</DialogTitle>
            <DialogDescription>{t('newSpace.description')}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor="space-name">{t('newSpace.name')}</Label>
            <Input id="space-name" name="name" required autoFocus maxLength={200} />
          </div>
          <ErrorLine error={error} />
          <DialogFooter>
            <Button type="submit">{t('newSpace.create')}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Whether a failed sign-out's answer wasn't WikiStow's: a 404, or a body
 * that isn't its JSON, such as a proxy's error page. Its own refusals name
 * a code or a message.
 */
const notWikiStow = (error: { status: number }) =>
  error.status === 404 || !['code', 'message', 'error'].some((key) => key in error);

/** How long Sign out on this computer waits for each save, and any sign-out for the other tabs, before it asks whether to go on without. */
const SAVE_AT_MOST_MS = 5_000;

/**
 * Lock the vault to sign out: whether to go on. What is typed is saved first,
 * or the person chose to drop it, and only then are the changes waiting on
 * this device counted, as a save that got no answer is one of them (#1621).
 * They go with the session, so it asks if there are any, while the vault is
 * still open: a no leaves everything here as it was. `mark` is
 * `whileSigningOut`'s.
 *
 * The browser's other tabs save and lock before that, as what they haven't
 * saved goes too (#1672), and it asks about one that doesn't. A passphrase
 * change whose outcome nobody has seen is said in the last question (#1323). A no there
 * leaves those that did locked. They go first, with the mark standing for as
 * long as they may take, so what is typed here meanwhile is saved after.
 */
async function lockToSignOut(
  mark: SigningOutMark,
  accountId: string | undefined,
  limit?: LockLimit,
): Promise<boolean> {
  // The tabs the person chose to go on without. One that opens its vault since is asked.
  const without = new Set<string>();
  for (;;) {
    // The desktop app has one window.
    if (!desktop) {
      await mark.begin();
      const left = await lockOtherTabs(SAVE_AT_MOST_MS, without);
      if (left.length > 0 && !window.confirm(shellText('account.signOutOtherTab'))) return false;
      for (const tab of left) without.add(tab);
      mark.end();
    }
    // Another tab's vault opened as this one saved: that one saves and locks first.
    let again = false;
    const locked = await vaultStore.requestLock(undefined, {
      ...(limit && { limit }),
      goBack: mark.end,
      goOn: async () => {
        await mark.begin();
        if (await otherTabsOpen(without)) {
          again = true;
          return false;
        }
        const waiting = await changesNotSent();
        const changed = passphraseOutcome.get(accountId);
        const said = [
          waiting && signOutWarning(waiting.count),
          changed &&
            shellText(
              changed === 'changed'
                ? 'account.signOutPassphraseChanged'
                : 'account.signOutPassphraseUnknown',
            ),
        ].filter(Boolean);
        return said.length === 0 || window.confirm(said.join('\n\n'));
      },
    });
    if (!again) return locked;
  }
}

/**
 * Sign out, and why the last try failed: the server refused it (`refused`),
 * or no WikiStow answered (`gone`, #257): no answer at all, or one that
 * wasn't WikiStow's (`notWikiStow`). Either way the session is still alive
 * there. In the desktop app `signOutHere` then signs out on this computer
 * only. Held by the shell: signing out locks the vault first, which leaves
 * for the unlock page and closes the phone drawer, unmounting the menu it
 * was started from.
 */
export function useSignOut() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [failed, setFailed] = useState<'refused' | 'gone' | null>(null);
  // Leaving before the cache is cleared keeps the session check from sending
  // sign-in back to itself.
  const leave = useCallback(
    async (next?: string) => {
      // A search a link asked for was this person's, not the next one's.
      takeHeldSearch();
      await navigate({ to: '/sign-in', ...(next && { search: { redirect: next } }) });
      queryClient.clear();
    },
    [navigate, queryClient],
  );
  const signedIn = useCallback(
    () => queryClient.getQueryData(meQuery.queryKey)?.account.id,
    [queryClient],
  );
  // A failed sign-out leaves the session alive, so say so rather than
  // showing the sign-in page over it. `next` is where whoever signs in goes.
  const signOut = useCallback(
    async (next?: string) => {
      // These pages are being left for another account's.
      if (switchingAccounts()) return;
      setFailed(null);
      // Offline, the desktop app offers to sign out on this computer instead
      // (ADR 0009, decision 10); a browser's Sign out waits (`AccountMenu`).
      // The server is asked first, as it may be back since the last check.
      await connection.check();
      if (!connection.get().online) {
        if (desktop) setFailed('gone');
        return;
      }
      await whileSigningOut(async (mark) => {
        if (!(await lockToSignOut(mark, signedIn()))) return;
        const outcome = await authClient.signOut().then(
          ({ error }) => (error ? (notWikiStow(error) ? 'gone' : 'refused') : null),
          () => 'gone' as const,
        );
        setFailed(outcome);
        if (outcome) return;
        await desktop?.signedOut();
        // Everything kept for offline goes with the session (ADR 0009, decision 10).
        await forgetKept();
        passphraseOutcome.settled(signedIn());
        await leave(next);
      });
    },
    [leave, signedIn],
  );
  const signOutHere = useCallback(async () => {
    if (switchingAccounts()) return;
    // With the server gone, what is typed is saved on this device, and counted.
    // One that takes requests and never answers them can't hold this up.
    const question = () => shellText('account.signOutUnsaved');
    await whileSigningOut(async (mark) => {
      if (!(await lockToSignOut(mark, signedIn(), { ms: SAVE_AT_MOST_MS, question }))) return;
      await desktop?.signOutHere();
      await forgetKept();
      passphraseOutcome.settled(signedIn());
      setFailed(null);
      // Sign-in asks for a server again, not the one forgotten.
      queryClient.setQueryData(desktopServerQuery.queryKey, null);
      await leave();
    });
  }, [leave, queryClient, signedIn]);
  return { signOut, signOutHere: desktop ? signOutHere : null, failed };
}

/** The shell's sign-out, for a page of its own that offers one. */
export const SignOutContext = createContext<(next?: string) => Promise<void>>(async () => {});

function AccountMenu({
  onNavigate,
  onSignOut,
}: {
  onNavigate: (() => void) | undefined;
  onSignOut: () => Promise<void>;
}) {
  const { t } = useT('shell');
  const { data: me } = useQuery(meQuery);
  const { data: update } = useQuery(desktopUpdateQuery);
  const newVersion = useNewVersion();
  const updated = !!update || newVersion.ready;
  const navigate = useNavigate();
  const vault = useVault();
  const needs = useNeedsConnection();
  if (!me) return null;

  return (
    <DropdownMenu onOpenChange={(open) => open && lookForNewVersion()}>
      {/* Relative, so a mark can sit on the avatar's corner without being clipped. */}
      <DropdownMenuTrigger
        aria-label={updated ? t('account.labelUpdate') : t('account.label')}
        className="relative rounded-full"
      >
        <Avatar name={me.account.name} avatar={me.account.avatar} className="size-9 text-xs" />
        {updated && <UpdateDot />}
      </DropdownMenuTrigger>
      <DropdownMenuContent side="right" align="end">
        <DropdownMenuLabel>
          <span className="block font-bold">{me.account.name}</span>
          <span className="block text-xs font-normal text-muted-foreground">
            {me.account.email}
          </span>
          <OpenServer />
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {me.account.role === 'admin' && (
          <DropdownMenuItem onSelect={() => void navigate({ to: '/admin' })}>
            <Shield strokeWidth={1.75} /> {t('account.administration')}
          </DropdownMenuItem>
        )}
        {vault.status === 'unlocked' && (
          // Pages under the vault layout leave for the unlock screen themselves.
          <DropdownMenuItem
            onSelect={() => void runCommand(lockVault, {}, { satisfies: requirementsHere() })}
          >
            <Lock strokeWidth={1.75} /> {t('account.lockVault')}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          // The desktop app signs out on this computer offline (`useSignOut`).
          {...(desktop
            ? { onSelect: () => void onSignOut() }
            : needs.select(() => void onSignOut()))}
        >
          <LogOut strokeWidth={1.75} /> {t('account.signOut')}
        </DropdownMenuItem>
        <AccountItems />
        <DropdownMenuSeparator />
        {update && <UpdateEntry update={update} />}
        {newVersion.ready && (
          <NewVersionEntry
            saving={newVersion.step === 'saving'}
            onReload={() => {
              // What can't be saved is said in the notice, which the phone drawer would cover.
              onNavigate?.();
              void reloadForNewVersion();
            }}
          />
        )}
        <DropdownMenuItem onSelect={() => void navigate({ to: '/whats-new' })}>
          <Megaphone strokeWidth={1.75} /> {t('account.whatsNew')}
        </DropdownMenuItem>
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
          {t('account.version', { version: __APP_VERSION__ })}
        </DropdownMenuLabel>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * How each kind of install is updated (`DesktopUpdate.source`): its key in
 * the catalog's `update.how`, whose `<1>` marks a command kept on one line,
 * and the link to the release, in `update.link`.
 */
const UPDATE_ROUTES = {
  aur: { how: 'aur', link: 'notes' },
  apt: { how: 'apt', link: 'notes' },
  deb: { how: 'deb', link: 'notesDownload' },
  dnf: { how: 'dnf', link: 'notes' },
  rpm: { how: 'rpm', link: 'notesDownload' },
  windows: { how: 'windows', link: 'installer' },
  mac: { how: 'mac', link: 'notesDownload' },
  unknown: { how: 'unknown', link: 'release' },
} as const;

/**
 * The mark for a newer desktop release on a button's corner: the avatar,
 * and the top bar's menu button while the rail is in the drawer. The button
 * is `relative`, and its label says it too.
 */
export function UpdateDot() {
  return (
    <span
      aria-hidden
      className="absolute top-0 right-0 size-2.5 rounded-full bg-update-dot ring-2 ring-background"
    />
  );
}

/**
 * The desktop app's newer release, and how to get it. The link opens in the
 * system browser; it is described by the text above it, which a screen reader
 * in the menu wouldn't otherwise read.
 */
function UpdateEntry({ update }: { update: DesktopUpdate }) {
  const { t } = useT('shell');
  const route = UPDATE_ROUTES[update.source ?? 'unknown'];
  const about = useId();
  return (
    <>
      <DropdownMenuLabel id={about} className="max-w-64 text-xs font-normal text-muted-foreground">
        <span className="flex items-center gap-1.5 text-sm font-bold text-foreground">
          <span aria-hidden className="size-2 rounded-full bg-update-dot" />
          {t('update.available')}
        </span>
        <span className="block">
          {t('update.versions', { version: update.version, installed: update.installed })}
        </span>
        <span className="block">
          <Trans
            t={t}
            i18nKey={`update.how.${route.how}`}
            components={{ 1: <span className="whitespace-nowrap" /> }}
          />
        </span>
      </DropdownMenuLabel>
      <DropdownMenuItem asChild>
        <a
          href={update.url}
          target="_blank"
          rel="noreferrer"
          aria-describedby={about}
          {...linkHint(update.url)}
        >
          <ExternalLink strokeWidth={1.75} /> {t(`update.link.${route.link}`)}
        </a>
      </DropdownMenuItem>
      <DropdownMenuSeparator />
    </>
  );
}

/** The web app's newer build, and Reload, as the desktop's `UpdateEntry` (#1753). */
function NewVersionEntry({ saving, onReload }: { saving: boolean; onReload: () => void }) {
  const { t } = useT('shell');
  const about = useId();
  return (
    <>
      <DropdownMenuLabel id={about} className="max-w-64 text-xs font-normal text-muted-foreground">
        <NewVersionText />
      </DropdownMenuLabel>
      <DropdownMenuItem aria-describedby={about} disabled={saving} onSelect={onReload}>
        <RefreshCw strokeWidth={1.75} /> {saving ? t('newVersion.saving') : t('newVersion.reload')}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
    </>
  );
}
