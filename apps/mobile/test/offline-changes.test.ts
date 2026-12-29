import {
  changeName,
  goneKey,
  lostWords,
  nothingLeft,
  publishTriedAgain,
  REFUSED_KEY,
  renameYours,
  stoppedAbove,
  stoppedWhy,
  type Lost,
  type queueOperations,
} from '@wikistow/client';
import { describe, expect, it } from 'vite-plus/test';
import {
  changeRows as rowsOf,
  lostText,
  pageStopped,
  stoppedCount,
} from '../src/offline-changes.ts';
import { wordsFor } from '../src/words.ts';

type Entry = queueOperations.QueueEntry;

const words = wordsFor('en');
const rules = {
  changeName,
  goneKey,
  lostWords,
  nothingLeft,
  publishTriedAgain,
  REFUSED_KEY,
  renameYours,
  stoppedAbove,
  stoppedWhy,
};
const changeRows = (shownIn: typeof words, entries: Entry[]) => rowsOf(rules, shownIn, entries);
const GONE = { kind: 'gone' } as const;
const REFUSED = { kind: 'refused', message: 'Over the limit.' } as const;

const folder = (id: string, parentId: string | null, failure: Entry['failure'] = null) =>
  ({
    kind: 'folder',
    id,
    spaceId: 's1',
    parentId,
    metadata: { format: { major: 1, minor: 0 }, name: `Folder ${id}`, extensions: {} },
    head: `m-${id}`,
    failure,
    at: 1,
  }) as unknown as queueOperations.QueuedFolder;

const page = (
  id: string,
  {
    parentId,
    made = false,
    failure = null,
  }: { parentId?: string | null; made?: boolean; failure?: Entry['failure'] } = {},
) =>
  ({
    kind: 'page',
    id,
    spaceId: 's1',
    newPage: made ? { parentId: parentId ?? null, revisionId: `r-${id}` } : null,
    basedOn: made ? null : 'r0',
    region: null,
    payload: { title: `Page ${id}` },
    version: 1,
    sending: null,
    picks: {},
    failure,
    at: 2,
  }) as unknown as Entry;

const other = (
  kind: 'move' | 'order' | 'delete' | 'publish',
  failure: Entry['failure'],
  extra = {},
) =>
  ({
    kind,
    id: `${kind}-1`,
    spaceId: 's1',
    name: 'Thing',
    title: 'Thing',
    failure,
    at: 3,
    ...extra,
  }) as unknown as Entry;

const row = (entries: Entry[], id: string) => {
  const found = changeRows(words, entries).find((each) => each.entry.id === id);
  if (!found) throw new Error(`No row for ${id}`);
  return found;
};

describe('changeRows', () => {
  it('lists every kind of change in the order made', () => {
    const entries = [folder('f1', null), page('p1'), other('move', null), other('order', null)];
    expect(changeRows(words, entries).map((each) => each.kind)).toEqual([
      words.offlineChanges.kindFolder,
      null,
      words.offlineChanges.kindMove,
      words.offlineChanges.kindOrder,
    ]);
  });

  it('offers nothing to drop of a change still waiting, but a page keeps Copy text', () => {
    const entries = [folder('f1', null), page('p1')];
    expect(row(entries, 'f1')).toMatchObject({
      said: words.edit.notSentYet,
      stopped: false,
      choices: [],
    });
    expect(row(entries, 'p1').choices).toEqual(['copyText']);
  });

  it('offers a stopped folder Try again and Discard, with the server’s reason', () => {
    const entries = [folder('f1', null, REFUSED), page('p1', { parentId: 'f1', made: true })];
    expect(row(entries, 'f1')).toMatchObject({
      said: `${words.offlineChanges.refusedSaved} Over the limit.`,
      stopped: true,
      choices: ['tryAgain', 'discard'],
    });
  });

  it('offers a folder made here inside itself Move to…, in this language, not Try again (#1547)', () => {
    // The queue's own reason, in English, as it keeps it.
    const message =
      'This folder and one in it were moved into each other on this device, so neither can be sent. Move this one to another folder.';
    const entries = [folder('f1', 'f2', { kind: 'refused', message }), folder('f2', 'f1')];
    expect(row(entries, 'f1')).toMatchObject({
      said: words.offlineChanges.whyInLoop,
      choices: ['moveOut', 'discard'],
    });
    expect(row(entries, 'f2').waitsFor).toContain('Folder f1');
    const german = wordsFor('de');
    const [first] = changeRows(german, entries);
    expect(first?.said).toBe(german.offlineChanges.whyInLoop);
    expect(german.offlineChanges.whyInLoop).not.toBe(words.offlineChanges.whyInLoop);
  });

  it('says in this language that a folder’s delete stopped for what is still in it (#1535)', () => {
    const message =
      'This folder wasn’t deleted: something you moved out of it is still inside, as that move didn’t go. Move it out again, then try again, or delete the folder again to delete it with what is inside.';
    const entries = [other('delete', { kind: 'refused', message })];
    expect(row(entries, 'delete-1')).toMatchObject({
      said: words.offlineChanges.whyStillInside,
      choices: ['tryAgain', 'discard'],
    });
    const german = wordsFor('de');
    expect(changeRows(german, entries)[0]?.said).toBe(german.offlineChanges.whyStillInside);
    const may =
      'This folder wasn’t deleted: something you moved offline didn’t go, and may still be inside. Look inside first: Try again deletes the folder with what is inside.';
    const dismissed = [other('delete', { kind: 'refused', message: may })];
    expect(row(dismissed, 'delete-1').said).toBe(words.offlineChanges.whyMayBeInside);
  });

  it('says what waits behind a stopped folder', () => {
    const entries = [folder('f1', null, REFUSED), page('p1', { parentId: 'f1', made: true })];
    expect(row(entries, 'p1').waitsFor).toBe(
      'Waits for “\u2068Folder f1\u2069”, whose change stopped.',
    );
    expect(row(entries, 'f1').waitsFor).toBeNull();
  });

  it('only tells of a stopped move, order or delete of what is gone', () => {
    for (const kind of ['move', 'order', 'delete'] as const) {
      expect(row([other(kind, GONE)], `${kind}-1`).choices).toEqual(['ok']);
    }
    expect(row([other('move', GONE)], 'move-1').said).toBe(words.offlineChanges.goneMove);
    expect(row([other('delete', REFUSED)], 'delete-1').choices).toEqual(['tryAgain', 'discard']);
  });

  it('offers a rename someone else changed meanwhile Yours or Theirs, as the web does', () => {
    const rename = {
      kind: 'rename',
      id: 'f9',
      spaceId: 's1',
      base: {
        head: 'm',
        metadata: { format: { major: 1, minor: 0 }, name: 'Old', extensions: {} },
        region: { kind: 'owner' },
      },
      changes: { name: 'New' },
      sending: null,
      failure: { kind: 'conflict' },
      at: 5,
    } as unknown as Entry;
    expect(row([rename], 'f9')).toMatchObject({
      name: 'New',
      kind: words.offlineChanges.kindRename,
      said: words.offlineChanges.renamedChoose,
      choices: ['yours', 'theirs'],
    });
  });

  it('says a change of a folder’s look alone as such, not as a rename', () => {
    const look = {
      kind: 'rename',
      id: 'f8',
      spaceId: 's1',
      base: {
        head: 'm',
        metadata: { format: { major: 1, minor: 0 }, name: 'Garden', extensions: {} },
        region: { kind: 'owner' },
      },
      changes: { emoji: '🌻', tint: 'yellow' },
      sending: null,
      failure: null,
      at: 5,
    } as unknown as Entry;
    expect(row([look], 'f8')).toMatchObject({
      name: 'Garden',
      kind: words.offlineChanges.kindLook,
    });
  });

  it('says a page the server has, gone, as its editor does', () => {
    expect(row([page('p1', { failure: GONE })], 'p1').said).toBe(words.edit.goneWhileAway);
  });

  it('offers a stopped publish Try again only while what was typed after waits behind it', () => {
    const publish = other('publish', REFUSED, {
      id: 'p1',
      draftHead: null,
      draft: { version: 0, payload: { title: 'Thing' } },
      sending: null,
    });
    expect(row([page('p1'), publish], 'p1').choices).toEqual(['copyText']);
    const rows = changeRows(words, [page('p1'), publish]);
    expect(rows.find((each) => each.entry.kind === 'publish')?.choices).toEqual([
      'tryPublishAgain',
      'ok',
    ]);
    expect(row([publish], 'p1').choices).toEqual(['ok']);
  });

  it('keeps a page’s choices as its editor’s: none to try again where someone saved first', () => {
    expect(row([page('p1', { failure: { kind: 'conflict' } })], 'p1').choices).toEqual([
      // To the editor, whose Merge… settles it, as the web's note links there (#1728).
      'openDraft',
      'copyText',
      'discard',
    ]);
    expect(row([page('p1', { failure: GONE })], 'p1').choices).toEqual([
      'tryAgain',
      'saveAsNew',
      'copyText',
      'discard',
    ]);
    expect(row([page('p1', { made: true, failure: GONE })], 'p1').said).toBe(
      words.offlineChanges.goneNewPage,
    );
  });
});

describe('what waits for the person to choose (#1728)', () => {
  const CONFLICT = { kind: 'conflict' } as const;

  it('counts only what stopped, whatever its kind', () => {
    const entries = [
      page('p1'),
      page('p2', { failure: CONFLICT }),
      folder('f1', null, REFUSED),
      other('move', null),
      other('publish', GONE),
    ];
    expect(stoppedCount(entries)).toBe(3);
    expect(stoppedCount([page('p1'), other('move', null)])).toBe(0);
  });

  it('gives the page its text’s change before another, and leaves a Publish to its own note', () => {
    const text = page('p1', { failure: CONFLICT });
    const moved = other('move', REFUSED);
    expect(pageStopped([moved, text])).toBe(text);
    expect(pageStopped([page('p1'), moved])).toBe(moved);
    expect(pageStopped([page('p1'), other('publish', REFUSED)])).toBeNull();
  });
});

describe('what this phone went on without (#1613)', () => {
  // Without the marks that keep a name's direction apart (`isolated`).
  const said = (what: Lost['what']) =>
    lostText(rules, words, { item: 'x', at: 1, what }).replaceAll(/[\u2066-\u2069]/g, '');

  it('says as much as the phone can tell', () => {
    expect(said({ kind: 'change', change: { kind: 'page', name: 'Lisbon' } })).toBe(
      'What you wrote offline in “Lisbon”.',
    );
    expect(said({ kind: 'change', change: { kind: 'move', name: '' } })).toContain(
      'Moving “Untitled”',
    );
    expect(said({ kind: 'change', change: { kind: 'move', name: null } })).toContain(
      'Moving a page or folder.',
    );
    expect(said({ kind: 'change', change: null })).toContain('can’t tell which page or folder');
    expect(said({ kind: 'file', name: 'map.png', page: 'Lisbon' })).toBe(
      'The file “map.png”, which you added offline to “Lisbon”.',
    );
    expect(said({ kind: 'pages' })).toContain('The pages kept for offline use');
  });
});
