import type { queueOperations } from '@wikistow/client';
import type { FolderId } from '@wikistow/contracts';
import { describe, expect, it } from 'vite-plus/test';
import { madeAbove, madeState, offeredNow, placesSign, stoppedNow } from '../src/made-places.ts';

type Entry = queueOperations.QueueEntry;

const id = (each: string) => each as FolderId;
const made = (each: string, parentId: string | null, failure: Entry['failure'] = null) =>
  ({ kind: 'folder', id: each, spaceId: 's1', parentId, failure }) as unknown as Entry;
const rename = (each: string) =>
  ({ kind: 'rename', id: each, spaceId: 's1', failure: null }) as unknown as Entry;
const REFUSED = { kind: 'refused', message: 'Over the limit.' } as const;
const move = (each: string, parentId: string | null) =>
  ({ kind: 'move', id: each, spaceId: 's1', parentId, failure: null }) as unknown as Entry;
const deleted = (each: string) =>
  ({ kind: 'delete', id: each, spaceId: 's1', failure: null }) as unknown as Entry;
const draft = (each: string, version: number) =>
  ({
    kind: 'page',
    id: each,
    spaceId: 's1',
    newPage: null,
    version,
    failure: null,
  }) as unknown as Entry;

// The server's A, with B made here in it, and C made here in B; D the server's beside A.
const folders = [
  { id: id('C'), parentId: id('B') },
  { id: id('A'), parentId: null },
  { id: id('B'), parentId: id('A') },
  { id: id('D'), parentId: null },
];

describe('madeAbove', () => {
  it('names the folders made here that each folder is in, nearest first', () => {
    const above = madeAbove(folders, madeState([made('B', 'A'), made('C', 'B')]));
    expect(above.get(id('A'))).toEqual([]);
    expect(above.get(id('B'))).toEqual(['B']);
    expect(above.get(id('C'))).toEqual(['C', 'B']);
    expect(above.get(id('D'))).toEqual([]);
  });

  it('counts only folders made here, not other changes of a folder', () => {
    const above = madeAbove(folders, madeState([rename('A'), made('C', 'B')]));
    expect(above.get(id('C'))).toEqual(['C']);
    expect(above.get(id('B'))).toEqual([]);
  });

  it('ends at a loop of parents rather than going round it', () => {
    const looped = [
      { id: id('X'), parentId: id('Y') },
      { id: id('Y'), parentId: id('X') },
    ];
    const above = madeAbove(looped, madeState([made('X', 'Y')]));
    expect(above.get(id('X'))).toContain('X');
    expect(above.get(id('Y'))).toBeDefined();
  });
});

describe('offeredNow', () => {
  it('always offers a place in no folder made here', () => {
    expect(offeredNow([], null)).toBe(true);
    expect(offeredNow([], madeState([]))).toBe(true);
  });

  it('offers one in folders made here only while each still waits, by the newest read', () => {
    const chain = [id('C'), id('B')];
    expect(offeredNow(chain, null)).toBe(false);
    expect(offeredNow(chain, madeState([made('B', 'A'), made('C', 'B')]))).toBe(true);
    // Its parent stopped: what was made in it would wait behind it.
    expect(offeredNow(chain, madeState([made('B', 'A', REFUSED), made('C', 'B')]))).toBe(false);
    // Its parent discarded, or sent, since the places were loaded: not offered
    // from the list drawn before; the places load again.
    expect(offeredNow(chain, madeState([made('C', 'B')]))).toBe(false);
  });
});

describe('stoppedNow', () => {
  it('lets a chosen place go only where a folder it is in stopped', () => {
    const chain = [id('C'), id('B')];
    expect(stoppedNow(chain, madeState([made('B', 'A', REFUSED), made('C', 'B')]))).toBe(true);
    expect(stoppedNow(chain, madeState([made('C', 'B')]))).toBe(false);
    expect(stoppedNow(chain, null)).toBe(false);
    expect(stoppedNow([], madeState([made('B', 'A', REFUSED)]))).toBe(false);
  });
});

describe('madeState', () => {
  it('holds back a folder made here that was moved since, until the server places it', () => {
    const state = madeState([made('B', 'A'), move('B', 'D')]);
    expect(state.get('B')).toBe('moving');
    expect(offeredNow([id('B')], state)).toBe(false);
    expect(
      offeredNow([id('C'), id('B')], madeState([made('B', 'A'), made('C', 'B'), move('B', 'D')])),
    ).toBe(false);
  });
});

describe('placesSign', () => {
  it('is alike for reads that differ only in what places don’t depend on', () => {
    const before = [made('B', 'A'), draft('p1', 1)];
    expect(placesSign([made('B', 'A'), draft('p1', 2)])).toBe(placesSign(before));
  });

  it('changes with a folder made, stopped or gone, a move or a delete', () => {
    const base = placesSign([made('B', 'A')]);
    expect(placesSign([])).not.toBe(base);
    expect(placesSign([made('B', 'A', REFUSED)])).not.toBe(base);
    expect(placesSign([made('B', 'A'), move('B', 'D')])).not.toBe(base);
    expect(placesSign([made('B', 'A'), deleted('A')])).not.toBe(base);
  });
});
