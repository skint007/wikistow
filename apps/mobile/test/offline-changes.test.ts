import type { queueOperations } from '@wikistow/client';
import { describe, expect, it } from 'vite-plus/test';
import { changeRows, discardStrands } from '../src/offline-changes.ts';
import { wordsFor } from '../src/words.ts';

type Entry = queueOperations.QueueEntry;

const words = wordsFor('en');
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

  it('says what waits behind a stopped folder', () => {
    const entries = [folder('f1', null, REFUSED), page('p1', { parentId: 'f1', made: true })];
    expect(row(entries, 'p1').waitsFor).toBe(
      'Waits for “\u2068Folder f1\u2069”, which wasn’t made.',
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

describe('discardStrands', () => {
  it('holds only where something was made in the folder here', () => {
    const top = folder('f1', null, REFUSED);
    expect(discardStrands(top, [top])).toBe(false);
    expect(discardStrands(top, [top, page('p1', { parentId: 'f1', made: true })])).toBe(true);
    expect(discardStrands(top, [top, page('p1', { parentId: null, made: true })])).toBe(false);
  });
});
