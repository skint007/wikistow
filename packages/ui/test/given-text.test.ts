import { describe, expect, it, vi } from 'vite-plus/test';
import { GivenText } from '../src/page/editor/given-text.ts';

// What the person writes in the visual editor while text it's to be given
// is checked, merged into that text by block (#1602).

const LONG = 'From the session, long';
/** `written` in an editor that showed `shown`, merged into `given`. */
const merged = (shown: string, written: string, given: string) => {
  const text = new GivenText(given, shown);
  expect(text.text).toBe(given);
  text.write(written);
  // Said again, it isn't written twice.
  expect(text.write(written)).toBe(false);
  return text.text;
};

describe('text given, and what is written meanwhile', () => {
  it.each([
    [
      'at a line’s end',
      'Start\n\nEnd\n',
      'Start!\n\nEnd\n',
      `Start\n\n${LONG}\n\nEnd\n`,
      `Start!\n\n${LONG}\n\nEnd\n`,
    ],
    [
      'at both ends',
      'Start\n\nEnd\n',
      'XStart\n\nEndY\n',
      `Start\n\n${LONG}\n\nEnd\n`,
      `XStart\n\n${LONG}\n\nEndY\n`,
    ],
    [
      'at the end of a page with no last line break',
      'Start',
      'Start!',
      `Start\n\n${LONG}`,
      `Start!\n\n${LONG}`,
    ],
    [
      'beside a code block given at the end',
      'Start',
      'Start!',
      'Start\n\n```\ncode\n```',
      'Start!\n\n```\ncode\n```',
    ],
    [
      'in a paragraph with more given after',
      'Start\n\nEnd\n',
      'Start!\n\nEnd\n',
      'Start of it\n\nEnd\n',
      'Start! of it\n\nEnd\n',
    ],
    [
      'in a paragraph with more given before',
      'the end\n',
      'the end!\n',
      'This is the end\n',
      'This is the end!\n',
    ],
    [
      'as a new paragraph',
      'Start\n\nEnd\n',
      'Start\n\nnew\n\nEnd\n',
      'Start of it\n\nEnd\n',
      'Start of it\n\nnew\n\nEnd\n',
    ],
    [
      'as a new list item',
      '- a\n- b\n',
      '- a\n- c\n- b\n',
      '- a\n- b more\n',
      '- a\n- c\n- b more\n',
    ],
    ['over what was taken out', 'A\n\nMine\n', 'A\n\nZ\n', 'A\n', 'A\n\nZ\n'],
    [
      'in a paragraph given more, and others after it',
      'Start\n\nEnd\n',
      'Start!\n\nEnd\n',
      `Start of it\n\n${LONG}\n\nEnd\n`,
      `Start! of it\n\n${LONG}\n\nEnd\n`,
    ],
  ])('keeps what is written %s', (_where, shown, written, given, both) => {
    expect(merged(shown, written, given)).toBe(both);
  });

  const OLD = 'The cat sat on the mat.';
  const NEW = 'A dog stood by the old door, and then it left.';
  it.each([
    ['typed over', 'Z\n', `${NEW}\n\nZ\n\n${LONG}\n`],
    ['taken out', '', `${NEW}\n\n${LONG}\n`],
    [
      'typed in',
      `${OLD.replace('cat', 'cart')}\n`,
      `${NEW}\n\n${OLD.replace('cat', 'cart')}\n\n${LONG}\n`,
    ],
  ])('leaves a paragraph given anew whole, the old one %s', (_how, written, both) => {
    // With another after it, so each is told from what was added.
    const [shown, given] = [`${OLD}\n\nEnd\n`, `${NEW}\n\nEnd\n`];
    const end = (page: string) => (page === '' ? 'End\n' : `${page}\nEnd\n`);
    expect(merged(shown, end(written), given)).toBe(both.replace(`\n\n${LONG}\n`, '\n\nEnd\n'));
  });

  it.each([
    ['a line', `${LONG}\n`, `${LONG}\n\nabc\n`],
    ['a line with no line break', LONG, `${LONG}\n\nabc`],
    ['a code block', '```\ncode\n```\n', '```\ncode\n```\n\nabc\n'],
  ])('puts what is typed key by key into an empty page after %s given', (_what, given, both) => {
    const text = new GivenText(given, '');
    for (const typed of ['a', 'ab', 'abc']) text.write(typed);
    expect(text.text).toBe(both);
  });

  // What the review of merging by letters and words found broken (#1813).
  it.each([
    [
      'an item, those after it starting alike',
      '1. cat sat\n2. cow ran\n',
      '1. cow ran\n',
      '1. cat sat down\n2. cow ran\n',
      ['cat sat down', 'cow ran'],
    ],
    [
      'an item both took out',
      '1. tea ran red\n2. ten men\n',
      '1. ten men\n',
      '1. ten men\n',
      ['1. ten men'],
    ],
    [
      'an item given anew before the next',
      '1. sat\n2. the sat ten\n',
      '1. sat\n2. tea big\n3. the sat ten\n',
      '1. sat\n',
      ['1. sat', 'tea big'],
    ],
    [
      'a paragraph before a rule',
      'Old text here.\n\n---\n\nEnd\n',
      '---\n\nEnd\n',
      'Old text here, more.\n\n---\n\nEnd\n',
      ['Old text here, more.\n\n---\n'],
    ],
    [
      'a paragraph before a code block',
      'Old text.\n\n```\ncode\n```\n\nEnd\n',
      '```\ncode\n```\n\nEnd\n',
      'New start. Old text.\n\n```\ncode\n```\n\nEnd\n',
      ['New start. Old text.\n\n```\ncode\n```\n\nEnd\n'],
    ],
    [
      'a code block put in before a paragraph',
      'Old text.\n',
      '```\ncode\n```\n\nOld text.\n',
      'New start. Old text.\n',
      ['```\ncode\n```\n', 'New start. Old text.\n'],
    ],
    [
      'words typed where a table is given',
      'Old text.\n\nEnd\n',
      'Hi Old text.\n\nEnd\n',
      '| Name | Role |\n| --- | --- |\n| Ann | Dev |\n\nEnd\n',
      ['| Name | Role |\n| --- | --- |\n| Ann | Dev |\n', 'Hi Old text.\n'],
    ],
    [
      'a list item that is gone',
      '- a\n- b\n- c\n',
      '- a\n- bX\n- c\n',
      '- a\n- c\n',
      ['- a\n', 'bX\n', '- c\n'],
    ],
  ])('keeps the blocks around whole: %s', (_what, shown, written, given, parts) => {
    const page = merged(shown, written, given);
    for (const part of parts) expect(page).toContain(part);
  });

  it('keeps a table a table, its columns made wider on both sides', () => {
    const page = merged(
      '| Name | Role |\n| ---- | ---- |\n| Ann  | Dev  |\n| Bob  | Ops  |\n',
      '| Name      | Role |\n| --------- | ---- |\n| Ann Marie | Dev  |\n| Bob       | Ops  |\n',
      '| Name | Role      |\n| ---- | --------- |\n| Ann  | Dev       |\n| Bob  | Operators |\n',
    );
    expect(page.match(/^\| -+ +\| -+ +\|$/gm)).toHaveLength(1);
    expect(page).toContain('Ann Marie');
    expect(page).toContain('Operators');
    expect(page.trimEnd().split('\n')).toHaveLength(4);
  });

  it.each([
    ['ticked in both', '- [ ] one\n', '- [x] one\n', '- [x] one\n', '- [x] one\n'],
    ['unticked in both', '- [x] one\n', '- [ ] one\n', '- [ ] one\n', '- [ ] one\n'],
    [
      'ticked, its words changed',
      '- [ ] one\n',
      '- [x] one\n',
      '- [ ] one more\n',
      '- [x] one more\n',
    ],
  ])('keeps a task a task, %s', (_how, shown, written, given, both) => {
    expect(merged(shown, written, given)).toBe(both);
  });

  it('writes in the line breaks of the text given', () => {
    expect(merged('One\r\n', 'One!\r\n', 'One\n\nTwo\n')).toBe('One!\n\nTwo\n');
    expect(merged('One\n\nTwo\n', 'One\n\nnew\n\nTwo\n', 'One\r\n\r\nTwo more\r\n')).toBe(
      'One\r\n\r\nnew\r\n\r\nTwo more\r\n',
    );
  });

  it('merges only the stretch written in, on a long page', () => {
    const lines = Array.from({ length: 4_000 }, (_, i) => `Paragraph number ${i} of a long page.`);
    const shown = `${lines.join('\n\n')}\n`;
    const given = `${lines.map((line, i) => (i % 3 ? line : `${line} More.`)).join('\n\n')}\n`;
    const text = new GivenText(given, shown);
    const blocks = vi.spyOn(JSON, 'stringify');
    text.write(shown.replace('number 2001 of', 'number 2001, typed, of'));
    // A block's key is worked out for each block read.
    expect(blocks.mock.calls.length).toBeLessThan(40);
    blocks.mockRestore();
    // Paragraph 2001 is one given more words.
    expect(text.text).toBe(given.replace('number 2001 of', 'number 2001, typed, of'));
  });

  it('merges into text given after it', () => {
    const text = new GivenText('One\n\nTwo\n', 'One\n');
    text.write('One!\n');
    const next = text.replaced('One!\n\nTwo more\n');
    expect(next.write('One!\n')).toBe(false);
    next.write('One!?\n');
    expect(next.text).toBe('One!?\n\nTwo more\n');
  });

  it('writes nothing while the editor is being made', () => {
    const text = new GivenText('One\n', null);
    expect(text.unshown).toBe(true);
    expect(text.write('Two\n')).toBe(false);
    text.shows('One\n');
    text.write('One!\n');
    expect(text.text).toBe('One!\n');
  });

  it('says whether the lines shown are all there still', () => {
    const shown = 'A\n\nMine\n\nYours 1\n\nLast\n';
    const text = new GivenText('A more\n\nMine\n\nYours 2\n\nnew\n\nLast\n', shown);
    const keeps = (part: string) =>
      text.keeps(shown, shown.indexOf(part), shown.indexOf(part) + part.length);
    expect(keeps('Mine')).toBe(true);
    expect(keeps('A')).toBe(false);
    expect(keeps('Yours')).toBe(false);
    expect(keeps('Last')).toBe(true);
    expect(keeps('Mine\n\nYours')).toBe(false);
  });

  describe('whatever is written and given', () => {
    let seed = 5;
    const next = (most: number) => (seed = (seed * 16807) % 2147483647) % most;
    // Words that start and end alike, so letters could be taken for others.
    const words = ['the', 'cat', 'then', 'at', 'a', 'mat', 'he', 'ate', 'tea', 'ten'];
    const line = () => Array.from({ length: 1 + next(4) }, () => words[next(10)]).join(' ');
    type Unit = { kind: 'text' | 'items' | 'numbers' | 'table' | 'code'; lines: string[] };
    const unit = (): Unit => ({
      kind: (['text', 'items', 'numbers', 'table', 'code'] as const)[next(5)] ?? 'text',
      lines: Array.from({ length: 1 + next(3) }, line),
    });
    const write = ({ kind, lines }: Unit) => {
      if (kind === 'items') return lines.map((each) => `- ${each}\n`).join('');
      if (kind === 'numbers') return lines.map((each, i) => `${i + 1}. ${each}\n`).join('');
      if (kind === 'code') return `\`\`\`\n${lines.join('\n')}\n\`\`\`\n`;
      if (kind === 'text') return `${lines[0]}\n`;
      const wide = Math.max(...lines.map((each) => each.length), 3);
      const row = (each: string) => `| ${each.padEnd(wide)} |\n`;
      return row('H') + row('-'.repeat(wide)) + lines.map(row).join('');
    };
    const page = (units: readonly Unit[]) => units.map(write).join('\n');
    /** `units` with a few changes, each word put in `marked` as no other is. */
    const changed = (units: readonly Unit[], marked: () => string) => {
      const out = units.map((each) => ({ ...each, lines: [...each.lines] }));
      for (let i = 1 + next(3); i > 0; i--) {
        const at = next(out.length);
        const one = out[at];
        const k = next(one?.lines.length || 1);
        const now = one?.lines[k] ?? '';
        const what = next(5);
        if (!one) out.push({ kind: 'text', lines: [marked()] });
        else if (what === 0) out.splice(at, 1);
        else if (what === 1) out.splice(at, 0, { ...unit(), lines: [marked()] });
        else if (what === 2) one.lines[k] = `${now} ${marked()}`;
        else if (what === 3) one.lines[k] = `${marked()} ${now}`;
        else one.lines[k] = marked();
      }
      return out;
    };
    const counting = (letter: string) => {
      let count = 0;
      return () => `${words[next(10)]}${letter}${count++}${letter}`;
    };

    it('loses and cuts no word of either, and no table or code block', () => {
      for (let run = 0; run < 600; run++) {
        const units = Array.from({ length: 1 + next(4) }, unit);
        const shown = page(units);
        const [written, given] = [
          page(changed(units, counting('W'))),
          page(changed(units, counting('G'))),
        ];
        const text = new GivenText(given, shown);
        text.write(written);
        const said = JSON.stringify({ shown, written, given, text: text.text });
        for (const [word] of `${written} ${given}`.matchAll(/\b[a-z]+([WG])\d+\1/g))
          expect(text.text.match(new RegExp(`\\b${word}\\b`)), said).not.toBe(null);
        // Fences pair up, and each delimiter row is under a row and has the page to its left.
        expect((text.text.match(/^```$/gm) ?? []).length % 2, said).toBe(0);
        expect(text.text, said).not.toMatch(/[^\n|]+\|\s*-{3,}|-{3,} *\|\|/);
      }
    });

    it('is just what was written, when what was given changed nothing there', () => {
      for (let run = 0; run < 600; run++) {
        const units = [...Array.from({ length: 1 + next(3) }, unit)];
        const [shown, written] = [page(units), page(changed(units, counting('W')))];
        const end = `\nThe end of it.\n`;
        const text = new GivenText(`${shown}${end}\n${LONG}\n`, `${shown}${end}`);
        text.write(`${written}${end}`);
        expect(text.text).toBe(`${written}${end}\n${LONG}\n`);
      }
    });
  });
});
