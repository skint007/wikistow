import { describe, expect, it } from 'vite-plus/test';
import { dropOffered, type QueueEntry } from '../src/operations/queue.ts';

const page = (id: string, made: boolean) =>
  ({
    kind: 'page',
    id,
    spaceId: 's1',
    newPage: made ? { parentId: null, revisionId: `r-${id}` } : null,
    basedOn: made ? null : 'r0',
    region: null,
    payload: { title: 'Plans' },
    version: 1,
    sending: null,
    picks: {},
    failure: null,
    at: 1,
  }) as unknown as QueueEntry;

const move = (id: string) =>
  ({
    kind: 'move',
    id,
    node: 'page',
    spaceId: 's1',
    name: 'Plans',
    parentId: null,
    failure: null,
    at: 2,
  }) as unknown as QueueEntry;

describe('dropOffered', () => {
  it('offers to drop a change of a page the server has', () => {
    expect(dropOffered([page('p1', false)], 'p1')).toBe(true);
  });

  it('does not for a page made offline, which goes with its change anyway', () => {
    expect(dropOffered([page('p1', true)], 'p1')).toBe(false);
  });

  it('does not for another page, nor for a move of the page alone', () => {
    expect(dropOffered([page('p2', false)], 'p1')).toBe(false);
    expect(dropOffered([move('p1')], 'p1')).toBe(false);
    expect(dropOffered([], 'p1')).toBe(false);
  });
});
