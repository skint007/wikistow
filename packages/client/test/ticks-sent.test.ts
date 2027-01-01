import { PageId, RevisionId } from '@wikistow/contracts';
import { describe, expect, it } from 'vite-plus/test';
import { reaches } from '../src/reading-changes.ts';
import { TicksSent } from '../src/ticks-sent.ts';

const id = (revision: string) => RevisionId.parse(revision);
const pageId = PageId.parse('plan');

// What the queue published of a person's ticks, as a tick made before the page heard of it goes by (#1920).
describe('ticks the queue published', () => {
  it('are the person’s own, over whichever of theirs they went', () => {
    const sent = new TicksSent();
    const first = { pageId, revisionId: id('p2'), draftHead: id('d2'), version: 5 };
    sent.add({ ...first, over: [id('p0'), id('p1')] });
    sent.add({ ...first, revisionId: id('p3'), draftHead: id('d3'), over: [id('p2')], version: 6 });
    // With one the page's own flush made since.
    const publications = sent.publications(new Map([['p3', 'p4']]));
    for (const from of ['p0', 'p1', 'p2', 'p3'])
      expect(reaches(publications, from, 'p4')).toBe(true);
    expect(reaches(publications, 'p0', 'theirs')).toBe(false);
    // Heads read before either are as the last left them; any others stand.
    const heads = { draftHead: 'd0', publishedHead: 'p0', draftChanges: true };
    const now = { draftHead: 'd3', publishedHead: 'p3', draftChanges: false };
    expect(sent.headsSince(heads)).toEqual(now);
    const theirs = { ...heads, publishedHead: 'theirs' };
    expect(sent.headsSince(theirs)).toBe(theirs);
    sent.clear();
    expect(sent.headsSince(heads)).toBe(heads);
  });

  it('leave another window’s version of the draft someone else’s, and Undo’s record as it was', () => {
    const sent = new TicksSent();
    sent.add({ pageId, revisionId: id('p1'), draftHead: id('d1'), over: [id('p0')], version: 9 });
    const own = new Map<number | null, number | null>();
    // 8 became 9 elsewhere, never through a save of this app's.
    expect(reaches(sent.saves(pageId, own), 8, null)).toBe(false);
    expect(reaches(sent.saves(pageId, own), 9, null)).toBe(true);
    expect(own.size).toBe(0);
    own.set(8, 9).set(null, 12);
    expect(reaches(sent.saves(pageId, own), 8, 12)).toBe(true);
    expect(reaches(sent.saves(pageId, own), 8, 11)).toBe(false);
  });
});
