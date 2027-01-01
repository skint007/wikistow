import { describe, expect, it, vi } from 'vite-plus/test';
import { editsAt } from '../src/page/editor/edits-at.ts';

// Where an edit in split's visual side goes in the source beside it (#1607).

const applied = (old: string, edits: ReturnType<typeof editsAt>) =>
  edits
    .toReversed()
    .reduce((text, { from, to, insert }) => text.slice(0, from) + insert + text.slice(to), old);

describe('edits made in the visual side', () => {
  const app = 'Open the app.\n';
  const approved = 'Open the approved app.\n';

  it.each([
    ['put in before letters alike', app, approved, 18, [{ from: 9, to: 9, insert: 'approved ' }]],
    ['put in after them', app, approved, 21, [{ from: 12, to: 12, insert: 'roved app' }]],
    ['told nowhere it could be', app, approved, 2, [{ from: 12, to: 12, insert: 'roved app' }]],
    ['taken out before the same', 'go go go\n', 'go go\n', 0, [{ from: 0, to: 3, insert: '' }]],
    ['taken out after the same', 'go go go\n', 'go go\n', 5, [{ from: 5, to: 8, insert: '' }]],
    [
      'made at both ends',
      'Start here.\n',
      '**Start here.**\n',
      0,
      [
        { from: 0, to: 0, insert: '**' },
        { from: 11, to: 11, insert: '**' },
      ],
    ],
    ['nothing', app, app, 0, []],
  ])('%s', (_what, old, next, end, edits) => {
    expect(editsAt(old, next, () => [end])).toEqual(edits);
    expect(applied(old, edits)).toBe(next);
  });

  it.each([
    ['a word', app, 'Open the happy place.\n', [{ from: 9, to: 12, insert: 'happy place' }]],
    ['a line', app, 'What happened.\n', [{ from: 0, to: 12, insert: 'What happened' }]],
  ])('take %s written anew as one, whatever letters are alike', (_what, old, next, edits) => {
    expect(editsAt(old, next, () => [])).toEqual(edits);
  });

  it('asks where they were made only if they could be in several places', () => {
    const ends = vi.fn(() => []);
    editsAt(app, 'Open the app now.\n', ends);
    expect(ends).not.toHaveBeenCalled();
    editsAt(app, approved, ends);
    expect(ends).toHaveBeenCalledOnce();
  });

  it.each([
    ['put in', '**First**\n\nEnd\n', '**First**\n\n**Second**\n\nEnd\n', 19],
    ['taken out', '- a\n- b\n- c\n', '- a\n- c\n', 4],
  ])('leave whole lines %s where they are, whatever is said', (_how, old, next, end) => {
    expect(editsAt(old, next, () => [end])).toEqual(editsAt(old, next));
  });

  it.each([
    ['text that starts alike', 'Start\n\nMiddle\n\nMore\n', 'Start\n\nMore\n', 7, 15],
    ['an item that does', '- one\n- two\n- three\n', '- one\n- three\n', 6, 12],
    ['the first lines', '- one\n- two\n', '- two\n', 0, 6],
    // No whole lines: from the end of one.
    ['nothing, its last line with no break', 'Start\n\nEnd', 'Start', 5, 10],
  ])('take whole lines out as those, before %s (#1829)', (_what, old, next, from, to) => {
    expect(editsAt(old, next)).toEqual([{ from, to, insert: '' }]);
  });

  describe('in a table', () => {
    const table = '| A | B |\n| - | - |\n| x \\| y | z |\n';

    it('made wider, keep each place in its cell (#1829)', () => {
      const next = '| A      | B          |\n| ------ | ---------- |\n| x \\| y | z and more |\n';
      const edits = editsAt(table, next);
      expect(applied(table, edits)).toBe(next);
      // Right after a cell's words, each place still is.
      const moved = (at: number) =>
        edits.reduce(
          (to, edit) => (edit.to < at ? to + edit.insert.length - (edit.to - edit.from) : to),
          at,
        );
      for (const word of ['| A', 'A | B', 'y'])
        expect(next.slice(0, moved(table.indexOf(word) + word.length)).endsWith(word.at(-1)!)).toBe(
          true,
        );
    });

    it('made narrower, touch only what is in its cells', () => {
      const next = '| A | B |\n| - | - |\n| x | z |\n';
      const edits = editsAt(table, next);
      expect(applied(table, edits)).toBe(next);
      expect(edits.length).toBeGreaterThan(0);
    });

    it('keep the text exact where a blank line before it goes', () => {
      const [old, next] = ['\n| x | y |\n| z | w |', '| x  | y |\n| zz | w |'];
      expect(applied(old, editsAt(old, next))).toBe(next);
      const [was, now] = ['\n|a|b\n|c|d', 'q|a|b\n|e|d'];
      expect(applied(was, editsAt(was, now))).toBe(now);
    });

    it('never edit a CRLF line break, whichever side of it a cell’s spaces are (#1829)', () => {
      for (const [old, next] of [
        ['cat a |\r\nsort |\r\n', 'cat b | x\r\nsort | y\r\n'],
        ['cat b | x\r\nsort | y\r\n', 'cat a |\r\nsort |\r\n'],
        ['a | b\r\nc | d', 'a | bb\r\nc | dd\r\n'],
      ] as const) {
        const edits = editsAt(old, next);
        expect(applied(old, edits)).toBe(next);
        if (edits.length > 1)
          for (const { from, to, insert } of edits)
            expect(`${old.slice(from, to)}${insert}`).not.toMatch(/[\r\n]/);
      }
    });

    it.each([
      ['a row', '| A  | B |\n| -- | - |\n| x  | z |\n| ww | v |\n'],
      ['a column', '| A  | B | C |\n| -- | - | - |\n| x \\| yy | z | |\n'],
    ])('given %s more, go as one', (_what, next) => {
      const edits = editsAt(table, next);
      expect(applied(table, edits)).toBe(next);
      expect(edits).toHaveLength(1);
    });
  });

  it('take out what is around words left as they are', () => {
    expect(editsAt('**Start here.**\n', 'Start here.\n')).toEqual([
      { from: 0, to: 2, insert: '' },
      { from: 13, to: 15, insert: '' },
    ]);
  });

  it('never move into an emoji', () => {
    // Both start with the same half.
    const edits = editsAt('😀\n', '😁😀\n', () => [1, 2, 3]);
    expect(applied('😀\n', edits)).toBe('😁😀\n');
    expect(edits).toEqual(editsAt('😀\n', '😁😀\n'));
  });

  it('always gives the text it was told, wherever the edits are said to be', () => {
    let seed = 11;
    const pick = (most: number) => (seed = (seed * 16807) % 2147483647) % most;
    const text = (length: number) =>
      Array.from({ length }, () => letters[pick(letters.length)]).join('');
    let letters = 'ab \n';
    for (let run = 0; run < 6000; run++) {
      // Rows of a table too, in every other.
      letters = run % 2 ? 'ab \n' : 'a| \n|\\';
      const old = text(pick(12));
      let next = old;
      for (let i = pick(3); i >= 0; i--) {
        const at = pick(next.length + 1);
        next = next.slice(0, at) + text(pick(5)) + next.slice(at + pick(4));
      }
      const edits = editsAt(old, next, () => [pick(14), pick(14)]);
      expect(applied(old, edits), JSON.stringify({ old, next, edits })).toBe(next);
      for (const [i, edit] of edits.entries())
        expect(edit.from).toBeGreaterThanOrEqual(edits[i - 1]?.to ?? 0);
    }
  });
});
