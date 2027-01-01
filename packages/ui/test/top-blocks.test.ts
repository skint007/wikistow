import { describe, expect, it } from 'vite-plus/test';
import { parseMarkdown } from '@wikistow/client/markdown';
import { asBlock, topBlocks } from '../src/page/editor/top-blocks.ts';

// The page's text cut into top-level blocks by its lines, as what's written
// while text given is checked goes in by block (#1602).

/** Lines that start, end or go on in blocks of every kind, one after another as chance has it. */
const LINES = [
  ...['', '', '', '', 'text', '# head', '---', '* * *', '- - -', '===', '\\', '    code', '\tcode'],
  ...['```', '```', '``` js', '````', '   ```', '  ```', '- ```', '```x``` y', '~~~', '~~~ a`b'],
  ...['$$', '$$', '$$$', '$$x$$', 'x$$', '$$ x', '  $$', '   $$', '- $$', '1. $$', '$$ '],
  ...['<!-- a', '-->', '<!-- b -->', '  -->', '<pre>', '</pre>', '<script>x', '</style>', '<?php'],
  ...['<div>', '</div>', '?>', '<!X', '<![CDATA[', ']]>', '- <!-- a', '  <pre>', '<b>x</b>'],
  ...['- a', '* a', '+ a', '1. a', '1) a', '2. b', '-', '1.', '  b', '   b', '  - c', '    - c'],
  ...['> q', '>', '> ```', '> - a', '>q', '| a | b |', '| - | - |', '[^1]: f', '    f', '[x]: y'],
];

const random = (from: number) => {
  let seed = from;
  return (most: number) => (seed = (seed * 16807) % 2147483647) % most;
};

describe('the top-level blocks of a page', () => {
  it('are all of it, and never one block in two', () => {
    const next = random(11);
    for (let run = 0; run < 20_000; run++) {
      const lines = Array.from({ length: 1 + next(14) }, () => LINES[next(LINES.length)] ?? '');
      const text = `${lines.join('\n')}${next(4) ? '\n' : ''}`;
      const { lead, blocks } = topBlocks(text);
      const said = JSON.stringify({ text, blocks });
      expect(lead + blocks.map((block) => block.text + block.gap).join(''), said).toBe(text);
      const tops = parseMarkdown(text).children.map(({ position }) => [
        position?.start.offset ?? 0,
        position?.end.offset ?? 0,
      ]);
      let at = lead.length;
      for (const { text: own, gap } of blocks.slice(0, -1)) {
        at += own.length + gap.length;
        // The next starts here, in none that starts before it.
        const inside = tops.some(([start = 0, end = 0]) => start < at && end > at);
        expect(inside, said).toBe(false);
      }
    }
  });

  it('are never cut by a paragraph put in, its own wherever that’s asked for (#1829)', () => {
    const next = random(13);
    for (let run = 0; run < 5_000; run++) {
      const lines = Array.from({ length: 1 + next(9) }, () => LINES[next(LINES.length)] ?? '');
      const text = `${lines.join('\n')}${next(4) ? '\n' : ''}`;
      const at = next(text.length + 1);
      const { from, insert } = asBlock(text, at, 'Placed');
      const page = text.slice(0, from) + insert + text.slice(from);
      const said = JSON.stringify({ text, at, page });
      const own = parseMarkdown(page).children.map(({ type, position }) => [
        type,
        page.slice(position?.start.offset, position?.end.offset),
      ]);
      expect(own, said).toContainEqual(['paragraph', 'Placed']);
      for (const { position } of parseMarkdown(text).children) {
        const [start = 0, end] = [position?.start.offset, position?.end.offset];
        // An item's code that nothing closes has the blank lines after it too.
        expect(start < from && text.slice(0, end).trimEnd().length > from, said).toBe(false);
      }
      expect(page.endsWith('\n'), said).toBe(text.endsWith('\n'));
    }
  });

  it.each([
    ['between two, no more blank lines than it needs', 'One\n\nTwo\n', 5, 'One\n\nX\n\nTwo\n'],
    ['in one, after it', '- a\n- b\n\nTwo\n', 4, '- a\n- b\n\nX\n\nTwo\n'],
    ['in code nothing closes, before it', 'One\n\n```\nx\n', 9, 'One\n\nX\n\n```\nx\n'],
    ['at the end', 'One\n', 4, 'One\n\nX\n'],
    ['at the end, with no line break there', 'One', 3, 'One\n\nX'],
    ['in an empty page', '', 0, 'X'],
  ])('take one %s', (_where, text, at, page) => {
    const { from, to, insert } = asBlock(text, at, 'X');
    expect(text.slice(0, from) + insert + text.slice(to)).toBe(page);
  });
});
