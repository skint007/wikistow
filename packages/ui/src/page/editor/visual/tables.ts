import type { Node, NodeType, ResolvedPos } from '@milkdown/kit/prose/model';
import { keydownHandler } from '@milkdown/kit/prose/keymap';
import {
  type Command,
  type EditorState,
  Plugin,
  PluginKey,
  TextSelection,
  type Transaction,
} from '@milkdown/kit/prose/state';
import {
  addColumn,
  CellSelection,
  goToNextCell,
  selectedRect,
  TableMap,
  type TableRect,
} from '@milkdown/kit/prose/tables';
import { Decoration, DecorationSet, type EditorView } from '@milkdown/kit/prose/view';
import { $prose } from '@milkdown/kit/utils';

// Table editing in the visual editor: each change keeps the table one that
// Markdown writes as a GFM pipe table, with a header row first and at least
// one row under it, one column at least, and no cell spanning others. A
// change that would leave anything else doesn't apply.

/** A column's alignment as GFM writes it (`:--`, `:-:`, `--:`), or none (`---`). */
export type Alignment = 'left' | 'center' | 'right' | null;

/** Where the selection is in the table it's in: its rows and columns, the header row being 0. */
export type TablePlace = {
  rect: TableRect;
  /** The table's position. */
  pos: number;
  rows: number;
  columns: number;
  /** The alignment the selected columns share, or undefined if they differ. */
  alignment: Alignment | undefined;
};

const CELLS = new Set(['table_cell', 'table_header']);

// Whether `$pos` is in a table cell.
function inCell($pos: ResolvedPos): boolean {
  for (let depth = $pos.depth; depth > 0; depth--)
    if (CELLS.has($pos.node(depth).type.name)) return true;
  return false;
}

/** Whether the selection is in a table, its head in a cell or across cells. */
export function inTable(state: EditorState): boolean {
  return state.selection instanceof CellSelection || inCell(state.selection.$head);
}

// A table cell's alignment, as `alignedCell` keeps it.
const alignmentOf = (cell: Node | null | undefined): Alignment => {
  const value: unknown = cell?.attrs['alignment'];
  return value === 'left' || value === 'center' || value === 'right' ? value : null;
};

/** Where the selection is in its table, or null outside one or in one Markdown can't write. */
export function tablePlace(state: EditorState): TablePlace | null {
  if (!inTable(state)) return null;
  const rect = selectedRect(state);
  const { map, table, tableStart } = rect;
  // Spans and rows of other lengths aren't Markdown's; `tableEditing` fixes the lengths.
  if (map.problems?.length || table.firstChild?.type.name !== 'table_header_row') return null;
  let alignment: Alignment | undefined;
  for (let column = rect.left; column < rect.right; column++) {
    const own = alignmentOf(table.nodeAt(map.map[column] ?? -1));
    alignment = column === rect.left || own === alignment ? own : undefined;
    if (alignment === undefined) break;
  }
  return { rect, pos: tableStart - 1, rows: map.height, columns: map.width, alignment };
}

/** A change to the table the selection is in, each `Command` doing nothing where it doesn't apply. */
export type TableChange =
  | 'rowAbove'
  | 'rowBelow'
  | 'columnLeft'
  | 'columnRight'
  | 'deleteRow'
  | 'deleteColumn'
  | 'rowUp'
  | 'rowDown'
  | 'columnLeftward'
  | 'columnRightward'
  | 'deleteTable';

// A new body row for `table`, each cell aligned as its column's header.
function bodyRow(table: Node, rowType: NodeType, cellType: NodeType): Node | null {
  const header = table.firstChild;
  if (!header) return null;
  const cells: Node[] = [];
  header.forEach((th) => {
    const cell = cellType.createAndFill({ alignment: alignmentOf(th) });
    if (cell) cells.push(cell);
  });
  return rowType.create(null, cells);
}

// The position of row `index` in the table `rect` is of.
function rowPos({ table, tableStart }: TableRect, index: number): number {
  let pos = tableStart;
  for (let i = 0; i < index; i++) pos += table.child(i).nodeSize;
  return pos;
}

// Add a body row before row `index` (never 0, the header's place).
function addBodyRow(state: EditorState, rect: TableRect, index: number) {
  const { table_row: rowType, table_cell: cellType } = state.schema.nodes;
  const row = rowType && cellType && bodyRow(rect.table, rowType, cellType);
  if (!row || index < 1) return null;
  return state.tr.insert(rowPos(rect, index), row);
}

// Put the cursor in the cell at `row` and `column` of the table at `pos`,
// or the nearest there is.
function selectCell(tr: Transaction, pos: number, row: number, column: number) {
  const table = tr.doc.nodeAt(pos);
  if (table?.type.name !== 'table') return tr;
  const map = TableMap.get(table);
  const at = map.map[Math.min(row, map.height - 1) * map.width + Math.min(column, map.width - 1)];
  return at === undefined ? tr : tr.setSelection(TextSelection.near(tr.doc.resolve(pos + at + 2)));
}

// Move row `from` to just before row `before` (or the table's end), both
// body rows: the row moved is the neighbour of those selected, which the
// selection stays in.
function moveRow(state: EditorState, rect: TableRect, from: number, before: number) {
  const row = rect.table.child(from);
  const at = rowPos(rect, from);
  const tr = state.tr.delete(at, at + row.nodeSize);
  return tr.insert(tr.mapping.map(rowPos(rect, before)), row);
}

// Move column `from` to just before column `before` (or each row's end), as `moveRow` does.
function moveColumn(state: EditorState, rect: TableRect, from: number, before: number) {
  const { map, table, tableStart } = rect;
  const tr = state.tr;
  for (let row = 0; row < map.height; row++) {
    const at = map.map[row * map.width + from];
    const cell = at === undefined ? null : table.nodeAt(at);
    if (!cell || at === undefined) return null;
    const ahead = before < map.width ? map.map[row * map.width + before] : undefined;
    const target =
      ahead === undefined ? rowPos(rect, row) + table.child(row).nodeSize - 1 : tableStart + ahead;
    const start = tr.mapping.map(tableStart + at);
    tr.delete(start, start + cell.nodeSize);
    tr.insert(tr.mapping.map(target), cell);
  }
  return tr;
}

// Delete the selected rows, the cursor going to the row that took their place.
function deleteRows(state: EditorState, rect: TableRect, pos: number) {
  const tr = state.tr.delete(rowPos(rect, rect.top), rowPos(rect, rect.bottom));
  return selectCell(tr, pos, rect.top, rect.left);
}

// Delete the selected columns, in each row, as `deleteRows` does.
function deleteColumns(state: EditorState, rect: TableRect, pos: number) {
  const { map, table, tableStart } = rect;
  const tr = state.tr;
  for (let row = map.height - 1; row >= 0; row--) {
    const first = map.map[row * map.width + rect.left];
    const last = map.map[row * map.width + rect.right - 1];
    const end = last === undefined ? undefined : last + (table.nodeAt(last)?.nodeSize ?? 0);
    if (first === undefined || end === undefined) return null;
    tr.delete(tableStart + first, tableStart + end);
  }
  return selectCell(tr, pos, rect.top, rect.left);
}

// Delete the table, leaving an empty paragraph where it was all its parent held.
function deleteWholeTable(state: EditorState, { pos, rect }: TablePlace) {
  const end = pos + rect.table.nodeSize;
  const paragraph = state.schema.nodes['paragraph'];
  const alone = state.doc.resolve(pos).parent.childCount === 1;
  const tr =
    alone && paragraph
      ? state.tr.replaceWith(pos, end, paragraph.create())
      : state.tr.delete(pos, end);
  return tr.setSelection(
    TextSelection.near(tr.doc.resolve(Math.min(pos + 1, tr.doc.content.size))),
  );
}

/** `change` to the table the selection is in, if it applies there. */
export function changeTable(change: TableChange): Command {
  return (state, dispatch) => {
    const place = tablePlace(state);
    if (!place) return false;
    const { rect, rows, columns } = place;
    const body = rect.top > 0;
    const tr = (() => {
      switch (change) {
        case 'rowAbove':
          return body ? addBodyRow(state, rect, rect.top) : null;
        case 'rowBelow':
          return addBodyRow(state, rect, rect.bottom);
        case 'columnLeft':
          return addColumn(state.tr, rect, rect.left);
        case 'columnRight':
          return addColumn(state.tr, rect, rect.right);
        case 'deleteRow':
          // The header stays, and a row under it.
          return body && rect.bottom - rect.top < rows - 1
            ? deleteRows(state, rect, place.pos)
            : null;
        case 'deleteColumn':
          return rect.right - rect.left < columns ? deleteColumns(state, rect, place.pos) : null;
        case 'rowUp':
          return rect.top > 1 ? moveRow(state, rect, rect.top - 1, rect.bottom) : null;
        case 'rowDown':
          return body && rect.bottom < rows ? moveRow(state, rect, rect.bottom, rect.top) : null;
        case 'columnLeftward':
          return rect.left > 0 ? moveColumn(state, rect, rect.left - 1, rect.right) : null;
        case 'columnRightward':
          return rect.right < columns ? moveColumn(state, rect, rect.right, rect.left) : null;
        case 'deleteTable':
          return deleteWholeTable(state, place);
      }
    })();
    if (!tr) return false;
    dispatch?.(tr.scrollIntoView());
    return true;
  };
}

/** Give the columns the selection is in `alignment`, every cell of them, the header's as Markdown writes it. */
export function alignColumns(alignment: Alignment): Command {
  return (state, dispatch) => {
    const place = tablePlace(state);
    if (!place) return false;
    if (dispatch) {
      const { map, table, tableStart, left, right } = place.rect;
      const tr = state.tr;
      for (let row = 0; row < map.height; row++)
        for (let column = left; column < right; column++) {
          const at = map.map[row * map.width + column];
          const cell = at === undefined ? null : table.nodeAt(at);
          if (cell && at !== undefined && alignmentOf(cell) !== alignment)
            tr.setNodeMarkup(tableStart + at, undefined, { ...cell.attrs, alignment });
        }
      dispatch(tr);
    }
    return true;
  };
}

/** The most columns and rows the picker offers, each table having a header row too. */
export const MOST_COLUMNS = 8;
export const MOST_ROWS = 8;

/**
 * Whether a table can go in at the selection: not in a table, nor in code
 * or math, but somewhere a block can go, splitting the paragraph it's in.
 */
export function tableInsertable(state: EditorState): boolean {
  const type = state.schema.nodes['table'];
  const { selection } = state;
  const { $from } = selection;
  // Not over a block selected whole, such as an image or a rule.
  // Nor with either end in a table, whichever way the selection runs.
  if (!type || !(selection instanceof TextSelection) || inTable(state)) return false;
  if (inCell(selection.$from) || inCell(selection.$to)) return false;
  if ($from.parent.type.spec.code) return false;
  for (let depth = $from.depth; depth >= 0; depth--)
    if ($from.node(depth).canReplaceWith($from.index(depth), $from.indexAfter(depth), type))
      return true;
  return false;
}

/**
 * Insert a table of `columns` and `rows`, with a header row above them, in
 * place of the selection, the cursor in its first header cell.
 */
export function insertTable(columns: number, rows: number): Command {
  return (state, dispatch) => {
    if (!tableInsertable(state) || columns < 1 || rows < 1) return false;
    const { table, table_header_row, table_header, table_row, table_cell } = state.schema.nodes;
    if (!table || !table_header_row || !table_header || !table_row || !table_cell) return false;
    const line = (type: NodeType) =>
      Array.from({ length: columns }, () => type.createAndFill()).filter((cell) => cell !== null);
    const made = table.create(null, [
      table_header_row.create(null, line(table_header)),
      ...Array.from({ length: rows }, () => table_row.create(null, line(table_cell))),
    ]);
    if (dispatch) {
      const tr = state.tr.replaceSelectionWith(made);
      // The table just put in, which the selection is now just after, or in its last cell.
      let start: number | null = null;
      tr.doc.nodesBetween(0, tr.selection.from, (node, pos) => {
        if (node.type !== table) return !node.isTextblock;
        if (node === made || node.eq(made)) start = pos;
        return false;
      });
      if (start !== null) tr.setSelection(TextSelection.near(tr.doc.resolve(start + 3)));
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
}

/**
 * Tab in a table's last cell, or with it selected whole, adds a row under
 * it and goes to its first cell; elsewhere in a table, Tab and Shift+Tab
 * are the table plugin's.
 */
export const tabOnFromLastCell: Command = (state, dispatch) => {
  const place = tablePlace(state);
  if (!place) return false;
  const { rect, rows, columns } = place;
  if (rect.bottom !== rows || rect.right !== columns) return false;
  // The last cell selected whole counts, not cells selected across it.
  const cells = state.selection instanceof CellSelection;
  if (cells && (rect.bottom - rect.top > 1 || rect.right - rect.left > 1)) return false;
  const tr = addBodyRow(state, rect, rows);
  if (!tr) return false;
  if (dispatch) {
    const row = rowPos(rect, rows);
    dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(row + 2))).scrollIntoView());
  }
  return true;
};

/**
 * The table the selection is in made whole, if it isn't: a header-only
 * table, as Markdown allows, is read with a row of no cells under its
 * header, which no change here applies to until its rows all have a cell
 * for each column. Only this table: another nobody touched stays as written.
 */
export function wholeTable(state: EditorState): Transaction | undefined {
  const pos = tableAround(state);
  const table = pos === null ? null : state.doc.nodeAt(pos);
  const { table_header: header, table_cell: cell } = state.schema.nodes;
  if (pos === null || !table || !header || !cell) return undefined;
  let width = 0;
  table.forEach((row) => (width = Math.max(width, row.childCount)));
  const tr = state.tr;
  table.forEach((row, offset, index) => {
    if (row.childCount >= width) return;
    const cells = Array.from({ length: width - row.childCount }, (_, i) =>
      (index === 0 ? header : cell).createAndFill({
        alignment: alignmentOf(table.firstChild?.maybeChild(row.childCount + i)),
      }),
    ).filter((made) => made !== null);
    tr.insert(tr.mapping.map(pos + 1 + offset + row.nodeSize - 1), cells);
  });
  return tr.docChanged ? tr : undefined;
}

/** The key that moves from a table's text to its bar, as TinyMCE's contextual toolbars have it. */
export const TABLE_BAR_KEY = 'Mod-F9';

/** What marks the table the selection is in, which shows its bar (`TableView`). */
export const CURRENT_TABLE = 'currentTable';

/**
 * The class that keeps a table's bar shown while the editor hasn't the
 * focus. Given before the bar takes the focus, as a browser won't focus
 * what the editor's losing it hides.
 */
export const TABLE_BAR_HELD = 'table-bar-held';

type Track = { token: object; pos?: number };
const TRACKS = new PluginKey<Map<object, number | null>>('tableTracks');

/**
 * Follow the table at `pos` through each change from now on, for `token`,
 * as a bookmark does, or stop (no `pos`): a bar's control open or focused
 * on it, which someone else's change in a live session may delete while
 * putting another table where it was.
 */
export function trackTable(view: EditorView, token: object, pos?: number) {
  if (view.isDestroyed) return;
  view.dispatch(view.state.tr.setMeta(TRACKS, { token, pos }).setMeta('addToHistory', false));
}

/** Where the table `token` follows is now: null once it's deleted, undefined if none is followed. */
export const trackedTable = (state: EditorState, token: object) =>
  TRACKS.getState(state)?.get(token);

/** The table the selection is in, the innermost, as its position. */
export function tableAround(state: EditorState): number | null {
  const { $head } = state.selection;
  for (let depth = $head.depth; depth > 0; depth--)
    if ($head.node(depth).type.name === 'table') return $head.before(depth);
  return null;
}

/**
 * The table the selection is in, marked for its bar to show; Tab in its
 * last cell (`tabOnFromLastCell`), before the table plugin's own Tab; and
 * `TABLE_BAR_KEY` to move to its bar, whose Escape comes back.
 */
export const tableKeys = $prose(
  () =>
    new Plugin({
      key: TRACKS,
      state: {
        init: () => new Map<object, number | null>(),
        apply(tr, tracked: Map<object, number | null>) {
          let next = tracked;
          if (tr.docChanged && tracked.size > 0) {
            next = new Map();
            for (const [token, pos] of tracked) {
              const mapped = pos === null ? null : tr.mapping.mapResult(pos, 1);
              next.set(token, !mapped || mapped.deletedAfter ? null : mapped.pos);
            }
          }
          const meta: Track | undefined = tr.getMeta(TRACKS);
          if (meta) {
            next = new Map(next);
            if (meta.pos === undefined) next.delete(meta.token);
            else next.set(meta.token, meta.pos);
          }
          return next;
        },
      },
      props: {
        decorations(state) {
          const pos = tableAround(state);
          const table = pos === null ? null : state.doc.nodeAt(pos);
          if (pos === null || !table) return null;
          const mark = Decoration.node(pos, pos + table.nodeSize, {}, { [CURRENT_TABLE]: true });
          return DecorationSet.create(state.doc, [mark]);
        },
        handleKeyDown: keydownHandler({
          // Or, where that finds no cell, in the table made whole, as a
          // header-only one isn't.
          Tab: (state, dispatch, view) => {
            if (tabOnFromLastCell(state, dispatch) || goToNextCell(1)(state, dispatch)) return true;
            const fix = inTable(state) ? wholeTable(state) : undefined;
            if (!fix || !view) return false;
            view.dispatch(fix);
            if (!tabOnFromLastCell(view.state, view.dispatch))
              goToNextCell(1)(view.state, view.dispatch);
            return true;
          },
          [TABLE_BAR_KEY]: (state, _dispatch, view) => {
            const pos = tableAround(state);
            const dom = pos === null ? null : view?.nodeDOM(pos);
            const control =
              dom instanceof HTMLElement &&
              dom.querySelector<HTMLElement>('.table-bar [data-control][tabindex="0"]');
            if (!control) return false;
            dom.classList.add(TABLE_BAR_HELD);
            control.focus();
            return true;
          },
        }),
      },
    }),
);
