import type { PageId, RevisionId } from '@wikistow/contracts';
import {
  findProperty,
  foldPropertyName,
  setPageProperty,
  type PropertyValue,
} from './markdown/properties.ts';
import { propertyLabel } from './markdown/property-text.ts';
import type { PropertySet, Written } from './operations/pages.ts';

// A folder's view of the pages directly in it (ADR 0006, decision 8): its
// columns, what a cell's edit builds on, and how a page's edits are saved
// in turn. The web's folder view and the phone's table both build on it.

/**
 * `entries`, the pages the index lists in a folder, in the order the folder
 * lists them (#400): `order`, their IDs as the tree has them, its own order
 * or by name. One the tree doesn't list yet comes after, as the index had it.
 */
export function inFolderOrder<E extends { pageId: string }>(
  entries: readonly E[],
  order: readonly string[],
): E[] {
  const rank = new Map(order.map((id, i) => [id, i]));
  const at = (entry: E) => rank.get(entry.pageId) ?? order.length;
  return entries.toSorted((a, b) => at(a) - at(b));
}

/** How a folder shows its pages. */
export type FolderLayout = 'list' | 'table';

/**
 * What the device keeps for a folder: its layout, if chosen, and the
 * columns hidden, each as its folded key's tag (`ColumnTag`), so no
 * property's name is stored in the clear.
 */
export type FolderChoice = { layout: FolderLayout | null; hidden: readonly string[] };

export const NO_CHOICE: FolderChoice = { layout: null, hidden: [] };

/** A folded key's tag on this device (`deviceTag`, in the app). */
export type ColumnTag = (folded: string) => string;

/** A property column: the key as first written in the folder, in sentence case. */
export type Column = { key: string; label: string; hidden: boolean };

/**
 * The table's property columns, after the title: `keys` as the index gives
 * them (each once, in the order first used), each hidden or not as kept.
 * Keys are hidden by folded name, so `Cook time` hides `cook_time` too.
 */
export function folderColumns(
  keys: readonly string[],
  hidden: readonly string[],
  tag: ColumnTag,
): Column[] {
  const off = new Set(hidden);
  return keys.map((key) => ({
    key,
    label: propertyLabel(key),
    hidden: off.has(tag(foldPropertyName(key))),
  }));
}

/** `choice` with the column `key` hidden, or shown again. */
export function withColumn(
  choice: FolderChoice,
  key: string,
  hide: boolean,
  tag: ColumnTag,
): FolderChoice {
  const tagged = tag(foldPropertyName(key));
  const rest = choice.hidden.filter((other) => other !== tagged);
  return { ...choice, hidden: hide ? [...rest, tagged] : rest };
}

/**
 * The key a cell of the column `column` sets on a page: the page's own
 * spelling of it when it has the property (`findProperty`), else the
 * column's, added at its block's end.
 */
export const cellKey = (properties: readonly { key: string }[], column: string) =>
  findProperty(properties, column)?.key ?? column;

/**
 * A page's draft as this view last wrote it, and the versions that write
 * stands in for: the one the index showed when this view first wrote, and
 * the view's own writes since, which an index built meanwhile may show.
 */
export type OwnWrite = {
  over: readonly RevisionId[];
  revisionId: RevisionId;
  markdown: string;
};

/**
 * The version a page's cells show and their edits build on: this view's
 * own last write while the index shows a version it stands in for, else
 * the index's (`indexed`). Once the index shows that write, or someone
 * else's, the index's is the one read.
 */
export const shownVersion = (indexed: RevisionId, own: OwnWrite | undefined) =>
  own?.over.includes(indexed)
    ? { revisionId: own.revisionId, markdown: own.markdown }
    : { revisionId: indexed, markdown: null };

/**
 * The own write after `written`, made on a cell that read the index's
 * `indexed`: one more in `previous`'s line while that still stands, else
 * the first over `indexed`.
 */
export const nextOwnWrite = (
  previous: OwnWrite | undefined,
  indexed: RevisionId,
  written: { revisionId: RevisionId; markdown: string },
): OwnWrite => ({
  over: previous?.over.includes(indexed) ? [...previous.over, previous.revisionId] : [indexed],
  ...written,
});

/** Why a cell's edit wasn't saved: a conflict, as the draft moved on, or why it failed. */
export type CellProblem = { kind: 'conflict' } | { kind: 'failed'; message: string };

/** A cell's edit: the page, the version it read and builds on, and the value set. */
export type CellEdit = {
  pageId: PageId;
  /** The version the index showed the cell, which an own write stands in for (`OwnWrite`). */
  indexed: RevisionId;
  /**
   * The version the cell read: the index's, or this view's own write on top
   * of it. An edit made while the page saves builds on that save instead.
   */
  basedOn: RevisionId;
  /** The Markdown the cell showed: that version's, with any edits here still saving. */
  markdown: string;
  /** The column, which a problem is shown on. */
  column: string;
  /** The key set, as the page writes it (`cellKey`). */
  key: string;
  value: PropertyValue;
};

/** A cell's save as a page's draft (`setDraftProperty`), against the version it read. */
export type SaveCell = (input: {
  pageId: PageId;
  basedOn: RevisionId;
  key: string;
  value: PropertyValue;
}) => Promise<PropertySet>;

/** What `CellSaves` needs from the app it runs in. */
export type CellSaving = {
  save: SaveCell;
  /** A save landed: what reads the page (its index, its queries) takes the version written. */
  saved: (saved: { pageId: PageId; basedOn: RevisionId; written: Written }) => void;
  /** A page's line of saves ended on a failure: what reads it reads the draft as it is now. */
  failed: (pageId: PageId) => void;
  /** Why a save threw, as the cell shows it: a conflict for `stale-head`. */
  problemOf: (error: unknown) => CellProblem;
  /** What a cell says whose edit waited on one that failed. */
  earlierFailed: () => string;
};

/** What `CellSaves` shows: each page's own write, the pages saving, and each cell's problem. */
export type CellState = {
  own: ReadonlyMap<PageId, OwnWrite>;
  /** Each page being saved, and its Markdown with every edit made to it here. */
  saving: ReadonlyMap<PageId, string>;
  problems: ReadonlyMap<string, CellProblem>;
};

/** How a save in a page's line ended: the version the next builds on, or null if it failed. */
type Settled = { basedOn: RevisionId } | null;

/** A cell, by its page and its column's folded key. */
export const cellId = (pageId: PageId, column: string) => `${pageId} ${foldPropertyName(column)}`;

function without<K, V>(map: ReadonlyMap<K, V>, key: K): ReadonlyMap<K, V> {
  const next = new Map(map);
  next.delete(key);
  return next;
}

/**
 * Edits to a folder table's cells, each saved as that page's draft with the
 * value-only edit (`setDraftProperty`), against the version the cell read.
 * A page's edits are saved in turn, each on the one before, so cells on one
 * page can be edited one after another; while any saves, the page shows the
 * edits made here, and once saved, its own write until the index catches up
 * (`OwnWrite`). A conflict (the draft moved on) or a refusal stays on its
 * cell until it is dismissed or the cell edited again; nothing is
 * overwritten. An edit waiting on one that fails isn't saved either.
 *
 * Whoever shows it reads `state` and hears of each change (`subscribe`),
 * as React's `useSyncExternalStore` does.
 */
export class CellSaves {
  #state: CellState = { own: new Map(), saving: new Map(), problems: new Map() };
  readonly #listeners = new Set<() => void>();
  // Each page's last save not yet done, which the next waits for.
  readonly #lines = new Map<PageId, Promise<Settled>>();
  readonly #app: CellSaving;

  constructor(app: CellSaving) {
    this.#app = app;
  }

  get state(): CellState {
    return this.#state;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** The problem on the cell of `pageId` in `column`, if any. */
  problem(pageId: PageId, column: string): CellProblem | undefined {
    return this.#state.problems.get(cellId(pageId, column));
  }

  dismiss(pageId: PageId, column: string): void {
    const id = cellId(pageId, column);
    if (!this.#state.problems.has(id)) return;
    this.#set({ problems: without(this.#state.problems, id) });
  }

  /** Sets a cell's value: shown at once, saved in its page's line. */
  edit(cell: CellEdit): void {
    const id = cellId(cell.pageId, cell.column);
    // Worked out here first, so the cell shows its new value while it saves.
    const preview = setPageProperty(cell.markdown, cell.key, cell.value);
    if (!preview.ok) {
      this.#fail(id, { kind: 'failed', message: preview.reason });
      return;
    }
    this.dismiss(cell.pageId, cell.column);
    if (preview.markdown === cell.markdown) return;
    this.#set({ saving: new Map(this.#state.saving).set(cell.pageId, preview.markdown) });
    const run = this.#saveCell(cell, this.#lines.get(cell.pageId));
    this.#lines.set(cell.pageId, run);
    void run.then((settled) => {
      // After a conflict or a failure, what reads the page reads the draft
      // as it is now; each save went in as it landed.
      if (!settled) this.#app.failed(cell.pageId);
      if (this.#lines.get(cell.pageId) !== run) return;
      this.#lines.delete(cell.pageId);
      this.#set({ saving: without(this.#state.saving, cell.pageId) });
    });
  }

  async #saveCell(cell: CellEdit, before: Promise<Settled> | undefined): Promise<Settled> {
    const id = cellId(cell.pageId, cell.column);
    let basedOn = cell.basedOn;
    if (before) {
      const settled = await before;
      if (!settled) {
        // What the earlier edit's cell says stays, if it was this cell: a conflict, say.
        if (!this.#state.problems.has(id)) {
          this.#fail(id, { kind: 'failed', message: this.#app.earlierFailed() });
        }
        return null;
      }
      basedOn = settled.basedOn;
    }
    try {
      const result = await this.#app.save({
        pageId: cell.pageId,
        basedOn,
        key: cell.key,
        value: cell.value,
      });
      if (!result.ok) return this.#fail(id, { kind: 'failed', message: result.reason });
      if (!result.written) return { basedOn };
      const { revisionId, payload } = result.written;
      this.#set({
        own: new Map(this.#state.own).set(
          cell.pageId,
          nextOwnWrite(this.#state.own.get(cell.pageId), cell.indexed, {
            revisionId,
            markdown: payload.markdown,
          }),
        ),
      });
      this.#app.saved({ pageId: cell.pageId, basedOn, written: result.written });
      return { basedOn: revisionId };
    } catch (error) {
      return this.#fail(id, this.#app.problemOf(error));
    }
  }

  #fail(id: string, problem: CellProblem): Settled {
    this.#set({ problems: new Map(this.#state.problems).set(id, problem) });
    return null;
  }

  #set(change: Partial<CellState>): void {
    this.#state = { ...this.#state, ...change };
    for (const listener of this.#listeners) listener();
  }
}
