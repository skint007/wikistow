import { describe, expect, it } from 'vite-plus/test';
import { GivenText } from '../src/page/editor/given-text.ts';

// What the person writes in the visual editor while text it's to be given
// is checked, carried onto that text (#1602).

const LONG = 'From the session, long';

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
      'at the end of a page with no last line break',
      'Start',
      'Start!',
      `Start\n\n${LONG}`,
      `Start!\n\n${LONG}`,
    ],
    [
      'in CRLF, with no last line break',
      'Start',
      'Start!',
      `Start\r\n\r\n${LONG}`,
      `Start!\r\n\r\n${LONG}`,
    ],
    [
      'beside a code block given at the end',
      'Start',
      'Start!',
      'Start\n\n```\ncode\n```',
      'Start!\n\n```\ncode\n```',
    ],
    [
      'in a line that was changed',
      'One two\n',
      'One mid two\n',
      'One two three\n',
      'One mid two three\n',
    ],
    ['over what was added to since', 'Mine\n', 'Z\n', 'Mine more\n', 'Z more\n'],
    [
      'at a line’s end, with more given on it',
      'Start\n\nEnd\n',
      'Start!\n\nEnd\n',
      `Start of it\n\n${LONG}\n\nEnd\n`,
      `Start! of it\n\n${LONG}\n\nEnd\n`,
    ],
    [
      'as a new paragraph, after all of its line',
      'Start\n\nEnd\n',
      'Start\n\nnew\n\nEnd\n',
      'Start of it\n\nEnd\n',
      'Start of it\n\nnew\n\nEnd\n',
    ],
    ['over what was taken out', 'A\n\nMine\n', 'A\n\nZ\n', 'A\n', 'A\n\nZ\n'],
    [
      'over what was taken out between others',
      'A\n\nMine\n\nB\n',
      'A\n\nZ\n\nB\n',
      'A\n\nB\n',
      'A\n\nZ\n\nB\n',
    ],
    [
      'beside what was taken out',
      'A\n\nMine\n\nB\n',
      'A\n\nMine!\n\nB\n',
      'A\n\nB\n',
      'A\n\n!\n\nB\n',
    ],
    [
      'beside what was taken out, in CRLF',
      'A\r\n\r\nMine\r\n',
      'A\r\n\r\nMine!\r\n',
      'A\r\n',
      'A\r\n\r\n!\r\n',
    ],
    [
      'as a list’s next item',
      '- a\n- b\n',
      '- a\n- c\n- b\n',
      '- a\n- b more\n',
      '- a\n- c\n- b more\n',
    ],
    [
      'at both ends',
      'Start\n\nEnd\n',
      'XStart\n\nEndY\n',
      `Start\n\n${LONG}\n\nEnd\n`,
      `XStart\n\n${LONG}\n\nEndY\n`,
    ],
  ])('keeps what is written %s', (_where, shown, written, given, both) => {
    const text = new GivenText(given, shown);
    expect(text.text).toBe(given);
    expect(text.write(written)).toBe(true);
    expect(text.text).toBe(both);
    // Said again, it isn't written twice.
    expect(text.write(written)).toBe(false);
    expect(text.text).toBe(both);
  });

  it.each([
    ['a line', `${LONG}\n`, `${LONG}\n\nabc\n`],
    ['a line with no line break', LONG, `${LONG}\n\nabc`],
    ['a code block', '```\ncode\n```\n', '```\ncode\n```\n\nabc\n'],
    ['nothing', '', 'abc'],
  ])('puts what is typed key by key into an empty page after %s given', (_what, given, both) => {
    const text = new GivenText(given, '');
    for (const typed of ['a', 'ab', 'abc']) text.write(typed);
    expect(text.text).toBe(both);
  });

  it('goes on right after what was typed at a place, however much was given there', () => {
    const text = new GivenText(`Start of it\n\n${LONG}\n\nEnd\n`, 'Start\n\nEnd\n');
    for (const typed of ['a', 'ab', 'abc']) text.write(`Start${typed}\n\nEnd\n`);
    expect(text.text).toBe(`Startabc of it\n\n${LONG}\n\nEnd\n`);
    text.write('Startab\n\nEnd\n');
    expect(text.text).toBe(`Startab of it\n\n${LONG}\n\nEnd\n`);
  });

  it('writes any edits onto any text without losing either', () => {
    // Each word of characters no other has, so a diff can’t take one for another.
    let seed = 7;
    const next = (most: number) => (seed = (seed * 16807) % 2147483647) % most;
    const word = (i: number) => String.fromCharCode(...[0, 1, 2].map((n) => 0x4e00 + i * 3 + n));
    const joins = [' ', '\n', '\n\n', '\n\n- '];
    const put = (text: string, word: string) => {
      const at = next(text.length + 1);
      return `${text.slice(0, at)}${joins[next(4)]}${word}${joins[next(4)]}${text.slice(at)}`;
    };
    for (let run = 0; run < 400; run++) {
      const shown = ['One two', 'three', 'four five', ''].join('\n\n').slice(0, next(25));
      let given = shown;
      for (let i = 0; i < 3; i++) given = put(given, word(i));
      if (next(2)) given = given.replace(/t\w+/, '');
      const text = new GivenText(given, shown);
      let written = shown;
      for (let i = 0; i < 4; i++) {
        written = put(written, word(3 + i));
        text.write(written);
      }
      const kept = [0, 1, 2].filter((i) => given.includes(word(i))).map(word);
      const typed = [3, 4, 5, 6].filter((i) => written.includes(word(i))).map(word);
      for (const each of [...kept, ...typed])
        expect(
          text.text.split(each),
          JSON.stringify({ shown, given, written, text: text.text }),
        ).toHaveLength(2);
    }
  });

  const OLD = 'The cat sat on the mat.';
  const NEW = 'A dog stood by the old door, and then it left.';
  it.each([
    ['typed over', 'Z\n', `Z\n\n${NEW}\n\n${LONG}\n`],
    ['taken out', '', `${NEW}\n\n${LONG}\n`],
    [
      'written anew',
      'Some other cat stood there.\n',
      `Some other cat stood there.\n\n${NEW}\n\n${LONG}\n`,
    ],
  ])('leaves a line that was rewritten whole, the old one %s', (_how, written, both) => {
    const text = new GivenText(`${NEW}\n\n${LONG}\n`, `${OLD}\n`);
    text.write(written);
    expect(text.text).toBe(both);
  });

  it('leaves it whole, the old one taken out a letter at a time', () => {
    const text = new GivenText(`${NEW}\n`, `${OLD}\n`);
    for (let i = OLD.length - 1; i >= 0; i--) text.write(`${OLD.slice(0, i)}\n`);
    expect(text.text).toBe(`${NEW}\n`);
  });

  it.each([
    [
      'a list item, numbered anew',
      '1. aa\n2. bb\n3. cc\n',
      '1. aa\n2. cc\n',
      '1. aa\n2. mid\n3. bb\n4. cc\n',
      '1. aa\n2. mid\n3. cc\n',
    ],
    ['a line in a changed one’s place', 'One two\n', 'One\n', 'One two three\n', 'One three\n'],
    [
      'a word that was changed',
      'One Mine two\n',
      'One  two\n',
      'One MiXne two\n',
      'One MiXne two\n',
    ],
  ])('takes out %s, and nothing newer', (_what, shown, written, given, both) => {
    const text = new GivenText(given, shown);
    text.write(written);
    expect(text.text).toBe(both);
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
    const text = new GivenText(given, shown);
    text.write(written);
    expect(text.text).toBe(both);
  });

  it('puts what is typed in a list item that is gone on its own line', () => {
    const text = new GivenText('- a\n- c\n', '- a\n- b\n- c\n');
    text.write('- a\n- bX\n- c\n');
    expect(text.text).toBe('- a\n\nX\n\n- c\n');
  });

  it('writes in the line breaks of the text given', () => {
    const text = new GivenText('One\n\nTwo\n', 'One\r\n');
    text.write('One\r\n\r\nnew\r\n');
    expect(text.text).not.toContain('\r');
    expect(text.text).toContain('new');
    const crlf = new GivenText('One\r\n\r\nTwo\r\n', 'One\n');
    crlf.write('One!\n');
    expect(crlf.text).toBe('One!\r\n\r\nTwo\r\n');
  });

  it('is just what was written, when what was given changed nothing there', () => {
    let seed = 3;
    const next = (most: number) => (seed = (seed * 16807) % 2147483647) % most;
    const parts = ['a', 'ab', ' ', '\n', '\n\n', '- ', '1. ', '- [ ] ', '| a |', '日', '😀'];
    const some = (most: number) =>
      Array.from({ length: next(most) }, () => parts[next(11)]).join('');
    for (let run = 0; run < 3000; run++) {
      let written = `x${some(8)}\n`;
      const text = new GivenText(`${written}\n${LONG}\n`, `${written}\n`);
      for (let i = 0; i < 3; i++) {
        const chars = [...written];
        chars.splice(1 + next(chars.length - 1), next(3), some(4));
        written = `${chars.join('').replace(/\n*$/, '')}\n`;
        text.write(`${written}\n`);
      }
      expect(text.text, JSON.stringify(written)).toBe(`${written}\n${LONG}\n`);
    }
  });

  it('never cuts a word of what was given, whatever is taken out', () => {
    let seed = 5;
    const next = (most: number) => (seed = (seed * 16807) % 2147483647) % most;
    const words = ['the', 'cat', 'then', 'at', 'a', 'mat', 'he', 'ate', 'tea'];
    const line = () => Array.from({ length: 1 + next(5) }, () => words[next(9)]).join(' ');
    const page = () => Array.from({ length: 1 + next(4) }, line).join('\n\n') + '\n';
    for (let run = 0; run < 1500; run++) {
      const shown = page();
      // Some of its lines rewritten, each new word marked as no other is.
      let marks = 0;
      const given = shown
        .split('\n')
        .map((each) =>
          each && next(2)
            ? line().replace(/\w+/g, (w) => `${w}${'αβγδεζηθ'[marks++ % 8]}${marks}`)
            : each,
        )
        .join('\n');
      const text = new GivenText(given, shown);
      let written = shown;
      for (let i = 0; i < 3; i++) {
        const at = next(written.length);
        written = written.slice(0, at) + written.slice(at + 1 + next(12));
        text.write(written);
      }
      for (const [word] of given.matchAll(/\w+[α-θ]\d+/g))
        expect(text.text, JSON.stringify({ shown, given, written })).toContain(word);
    }
  });

  it('follows each edit, though it reads as what was given beside it', () => {
    const text = new GivenText('ab ab ab\n', 'ab\n');
    text.write('abx\n');
    const first = text.text;
    text.write('abxy\n');
    expect(text.text).toBe(first.replace('x', 'xy'));
  });

  it('carries what is written onto text given after it', () => {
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

  it('says whether what is shown is all there still', () => {
    const shown = 'A\n\nMine\n\nYours 1\n';
    const text = new GivenText('A more\n\nMine more\n\nYours 2\n', shown);
    const keeps = (part: string) =>
      text.keeps(shown, shown.indexOf(part), shown.indexOf(part) + part.length);
    expect(keeps('Yours')).toBe(true);
    expect(keeps('Mine')).toBe(true);
    expect(keeps('Mine\n')).toBe(false);
    expect(keeps('Yours 1')).toBe(false);
  });
});
