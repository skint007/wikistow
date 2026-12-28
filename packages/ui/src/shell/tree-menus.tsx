import { pageOperations, RevisionId, type PageId } from '@wikistow/client';
import { useQuery } from '@tanstack/react-query';
import { MoreHorizontal } from 'lucide-react';
import { useRef, useState, type ReactElement, type ReactNode } from 'react';
import { plainText } from '@/components/name';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { pageQuery } from '../data/queries';
import type { Version } from '../page/publish-dialog';
import { pageViewModel } from '../page/view-model';
import { useOffline } from '../data/connection';
import { controls, useAvailability, type ActionKind, type Waiting } from './availability';
import { useClient } from '../vault/store';
import { useT } from '../i18n';
import { shellText } from '../lib/shell-text';

/**
 * One item of a row's menu, the same in its ⋯ menu and its right-click
 * menu. Its `kind` decides whether it runs offline or while a change made
 * offline waits (`availability`).
 */
export type MenuAction = {
  label: string;
  kind: ActionKind;
  onSelect: () => void;
  destructive: boolean;
  /** What it waits for, where that is more than what waits for the item. */
  waiting?: Waiting | undefined;
};

/** What opening a page loads: the person's role there, publish rights, and its heads. */
export type PageInfo = Awaited<ReturnType<typeof pageOperations.loadPage>>;

/** An item, or nothing where the person can't do it. */
const action = (
  label: string,
  kind: ActionKind,
  onSelect: (() => void) | undefined,
  destructive = false,
) => onSelect && { label, kind, onSelect, destructive };

/**
 * Move up and Move down, for a row its person can put in order where it is
 * (#400): each only where the row can go that way, as the rail's.
 */
export type Ordering = { onMoveUp: (() => void) | undefined; onMoveDown: (() => void) | undefined };

const orderingActions = (ordering: Ordering | null) => [
  action(shellText('treeMenu.moveUp'), 'reorder', ordering?.onMoveUp),
  action(shellText('treeMenu.moveDown'), 'reorder', ordering?.onMoveDown),
];

/** Add to favourites, or Remove from favourites (`useFavourites`): anyone's to do, offline too (#1733). */
type Star = { label: string; toggle: () => Promise<void> };
const starAction = ({ label, toggle }: Star) => action(label, 'open', () => void toggle());

/**
 * A folder's actions: for everyone, Open, its star and Export; for editors, what they
 * can do there; Import for those who can publish there too.
 */
export function folderActions({
  onOpen,
  star,
  editing,
  onExport,
  onImport,
}: {
  onOpen: () => void;
  star: Star;
  editing: {
    onNewPage: () => void;
    onNewFromTemplate: () => void;
    onNewFolder: () => void;
    onRename: () => void;
    onRestyle: () => void;
    /** For a folder with an order of its own. */
    onSortByName: (() => void) | undefined;
    /** What waits for that (`useAvailability().toSort`). */
    toSort: Waiting;
    /** Where its person can put it in order in the folder it's in. */
    ordering: Ordering | null;
    onMove: () => void;
    onCopy: () => void;
    onShare: (() => void) | undefined;
    onDelete: (() => void) | undefined;
  } | null;
  onExport: () => void;
  onImport: (() => void) | undefined;
}): MenuAction[] {
  const sort = action(shellText('treeMenu.sortByName'), 'sort', editing?.onSortByName);
  return [
    action(shellText('treeMenu.open'), 'open', onOpen),
    starAction(star),
    action(shellText('treeMenu.newPage'), 'new-page', editing?.onNewPage),
    action(shellText('treeMenu.newFromTemplate'), 'server', editing?.onNewFromTemplate),
    action(shellText('treeMenu.newFolder'), 'new-folder', editing?.onNewFolder),
    action(shellText('treeMenu.rename'), 'rename', editing?.onRename),
    action(shellText('treeMenu.restyle'), 'rename', editing?.onRestyle),
    sort && { ...sort, waiting: editing?.toSort },
    ...orderingActions(editing?.ordering ?? null),
    action(shellText('treeMenu.move'), 'move', editing?.onMove),
    action(shellText('treeMenu.copy'), 'copy', editing?.onCopy),
    action(shellText('treeMenu.share'), 'server', editing?.onShare),
    action(shellText('treeMenu.export'), 'server', onExport),
    action(shellText('treeMenu.import'), 'server', onImport),
    action(shellText('treeMenu.deleteFolder'), 'delete', editing?.onDelete, true),
  ].filter((item) => item !== undefined);
}

/**
 * The version of a page that its page shows with `requested`'s view and
 * version, by default what opening it shows: the one the sidebar publishes
 * elsewhere, as the page's own menu publishes the one on screen. None for a
 * copy unpublished here.
 */
export function shownVersion(
  info: PageInfo,
  requested: Parameters<typeof pageViewModel>[0]['requested'] = {},
): Version | null {
  const shown = pageViewModel({ viewer: info, heads: info.heads, requested });
  return shown.found
    ? { revisionId: RevisionId.parse(shown.revision), audience: shown.view }
    : null;
}

/** What a page's menu does besides Open, given the page's info. */
export type PageAction =
  | 'rename'
  | 'move'
  | 'copy'
  | 'publish'
  | 'public-link'
  | 'unpublish'
  | 'delete';

/**
 * Whether the person may rename the page from its menu (#816): an editor
 * who can publish, as a rename publishes, of a page with a draft of its
 * own, not a copy published from another page.
 */
export const mayRename = (info: Pick<PageInfo, 'role' | 'canPublish' | 'heads'>): boolean =>
  info.role !== 'reader' && info.canPublish && info.heads.draftHead !== null;

/**
 * A page's actions after Open, by the rules of its own page's menu: Rename
 * for those who may (`mayRename`); Move, Copy and Publish for editors,
 * Publish only with publish rights, Share public link and Unpublish with
 * those and a publication, Delete for those who may delete (`mayDelete`).
 */
export function pageActions(
  info: PageInfo,
  deleter: boolean,
  ordering: Ordering | null,
  onAction: (action: PageAction, info: PageInfo) => void,
): MenuAction[] {
  const canEdit = info.role !== 'reader';
  const when = (allowed: boolean, which: PageAction) =>
    allowed ? () => onAction(which, info) : undefined;
  return [
    action(shellText('treeMenu.rename'), 'rename-page', when(mayRename(info), 'rename')),
    ...orderingActions(ordering),
    action(shellText('treeMenu.move'), 'move', when(canEdit, 'move')),
    action(shellText('treeMenu.copy'), 'copy', when(canEdit, 'copy')),
    action(
      shellText('treeMenu.publishElsewhere'),
      'publish-elsewhere',
      when(canEdit && info.canPublish && shownVersion(info) !== null, 'publish'),
    ),
    action(
      shellText('treeMenu.publicLink'),
      'server',
      when(info.heads.publishedHead !== null && info.canPublish, 'public-link'),
    ),
    action(
      shellText('treeMenu.unpublish'),
      'unpublish',
      when(info.heads.publishedHead !== null && info.canPublish, 'unpublish'),
    ),
    action(shellText('treeMenu.deletePage'), 'delete', when(deleter, 'delete'), true),
  ].filter((item) => item !== undefined);
}

/** Each action as an item of either kind of menu, for an item with `waiting`. */
function Items({
  actions,
  Item,
  waiting,
}: {
  actions: MenuAction[];
  Item: typeof DropdownMenuItem | typeof ContextMenuItem;
  waiting: Waiting;
}) {
  const offline = useOffline();
  return actions.map(({ label, kind, onSelect, destructive, waiting: own }) => (
    <Item
      key={label}
      variant={destructive ? 'destructive' : 'default'}
      {...controls(offline, own ?? waiting).select(kind, onSelect)}
    >
      {label}
    </Item>
  ));
}

/** A folder row's ⋯ button and its menu, shown on hover, and always on touch. */
export function FolderMenu({
  name,
  actions,
  waiting,
}: {
  name: string;
  actions: MenuAction[];
  /** What waits on this device for the folder (`useAvailability`). */
  waiting: Waiting;
}) {
  const { t } = useT('shell');
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={t('treeMenu.actionsFor', { name: plainText(name) })}
        onClick={(event) => event.stopPropagation()}
        className="grid size-6 place-items-center rounded-row text-muted-foreground opacity-0 group-hover:opacity-100 hover:tint focus:opacity-100 active:tint-strong pointer-coarse:opacity-100 data-[state=open]:opacity-100"
      >
        <MoreHorizontal className="size-4" strokeWidth={1.75} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" onClick={(event) => event.stopPropagation()}>
        <Items actions={actions} Item={DropdownMenuItem} waiting={waiting} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * A tree row's right-click menu, which the menu key and Shift+F10 open on
 * the focused row too. It opens nothing and selects nothing by itself. A
 * long press doesn't open it: on touch, rows keep what a tap does, and
 * folders their ⋯ button.
 */
export function RowMenu({ children, items }: { children: ReactElement; items: ReactNode }) {
  const [open, setOpen] = useState(false);
  // Whether the last press was a touch or a pen, whose long press Radix opens the menu on.
  const touched = useRef(false);
  return (
    <ContextMenu open={open} onOpenChange={(next) => setOpen(next && !touched.current)}>
      <ContextMenuTrigger
        asChild
        onPointerDown={(event) => {
          touched.current = event.pointerType !== 'mouse';
        }}
        onKeyDown={() => {
          touched.current = false;
        }}
      >
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent>{items}</ContextMenuContent>
    </ContextMenu>
  );
}

/** A folder's actions in its right-click menu. */
export function FolderMenuItems({
  actions,
  waiting,
}: {
  actions: MenuAction[];
  /** What waits on this device for the folder (`useAvailability`). */
  waiting: Waiting;
}) {
  return <Items actions={actions} Item={ContextMenuItem} waiting={waiting} />;
}

type PageMenuProps = {
  pageId: PageId;
  star: Star;
  deleter: boolean;
  /** Move up and Move down where its person can put it in order (#400). */
  ordering: Ordering | null;
  onOpen: () => void;
  onAction: (action: PageAction, info: PageInfo) => void;
};

/**
 * A page's actions in either kind of menu. The tree doesn't say what the
 * person can do with a page, so opening the menu loads the page's info
 * first, and offers only Open and its star until it has.
 */
function PageItems({
  pageId,
  star,
  deleter,
  ordering,
  onOpen,
  onAction,
  Item,
}: PageMenuProps & { Item: typeof DropdownMenuItem | typeof ContextMenuItem }) {
  const { t } = useT('shell');
  const ctx = useClient();
  const { data: info, isPending } = useQuery(pageQuery(ctx, pageId));
  const { waiting } = useAvailability();
  // Open stays the same item as the rest load, so a menu opened from the keyboard keeps its focus.
  return (
    <>
      <Item onSelect={onOpen}>{t('treeMenu.open')}</Item>
      <Item onSelect={() => void star.toggle()}>{star.label}</Item>
      {info ? (
        <Items
          actions={pageActions(info, deleter, ordering, onAction)}
          Item={Item}
          waiting={waiting(pageId)}
        />
      ) : (
        isPending && <Item disabled>{t('treeMenu.loading')}</Item>
      )}
    </>
  );
}

/** A page's actions in its right-click menu (`PageItems`). */
export function PageMenuItems(props: PageMenuProps) {
  return <PageItems {...props} Item={ContextMenuItem} />;
}

/**
 * A page row's ⋯ button and its menu, as a folder row has, shown on hover
 * and focus, and always on touch, where a long press opens no menu: the
 * page's actions, Move up and Move down among them, reach a phone this way.
 */
export function PageMenu({ title, ...props }: PageMenuProps & { title: string }) {
  const { t } = useT('shell');
  const [open, setOpen] = useState(false);
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger
        aria-label={t('treeMenu.actionsFor', { name: plainText(title) })}
        onClick={(event) => event.stopPropagation()}
        className="-my-1 grid size-6 shrink-0 place-items-center rounded-row text-muted-foreground opacity-0 group-hover:opacity-100 hover:tint focus:opacity-100 active:tint-strong pointer-coarse:opacity-100 data-[state=open]:opacity-100"
      >
        <MoreHorizontal className="size-4" strokeWidth={1.75} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" onClick={(event) => event.stopPropagation()}>
        {/* Its info loads only once it opens. */}
        {open && <PageItems {...props} Item={DropdownMenuItem} />}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
