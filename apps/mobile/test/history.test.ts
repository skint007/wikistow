import { describe, expect, it } from 'vite-plus/test';
import { changeLabel, historyLines, publisherName, type Version } from '../src/history.ts';
import { wordsFor } from '../src/words.ts';

const words = wordsFor('en');

describe('what a change while reading says', () => {
  it('names its clauses in order, the first with its capital', () => {
    expect(changeLabel(words, { ticked: 3, unticked: 1, properties: ['servings'] })).toBe(
      'Ticked 3, unticked 1, changed servings',
    );
    expect(changeLabel(words, { ticked: 0, unticked: 2, properties: [] })).toBe('Unticked 2');
    expect(changeLabel(words, { ticked: 0, unticked: 0, properties: ['a', 'b'] })).toBe(
      'Changed a and b',
    );
  });

  it('counts the properties past three, and says a change it can’t name', () => {
    expect(changeLabel(words, { ticked: 0, unticked: 0, properties: ['a', 'b', 'c', 'd'] })).toBe(
      'Changed a, b, c and 1 more',
    );
    expect(changeLabel(words, { ticked: 0, unticked: 0, properties: [] })).toBe(
      'Changed while reading',
    );
  });

  it('says counts with no plural in every language', () => {
    const ru = wordsFor('ru');
    expect(changeLabel(ru, { ticked: 1, unticked: 5, properties: [] })).toBe(
      'Отмечено: 1, снято отметок: 5',
    );
  });
});

describe('who published a version', () => {
  const names = {
    ownAgent: (id: string) => (id === 'mine' ? 'Helper' : null),
    contact: (id: string) => (id === 'rita' ? 'Rita' : null),
    shown: (text: string) => `[${text}]`,
  };
  const by = (publisher: Partial<Version['publisher']>) =>
    publisherName(
      words,
      {
        publisher: {
          identityId: 'x',
          name: null,
          agentName: null,
          personId: null,
          ...publisher,
        },
      },
      names,
    );

  it('names a person as the server does, or as Someone', () => {
    expect(by({ name: 'Sam' })).toBe('[Sam]');
    expect(by({})).toBe('Someone');
  });

  it('names this person’s agent by their own name for it', () => {
    expect(by({ identityId: 'mine', agentName: 'Server says', personId: 'me' as never })).toBe(
      '[Helper] (for you)',
    );
  });

  it('quotes another’s agent as the server names it, for its person as this person names them', () => {
    expect(by({ agentName: 'Bot', name: 'Rita R', personId: 'rita' as never })).toBe(
      '“[Bot]” (for [Rita])',
    );
    expect(by({ agentName: 'Bot', name: 'Rita R', personId: 'other' as never })).toBe(
      '“[Bot]” (for “[Rita R]”)',
    );
    expect(by({ agentName: 'Bot' })).toBe('“[Bot]” (for someone)');
  });
});

describe('the lines History draws', () => {
  const version = (seq: number, who = 'sam'): Version =>
    ({
      revisionId: `v${seq}`,
      publishedSeq: seq,
      publishedAt: '2026-12-15T10:00:00.000Z',
      basedOn: null,
      publisher: { identityId: who, name: who, agentName: null, personId: null },
    }) as never;
  // Newest first: 5, 4 and 3 changes while reading by Sam, 2 an ordinary publish, 1 Rita's.
  const shown = [version(5), version(4), version(3), version(2), version(1, 'rita')];
  const changed = new Set(['v5', 'v4', 'v3']);
  const changeOf = (each: Version) =>
    changed.has(each.revisionId) ? { ticked: 1, unticked: 0, properties: [] } : null;
  const seqs = (lines: ReturnType<typeof historyLines>) =>
    lines.map((line) => (line.kind === 'version' ? line.version.publishedSeq : 'readers'));

  it('folds a run of changes while reading by one publisher into its newest', () => {
    const lines = historyLines({
      shown,
      changeOf,
      showing: null,
      readersFrom: null,
      unfolded: new Set(),
    });
    expect(seqs(lines)).toEqual([5, 2, 1]);
    expect(lines[0]).toMatchObject({ current: true, fold: { earlier: 2, open: false } });
  });

  it('shows a run whole once asked, or while one of its earlier versions shows', () => {
    const asked = historyLines({
      shown,
      changeOf,
      showing: null,
      readersFrom: null,
      unfolded: new Set(['v5' as never]),
    });
    expect(seqs(asked)).toEqual([5, 4, 3, 2, 1]);
    expect(asked[0]).toMatchObject({ fold: { earlier: 2, open: true } });
    const viewing = historyLines({
      shown,
      changeOf,
      showing: 'v4' as never,
      readersFrom: null,
      unfolded: new Set(),
    });
    expect(seqs(viewing)).toEqual([5, 4, 3, 2, 1]);
    // Never folded away, so no Hide.
    expect(viewing[0]).toMatchObject({ current: false, fold: null });
    expect(viewing[1]).toMatchObject({ current: true });
  });

  it('marks where readers’ history starts, out of any run', () => {
    const lines = historyLines({
      shown,
      changeOf,
      showing: null,
      readersFrom: 4,
      unfolded: new Set(),
    });
    expect(seqs(lines)).toEqual([5, 4, 'readers', 3, 2, 1]);
  });
});
