// A folder's pages as a table (#1246), as the web's folder view shows them
// (`packages/ui/src/folder/folder-view.tsx`): List or Table, chosen for each
// folder and kept on this phone; the table's columns, which can be hidden;
// and an editor's cells, each saved as its page's draft as the web saves it
// (`CellSaves`). The rules are in `folder-table.ts`.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '@wikistow/client/api';
import type {
  CellProblem,
  CellSaves,
  Column,
  FolderChoice,
  FolderLayout,
  PropertyValue,
  searchOperations,
} from '@wikistow/client';
import type { FolderId, PageId, RevisionId, SpaceId } from '@wikistow/contracts';
import { useMemo, useState, useSyncExternalStore } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { folderChoicesNote } from '../device';
import {
  cellEditor,
  cellText,
  choiceKey,
  FolderChoices,
  itemText,
  tableRows,
  versionNow,
  type RowVersion,
  type TableRow,
} from '../folder-table';
import { editsAt, waitingFor } from '../manage';
import { isolated, shown, type Tree } from '../pages';
import { space, themed, useColors } from '../theme';
import { onWithdrawn, withdrawnCount } from '../withdrawals';
import { filled } from '../words';
import { Button, Problem } from './parts';
import { usePhoneIndex } from './page-index';
import { live, queueQuery, treeChanged, type PagesTools } from './PagesTab';
import { Sheet, SmallButton } from './sheet-parts';
import { useTitleUnder } from './trust-now';

type IndexedEntry = searchOperations.IndexedEntry;

const NONE: FolderChoice = { layout: null, hidden: [] };

// The phone's one store of choices, read when first wanted.
let choices: FolderChoices | null = null;
const folderChoices = () => (choices ??= new FolderChoices(folderChoicesNote()));

/** A folder's layout and hidden columns, as kept on this phone, and how to change them. */
export type FolderView = {
  layout: FolderLayout;
  choice: FolderChoice;
  setChoice: (change: (current: FolderChoice) => FolderChoice) => void;
  /** A folded key's tag on this phone, as hidden columns are kept. */
  tag: (folded: string) => string;
  /**
   * The table's cell saves, kept for as long as the folder's screen: saves
   * still running, and why one failed, outlast a switch to the list and back.
   */
  saves: CellSaves;
  /**
   * The cell whose sheet is open, kept with the folder's screen: the sheet
   * outlasts the table, as when the tree can't be loaded for a moment.
   */
  editing: Editing | null;
  setEditing: (editing: Editing | null) => void;
};

/**
 * The view of the folder `folderId`, or null at the top of a space, which
 * the web shows no folder view for. The list unless the person chose, as
 * the web's phone layout shows it.
 */
export function useFolderView(
  tools: PagesTools,
  spaceId: SpaceId,
  folderId: FolderId | null,
): FolderView | null {
  const { ctx, library } = tools;
  const lib = library.folderTable;
  const queries = useQueryClient();
  const [saves] = useState(
    () =>
      new lib.CellSaves({
        save: async ({ pageId, ...input }) => {
          // Read afresh as it writes: a change to the page waiting here would
          // land after this one, against what it replaced. One that can't be
          // read fails the save (`waitingNow`), never counting as none.
          const waiting = await tools.ctx.keptContent?.queue.waitingNow(pageId);
          if (waiting && waiting.length > 0) {
            return { ok: false, reason: tools.words.manage.sendsFirst };
          }
          return lib.setDraftProperty(tools.ctx, {
            page: { spaceId, pageId },
            ...input,
            read: library.readWikilinksHere,
          });
        },
        // The page and the index read the draft written, or as it is now.
        saved: () => changed(queries, spaceId),
        failed: () => changed(queries, spaceId),
        problemOf: (error) =>
          error instanceof ApiError && error.code === 'stale-head'
            ? { kind: 'conflict' }
            : { kind: 'failed', message: error instanceof Error ? error.message : String(error) },
        earlierFailed: () => tools.words.folderTable.earlierFailed,
      }),
  );
  const [editing, setEditing] = useState<Editing | null>(null);
  const key = useMemo(
    () => (folderId === null ? null : choiceKey(ctx, spaceId, folderId, lib)),
    [ctx, spaceId, folderId, lib],
  );
  const store = folderChoices();
  const choice = useSyncExternalStore(store.subscribe, () =>
    key === null ? NONE : (store.get(key) ?? NONE),
  );
  // Hidden columns are kept as tags, as the web keeps them, worked out once each.
  const tag = useMemo(() => {
    const tags = new Map<string, string>();
    return (folded: string) => {
      let tagged = tags.get(folded);
      if (tagged === undefined) {
        tagged = lib.deviceTag(ctx.identity, 'wikistow.folder-columns', folded);
        tags.set(folded, tagged);
      }
      return tagged;
    };
  }, [ctx, lib]);
  if (key === null) return null;
  return {
    layout: choice.layout ?? 'list',
    choice,
    setChoice: (change) => store.set(key, change(store.get(key) ?? NONE)),
    tag,
    saves,
    editing,
    setEditing,
  };
}

/**
 * Why a page's value can't be saved here now, or null when it can: online,
 * with nothing of the page waiting on this phone, which would land after,
 * and for an editor of the folder, on a draft. From the tree, not the
 * index, which can leave a page out for a moment while it catches up with
 * a save; with no tree, as while it can't be loaded, none can be.
 */
function useHeld(
  tools: PagesTools,
  folderId: FolderId,
  tree: Tree | undefined,
): (pageId: PageId) => Held | null {
  const queue = useQuery(queueQuery(tools));
  const online = useSyncExternalStore(tools.connection.subscribe, () => live(tools));
  const canEdit = tree !== undefined && editsAt(tree, folderId);
  return (pageId) =>
    !online
      ? 'offline'
      : // What waits here known: a queue that can't be read changes nothing.
        queue.data === undefined || waitingFor(queue.data, pageId) !== 'none'
        ? 'waiting'
        : canEdit && (tree.pages.find((page) => page.id === pageId)?.draftHead ?? null) !== null
          ? null
          : 'readOnly';
}

/**
 * The open cell's sheet, for the folder's screen to draw beside its tree,
 * not in it: once opened, it stays until the person closes it, however the
 * index, the tree or the connection change meanwhile, so nothing typed is
 * lost. Whether its value can be saved is asked as it saves.
 */
export function FolderCellSheet({
  tools,
  spaceId,
  folderId,
  view,
  tree,
  openPage,
}: {
  tools: PagesTools;
  spaceId: SpaceId;
  folderId: FolderId;
  view: FolderView;
  /** The space's tree as shown, or undefined while it can't be. */
  tree: Tree | undefined;
  openPage: (page: { pageId: PageId; title: string; draft: boolean; trustAt?: number }) => void;
}) {
  const why = useHeld(tools, folderId, tree);
  const { editing, setEditing } = view;
  if (!editing) return null;
  return (
    <CellSheet
      tools={tools}
      spaceId={spaceId}
      editing={editing}
      held={why(editing.pageId)}
      typed={(typed) => setEditing({ ...editing, typed })}
      saves={view.saves}
      close={() => setEditing(null)}
      openDraft={() => {
        setEditing(null);
        // With what the phone trusted as its title was read, which the Page goes by.
        openPage({
          pageId: editing.pageId,
          title: editing.title,
          draft: true,
          trustAt: editing.trustAt,
        });
      }}
    />
  );
}

/** List or Table, for the folder shown, as the web's folder view offers them. */
export function LayoutSwitch({ tools, view }: { tools: PagesTools; view: FolderView }) {
  const styles = useStyles();
  const words = tools.words.folderTable;
  const layouts: { layout: FolderLayout; label: string }[] = [
    { layout: 'list', label: words.list },
    { layout: 'table', label: words.table },
  ];
  return (
    <View style={styles.switch} accessibilityRole="radiogroup" accessibilityLabel={words.showAs}>
      {layouts.map(({ layout, label }) => (
        <Pressable
          key={layout}
          testID={`folder-layout-${layout}`}
          accessibilityRole="radio"
          accessibilityState={{ checked: view.layout === layout }}
          onPress={() => view.setChoice((current) => ({ ...current, layout }))}
          style={[styles.switchPart, view.layout === layout && styles.switchOn]}
        >
          <Text style={[styles.switchLabel, view.layout === layout && styles.switchLabelOn]}>
            {label}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

/**
 * The cell whose sheet is open: the version the index showed it when
 * tapped, and the version it opened on, this view's own write or, until
 * read, none. The sheet keeps them, whatever the index shows meanwhile.
 */
export type Editing = {
  pageId: PageId;
  title: string;
  /**
   * What the phone trusted as the cell was tapped, which `title` was
   * checked under: it names the page only while the phone still does (#1479).
   */
  trustAt: number;
  column: Column;
  shownAt: RevisionId;
  held: RowVersion | null;
  /** What's typed in its field, kept here so nothing hides it away. */
  typed?: string;
};

/** Why a value can't be changed here now. */
type Held = 'offline' | 'waiting' | 'readOnly';

/**
 * The pages directly in the folder as a table, from the session's index
 * (`PhoneIndex`), each as this person may see it now: the title, then a
 * column for each property the pages use, scrolling sideways. An editor of
 * the folder, online, changes a page's value from its cell's sheet, saved
 * as the page's draft; offline, or with a change to the page waiting on
 * this phone, the table only reads (ADR 0009, decision 8).
 */
export function FolderTable({
  tools,
  spaceId,
  folderId,
  tree,
  order,
  view,
  openPage,
}: {
  tools: PagesTools;
  spaceId: SpaceId;
  folderId: FolderId;
  tree: Tree;
  /** The folder's pages, by ID, in its order (`nodeRows`). */
  order: readonly string[];
  view: FolderView;
  openPage: (page: { pageId: PageId; title: string; draft: boolean }) => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { library, words: all } = tools;
  const lib = library.folderTable;
  const words = all.folderTable;
  const { indexing, keptRuns } = usePhoneIndex(tools.index);
  const withdrawals = useSyncExternalStore(onWithdrawn, withdrawnCount);
  // What this person may see now, as Search finds it (`PhoneIndex.allowed`).
  const entries = useMemo(() => {
    if (indexing?.state !== 'ready') return null;
    const allowed = tools.index.allowed(indexing);
    return indexing.index.list({ spaceId, folderId, nested: false }).filter(allowed);
    // `withdrawals` and `keptRuns`: checked again when something is taken
    // away, or the keeper kept what changed.
  }, [indexing, spaceId, folderId, tools.index, withdrawals, keptRuns]);
  const columns = useMemo(
    () => lib.folderColumns(keysOf(entries ?? [], lib), view.choice.hidden, view.tag),
    [entries, view.choice.hidden, view.tag, lib],
  );
  const shownColumns = useMemo(() => columns.filter((column) => !column.hidden), [columns]);
  const { saves } = view;
  const state = useSyncExternalStore(saves.subscribe, () => saves.state);
  const rows = useMemo(
    () => (entries ? tableRows(entries, order, shownColumns, state, lib) : []),
    [entries, order, shownColumns, state, lib],
  );
  const [picking, setPicking] = useState(false);
  const { setEditing } = view;
  const pagesHere = tree.pages.filter((page) => page.parentId === folderId).length;
  const why = useHeld(tools, folderId, tree);
  const editable = (entry: IndexedEntry) => why(entry.pageId) === null;
  const open = (row: TableRow, column: Column) => {
    const { entry } = row;
    const own = state.own.get(entry.pageId);
    const version = lib.shownVersion(entry.revisionId, own);
    setEditing({
      pageId: entry.pageId,
      title: titleOf(entry, all.pages.untitled),
      // The index the table shows is built afresh as trust narrows.
      trustAt: tools.ctx.trust.narrowed,
      column,
      shownAt: entry.revisionId,
      held:
        version.markdown === null
          ? null
          : {
              indexed: entry.revisionId,
              basedOn: version.revisionId,
              markdown: version.markdown,
            },
    });
  };

  // The open cell's sheet is drawn by the folder's screen (`FolderCellSheet`).
  return body();

  function body() {
    if (indexing?.state === 'failed') {
      return (
        <View style={styles.status}>
          <Problem>{filled(words.indexFailed, { message: isolated(indexing.why) })}</Problem>
          <Button label={words.tryAgain} onPress={tools.index.build} quiet />
        </View>
      );
    }
    if (entries === null) {
      return (
        <View style={styles.status} accessibilityRole="progressbar">
          <ActivityIndicator color={colors.primary} />
          <Text style={styles.muted}>{words.reading}</Text>
        </View>
      );
    }
    if (entries.length === 0) {
      return <Text style={styles.empty}>{pagesHere > 0 ? words.noneOpened : words.empty}</Text>;
    }
    return (
      <View style={styles.wrap}>
        {columns.length > 0 && (
          <View style={styles.tools}>
            <SmallButton
              testID="folder-columns"
              label={
                columns.some((column) => column.hidden)
                  ? `${words.columns} ${filled(words.hidden, {
                      count: String(columns.filter((column) => column.hidden).length),
                    })}`
                  : words.columns
              }
              onPress={() => setPicking(true)}
            />
          </View>
        )}
        <Table
          tools={tools}
          rows={rows}
          columns={shownColumns}
          editable={editable}
          problem={(pageId, column) => saves.problem(pageId, column)}
          saving={state.saving}
          openPage={openPage}
          openCell={open}
        />
        {columns.length === 0 && <Text style={styles.muted}>{words.noProperties}</Text>}
        {picking && (
          <Sheet
            title={words.showColumns}
            close={words.done}
            onClose={() => setPicking(false)}
            testID="folder-columns-sheet"
          >
            {columns.map((column) => (
              <View key={column.key} style={styles.columnRow}>
                <Text style={styles.columnName} numberOfLines={2}>
                  {shown(column.label)}
                </Text>
                <Switch
                  testID={`folder-column-${column.key}`}
                  accessibilityLabel={shown(column.label)}
                  value={!column.hidden}
                  onValueChange={(on) =>
                    view.setChoice((current) => lib.withColumn(current, column.key, !on, view.tag))
                  }
                />
              </View>
            ))}
          </Sheet>
        )}
      </View>
    );
  }
}

/** What reads the page, and the index, read it again after a cell's save, or as it is after a failure. */
function changed(queries: ReturnType<typeof useQueryClient>, spaceId: SpaceId) {
  void queries.invalidateQueries({ queryKey: ['page', spaceId] });
  void treeChanged(queries, spaceId);
}

/** The keys the pages use, each once by its folded name, as first written (`PageIndex.keys`). */
function keysOf(
  entries: readonly IndexedEntry[],
  lib: { findProperty: PagesTools['library']['folderTable']['findProperty'] },
): string[] {
  const keys: string[] = [];
  const seen: { key: string }[] = [];
  for (const { properties } of entries) {
    for (const { key } of properties) {
      if (lib.findProperty(seen, key)) continue;
      seen.push({ key });
      keys.push(key);
    }
  }
  return keys;
}

const titleOf = (entry: IndexedEntry, untitled: string) =>
  entry.title.trim() === '' ? untitled : shown(entry.title);

const TITLE_WIDTH = 168;
const CELL_WIDTH = 148;
const ROW_HEIGHT = 64;

/**
 * The table: titles down the side, which stay as the columns scroll
 * sideways, as the web's title column sticks.
 */
function Table({
  tools,
  rows,
  columns,
  editable,
  problem,
  saving,
  openPage,
  openCell,
}: {
  tools: PagesTools;
  rows: readonly TableRow[];
  columns: readonly Column[];
  editable: (entry: IndexedEntry) => boolean;
  problem: (pageId: PageId, column: string) => CellProblem | undefined;
  saving: ReadonlyMap<PageId, string>;
  openPage: (page: { pageId: PageId; title: string; draft: boolean }) => void;
  openCell: (row: TableRow, column: Column) => void;
}) {
  const styles = useStyles();
  const { words: all } = tools;
  const words = all.folderTable;
  const lib = tools.library.folderTable;
  return (
    <View style={styles.table} testID="folder-table">
      <View style={styles.titles}>
        <Text style={[styles.head, styles.headCell]}>{words.titleColumn}</Text>
        {rows.map(({ entry }) => {
          const title = titleOf(entry, all.pages.untitled);
          const draft = lib.showsDraft(entry);
          return (
            <Pressable
              key={entry.pageId}
              testID={`folder-title-${entry.pageId}`}
              accessibilityRole="button"
              onPress={() => openPage({ pageId: entry.pageId, title, draft: entry.draft })}
              style={({ pressed }) => [styles.cell, styles.titleCell, pressed && styles.pressed]}
            >
              <Text style={styles.title} numberOfLines={draft || entry.unpublished ? 1 : 2}>
                {title}
              </Text>
              {draft && <Text style={styles.badge}>{words.draft}</Text>}
              {entry.unpublished && <Text style={styles.badge}>{words.unpublished}</Text>}
            </Pressable>
          );
        })}
      </View>
      <ScrollView horizontal testID="folder-table-columns" style={styles.grow}>
        <View>
          <View style={styles.row}>
            {columns.map((column) => (
              <Text
                key={column.key}
                style={[styles.head, styles.headCell, styles.valueCell]}
                numberOfLines={1}
              >
                {shown(column.label)}
              </Text>
            ))}
          </View>
          {rows.map((row) => {
            const { entry } = row;
            const title = titleOf(entry, all.pages.untitled);
            const canChange = editable(entry);
            return (
              <View
                key={entry.pageId}
                style={styles.row}
                accessibilityState={{ busy: saving.has(entry.pageId) }}
              >
                {columns.map((column, at) => {
                  const text = cellText(row.values[at], lib);
                  const said = problem(entry.pageId, column.key);
                  const label = filled(words.cellLabel, {
                    column: isolated(shown(column.label)),
                    page: isolated(title),
                  });
                  const value = text === null ? words.emptyValue : shown(text);
                  const problemText =
                    said === undefined
                      ? null
                      : said.kind === 'conflict'
                        ? words.conflict
                        : filled(words.notSaved, { message: said.message });
                  // A save that failed is read out with the value, as it shows.
                  const spoken = `${label}: ${value}${problemText ? `. ${problemText}` : ''}`;
                  const content = (
                    <>
                      <Text
                        style={[styles.value, text === null && styles.blank]}
                        numberOfLines={said ? 1 : 2}
                      >
                        {text === null ? '–' : shown(text)}
                      </Text>
                      {problemText && (
                        <Text style={styles.cellProblem} numberOfLines={1}>
                          {problemText}
                        </Text>
                      )}
                    </>
                  );
                  return canChange || said ? (
                    <Pressable
                      key={column.key}
                      testID={`folder-cell-${entry.pageId}-${column.key}`}
                      accessibilityRole="button"
                      accessibilityLabel={spoken}
                      onPress={() => openCell(row, column)}
                      style={({ pressed }) => [
                        styles.cell,
                        styles.valueCell,
                        pressed && styles.pressed,
                      ]}
                    >
                      {content}
                    </Pressable>
                  ) : (
                    <View
                      key={column.key}
                      testID={`folder-cell-${entry.pageId}-${column.key}`}
                      accessible
                      accessibilityLabel={spoken}
                      style={[styles.cell, styles.valueCell]}
                    >
                      {content}
                    </View>
                  );
                })}
              </View>
            );
          })}
        </View>
      </ScrollView>
    </View>
  );
}

/**
 * A cell's sheet: its value to change, as the web's cell field changes it
 * (`ValueField`), or why it can only be changed on the page; and why its
 * last change wasn't saved, if it wasn't. It reads the version the cell
 * showed, and keeps it while open, so what's set is saved against what was
 * read, or shows a conflict.
 */
function CellSheet({
  tools,
  spaceId,
  editing,
  held: why,
  typed,
  saves,
  close,
  openDraft,
}: {
  tools: PagesTools;
  spaceId: SpaceId;
  editing: Editing;
  /**
   * Why its value can't be saved here now, or null when it can. While it
   * can't, as offline, the sheet says why, and keeps what's typed for when
   * it can again.
   */
  held: Held | null;
  /** Keeps what's typed in its field (`Editing.typed`). */
  typed: (text: string) => void;
  saves: CellSaves;
  close: () => void;
  openDraft: () => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { library, words: all } = tools;
  const lib = library.folderTable;
  const words = all.folderTable;
  const editable = why === null;
  const state = useSyncExternalStore(saves.subscribe, () => saves.state);
  const { pageId, column } = editing;
  // The draft the cell showed when tapped, read once, unless this view's own
  // write was it: kept, whatever the index shows meanwhile.
  const { shownAt } = editing;
  const read = useQuery({
    queryKey: ['folder-cell', spaceId, pageId, shownAt],
    enabled: editing.held === null,
    gcTime: 0,
    // A version never changes: once read, never read again, as when every
    // query is invalidated on coming back to the front. A first read cut
    // off so starts again.
    staleTime: (query) => (query.state.data === undefined ? 0 : 'static'),
    retry: false,
    queryFn: async (): Promise<RowVersion> => {
      const opened = await library.openRevisionOf(tools.ctx, { spaceId, pageId }, 'draft', shownAt);
      if (opened.opened.kind !== 'current') throw new Error(all.pages.newerFormat);
      return {
        indexed: shownAt,
        basedOn: shownAt,
        markdown: opened.opened.payload.markdown,
      };
    },
  });
  const held = editing.held ?? read.data ?? null;
  const version = held ? versionNow(held, state.own.get(pageId)) : null;
  const markdown = version ? (state.saving.get(pageId) ?? version.markdown) : null;
  const editor = markdown === null ? null : cellEditor(markdown, column.key, words, lib);
  const problem = saves.problem(pageId, column.key);
  // Not by a title checked before whom the phone trusts narrowed (#1479).
  const title = useTitleUnder(tools.ctx, editing.title, editing.trustAt) ?? all.pages.untitled;
  const label = filled(words.cellLabel, {
    column: isolated(shown(column.label)),
    page: isolated(title),
  });
  // Saved as the web's cell saves it: against the version read, under the
  // key as the page writes it, after any edit of the page still saving.
  // False when it can't be saved now: what was typed stays.
  const set = (value: PropertyValue): boolean => {
    if (!editable || !version || markdown === null) return false;
    const now = lib.readProperties(lib.splitFrontmatter(markdown).frontmatter);
    saves.edit({
      pageId,
      indexed: version.indexed,
      basedOn: version.basedOn,
      markdown,
      column: column.key,
      key: lib.cellKey(now.ok ? now.properties : [], column.key),
      value,
    });
    return true;
  };
  // Text has Save and Cancel; a second Done beside them would drop what's typed.
  const texting = editor?.kind === 'text';
  return (
    <Sheet
      title={label}
      {...(!texting && { close: words.done })}
      onClose={close}
      testID="folder-cell-sheet"
      typed
    >
      {problem && (
        <View style={styles.problem}>
          <Problem>
            {problem.kind === 'conflict'
              ? words.conflict
              : filled(words.notSaved, { message: problem.message })}
          </Problem>
          <View style={styles.buttons}>
            {problem.kind === 'conflict' && (
              <SmallButton label={words.openDraft} onPress={openDraft} />
            )}
            <SmallButton
              testID="folder-cell-dismiss"
              label={words.dismiss}
              onPress={() => saves.dismiss(pageId, column.key)}
            />
          </View>
        </View>
      )}
      {!editable && (
        <Text style={styles.muted} testID="folder-cell-held">
          {why === 'offline'
            ? all.manage.needsConnection
            : why === 'waiting'
              ? all.manage.sendsFirst
              : words.cantChange}
        </Text>
      )}
      {read.isError && read.data === undefined ? (
        <Problem>{read.error instanceof Error ? read.error.message : all.pages.failed}</Problem>
      ) : editor === null ? (
        <ActivityIndicator color={colors.primary} />
      ) : editor.kind === 'opens' ? (
        <View style={styles.fields}>
          <Text style={styles.muted}>{filled(words.opensPage, { why: editor.why })}</Text>
          <Button label={words.openDraft} onPress={openDraft} quiet />
        </View>
      ) : editor.kind === 'boolean' ? (
        <View style={styles.columnRow}>
          <Text style={styles.columnName}>{shown(column.label)}</Text>
          <Switch
            testID="folder-cell-switch"
            accessibilityLabel={label}
            value={editor.property.value === true}
            disabled={!editable}
            onValueChange={(on) => void set(on)}
          />
        </View>
      ) : editor.kind === 'list' ? (
        <ListField
          tools={tools}
          label={shown(column.label)}
          items={editor.items}
          set={(items) => set(items as PropertyValue)}
          typed={editing.typed ?? ''}
          onText={typed}
        />
      ) : (
        <TextField
          tools={tools}
          label={label}
          // What's typed, kept with the sheet, else the value as read.
          text={editing.typed ?? editor.text}
          onText={typed}
          save={(typed) => {
            const next = lib.typedValue(typed, editor.property.value);
            // Closed once saved or unchanged; kept open, with what's typed, when it can't be now.
            if (lib.sameValue(next, editor.property.value) || set(next)) close();
          }}
          cancel={close}
        />
      )}
    </Sheet>
  );
}

/** A value's text to change: Save keeps what's typed, as the web's field keeps it on Enter. */
function TextField({
  tools,
  label,
  text,
  onText,
  save,
  cancel,
}: {
  tools: PagesTools;
  label: string;
  text: string;
  onText: (text: string) => void;
  save: (typed: string) => void;
  cancel: () => void;
}) {
  const styles = useStyles();
  const words = tools.words.folderTable;
  const typed = text;
  return (
    <View style={styles.fields}>
      <TextInput
        testID="folder-cell-field"
        style={styles.field}
        value={typed}
        onChangeText={onText}
        accessibilityLabel={label}
        autoFocus
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="done"
        onSubmitEditing={() => save(typed)}
      />
      <View style={styles.buttons}>
        <Button label={words.cancel} onPress={cancel} quiet />
        <Button testID="folder-cell-save" label={words.save} onPress={() => save(typed)} />
      </View>
    </View>
  );
}

/** A list's items, each removed with its own button, and one added, as the web's list field. */
function ListField({
  tools,
  label,
  items,
  set,
  typed,
  onText,
}: {
  tools: PagesTools;
  label: string;
  items: readonly PropertyValue[];
  /** Saves the items; false when it can't now, which keeps what's typed. */
  set: (items: readonly PropertyValue[]) => boolean;
  /** What's typed in Add, kept with the sheet (`Editing.typed`). */
  typed: string;
  onText: (text: string) => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const words = tools.words.folderTable;
  const lib = tools.library.folderTable;
  const add = () => {
    if (typed.trim() === '') return;
    if (set([...items, lib.typedItem(typed, items)])) onText('');
  };
  return (
    <View style={styles.fields}>
      <View style={styles.pills}>
        {items.map((item, at) => {
          const text = shown(itemText(item));
          return (
            <View key={at} style={styles.pill}>
              <Text style={styles.pillText}>{text}</Text>
              <Pressable
                testID={`folder-cell-remove-${at}`}
                accessibilityRole="button"
                accessibilityLabel={
                  text
                    ? filled(words.removeItem, { item: isolated(text), label: isolated(label) })
                    : filled(words.removeEmpty, { label: isolated(label) })
                }
                hitSlop={8}
                onPress={() => set(items.filter((_, other) => other !== at))}
              >
                <Text style={styles.pillRemove}>×</Text>
              </Pressable>
            </View>
          );
        })}
      </View>
      <TextInput
        testID="folder-cell-add-field"
        style={styles.field}
        value={typed}
        onChangeText={onText}
        placeholder={words.addPlaceholder}
        placeholderTextColor={colors.muted}
        accessibilityLabel={filled(words.addTo, { label: isolated(label) })}
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="done"
        onSubmitEditing={add}
      />
      <Button testID="folder-cell-add" label={words.add} onPress={add} quiet />
    </View>
  );
}

const useStyles = themed((colors) => ({
  switch: {
    flexDirection: 'row',
    alignSelf: 'flex-start',
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    padding: 2,
    backgroundColor: colors.card,
  },
  switchPart: { paddingHorizontal: space.medium, paddingVertical: 6, borderRadius: 8 },
  switchOn: { backgroundColor: colors.background },
  switchLabel: { fontSize: 14, fontWeight: '700', color: colors.muted },
  switchLabelOn: { color: colors.foreground },
  wrap: { gap: space.small },
  tools: { flexDirection: 'row', justifyContent: 'flex-end' },
  status: { gap: space.small, padding: space.medium, alignItems: 'center' },
  empty: { fontSize: 15, color: colors.muted, textAlign: 'center', padding: space.large },
  muted: { fontSize: 14, lineHeight: 20, color: colors.muted },
  table: {
    flexDirection: 'row',
    backgroundColor: colors.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  titles: {
    width: TITLE_WIDTH,
    borderRightWidth: StyleSheet.hairlineWidth,
    borderRightColor: colors.border,
  },
  grow: { flex: 1 },
  row: { flexDirection: 'row' },
  head: {
    fontSize: 13,
    fontWeight: '700',
    color: colors.muted,
    backgroundColor: colors.background,
  },
  headCell: { height: 40, paddingHorizontal: space.small + 4, paddingVertical: 11 },
  cell: {
    height: ROW_HEIGHT,
    paddingHorizontal: space.small + 4,
    justifyContent: 'center',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  titleCell: { width: TITLE_WIDTH },
  valueCell: { width: CELL_WIDTH },
  pressed: { backgroundColor: colors.background },
  title: { fontSize: 15, fontWeight: '700', color: colors.foreground },
  badge: { fontSize: 12, fontWeight: '600', color: colors.muted },
  value: { fontSize: 14, color: colors.foreground },
  blank: { color: colors.muted },
  cellProblem: { fontSize: 12, color: colors.problem },
  columnRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.medium,
    paddingVertical: space.small,
  },
  columnName: { flex: 1, fontSize: 16, color: colors.foreground },
  problem: { gap: space.small },
  buttons: { flexDirection: 'row', gap: space.small, justifyContent: 'flex-end' },
  fields: { gap: space.medium },
  field: {
    paddingHorizontal: space.medium,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
    fontSize: 16,
    color: colors.foreground,
  },
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: space.small },
  pill: {
    maxWidth: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingLeft: 12,
    paddingRight: 8,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: colors.background,
  },
  // Shrinks and wraps, so a long item keeps its remove button in reach.
  pillText: { flexShrink: 1, fontSize: 14, color: colors.foreground },
  pillRemove: { fontSize: 18, color: colors.muted },
}));
