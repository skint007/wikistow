// A reply's half-finished Markdown while it streams (#879): what's left
// open at its end reads as it will once the rest arrives.
import { expect, it } from 'vite-plus/test';
import { streamingMarkdown } from '../src/ai/streaming-markdown.ts';

it('closes emphasis, strikethrough and code spans left open in the last paragraph', () => {
  expect(streamingMarkdown('**bold')).toBe('**bold**');
  expect(streamingMarkdown('**bold ')).toBe('**bold** ');
  expect(streamingMarkdown('**done** and **more')).toBe('**done** and **more**');
  expect(streamingMarkdown('*leaning')).toBe('*leaning*');
  expect(streamingMarkdown('***both')).toBe('***both***');
  expect(streamingMarkdown('**a *b')).toBe('**a *b***');
  expect(streamingMarkdown('~~gone')).toBe('~~gone~~');
  expect(streamingMarkdown('**a ~~b')).toBe('**a ~~b~~**');
  expect(streamingMarkdown('**bold `code')).toBe('**bold `code`**');
  expect(streamingMarkdown('para **x\nmore')).toBe('para **x\nmore**');
  expect(streamingMarkdown('- item **one')).toBe('- item **one**');
  expect(streamingMarkdown('* item *one')).toBe('* item *one*');
  expect(streamingMarkdown('# Head **x')).toBe('# Head **x**');
  expect(streamingMarkdown('| a | **b')).toBe('| a | **b**');
});

it('reads marks inside a code span as code', () => {
  expect(streamingMarkdown('`code **x')).toBe('`code **x`');
  expect(streamingMarkdown('``a ` b')).toBe('``a ` b``');
  expect(streamingMarkdown('`a` **b')).toBe('`a` **b**');
  expect(streamingMarkdown('`**` and *x')).toBe('`**` and *x*');
});

it('leaves out an opener with nothing after it yet', () => {
  expect(streamingMarkdown('text **')).toBe('text ');
  expect(streamingMarkdown('text *')).toBe('text ');
  expect(streamingMarkdown('`')).toBe('');
  // The start of a fence, before its third backtick.
  expect(streamingMarkdown('Here:\n\n``')).toBe('Here:\n\n');
  expect(streamingMarkdown('**done** and `')).toBe('**done** and ');
  expect(streamingMarkdown('**done** ~~')).toBe('**done** ');
});

it('changes nothing that is already closed, or opens nothing', () => {
  for (const text of [
    'plain',
    'a ** b',
    '2 * 3 = 6',
    'a ~ b and ~5 minutes',
    '**done**',
    '*done* and **done**',
    '\\*\\*not',
    '***',
    '* * *',
    'first **x\n\nsecond',
    '- item **one\n- two',
    'snake_case and _under',
  ]) {
    expect(streamingMarkdown(text)).toBe(text);
  }
});

it('leaves a code fence left open as it is, and reads past a closed one', () => {
  expect(streamingMarkdown('```ts\nconst a = "**";')).toBe('```ts\nconst a = "**";');
  expect(streamingMarkdown('~~~\n**x')).toBe('~~~\n**x');
  expect(streamingMarkdown('```ts\nx\n```\n**after')).toBe('```ts\nx\n```\n**after**');
  // Inline code that starts a line isn't a fence.
  expect(streamingMarkdown('```a``` **x')).toBe('```a``` **x**');
});
