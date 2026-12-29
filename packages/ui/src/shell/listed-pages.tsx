import {
  MAX_RECENT,
  placeBefore,
  recentEntries,
  recentPages,
  stepBefore,
  type ClientContext,
  type Favourite,
  type PageId,
} from '@wikistow/client';
import { Link, useNavigate } from '@tanstack/react-router';
import { FileText } from 'lucide-react';
import { useId, useMemo, useState, type DragEvent, type ReactNode } from 'react';
import { Name, plainText } from '@/components/name';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useAccountSettings } from '../data/account-settings';
import { useListedNodes, type ListedNode } from '../data/listed-nodes';
import { useRecentPages, useRecentReady } from '../data/recent-pages';
import { errorMessage } from '../errors';
import { useT } from '../i18n';
import { shellText } from '../lib/shell-text';
import { showNotice } from '../page/undo-notice';
import { nameOf } from '../sharing/names';
import { useClient } from '../vault/store';
import { followFavourite, useFavourites } from './favourites';
import { FolderTile } from './folder-look';
import { folderName, PageRowIcon, pageTitle } from './sidebar';
import { FolderMenu, FolderMenuItems, RowMenu, type MenuAction } from './tree-menus';

// Favourites and Recent (#1733), each a page of its own that the rail opens
// (#1798), and both in search: pages and folders of any space, each by its
// name and look now.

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

const DRAG_TYPE = 'application/x-wikistow-favourite';

/** The person's favourites, in the order they chose, which dragging or a row's menu changes. */
export function FavoritesPage() {
  const { t } = useT('shell');
  const ctx = useClient();
  const nodes = useListedFavourites(ctx);
  const { favourites, change, action } = useFavourites();
  const { ready } = useAccountSettings(ctx);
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

  return (
    <ListPage
      title={t('favourites.title')}
      description={t('favourites.description')}
      note={
        favourites.length === 0
          ? ready && t('favourites.empty')
          : nodes.length === 0
            ? t('favourites.noneShown')
            : null
      }
    >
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
    </ListPage>
  );
}

/** The last pages opened on this device, newest first. */
export function RecentPage() {
  const { t } = useT('shell');
  const ctx = useClient();
  const recent = useRecentPages(ctx);
  const ready = useRecentReady(ctx);
  const nodes = useListedRecent(ctx);
  const { action } = useFavourites();
  const clear = () =>
    void recentPages(ctx)
      .clear()
      .catch((error: unknown) => showNotice({ ctx, message: errorMessage(error), failed: true }));
  return (
    <ListPage
      title={t('recent.title')}
      description={t('recent.description', { count: MAX_RECENT })}
      note={
        recent.length === 0
          ? ready && t('recent.empty')
          : nodes.length === 0
            ? t('recent.noneShown')
            : null
      }
      aside={
        recent.length > 0 && (
          <Button variant="secondary" aria-label={t('recent.clearLabel')} onClick={clear}>
            {t('recent.clear')}
          </Button>
        )
      }
    >
      {(label) => (
        <ul aria-labelledby={label} className="flex flex-col gap-0.5">
          {nodes.map((node) => {
            const star = action({ kind: 'page', id: node.id as PageId, spaceId: node.spaceId });
            return (
              <Row
                key={node.id}
                node={node}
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
      )}
    </ListPage>
  );
}

/** A list's page, laid out as Shared with me's. */
function ListPage({
  title,
  description,
  note,
  aside,
  children,
}: {
  title: string;
  description: string;
  /** Said when there is nothing to list, once that is known. */
  note: string | false | null;
  /** A control beside the title. */
  aside?: ReactNode;
  children: (labelId: string) => ReactNode;
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      className="h-full min-h-0 overflow-y-auto rounded-card bg-card shadow-card"
    >
      <div className="mx-auto grid w-full max-w-[720px] gap-6 px-11 py-10 max-[899px]:px-[18px] max-[899px]:py-8">
        <header className="flex items-start gap-4">
          <div className="grid min-w-0 flex-1 gap-1">
            <h1 id={id} className="text-[32px] leading-tight font-extrabold">
              {title}
            </h1>
            <p className="text-sm text-muted-foreground">{description}</p>
          </div>
          {aside}
        </header>
        {note && <p className="text-sm text-muted-foreground">{note}</p>}
        {children(id)}
      </div>
    </section>
  );
}

type DragProps = Pick<
  React.ComponentProps<'li'>,
  'draggable' | 'onDragStart' | 'onDragEnter' | 'onDragOver' | 'onDrop'
>;

/** A page or folder: a link, the space it is in, and its menu, as a tree row's. */
function Row({
  node,
  actions,
  drag,
  line = null,
  dragged = false,
}: {
  node: ListedNode;
  actions: MenuAction[];
  drag?: DragProps;
  /** Where a drop would land: a line on that edge. */
  line?: 'top' | 'bottom' | null;
  dragged?: boolean;
}) {
  const { t } = useT('shell');
  const navigate = useNavigate();
  // Its place is held while its space's tree loads, so the rows below don't jump.
  if (node.kind === 'loading') return <li aria-hidden className="h-11" />;
  const name = listedName(node);
  const route = listedRoute(node);
  const plain = node.kind === 'page' && !node.page.emoji && !node.page.icon && !node.page.symbol;
  const open: MenuAction = {
    label: t('treeMenu.open'),
    kind: 'open',
    onSelect: () => void navigate(route),
    destructive: false,
  };
  const items = [open, ...actions];
  return (
    <RowMenu items={<FolderMenuItems actions={items} waiting="none" />}>
      <li
        {...drag}
        className={cn(
          'group relative -mx-3 flex items-center rounded-row pr-2 hover:tint',
          dragged && 'opacity-50',
        )}
      >
        <Link
          {...route}
          // The row is what is dragged, not its address.
          draggable={false}
          className="flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-row py-1.5 pl-3 outline-offset-[-2px]"
        >
          <span className="grid size-6 shrink-0 place-items-center text-muted-foreground">
            {plain ? (
              <FileText aria-hidden className="size-5" strokeWidth={1.75} />
            ) : (
              <ListedIcon node={node} />
            )}
          </span>
          <span className="min-w-0 flex-1 truncate font-bold">
            <Name>{name}</Name>
          </span>
          <span className="max-w-[40%] shrink-0 truncate text-sm text-muted-foreground">
            <Name>{listedPlace(node)}</Name>
          </span>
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
