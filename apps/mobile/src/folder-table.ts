// A folder's pages as a table on the phone (#1246), as the web's folder view
// shows them (`packages/ui/src/folder/folder-view.tsx`): the title, then a
// column for each property the pages use, which the person can hide, kept
// on this phone; and an editor's cells, each saved as its page's draft
// (`CellSaves`, which the web's table shares). The columns, the version a
// cell builds on and how a page's edits are saved are the client library's
// (`folder-table.ts`). Kept apart from the screens, so it runs in Node's tests.
import type {
  CellSaves,
  ClientContext,
  Column,
  FolderChoice,
  FolderLayout,
  OwnWrite,
  Property,
  PropertyData,
  PropertyValue,
  searchOperations,
} from '@wikistow/client';
import type { PageId, RevisionId } from '@wikistow/contracts';
import type { PlainNote } from './session';

type IndexedEntry = searchOperations.IndexedEntry;

/** The calls the table needs, from the client library. */
export type FolderTableLibrary = {
  inFolderOrder: typeof import('@wikistow/client').inFolderOrder;
  folderColumns: typeof import('@wikistow/client').folderColumns;
  withColumn: typeof import('@wikistow/client').withColumn;
  cellKey: typeof import('@wikistow/client').cellKey;
  shownVersion: typeof import('@wikistow/client').shownVersion;
  findProperty: typeof import('@wikistow/client').findProperty;
  readProperties: typeof import('@wikistow/client').readProperties;
  setProperty: typeof import('@wikistow/client').setProperty;
  splitFrontmatter: typeof import('@wikistow/client').splitFrontmatter;
  propertyText: typeof import('@wikistow/client').propertyText;
  showsDraft: typeof searchOperations.showsDraft;
  fieldText: typeof import('@wikistow/client').fieldText;
  typedValue: typeof import('@wikistow/client').typedValue;
  typedItem: typeof import('@wikistow/client').typedItem;
  sameValue: typeof import('@wikistow/client').sameValue;
  deviceTag: typeof import('@wikistow/client').deviceTag;
  CellSaves: typeof CellSaves;
  setDraftProperty: typeof import('@wikistow/client').pageOperations.setDraftProperty;
};

/** The words the table's cells need. */
export type TableWords = { cantChange: string; emptyValue: string };

/** A page's row: its entry in the index, what its cells read, and whether an editor can change them. */
export type TableRow = {
  entry: IndexedEntry;
  /** Each column's property, as the row reads it now; undefined where the page hasn't it. */
  values: (PropertyData | undefined)[];
  /** The values read are this view's own, saving or saved, rather than the index's. */
  own: boolean;
};

/**
 * The pages of a folder, in its order, as rows of `columns`: each with its
 * values as the index holds them, or for a page this view is saving or
 * saved, as its own Markdown says (`shownVersion`), so a cell shows its new
 * value at once, and until the index takes it.
 */
export function tableRows(
  entries: readonly IndexedEntry[],
  order: readonly string[],
  columns: readonly Column[],
  state: { own: ReadonlyMap<PageId, OwnWrite>; saving: ReadonlyMap<PageId, string> },
  lib: Pick<
    FolderTableLibrary,
    'inFolderOrder' | 'shownVersion' | 'findProperty' | 'readProperties' | 'splitFrontmatter'
  >,
): TableRow[] {
  return lib.inFolderOrder(entries, order).map((entry) => {
    const markdown =
      state.saving.get(entry.pageId) ??
      lib.shownVersion(entry.revisionId, state.own.get(entry.pageId)).markdown;
    const read =
      markdown === null ? null : lib.readProperties(lib.splitFrontmatter(markdown).frontmatter);
    const properties: readonly PropertyData[] = read?.ok ? read.properties : entry.properties;
    return {
      entry,
      values: columns.map((column) => lib.findProperty(properties, column.key)),
      own: read?.ok === true,
    };
  });
}

/** A value as a cell shows it: its text on one line, or nothing for none. */
export const cellText = (
  property: PropertyData | undefined,
  lib: Pick<FolderTableLibrary, 'propertyText'>,
): string | null => {
  if (!property) return null;
  // A value on several lines reads as one, as the cell has room for little.
  const text = lib
    .propertyText(property)
    .replace(/\s*(?:\r\n?|\n)\s*/g, ' ')
    .trim();
  return text === '' ? null : text;
};

/**
 * The version of a page a cell's edit reads and builds on: what the index
 * showed (`indexed`), the version built on, and its Markdown.
 */
export type RowVersion = { indexed: RevisionId; basedOn: RevisionId; markdown: string };

/**
 * The version an edit opened on `held` saves against now: the same, unless
 * this view's own write has since stood in for it, as when a save of the
 * page landed while the field was open. As the web's table holds an open
 * field's version.
 */
export const versionNow = (held: RowVersion, own: OwnWrite | undefined): RowVersion =>
  own?.over.includes(held.basedOn)
    ? { indexed: held.indexed, basedOn: own.revisionId, markdown: own.markdown }
    : held;

/**
 * What a cell's open sheet shows now: its value to change, while the page
 * is still in the table and can be changed here; only why its last save
 * failed, once it can't (as offline, or after access went), until that is
 * dismissed; or nothing, so it closes. While the index isn't read (`listed`
 * undefined), it stays as it is.
 */
export function sheetNow(
  listed: boolean | undefined,
  editable: boolean,
  problem: boolean,
): 'edit' | 'problem' | 'closed' | 'as-is' {
  if (listed === undefined) return 'as-is';
  if (!listed) return 'closed';
  if (editable) return 'edit';
  return problem ? 'problem' : 'closed';
}

/** What a cell's sheet does with a value, as the web's table cell does. */
export type CellEditor =
  | { kind: 'boolean'; property: Property }
  | { kind: 'list'; property: Property; items: readonly PropertyValue[] }
  | { kind: 'text'; property: Property; text: string }
  /** Changed only on the page itself, saying why. */
  | { kind: 'opens'; why: string; property: Property | undefined };

/** A page without the key: an empty value, which a cell can fill to add it. */
const missing = (key: string): Property => ({
  key,
  type: 'text',
  value: null,
  keySpan: { start: 0, end: 0 },
  valueSpan: { start: 0, end: 0 },
  editable: true,
});

/**
 * How a cell of `column` can be changed on the page whose draft is
 * `markdown`, as the web's table decides: a block that doesn't read as
 * properties, a key that can't be added to it, a value written over more
 * than one line or one `setProperty` can't change in place, each opens the
 * page instead, saying why. Otherwise a checkbox, a list's items, or text.
 */
export function cellEditor(
  markdown: string,
  column: string,
  words: TableWords,
  lib: Pick<
    FolderTableLibrary,
    'readProperties' | 'splitFrontmatter' | 'findProperty' | 'setProperty' | 'fieldText'
  >,
): CellEditor {
  const { frontmatter } = lib.splitFrontmatter(markdown);
  const read = lib.readProperties(frontmatter);
  if (!read.ok) return { kind: 'opens', why: read.reason, property: undefined };
  const found = lib.findProperty(read.properties, column);
  if (!found) {
    const added = lib.setProperty(frontmatter, column, null);
    if (!added.ok) return { kind: 'opens', why: added.reason, property: undefined };
  }
  const property = found ?? missing(column);
  const multiline = typeof property.value === 'string' && /[\r\n]/.test(property.value);
  if (!property.editable || multiline) {
    return { kind: 'opens', why: words.cantChange, property };
  }
  if (property.type === 'boolean') return { kind: 'boolean', property };
  if (Array.isArray(property.value)) {
    return { kind: 'list', property, items: property.value as readonly PropertyValue[] };
  }
  return { kind: 'text', property, text: lib.fieldText(property.value) };
}

/** A list item as its pill reads. */
export const itemText = (item: PropertyValue): string =>
  Array.isArray(item)
    ? item.map((part) => (part === null ? '' : String(part))).join(', ')
    : item === null
      ? ''
      : String(item);

/** The most folders whose choice the phone keeps; the oldest go first. */
export const MOST_KEPT = 500;

const LAYOUTS: readonly FolderLayout[] = ['list', 'table'];

/** A choice as kept, read so that anything else in the file reads as none. */
function choiceOf(raw: unknown): FolderChoice | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { layout, hidden } = raw as { layout?: unknown; hidden?: unknown };
  return {
    layout: LAYOUTS.includes(layout as FolderLayout) ? (layout as FolderLayout) : null,
    hidden: Array.isArray(hidden) ? hidden.filter((each) => typeof each === 'string') : [],
  };
}

/**
 * Each folder's layout and hidden columns, kept on this phone in one file
 * (`note`), as the web keeps them in the browser: by a tag of the person,
 * the space and the folder (`deviceTag`), and the hidden columns by their
 * folded keys' tags, so no name of a folder or property is kept in the
 * clear. Read once; a choice that can't be written stays for this session.
 */
export class FolderChoices {
  #kept: Map<string, FolderChoice> | null = null;
  readonly #listeners = new Set<() => void>();
  readonly #note: PlainNote;

  constructor(note: PlainNote) {
    this.#note = note;
  }

  #all(): Map<string, FolderChoice> {
    if (this.#kept) return this.#kept;
    const kept = new Map<string, FolderChoice>();
    try {
      const raw: unknown = JSON.parse(this.#note.read() ?? '{}');
      if (typeof raw === 'object' && raw !== null) {
        for (const [key, value] of Object.entries(raw)) {
          const choice = choiceOf(value);
          if (choice) kept.set(key, choice);
        }
      }
    } catch {
      // Unreadable: no choices, as a fresh phone has.
    }
    this.#kept = kept;
    return kept;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** The choice for the folder `key` names, or none. Stable while it stays. */
  get(key: string): FolderChoice | undefined {
    return this.#all().get(key);
  }

  set(key: string, choice: FolderChoice): void {
    const all = this.#all();
    // Last set, last in line: the oldest go first past the most kept.
    all.delete(key);
    all.set(key, choice);
    for (const old of all.keys()) {
      if (all.size <= MOST_KEPT) break;
      all.delete(old);
    }
    try {
      this.#note.write(JSON.stringify(Object.fromEntries(all)));
    } catch {
      // Not kept: it holds for this session.
    }
    for (const listener of this.#listeners) listener();
  }
}

/** The tag a folder's choice is kept under, for this person, as the web's `deviceStore` keys it. */
export const choiceKey = (
  ctx: Pick<ClientContext, 'identity'>,
  spaceId: string,
  folderId: string,
  lib: Pick<FolderTableLibrary, 'deviceTag'>,
) => lib.deviceTag(ctx.identity, 'wikistow.folder-view', `${spaceId}/${folderId}`);
