import { describe, expect, it } from 'vite-plus/test';
import {
  changeName,
  goneKey,
  nothingLeft,
  publishTriedAgain,
  renameYours,
  stoppedAbove,
} from '../src/offline-changes.ts';
import type { QueueEntry, QueuedFolder, QueuedRename } from '../src/operations/queue.ts';

const GONE = { kind: 'gone' } as const;
const REFUSED = { kind: 'refused', message: 'Over the limit' } as const;

const metadata = (name: string) => ({ format: { major: 1, minor: 0 }, name, extensions: {} });

const folder = (
  id: string,
  parentId: string | null,
  failure: QueueEntry['failure'] = null,
): QueuedFolder =>
  ({
    kind: 'folder',
    id,
    spaceId: 's1',
    parentId,
    metadata: metadata(`Folder ${id}`),
    head: `m-${id}`,
    failure,
    at: 1,
  }) as unknown as QueuedFolder;

const newPage = (id: string, parentId: string | null, failure: QueueEntry['failure'] = null) =>
  ({
    kind: 'page',
    id,
    spaceId: 's1',
    newPage: { parentId, revisionId: `r-${id}` },
    basedOn: null,
    region: null,
    payload: { title: `Page ${id}` },
    version: 1,
    sending: null,
    picks: {},
    failure,
    at: 2,
  }) as unknown as QueueEntry;

const change = (id: string, version: number, extra: Record<string, unknown> = {}) =>
  ({
    kind: 'page',
    id,
    spaceId: 's1',
    newPage: null,
    basedOn: 'r0',
    region: null,
    payload: { title: '' },
    version,
    sending: null,
    picks: {},
    failure: null,
    at: 3,
    ...extra,
  }) as unknown as QueueEntry;

const other = (kind: 'move' | 'order' | 'delete' | 'publish' | 'rename', extra = {}) =>
  ({
    kind,
    id: 'n1',
    spaceId: 's1',
    name: 'Thing',
    failure: GONE,
    at: 4,
    ...extra,
  }) as unknown as QueueEntry;

describe('changeName', () => {
  it('names each kind as the web note does', () => {
    expect(changeName(folder('f1', null), 'Untitled')).toBe('Folder f1');
    expect(changeName(newPage('p1', null), 'Untitled')).toBe('Page p1');
    expect(changeName(change('p2', 1), 'Untitled')).toBe('Untitled');
    expect(changeName(other('move', { name: '' }), 'Untitled')).toBe('Untitled');
    expect(changeName(other('publish', { title: 'Plans' }), 'Untitled')).toBe('Plans');
    const rename = {
      kind: 'rename',
      id: 'f9',
      spaceId: 's1',
      base: { head: 'm', metadata: metadata('Old'), region: { kind: 'owner' } },
      changes: { name: 'New' },
      sending: null,
      failure: null,
      at: 5,
    } as unknown as QueueEntry;
    expect(changeName(rename, 'Untitled')).toBe('New');
  });
});

describe('goneKey and nothingLeft', () => {
  it('says a page made offline apart from a change to one', () => {
    expect(goneKey(newPage('p1', null, GONE))).toBe('newPage');
    expect(goneKey(change('p2', 1))).toBe('page');
    expect(goneKey(folder('f1', null))).toBe('folder');
  });

  it('leaves nothing to save of a move, order or publish, or a rename or delete of what is gone', () => {
    expect(nothingLeft(other('move'))).toBe(true);
    expect(nothingLeft(other('order'))).toBe(true);
    expect(nothingLeft(other('publish'))).toBe(true);
    expect(nothingLeft(other('delete'))).toBe(true);
    expect(nothingLeft(other('delete', { failure: REFUSED }))).toBe(false);
    expect(nothingLeft(other('rename', { failure: { kind: 'conflict' } }))).toBe(false);
    expect(nothingLeft(folder('f1', null, REFUSED))).toBe(false);
    expect(nothingLeft(newPage('p1', null, GONE))).toBe(false);
  });
});

describe('publishTriedAgain', () => {
  const publish = {
    kind: 'publish',
    id: 'p1',
    spaceId: 's1',
    title: 'Plans',
    draftHead: null,
    draft: { version: 2, payload: { title: 'Plans' } },
    sending: null,
    failure: { kind: 'refused', message: 'Not now' },
    at: 6,
  } as unknown as Extract<QueueEntry, { kind: 'publish' }>;

  it('offers it while what was typed after waits behind it', () => {
    expect(publishTriedAgain(publish, [change('p1', 3), publish])).toBe(true);
  });

  it('does not once that change stopped, or without one', () => {
    expect(publishTriedAgain(publish, [change('p1', 3, { failure: GONE }), publish])).toBe(false);
    expect(publishTriedAgain(publish, [publish])).toBe(false);
    expect(publishTriedAgain(publish, [change('p1', 2), publish])).toBe(false);
  });
});

describe('stoppedAbove', () => {
  const top = folder('f1', null, REFUSED);
  const inner = folder('f2', 'f1');
  const page = newPage('p1', 'f2');
  const beside = newPage('p2', null);
  const moved = { ...other('move'), failure: null, parentId: 'f1' } as unknown as QueueEntry;
  const entries = [top, inner, page, beside, moved];

  it('finds the stopped folder made offline that an item waits behind', () => {
    expect(stoppedAbove(page, entries)?.id).toBe('f1');
    expect(stoppedAbove(inner, entries)?.id).toBe('f1');
    expect(stoppedAbove(moved, entries)?.id).toBe('f1');
    expect(stoppedAbove(beside, entries)).toBeNull();
    expect(stoppedAbove(top, entries)).toBeNull();
  });

  it('finds none where the folders above are waiting, not stopped', () => {
    const waiting = [folder('f1', null), inner, page];
    expect(stoppedAbove(page, waiting)).toBeNull();
  });

  it('ends a walk on a loop', () => {
    const a = folder('a', 'b');
    const b = folder('b', 'a');
    expect(stoppedAbove(newPage('p', 'a'), [a, b])).toBeNull();
  });
});

describe('renameYours', () => {
  const rename = {
    kind: 'rename',
    id: 'f1',
    spaceId: 's1',
    base: { head: 'm1', metadata: { ...metadata('Old'), emoji: '📁' }, region: { kind: 'owner' } },
    changes: { name: 'Mine' },
    sending: null,
    failure: { kind: 'conflict' },
    at: 1,
  } as unknown as QueuedRename;
  const theirs = {
    head: 'm2',
    region: { kind: 'owner' },
    opened: { kind: 'current', metadata: { ...metadata('Theirs'), emoji: '🌲', tint: 'green' } },
  } as const;

  it('puts the changes made here on top of theirs, keeping what they changed besides', () => {
    const yours = renameYours(rename, theirs as never);
    expect(yours.opened).toMatchObject({
      kind: 'current',
      metadata: { name: 'Mine', emoji: '🌲', tint: 'green' },
    });
  });

  it('shows the folder as renamed here while theirs is unknown or in a newer format', () => {
    expect(renameYours(rename, null).opened).toMatchObject({
      metadata: { name: 'Mine', emoji: '📁' },
    });
    const newer = { ...theirs, opened: { kind: 'newer-format', format: { major: 2, minor: 0 } } };
    expect(renameYours(rename, newer as never).opened).toMatchObject({
      metadata: { name: 'Mine', emoji: '📁' },
    });
  });
});
