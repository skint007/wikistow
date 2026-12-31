import { RevisionId } from '@wikistow/contracts';
import { describe, expect, it } from 'vite-plus/test';
import {
  headsSince,
  ownPublications,
  ownSaves,
  reaches,
  savedHere,
  ticksPublished,
  wasPublished,
} from '../src/own-moves.ts';

const id = (revision: string) => RevisionId.parse(revision);

// What the queue published of a person's ticks, as a tick made before the page heard of it goes by (#1920).
describe('ticks the queue published', () => {
  it('are the person’s own, over whichever of theirs they went', () => {
    const pageId = 'own-over';
    ticksPublished({
      pageId,
      revisionId: id('o2'),
      draftHead: id('od2'),
      over: [id('o0'), id('o1')],
      version: 5,
    });
    ticksPublished({
      pageId,
      revisionId: id('o3'),
      draftHead: id('od3'),
      over: [id('o2')],
      version: 6,
    });
    for (const from of ['o0', 'o1', 'o2'])
      expect(reaches<string>(ownPublications(pageId), from, 'o3')).toBe(true);
    expect(reaches<string>(ownPublications(pageId), 'o0', 'theirs')).toBe(false);
    // Heads read before either are as the last left them; any others stand.
    const heads = { draftHead: 'od0', publishedHead: 'o0', draftChanges: true };
    expect(headsSince(heads)).toEqual({
      draftHead: 'od3',
      publishedHead: 'o3',
      draftChanges: false,
    });
    const theirs = { ...heads, publishedHead: 'theirs' };
    expect(headsSince(theirs)).toBe(theirs);
  });

  it('are never taken for ticks taken back, as Undo asks', () => {
    const pageId = 'own-undo';
    ticksPublished({
      pageId,
      revisionId: id('u1'),
      draftHead: id('ud1'),
      over: [id('u0')],
      version: 7,
    });
    expect(wasPublished(pageId, 7)).toBe(true);
    expect(savedHere(pageId, 7, null)).toBe(true);
    expect(reaches(ownSaves(pageId), 7, null)).toBe(false);
  });

  it('leave another window’s version of the draft someone else’s', () => {
    const pageId = 'own-window';
    ticksPublished({
      pageId,
      revisionId: id('w1'),
      draftHead: id('wd1'),
      over: [id('w0')],
      version: 9,
    });
    // 8 became 9 elsewhere, never through a save of this app's.
    expect(savedHere(pageId, 8, null)).toBe(false);
    ownSaves(pageId).set(8, 9);
    ownSaves(pageId).set(null, 12);
    expect(savedHere(pageId, 8, 12)).toBe(true);
    expect(savedHere(pageId, 8, 11)).toBe(false);
  });
});
