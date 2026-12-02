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
  trackedTable,
  trackTable,
  tablePlace,
  wholeTable,
  type Alignment,
  type TableChange,
} from './tables';
import { CONTROL } from './toolbar';

type Item = { change: TableChange; label: string; icon: LucideIcon } | null;

const ROW: Item[] = [
  { change: 'rowAbove', label: 'Insert row above', icon: BetweenHorizontalStart },
  { change: 'rowBelow', label: 'Insert row below', icon: BetweenHorizontalEnd },
  null,
  { change: 'rowUp', label: 'Move row up', icon: ArrowUp },
  { change: 'rowDown', label: 'Move row down', icon: ArrowDown },
  null,
  { change: 'deleteRow', label: 'Delete row', icon: Trash2 },
];

const COLUMN: Item[] = [
  { change: 'columnLeft', label: 'Insert column left', icon: BetweenVerticalStart },
  { change: 'columnRight', label: 'Insert column right', icon: BetweenVerticalEnd },
  null,
  { change: 'columnLeftward', label: 'Move column left', icon: ArrowLeft },
  { change: 'columnRightward', label: 'Move column right', icon: ArrowRight },
  null,
  { change: 'deleteColumn', label: 'Delete column', icon: Trash2 },
];

const ALIGNMENTS: { alignment: Alignment; label: string; icon: LucideIcon }[] = [
  { alignment: 'left', label: 'Left', icon: AlignLeft },
  { alignment: 'center', label: 'Centre', icon: AlignCenter },
  { alignment: 'right', label: 'Right', icon: AlignRight },
  { alignment: null, label: 'None', icon: Minus },
];

// An alignment as a radio item's value.
const valueOf = (alignment: Alignment | undefined) =>
  alignment === undefined ? '' : (alignment ?? 'none');

// A node as its content, marks and attributes, but no link's `id`, which
// each reading of the page gives anew, as a live session's take-in does.
const keyOf = (node: ProseNode | null | undefined) =>
  JSON.stringify(node?.toJSON(), (key, value: unknown) => (key === 'id' ? undefined : value));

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
  /** The table as it is now: a menu open as it changes closes, what it offered having changed. */
  table: ProseNode;
  /** Where the table is now, in the editor's document. */
  at: () => number | undefined;
  /** Keep the bar shown while the focus is in it or a menu of it is open, or stop. */
  onHold: (by: 'focus' | 'menu', held: boolean) => void;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState('row');
  // The menu open, and what applies as it opened.
  const [open, setOpen] = useState<string | null>(null);
  const [applies, setApplies] = useState<ReadonlySet<TableChange>>(new Set());
  const [alignment, setAlignment] = useState<Alignment | undefined>(undefined);
  // Whether a menu closed by a click outside it, which took the focus there.
  const outside = useRef(false);
  // The shape of the table a menu opened on, which its items act on only
  // while it's the same (`shape`).
  const openedOn = useRef<string | null>(null);
  // Whether the focus came into the bar from the text, by keys.
  const focused = useRef(false);
  // What follows this table through others' changes while a menu is open,
  // or while the focus is in the bar (`trackTable`).
  const [menuTrack] = useState(() => ({}));
  const [focusTrack] = useState(() => ({}));
  // Whether the table `track` followed is still this bar's: not deleted,
  // with another put where it was, as someone else's change can.
  const intact = (track: object) => {
    const pos = trackedTable(view.state, track);
    return pos !== null && pos !== undefined && pos === at();
  };

  // This bar's table as the editor has it now, if the selection is in it:
  // someone else's change, as in a live session, may have moved it out.
  const own = () => {
    const pos = at();
    return pos !== undefined && tableAround(view.state) === pos ? view.state.doc.nodeAt(pos) : null;
  };
  // What a menu's items act on: this table's rows and columns, and the
  // cells the selection spans, with their text and marks, a link's address too. Text typed in other cells,
  // as by someone else in a live session, leaves it the same; a row or
  // column added, moved or taken out doesn't, nor anything typed in those.
  const shape = () => {
    const table = own();
    if (!table) return null;
    const place = tablePlace(view.state);
    if (!place) return `${table.childCount} rows, not whole`;
    const { map, top, bottom, left, right } = place.rect;
    const text = (rect: { top: number; bottom: number; left: number; right: number }) =>
      map
        .cellsInRect(rect)
        .map((at) => keyOf(table.nodeAt(at)))
        .join('\u0000');
    const rows = text({ top, bottom, left: 0, right: map.width });
    const columns = text({ top: 0, bottom: map.height, left, right });
    return [`${place.rows}×${place.columns} ${top}-${bottom} ${left}-${right}`, rows, columns].join(
      '\u0001',
    );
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
    if (openedOn.current !== null && intact(menuTrack) && shape() === openedOn.current)
      run(command, change);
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
    openedOn.current = next ? shape() : null;
    trackTable(view, menuTrack, next ? at() : undefined);
    setOpen(next ? menu : null);
    onHold('menu', next);
  };
  // The table changed under an open menu, so what it offered: it closes.
  useEffect(() => {
    if (openedOn.current !== null && (!intact(menuTrack) || shape() !== openedOn.current)) {
      openedOn.current = null;
      trackTable(view, menuTrack);
      setOpen(null);
      onHold('menu', false);
    }
    // As the table changes; `shape` reads the editor as it is now.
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

  const menu = (key: string, label: string, items: Item[]) => (
    <DropdownMenu open={open === key} onOpenChange={opened(key)}>
      <DropdownMenuTrigger
        {...roving(key)}
        aria-label={`${label} actions`}
        className={cn(CONTROL, 'px-2 text-sm')}
      >
        {label}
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
              {item.label}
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
      aria-label="Table"
      aria-keyshortcuts={ariaShortcut(TABLE_BAR_KEY)}
      data-open={open === null ? undefined : ''}
      onKeyDown={onKeyDown}
      onFocus={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          focused.current = true;
          trackTable(view, focusTrack, at());
        }
        onHold('focus', true);
      }}
      onBlur={(event) => {
        if (event.currentTarget.contains(event.relatedTarget)) return;
        focused.current = false;
        trackTable(view, focusTrack);
        onHold('focus', false);
      }}
      // The editor keeps the focus and its selection, for a click.
      onMouseDown={(event) => {
        if ((event.target as HTMLElement).closest('button')) event.preventDefault();
      }}
      className="table-bar"
    >
      {menu('row', 'Row', ROW)}
      {menu('column', 'Column', COLUMN)}
      <DropdownMenu open={open === 'align'} onOpenChange={opened('align')}>
        <DropdownMenuTrigger
          {...roving('align')}
          aria-label="Align column"
          className={cn(CONTROL, 'px-2 text-sm')}
        >
          Align
          <ChevronDown className="size-3.5" strokeWidth={1.75} />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" {...menuBackToText}>
          <DropdownMenuRadioGroup aria-label="Column alignment" value={valueOf(alignment)}>
            {ALIGNMENTS.map((option) => (
              <DropdownMenuRadioItem
                key={valueOf(option.alignment)}
                value={valueOf(option.alignment)}
                onSelect={choose(alignColumns(option.alignment))}
              >
                <option.icon strokeWidth={1.75} />
                {option.label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <button
        type="button"
        {...roving('delete')}
        aria-label="Delete table"
        data-hint="Delete table"
        // By keys, only on the table the bar took the focus on: someone
        // else's change meanwhile may have put another in its place.
        onClick={() => {
          if (!focused.current || intact(focusTrack)) run(changeTable('deleteTable'));
          else backToText();
        }}
        className={cn(CONTROL, 'w-8 hover:text-destructive')}
      >
        <Trash2 className="size-4" strokeWidth={1.75} />
      </button>
    </div>
  );
}
