import type { Node as ProseNode } from '@milkdown/kit/prose/model';
import type { Command } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  BetweenHorizontalEnd,
  BetweenHorizontalStart,
  BetweenVerticalEnd,
  BetweenVerticalStart,
  ChevronDown,
  Minus,
  Trash2,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ariaShortcut } from '@/lib/shortcuts';
import { cn } from '@/lib/utils';
import {
  alignColumns,
  changeTable,
  TABLE_BAR_KEY,
  tableAround,
  tablePlace,
  wholeTable,
  type Alignment,
  type TableChange,
} from './tables';
import { CONTROL } from './toolbar';
import { useT } from '../../../i18n';

type Item = { change: Exclude<TableChange, 'deleteTable'>; icon: LucideIcon } | null;

const ROW: Item[] = [
  { change: 'rowAbove', icon: BetweenHorizontalStart },
  { change: 'rowBelow', icon: BetweenHorizontalEnd },
  null,
  { change: 'rowUp', icon: ArrowUp },
  { change: 'rowDown', icon: ArrowDown },
  null,
  { change: 'deleteRow', icon: Trash2 },
];

const COLUMN: Item[] = [
  { change: 'columnLeft', icon: BetweenVerticalStart },
  { change: 'columnRight', icon: BetweenVerticalEnd },
  null,
  { change: 'columnLeftward', icon: ArrowLeft },
  { change: 'columnRightward', icon: ArrowRight },
  null,
  { change: 'deleteColumn', icon: Trash2 },
];

const ALIGNMENTS: { alignment: Alignment; icon: LucideIcon }[] = [
  { alignment: 'left', icon: AlignLeft },
  { alignment: 'center', icon: AlignCenter },
  { alignment: 'right', icon: AlignRight },
  { alignment: null, icon: Minus },
];

// An alignment as a radio item's value.
const valueOf = (alignment: Alignment | undefined) =>
  alignment === undefined ? '' : (alignment ?? 'none');

/**
 * The bar over the table the cursor is in (`TableView`): menus to insert,
 * move and delete rows and columns, one to align the columns the selection
 * is in, and Delete table. What applies is read as a menu opens, so the bar
 * does no work as the cursor moves. One tab stop: arrow keys, Home and End
 * move along it, Escape goes back to the text, and `TABLE_BAR_KEY` in the
 * table comes to it. Each change puts the focus back in the text.
 */
export function TableBar({
  view,
  table,
  at,
  onHold,
}: {
  view: EditorView;
  /** The table as it is now: a menu open as it changes closes, as it no longer acts on it. */
  table: ProseNode;
  /** Where the table is now, in the editor's document. */
  at: () => number | undefined;
  /** Keep the bar shown while the focus is in it or a menu of it is open, or stop. */
  onHold: (by: 'focus' | 'menu', held: boolean) => void;
}) {
  const { t } = useT('editor');
  const bar = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState('row');
  // The menu open, and what applies as it opened.
  const [open, setOpen] = useState<string | null>(null);
  const [applies, setApplies] = useState<ReadonlySet<TableChange>>(new Set());
  const [alignment, setAlignment] = useState<Alignment | undefined>(undefined);
  // Whether a menu closed by a click outside it, which took the focus there.
  const outside = useRef(false);
  // The table a menu opened on, and the one the focus came into the bar
  // from the text on, by keys: their items act only on that very table,
  // unchanged. Someone else's change, as in a live session, can delete it
  // and put another, even one just like it, where it was.
  const openedOn = useRef<ProseNode | null>(null);
  const focusedOn = useRef<ProseNode | null>(null);

  // This bar's table as the editor has it now, if the selection is in it:
  // someone else's change, as in a live session, may have moved it out.
  const own = () => {
    const pos = at();
    return pos !== undefined && tableAround(view.state) === pos ? view.state.doc.nodeAt(pos) : null;
  };
  // Back to the text, the cursor brought into view.
  const backToText = () => {
    view.focus();
    view.dispatch(view.state.tr.scrollIntoView());
  };
  // This table made whole first (`wholeTable`), then `command`, only while
  // the selection is in it. A row added below a header-only table's header
  // is the row making it whole gives it.
  const run = (command: Command, change?: TableChange) => {
    const table = own();
    if (table) {
      let headerOnly = true;
      table.forEach((row, _, i) => (headerOnly &&= i === 0 || row.childCount === 0));
      const fix = wholeTable(view.state);
      if (fix) view.dispatch(fix);
      if (!(fix && headerOnly && change === 'rowBelow')) command(view.state, view.dispatch, view);
    }
    backToText();
  };
  // A menu's item, only on the table as it opened on.
  const choose = (command: Command, change?: TableChange) => () => {
    if (openedOn.current && own() === openedOn.current) run(command, change);
  };
  const opened = (menu: string) => (next: boolean) => {
    if (next) {
      const fix = wholeTable(view.state);
      const state = fix ? view.state.apply(fix) : view.state;
      const all = [...ROW, ...COLUMN].filter((item) => item !== null);
      setApplies(
        new Set(all.filter((item) => changeTable(item.change)(state)).map((item) => item.change)),
      );
      setAlignment(tablePlace(state)?.alignment);
    }
    openedOn.current = next ? own() : null;
    setOpen(next ? menu : null);
    onHold('menu', next);
  };
  // The table changed under an open menu, so what it offered: it closes.
  useEffect(() => {
    if (openedOn.current && own() !== openedOn.current) {
      openedOn.current = null;
      setOpen(null);
      onHold('menu', false);
    }
    // As the table changes; `own` reads the editor as it is now.
  }, [table, onHold]);
  const menuBackToText = {
    onInteractOutside: () => void (outside.current = true),
    onCloseAutoFocus: (event: Event) => {
      event.preventDefault();
      if (!outside.current) backToText();
      outside.current = false;
    },
  };
  const roving = (key: string) => ({
    'data-control': key,
    tabIndex: current === key ? 0 : -1,
    onFocus: () => setCurrent(key),
  });

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!bar.current?.contains(event.target as Node)) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      return backToText();
    }
    const controls = [...bar.current.querySelectorAll<HTMLElement>('[data-control]')];
    const at = controls.indexOf(event.target as HTMLElement);
    const next = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: controls.length - 1 }[
      event.key
    ];
    if (at < 0 || next === undefined) return;
    event.preventDefault();
    controls[(next + controls.length) % controls.length]?.focus();
  };

  const menu = (key: 'row' | 'column', items: Item[]) => (
    <DropdownMenu open={open === key} onOpenChange={opened(key)}>
      <DropdownMenuTrigger
        {...roving(key)}
        aria-label={t(`tableBar.${key}Actions`)}
        className={cn(CONTROL, 'px-2 text-sm')}
      >
        {t(`tableBar.${key}`)}
        <ChevronDown className="size-3.5" strokeWidth={1.75} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" {...menuBackToText}>
        {items.map((item, i) =>
          item ? (
            <DropdownMenuItem
              key={item.change}
              disabled={!applies.has(item.change)}
              variant={item.change.startsWith('delete') ? 'destructive' : 'default'}
              onSelect={choose(changeTable(item.change), item.change)}
            >
              <item.icon strokeWidth={1.75} />
              {t(`tableBar.changes.${item.change}`)}
            </DropdownMenuItem>
          ) : (
            <DropdownMenuSeparator key={i} />
          ),
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    <div
      ref={bar}
      role="toolbar"
      aria-label={t('tableBar.label')}
      aria-keyshortcuts={ariaShortcut(TABLE_BAR_KEY)}
      data-open={open === null ? undefined : ''}
      onKeyDown={onKeyDown}
      onFocus={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) focusedOn.current = own();
        onHold('focus', true);
      }}
      onBlur={(event) => {
        if (event.currentTarget.contains(event.relatedTarget)) return;
        focusedOn.current = null;
        onHold('focus', false);
      }}
      // The editor keeps the focus and its selection, for a click.
      onMouseDown={(event) => {
        if ((event.target as HTMLElement).closest('button')) event.preventDefault();
      }}
      className="table-bar"
    >
      {menu('row', ROW)}
      {menu('column', COLUMN)}
      <DropdownMenu open={open === 'align'} onOpenChange={opened('align')}>
        <DropdownMenuTrigger
          {...roving('align')}
          aria-label={t('tableBar.alignColumn')}
          className={cn(CONTROL, 'px-2 text-sm')}
        >
          {t('tableBar.align')}
          <ChevronDown className="size-3.5" strokeWidth={1.75} />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" {...menuBackToText}>
          <DropdownMenuRadioGroup aria-label={t('tableBar.alignment')} value={valueOf(alignment)}>
            {ALIGNMENTS.map((option) => (
              <DropdownMenuRadioItem
                key={valueOf(option.alignment)}
                value={valueOf(option.alignment)}
                onSelect={choose(alignColumns(option.alignment))}
              >
                <option.icon strokeWidth={1.75} />
                {t(`tableBar.alignments.${option.alignment ?? 'none'}`)}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <button
        type="button"
        {...roving('delete')}
        aria-label={t('tableBar.deleteTable')}
        data-hint={t('tableBar.deleteTable')}
        // By keys, only on the table the bar took the focus on: someone
        // else's change meanwhile may have put another in its place.
        onClick={() => {
          if (!focusedOn.current || own() === focusedOn.current) run(changeTable('deleteTable'));
          else backToText();
        }}
        className={cn(CONTROL, 'w-8 hover:text-destructive')}
      >
        <Trash2 className="size-4" strokeWidth={1.75} />
      </button>
    </div>
  );
}
