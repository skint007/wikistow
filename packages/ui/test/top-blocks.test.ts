import { describe, expect, it } from 'vite-plus/test';
import { parseMarkdown } from '@wikistow/client/markdown';
import { topBlocks } from '../src/page/editor/top-blocks.ts';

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
});
