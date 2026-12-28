import {
  placeBefore,
  recentEntries,
  recentPages,
  stepBefore,
  type ClientContext,
  type Favourite,
  type PageId,
} from '@wikistow/client';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { ChevronRight } from 'lucide-react';
import { useId, useMemo, useState, type DragEvent, type ReactNode } from 'react';
import { z } from 'zod';
import { Name, plainText } from '@/components/name';
import { cn } from '@/lib/utils';
import { useAccountSettings } from '../data/account-settings';
import { useListedNodes, type ListedNode } from '../data/listed-nodes';
import { useRecentPages } from '../data/recent-pages';
import { errorMessage } from '../errors';
import { useT } from '../i18n';
import { shellText } from '../lib/shell-text';
import { showNotice } from '../page/undo-notice';
import { nameOf } from '../sharing/names';
import { useClient } from '../vault/store';
import { deviceStore } from './device-store';
import { followFavourite, useFavourites } from './favourites';
import { FolderTile } from './folder-look';
import { folderName, PageRowIcon, pageTitle } from './sidebar';
import { FolderMenu, FolderMenuItems, RowMenu, type MenuAction } from './tree-menus';

// The sidebar's Favourites and Recent (#1733), above the space's tree: pages
// and folders of any space, each by its name and look now.

/** One of them that loaded. */
export type ShownNode = Exclude<ListedNode, { kind: 'loading' }>;

/** A shown page's or folder's name, as its tree's row has it. */
export const listedName = (node: ShownNode): string =>
  node.kind === 'page' ? pageTitle(node.page.title) : folderName(node.folder).name;

/** The space it is in, or for someone who holds only folders there, as the sidebar calls that. */
export const listedPlace = (node: ShownNode): string =>
  node.space
    ? (nameOf(node.space.metadata) ?? shellText('sidebar.space'))
    : shellText('sidebar.sharedWithYou');

/** Its image, icon or emoji, as its tree's row shows it. Nothing for a page without one. */
export function ListedIcon({ node }: { node: ShownNode }) {
  if (node.kind === 'page') {
    const { emoji, icon, symbol } = node.page;
    return (
      <PageRowIcon
        page={{ spaceId: node.spaceId, pageId: node.id }}
        emoji={emoji}
        icon={icon}
        symbol={symbol}
      />
    );
  }
  const { emoji, tint } = folderName(node.folder);
  return (
    <FolderTile
      metadata={node.folder.metadata}
      emoji={emoji}
      tint={tint}
      className="size-6 text-xs"
    />
  );
}

/** The address of a listed page or folder. */
export const listedRoute = ({ kind, id, spaceId }: Pick<ShownNode, 'kind' | 'id' | 'spaceId'>) =>
  kind === 'page'
    ? { to: '/s/$spaceId/p/$pageId' as const, params: { spaceId, pageId: id as PageId } }
    : { to: '/s/$spaceId/f/$folderId' as const, params: { spaceId, folderId: id as never } };

/** The person's favourites as their trees have them, following those that moved. */
export function useListedFavourites(ctx: ClientContext, enabled = true) {
  const { favourites } = useAccountSettings(ctx);
  return useListedNodes(ctx, favourites, { enabled, onMoved: followFavourite(ctx) });
}

/** The pages opened lately as their trees have them, following those that moved. */
export function useListedRecent(ctx: ClientContext, enabled = true) {
  const pages = useRecentPages(ctx);
  const entries = useMemo(() => recentEntries(pages), [pages]);
  return useListedNodes(ctx, entries, {
    enabled,
    onMoved: (from, to) => {
      if (from.kind !== 'page' || to.kind !== 'page') return;
      void recentPages(ctx).moved(from.id, { spaceId: to.spaceId, pageId: to.id });
    },
  });
}

const useFolded = deviceStore<{ favourites?: boolean | undefined; recent?: boolean | undefined }>(
  'wikistow.sidebar-folded.',
  z.object({ favourites: z.boolean().optional(), recent: z.boolean().optional() }),
  {},
);

/** How many recent pages show before **Show all**. */
const FEW = 5;

const DRAG_TYPE = 'application/x-wikistow-favourite';

/**
 * Favourites, then Recent, each folding away, which this device remembers.
 * With nothing to show in one, it isn't there. Together they take up to 45% of the
 * sidebar, and scroll past that, so the tree keeps its room.
 */
export function SidebarLists({ onNavigate }: { onNavigate?: (() => void) | undefined }) {
  const ctx = useClient();
  const { spaceId } = useParams({ strict: false });
  const [folded] = useFolded(null);
  const { favourites } = useAccountSettings(ctx);
  const recent = useRecentPages(ctx);
  if (favourites.length === 0 && recent.length === 0) return null;
  const rows = { here: spaceId, onNavigate };
  return (
    <div
      data-sidebar-lists
      className="relative -mx-1 flex max-h-[45%] shrink-0 flex-col gap-2 overflow-y-auto px-1 empty:hidden"
    >
      {favourites.length > 0 && <Favourites {...rows} folded={folded.favourites ?? false} />}
      {recent.length > 0 && <Recent {...rows} folded={folded.recent ?? false} />}
    </div>
  );
}

type RowsProps = {
  /** The space whose sidebar this is: rows of another say which. */
  here: string | undefined;
  onNavigate: (() => void) | undefined;
  folded: boolean;
};

function Favourites({ here, onNavigate, folded }: RowsProps) {
  const { t } = useT('shell');
  const ctx = useClient();
  const nodes = useListedFavourites(ctx, !folded);
  const { favourites, change, action } = useFavourites();
  // The row dragged, and the one a drop would go before: null for the end.
  const [dragging, setDragging] = useState<{ id: string; over?: string | null } | null>(null);
  // Said to a screen reader after a move: its row moved, not its focus.
  const [said, setSaid] = useState('');
  const shown = nodes.filter((node) => node.kind !== 'loading');
  const at = (id: string) => shown.findIndex((node) => node.id === id);

  // Before the row `before`, or last.
  const move = async (node: ShownNode, before: string | null) => {
    const after = placeBefore(favourites, node.id, before);
    if (!(await change({ kind: 'favourite-move', id: node.id, after }))) return;
    const others = shown.filter((other) => other.id !== node.id);
    const place = before === null ? -1 : others.findIndex((other) => other.id === before);
    setSaid(
      t('favourites.moved', {
        name: plainText(listedName(node)),
        place: (place === -1 ? others.length : place) + 1,
        count: shown.length,
      }),
    );
  };
  const actionsOf = (node: ShownNode): MenuAction[] => {
    const item = (label: string, onSelect: () => void): MenuAction => ({
      label,
      kind: 'open',
      onSelect,
      destructive: false,
    });
    const star = action({ kind: node.kind, id: node.id, spaceId: node.spaceId } as Favourite);
    return [
      ...([-1, 1] as const).flatMap((by) => {
        const before = stepBefore(shown, node.id, by);
        if (before === undefined) return [];
        const label = by === -1 ? t('treeMenu.moveUp') : t('treeMenu.moveDown');
        return [item(label, () => void move(node, before))];
      }),
      item(star.label, () => void star.toggle()),
    ];
  };

  // Where a drop goes: before the row under the pointer, or after it, by the
  // half it is over. Nothing where it is already.
  const over = (event: DragEvent, id: string) => {
    if (!dragging || !event.dataTransfer.types.includes(DRAG_TYPE)) return;
    const { top, height } = event.currentTarget.getBoundingClientRect();
    const index = event.clientY < top + height / 2 ? at(id) : at(id) + 1;
    const from = at(dragging.id);
    const { over: _was, ...still } = dragging;
    if (index === from || index === from + 1) {
      setDragging(still);
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    setDragging({ ...still, over: shown[index]?.id ?? null });
  };
  const drop = (event: DragEvent) => {
    event.preventDefault();
    const node = shown[at(dragging?.id ?? '')];
    if (node && dragging?.over !== undefined) void move(node, dragging.over);
    setDragging(null);
  };
  const lineOn = (id: string): 'top' | 'bottom' | null =>
    dragging?.over === id
      ? 'top'
      : dragging?.over === null && shown.at(-1)?.id === id
        ? 'bottom'
        : null;

  // All of them deleted, say: folded, that isn't known.
  if (!folded && nodes.length === 0) return null;
  return (
    <Section title={t('favourites.title')} list="favourites" folded={folded}>
      {(label) => (
        <>
          <ul
            aria-labelledby={label}
            className="flex flex-col gap-0.5"
            onDragEnd={() => setDragging(null)}
          >
            {nodes.map((node) => (
              <Row
                key={node.id}
                node={node}
                here={here}
                onNavigate={onNavigate}
                actions={node.kind === 'loading' ? [] : actionsOf(node)}
                line={lineOn(node.id)}
                dragged={dragging?.id === node.id}
                drag={{
                  draggable: shown.length > 1,
                  onDragStart: (event) => {
                    event.dataTransfer.effectAllowed = 'move';
                    event.dataTransfer.setData(DRAG_TYPE, '');
                    setDragging({ id: node.id });
                  },
                  onDragEnter: (event) => over(event, node.id),
                  onDragOver: (event) => over(event, node.id),
                  onDrop: drop,
                }}
              />
            ))}
          </ul>
          <span role="status" className="sr-only">
            {said}
          </span>
        </>
      )}
    </Section>
  );
}

function Recent({ here, onNavigate, folded }: RowsProps) {
  const { t } = useT('shell');
  const ctx = useClient();
  const nodes = useListedRecent(ctx, !folded);
  const { action } = useFavourites();
  const [all, setAll] = useState(false);
  const clear = () =>
    void recentPages(ctx)
      .clear()
      .catch((error: unknown) => showNotice({ ctx, message: errorMessage(error), failed: true }));
  if (!folded && nodes.length === 0) return null;
  return (
    <Section
      title={t('recent.title')}
      list="recent"
      folded={folded}
      aside={
        <button
          type="button"
          aria-label={t('recent.clearLabel')}
          onClick={clear}
          className="rounded-row px-1.5 text-xs font-bold text-muted-foreground opacity-0 group-hover/section:opacity-100 hover:tint hover:text-foreground focus-visible:opacity-100 active:tint-strong pointer-coarse:opacity-100"
        >
          {t('recent.clear')}
        </button>
      }
    >
      {(label) => (
        <>
          <ul aria-labelledby={label} className="flex flex-col gap-0.5">
            {(all ? nodes : nodes.slice(0, FEW)).map((node) => {
              const star = action({ kind: 'page', id: node.id as PageId, spaceId: node.spaceId });
              return (
                <Row
                  key={node.id}
                  node={node}
                  here={here}
                  onNavigate={onNavigate}
                  actions={[
                    {
                      label: star.label,
                      kind: 'open',
                      onSelect: () => void star.toggle(),
                      destructive: false,
                    },
                  ]}
                />
              );
            })}
          </ul>
          {nodes.length > FEW && (
            <button
              type="button"
              aria-expanded={all}
              onClick={() => setAll(!all)}
              className="self-start rounded-row py-1 pr-2 pl-[18px] text-xs font-bold text-muted-foreground hover:tint hover:text-foreground active:tint-strong"
            >
              {all ? t('recent.showFewer') : t('recent.showAll', { count: nodes.length })}
            </button>
          )}
        </>
      )}
    </Section>
  );
}

/** A section's heading, which folds it, and its rows, not drawn while folded. */
function Section({
  title,
  list,
  folded,
  aside,
  children,
}: {
  title: string;
  list: 'favourites' | 'recent';
  folded: boolean;
  /** A control beside the heading, while open. */
  aside?: ReactNode;
  children: (labelId: string) => ReactNode;
}) {
  const id = useId();
  const [, setFolded] = useFolded(null);
  return (
    <section aria-labelledby={id} className="group/section flex flex-col gap-0.5">
      <div className="flex items-center gap-1">
        <h2 className="min-w-0 flex-1">
          <button
            type="button"
            id={id}
            aria-expanded={!folded}
            onClick={() => setFolded((current) => ({ ...current, [list]: !folded }))}
            className="flex w-full items-center gap-1 rounded-row py-0.5 pr-1 text-left text-xs font-bold tracking-wide text-muted-foreground uppercase hover:tint hover:text-foreground active:tint-strong"
          >
            <ChevronRight
              aria-hidden
              className={cn('size-3.5 shrink-0 transition-transform', !folded && 'rotate-90')}
              strokeWidth={1.75}
            />
            <span className="truncate">{title}</span>
          </button>
        </h2>
        {!folded && aside}
      </div>
      {!folded && children(id)}
    </section>
  );
}

type DragProps = Pick<
  React.ComponentProps<'li'>,
  'draggable' | 'onDragStart' | 'onDragEnter' | 'onDragOver' | 'onDrop'
>;

/** A page or folder: a link, its space where that isn't the sidebar's, and its menu, as a tree row's. */
function Row({
  node,
  here,
  onNavigate,
  actions,
  drag,
  line = null,
  dragged = false,
}: {
  node: ListedNode;
  here: string | undefined;
  onNavigate: (() => void) | undefined;
  actions: MenuAction[];
  drag?: DragProps;
  /** Where a drop would land: a line on that edge. */
  line?: 'top' | 'bottom' | null;
  dragged?: boolean;
}) {
  const { t } = useT('shell');
  const navigate = useNavigate();
  const params = useParams({ strict: false });
  // Its place is held while its space's tree loads, so the rows below don't jump.
  if (node.kind === 'loading') return <li aria-hidden className="h-8" />;
  const name = listedName(node);
  const route = listedRoute(node);
  const current = (node.kind === 'page' ? params.pageId : params.folderId) === node.id;
  const open: MenuAction = {
    label: t('treeMenu.open'),
    kind: 'open',
    onSelect: () => {
      onNavigate?.();
      void navigate(route);
    },
    destructive: false,
  };
  const items = [open, ...actions];
  return (
    <RowMenu items={<FolderMenuItems actions={items} waiting="none" />}>
      <li
        {...drag}
        className={cn(
          'group relative flex items-center rounded-row pr-1 text-subtle-foreground hover:tint',
          // Its row in the tree has the fill.
          current && 'font-bold text-primary-ink',
          dragged && 'opacity-50',
        )}
      >
        <Link
          {...route}
          onClick={onNavigate}
          // The row is what is dragged, not its address.
          draggable={false}
          aria-current={current ? 'page' : undefined}
          className="flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded-row py-1 pl-[18px] outline-offset-[-2px]"
        >
          <ListedIcon node={node} />
          <span className="min-w-0 flex-1 truncate">
            <Name>{name}</Name>
          </span>
          {node.spaceId !== here && (
            <span className="max-w-[40%] shrink-0 truncate text-xs font-normal text-muted-foreground">
              <Name>{listedPlace(node)}</Name>
            </span>
          )}
        </Link>
        <FolderMenu name={name} actions={items} waiting="none" />
        {line && (
          <span
            aria-hidden
            data-drop-line={line}
            className={cn(
              'pointer-events-none absolute right-1 left-1 h-0.5 rounded-full bg-primary',
              line === 'top' ? '-top-px' : '-bottom-px',
            )}
          />
        )}
      </li>
    </RowMenu>
  );
}
