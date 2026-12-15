import { ApiError } from '@wikistow/client/api';
import { describe, expect, it } from 'vite-plus/test';
import { doneText, refusalText, restoreProblem, sameItems, trashRows } from '../src/trash.ts';
import { wordsFor } from '../src/words.ts';

const words = wordsFor('en');
const HOME = 'space-home' as never;
const WORK = 'space-work' as never;

type Entry = Parameters<typeof trashRows>[0][number];
const entry = (over: Partial<Entry>): Entry => ({
  trashId: 't1',
  spaceId: HOME,
  nodeId: 'p1' as never,
  kind: 'page',
  deletedAt: '2026-12-01T10:00:00.000Z',
  deletedBy: null,
  title: 'Beds',
  emoji: null,
  ...over,
});

// A day as the test reads it: the date alone, in UTC.
const day = (at: number) => new Date(at).toISOString().slice(0, 10);

describe('trashRows', () => {
  it('lists the space’s items only, in the server’s order, with when they go for good', () => {
    const rows = trashRows(
      [
        entry({ trashId: 'a', deletedBy: 'Sam' }),
        entry({ trashId: 'b', spaceId: WORK }),
        entry({ trashId: 'c', kind: 'folder', title: 'Seeds', emoji: '🌱' }),
      ],
      HOME,
      words,
      { days: 30, day },
    );
    expect(rows.map((row) => row.trashId)).toEqual(['a', 'c']);
    expect(rows[0]?.detail).toBe('Deleted by ⁨Sam⁩ on 2026-12-01. Kept until 2026-12-31.');
    expect(rows[1]).toMatchObject({ name: 'Seeds', emoji: '🌱', kind: 'folder', named: true });
    expect(rows[1]?.detail).toBe('Deleted on 2026-12-01. Kept until 2026-12-31.');
  });

  it('names what has no name it can show as the web does, and shows hidden characters', () => {
    const rows = trashRows(
      [
        entry({ trashId: 'a', title: null }),
        entry({ trashId: 'b', kind: 'folder', title: null }),
        entry({ trashId: 'c', title: 'Be‮ds', deletedBy: 'S​am' }),
      ],
      HOME,
      words,
      { days: 30, day },
    );
    expect(rows.map((row) => [row.name, row.named])).toEqual([
      ['A page', false],
      ['A folder', false],
      ['Be[U+202E]ds', true],
    ]);
    expect(rows[2]?.detail).toContain('S[U+200B]am');
  });
});

describe('restoreProblem', () => {
  const folder = entry({ trashId: 'f', nodeId: 'f1' as never, kind: 'folder', title: 'Shared' });
  const mismatch = (nodeIds?: string[]) =>
    new ApiError(409, 'region-mismatch', 'Restore the folder first', nodeIds ? { nodeIds } : {});

  it('names the folder to restore first, as the web does', () => {
    expect(restoreProblem(mismatch(['f1']), [folder], words)).toBe(
      'Restore “⁨Shared⁩” first: it held the shared folder this was in.',
    );
    expect(restoreProblem(mismatch(['f1']), [{ ...folder, title: null }], words)).toBe(
      words.trash.restoreFolderFirstUntitled,
    );
  });

  it('says who can see where it was changed when no folder in the trash explains it', () => {
    expect(restoreProblem(mismatch(), [folder], words)).toBe(words.trash.regionChanged);
    expect(restoreProblem(mismatch(['elsewhere']), [folder], words)).toBe(
      words.trash.regionChanged,
    );
  });

  it('leaves any other failure to the screen', () => {
    expect(restoreProblem(new ApiError(404, 'not-found', 'gone'), [folder], words)).toBeNull();
    expect(restoreProblem(new Error('no answer'), [folder], words)).toBeNull();
  });
});

describe('doneText', () => {
  it('says what was restored or deleted for good, by name where it has one', () => {
    const [named, unnamed] = trashRows(
      [entry({ trashId: 'a' }), entry({ trashId: 'b', title: null })],
      HOME,
      words,
      { days: 30, day },
    );
    expect(doneText(words, 'restored', named!)).toBe('Restored “⁨Beds⁩”.');
    expect(doneText(words, 'purged', named!)).toBe('Deleted “⁨Beds⁩” for good.');
    expect(doneText(words, 'restored', unnamed!)).toBe(words.trash.restoredUntitled);
    expect(doneText(words, 'purged', unnamed!)).toBe(words.trash.purgedUntitled);
  });
});

describe('refusalText', () => {
  it('says in the web’s words what the server refused, a restore’s own first', () => {
    const gone = new ApiError(404, 'not-found', 'gone');
    const theirs = new ApiError(403, 'forbidden', 'no');
    expect(refusalText(gone, [], words)).toBe(words.trash.notFound);
    expect(refusalText(theirs, [], words)).toBe(words.trash.forbidden);
    expect(refusalText(new ApiError(409, 'region-mismatch', 'moved'), [], words)).toBe(
      words.trash.regionChanged,
    );
    expect(refusalText(new ApiError(500, 'internal', 'down'), [], words)).toBeNull();
    expect(refusalText(new Error('no answer'), [], words)).toBeNull();
  });
});

describe('sameItems', () => {
  const rowsOf = (...ids: string[]) =>
    trashRows(
      ids.map((trashId) => entry({ trashId })),
      HOME,
      words,
      { days: 30, day },
    );

  it('holds what was shown to what is there now, whatever the order', () => {
    expect(sameItems(rowsOf('a', 'b'), rowsOf('b', 'a'))).toBe(true);
    // Another owner deleted something meanwhile: not emptied unseen.
    expect(sameItems(rowsOf('a'), rowsOf('a', 'b'))).toBe(false);
    expect(sameItems(rowsOf('a', 'b'), rowsOf('a'))).toBe(false);
    expect(sameItems(rowsOf('a'), rowsOf('c'))).toBe(false);
  });
});
