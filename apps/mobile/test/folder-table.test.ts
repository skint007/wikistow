import {
  fieldText,
  findProperty,
  inFolderOrder,
  propertyText,
  readProperties,
  setProperty,
  shownVersion,
  splitFrontmatter,
  type searchOperations,
} from '@wikistow/client';
import { PageId, RevisionId } from '@wikistow/contracts';
import { describe, expect, it } from 'vite-plus/test';
import {
  cellEditor,
  cellText,
  FolderChoices,
  MOST_KEPT,
  sheetNow,
  tableRows,
  versionNow,
} from '../src/folder-table.ts';

const lib = {
  inFolderOrder,
  shownVersion,
  findProperty,
  readProperties,
  splitFrontmatter,
  setProperty,
  fieldText,
  propertyText,
};
const WORDS = { cantChange: 'This value can’t be changed in the table.', emptyValue: 'Empty' };

const rev = (n: number) => RevisionId.parse(`01J${String(n).padStart(23, '0')}`);
const page = (n: number) => PageId.parse(`01J00000000000000000000P${String(n).padStart(2, '0')}`);

const entry = (n: number, properties: { key: string; type: string; value: unknown }[]) =>
  ({
    pageId: page(n),
    revisionId: rev(n),
    title: `Page ${n}`,
    properties,
  }) as unknown as searchOperations.IndexedEntry;

const column = (key: string) => ({ key, label: key, hidden: false });
const NOTHING = { own: new Map(), saving: new Map() };

describe('a folder’s table on the phone', () => {
  it('lists the pages in the folder’s order, each value as the index holds it', () => {
    const entries = [
      entry(1, [{ key: 'status', type: 'text', value: 'tried' }]),
      entry(2, [{ key: 'Status', type: 'text', value: 'to try' }]),
    ];
    const rows = tableRows(entries, [page(2), page(1)], [column('status')], NOTHING, lib);
    expect(rows.map((row) => row.entry.pageId)).toEqual([page(2), page(1)]);
    // A key found as a reference finds it, whatever its case.
    expect(rows.map((row) => cellText(row.values[0], lib))).toEqual(['to try', 'tried']);
    expect(rows.every((row) => !row.own)).toBe(true);
  });

  it('shows a page’s new value while it saves, and its own write until the index takes it', () => {
    const entries = [entry(1, [{ key: 'status', type: 'text', value: 'tried' }])];
    const saving = new Map([[page(1), '---\nstatus: saving\n---\n']]);
    const [whileSaving] = tableRows(entries, [], [column('status')], { ...NOTHING, saving }, lib);
    expect(cellText(whileSaving?.values[0], lib)).toBe('saving');
    const own = new Map([
      [page(1), { over: [rev(1)], revisionId: rev(9), markdown: '---\nstatus: saved\n---\n' }],
    ]);
    const [saved] = tableRows(entries, [], [column('status')], { ...NOTHING, own }, lib);
    expect(cellText(saved?.values[0], lib)).toBe('saved');
    // Once the index holds a version the write doesn't stand in for, the index's.
    const moved = [{ ...entries[0]!, revisionId: rev(5) }] as searchOperations.IndexedEntry[];
    const [later] = tableRows(moved, [], [column('status')], { ...NOTHING, own }, lib);
    expect(cellText(later?.values[0], lib)).toBe('tried');
  });

  it('shows nothing for a page without the value, or an empty one', () => {
    expect(cellText(undefined, lib)).toBeNull();
    expect(cellText({ key: 'notes', type: 'text', value: null }, lib)).toBeNull();
    expect(cellText({ key: 'tags', type: 'list', value: ['soup', 'quick'] }, lib)).toBe(
      'soup, quick',
    );
    expect(cellText({ key: 'notes', type: 'text', value: 'Two lines\nof notes\n' }, lib)).toBe(
      'Two lines of notes',
    );
  });

  it('saves against the version a cell opened on, or the own write that stood in for it since', () => {
    const held = { indexed: rev(1), basedOn: rev(1), markdown: 'read' };
    expect(versionNow(held, undefined)).toBe(held);
    expect(versionNow(held, { over: [rev(4)], revisionId: rev(5), markdown: 'other' })).toBe(held);
    expect(versionNow(held, { over: [rev(1)], revisionId: rev(2), markdown: 'own' })).toEqual({
      indexed: rev(1),
      basedOn: rev(2),
      markdown: 'own',
    });
  });
});

describe('a table cell’s sheet', () => {
  const page =
    '---\nstatus: tried\nvegan: true\ntags: [soup, quick]\nnotes: |\n  two\n  lines\n---\nBody\n';

  it('closes once its page leaves the table, or can’t be changed here and has nothing to say', () => {
    expect(sheetNow(true, true, false)).toBe('edit');
    expect(sheetNow(true, true, true)).toBe('edit');
    // Offline, or access gone: only why the last save failed, until dismissed.
    expect(sheetNow(true, false, true)).toBe('problem');
    expect(sheetNow(true, false, false)).toBe('closed');
    // Taken away, or moved out of the folder.
    expect(sheetNow(false, true, true)).toBe('closed');
    // The index not read yet: as it is.
    expect(sheetNow(undefined, false, false)).toBe('as-is');
  });

  it('changes text, a checkbox or a list, as the web’s cell does', () => {
    expect(cellEditor(page, 'Status', WORDS, lib)).toMatchObject({ kind: 'text', text: 'tried' });
    expect(cellEditor(page, 'vegan', WORDS, lib)).toMatchObject({ kind: 'boolean' });
    expect(cellEditor(page, 'tags', WORDS, lib)).toMatchObject({
      kind: 'list',
      items: ['soup', 'quick'],
    });
  });

  it('fills a value the page hasn’t yet, as an empty one', () => {
    expect(cellEditor(page, 'servings', WORDS, lib)).toMatchObject({
      kind: 'text',
      text: '',
      property: { key: 'servings', value: null },
    });
  });

  it('opens the page for a value on more than one line, saying why', () => {
    expect(cellEditor(page, 'notes', WORDS, lib)).toMatchObject({
      kind: 'opens',
      why: WORDS.cantChange,
    });
  });

  it('opens the page for a block that doesn’t read as properties', () => {
    const editor = cellEditor('---\n- a list\n---\n', 'status', WORDS, lib);
    expect(editor.kind).toBe('opens');
    expect(editor.kind === 'opens' && editor.why).not.toBe(WORDS.cantChange);
  });
});

describe('a folder’s choice, kept on the phone', () => {
  const note = (text: string | null = null) => {
    const kept = { text };
    return {
      kept,
      note: {
        read: () => kept.text,
        write: (next: string) => void (kept.text = next),
        clear: () => void (kept.text = null),
      },
    };
  };

  it('keeps each folder’s layout and hidden columns, and reads them back', () => {
    const { kept, note: store } = note();
    const choices = new FolderChoices(store);
    choices.set('folder-a', { layout: 'table', hidden: ['tag-1'] });
    expect(new FolderChoices(store).get('folder-a')).toEqual({
      layout: 'table',
      hidden: ['tag-1'],
    });
    expect(JSON.parse(kept.text!)).toEqual({ 'folder-a': { layout: 'table', hidden: ['tag-1'] } });
  });

  it('reads anything else in the file as no choice', () => {
    const { note: store } = note('{"a": {"layout": "grid", "hidden": [1, "x"]}, "b": 4}');
    const choices = new FolderChoices(store);
    expect(choices.get('a')).toEqual({ layout: null, hidden: ['x'] });
    expect(choices.get('b')).toBeUndefined();
    expect(new FolderChoices(note('not json').note).get('a')).toBeUndefined();
  });

  it('keeps the latest folders only, the oldest going first', () => {
    const { kept, note: store } = note();
    const choices = new FolderChoices(store);
    for (let i = 0; i <= MOST_KEPT; i += 1) choices.set(`f${i}`, { layout: 'list', hidden: [] });
    choices.set('f1', { layout: 'table', hidden: [] });
    const saved = Object.keys(JSON.parse(kept.text!));
    expect(saved).toHaveLength(MOST_KEPT);
    expect(saved).not.toContain('f0');
    expect(saved.at(-1)).toBe('f1');
  });

  it('holds a choice for the session when the phone can’t write it', () => {
    const choices = new FolderChoices({
      read: () => null,
      write: () => {
        throw new Error('disk full');
      },
      clear: () => {},
    });
    choices.set('f', { layout: 'table', hidden: [] });
    expect(choices.get('f')?.layout).toBe('table');
  });
});
