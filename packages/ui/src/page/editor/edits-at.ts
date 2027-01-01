import { textEdits, type TextEdit } from '../link-renames';
import type { EditEnds } from './surface';

/**
 * The edits turning `old` into `next`, which the person made in the visual
 * editor (#1607): what differs as one, as `textEdits` gives it, but
 * - an edit at each end of what's still there whole, as words made bold, so
 *   a place in those stays in them;
 * - where a run put in or taken out of a line could have been at several
 *   places, as `approved ` before `app`, or `roved app` after it, at the one
 *   `ends`, asked only then, says they made it;
 * - whole lines taken out as those, not from one's middle to the next's
 *   where the two start alike (#1829);
 * - a table written wider or narrower a cell at a time, so a place in a
 *   cell stays in it (#1829).
 */
export function editsAt(old: string, next: string, ends: EditEnds = () => []): TextEdit[] {
  const edits = textEdits(old, next);
  const [edit] = edits;
  if (!edit || edits.length > 1) return edits;
  const { from, to, insert } = edit;
  const taken = old.slice(from, to);
  if (taken !== '' && insert !== '')
    return inCells(old, next, edit, ends) ?? around(edit, taken) ?? edits;
  const run = taken || insert;
  if (run.includes('\n')) return [taken ? wholeLines(old, edit) : edit];
  const at = slid(old, edit, run, ends);
  return [{ from: at, to: at + taken.length, insert: turned(insert, at - from) }];
}

/** `edit`, which only takes text out, as the whole lines nearest to it that leave the same, if any do. */
function wholeLines(old: string, edit: TextEdit): TextEdit {
  let { from, to } = edit;
  for (;;) {
    const starts = from === 0 || old[from - 1] === '\n';
    if (starts && (to === old.length || old[to - 1] === '\n')) return { ...edit, from, to };
    if (from === 0 || old[from - 1] !== old[to - 1]) return edit;
    [from, to] = [from - 1, to - 1];
  }
}

/**
 * `edit` as edits inside the cells of the rows it's in, if it goes over
 * several, and there are as many after it, of as many cells each; else null.
 */
function inCells(
  old: string,
  next: string,
  { from, to, insert }: TextEdit,
  ends: EditEnds,
): TextEdit[] | null {
  if (!insert.includes('\n')) return null;
  const start = from === 0 ? 0 : old.lastIndexOf('\n', from - 1) + 1;
  const lineEnd = (text: string, at: number) => {
    const end = text.indexOf('\n', at);
    return end < 0 ? text.length : end;
  };
  const was = old.slice(start, lineEnd(old, to)).split('\n');
  const now = next.slice(start, lineEnd(next, from + insert.length)).split('\n');
  if (was.length < 2 || was.length !== now.length) return null;
  const edits: TextEdit[] = [];
  let made: readonly number[] | null = null;
  let [at, nextAt] = [start, start];
  for (const [i, line] of was.entries()) {
    const nextLine = now[i] ?? '';
    // A CRLF is one line break, which no edit may be inside of.
    const end = line.endsWith('\r') ? 1 : 0;
    if (nextLine.endsWith('\r') !== line.endsWith('\r')) return null;
    const cells = cellsOf(line.slice(0, line.length - end));
    const nextCells = cellsOf(nextLine.slice(0, nextLine.length - end));
    if (cells.length < 2 || cells.length !== nextCells.length) return null;
    for (const [j, cell] of cells.entries()) {
      const nextCell = nextCells[j] ?? '';
      const [parts, nextParts] = [padded(cell), padded(nextCell)];
      for (const [k, part] of parts.entries()) {
        const nextPart = nextParts[k] ?? '';
        const [by, nextBy] = [at, nextAt];
        const inside = () => (made ??= ends()).map((end) => end - nextBy);
        // Only what's in it is theirs: its spaces are the table's.
        for (const each of k === 1 ? editsAt(part, nextPart, inside) : textEdits(part, nextPart))
          edits.push({ ...each, from: each.from + by, to: each.to + by });
        [at, nextAt] = [at + part.length, nextAt + nextPart.length];
      }
      // The `|` or line break after it.
      [at, nextAt] = [at + 1, nextAt + 1];
    }
    [at, nextAt] = [at + end, nextAt + end];
  }
  return edits;
}

/** What's between a row's `|`s, as written, and either side of them. */
function cellsOf(row: string): string[] {
  const cells = [''];
  for (const [piece] of row.matchAll(/\\.|[^]/gu))
    if (piece === '|') cells.push('');
    else cells[cells.length - 1] += piece;
  return cells;
}

/** `cell` as the spaces before what's in it, that, and those after. */
const padded = (cell: string) => {
  const text = cell.trim();
  const start = text === '' ? cell.length : cell.indexOf(text);
  return [cell.slice(0, start), text, cell.slice(start + text.length)];
};

/** `edit` as one either side of `taken`, or of what's put in, if the other has that whole, once. */
function around({ from, to, insert }: TextEdit, taken: string): TextEdit[] | null {
  const [longer, shorter] = taken.length > insert.length ? [taken, insert] : [insert, taken];
  // A letter or two may be there by chance.
  if (!/[\p{L}\p{N}]{2}/u.test(shorter)) return null;
  const at = longer.indexOf(shorter);
  const end = at + shorter.length;
  if (at < 0 || longer.indexOf(shorter, at + 1) >= 0 || cuts(longer, at) || cuts(longer, end))
    return null;
  return longer === insert
    ? [
        { from, to: from, insert: insert.slice(0, at) },
        { from: to, to, insert: insert.slice(end) },
      ]
    : [
        { from, to: from + at, insert: '' },
        { from: from + end, to, insert: '' },
      ];
}

/** Whether `at` is inside a word of `text`, or a character of two halves, as an emoji. */
const cuts = (text: string, at: number) =>
  splits(text, at) ||
  (/[\p{L}\p{N}]/u.test(text.charAt(at - 1)) && /[\p{L}\p{N}]/u.test(text.charAt(at)));

const splits = (text: string, at: number) =>
  /[\ud800-\udbff]/.test(text.charAt(at - 1)) && /[\udc00-\udfff]/.test(text.charAt(at));

/** `run`, as it reads put in `by` further on among letters like its own. */
const turned = (run: string, by: number) => {
  const start = run === '' ? 0 : ((by % run.length) + run.length) % run.length;
  return run.slice(start) + run.slice(0, start);
};

/** Where `run`, put in or taken out by `edit`, was: the nearest of `ends` it could be at, or as `edit` says. */
function slid(old: string, { from, to, insert }: TextEdit, run: string, ends: EditEnds): number {
  const { length } = run;
  // The run's letters repeat into the text either side as far as it can move.
  const letter = (at: number) => run[(((at - from) % length) + length) % length];
  let [first, last] = [from, from];
  while (first > 0 && old[first - 1] === letter(first - 1)) first--;
  while (last + to - from < old.length && old[last + to - from] === letter(last)) last++;
  if (first === last) return from;
  const [at = from] = ends()
    .map((end) => end - insert.length)
    .filter((at) => first <= at && at <= last)
    .toSorted((a, b) => Math.abs(a - from) - Math.abs(b - from));
  return splits(old, at) || splits(old, at + to - from) ? from : at;
}
