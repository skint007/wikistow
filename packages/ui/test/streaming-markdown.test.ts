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

it('finds the last block as the reader does, in quotes and lists too', () => {
  expect(streamingMarkdown('> **two\n> lines')).toBe('> **two\n> lines**');
  expect(streamingMarkdown('> ```js\n> const x = "**value"')).toBe(
    '> ```js\n> const x = "**value"',
  );
  expect(streamingMarkdown('- one\n\n  ```\n  **x')).toBe('- one\n\n  ```\n  **x');
  expect(streamingMarkdown('- one\n  - two **x')).toBe('- one\n  - two **x**');
  expect(streamingMarkdown('| a | b |\n|---|---|\n| c | **d')).toBe(
    '| a | b |\n|---|---|\n| c | **d**',
  );
});

it('reads no mark in a link, an autolink, a wikilink or inline HTML', () => {
  for (const text of [
    '[docs](https://example.com/a*b)',
    '[docs](https://example.com/~~b)',
    'see <https://example.com/a*b>',
    'see https://example.com/a*b',
    '[[a*b]]',
    'a <span title="*">x</span>',
  ]) {
    expect(streamingMarkdown(text)).toBe(text);
  }
  expect(streamingMarkdown('[docs](https://example.com/a*b) and **more')).toBe(
    '[docs](https://example.com/a*b) and **more**',
  );
  // A link whose address is still arriving has none until it's whole: its text shows, as a link's.
  expect(streamingMarkdown('**see [docs](https://example.com/a*')).toBe('**see [docs]()**');
  expect(streamingMarkdown('Read [the setup guide](https://exa')).toBe('Read [the setup guide]()');
  expect(streamingMarkdown('Run [`git status`](https://git-scm.com/docs/git')).toBe(
    'Run [`git status`]()',
  );
  expect(streamingMarkdown('[a](https://a.com) and [b *c](https://b')).toBe(
    '[a](https://a.com) and [b *c*]()',
  );
  // Text that would be an address or a list item of its own, bare.
  expect(streamingMarkdown('[https://docs.example.com](https://docs.example.com/set')).toBe(
    '[https://docs.example.com]()',
  );
  expect(streamingMarkdown('[1. Install the CLI](https://exa')).toBe('[1. Install the CLI]()');
  // An escaped bracket is the bracket it is.
  expect(streamingMarkdown('Show \\[optional](detail')).toBe('Show \\[optional](detail');
  // A reference link, with its definition above.
  expect(streamingMarkdown('[key]: https://example.com\n\nSee [title*][key] **x')).toBe(
    '[key]: https://example.com\n\nSee [title*][key] **x**',
  );
});

it('closes marks before a heading’s underline and a cell’s closing pipe', () => {
  expect(streamingMarkdown('Notes **and shortcuts\n---')).toBe('Notes **and shortcuts**\n---');
  expect(streamingMarkdown('# Head **x #')).toBe('# Head **x** #');
  expect(streamingMarkdown('| a | b |\n|---|---|\n| c | **d |')).toBe(
    '| a | b |\n|---|---|\n| c | **d** |',
  );
});

it('reads marks beside punctuation as CommonMark does', () => {
  expect(streamingMarkdown('*Note (**important')).toBe('*Note (**important***');
  expect(streamingMarkdown('**Note:** see (*this')).toBe('**Note:** see (*this*');
  expect(streamingMarkdown('a**"b')).toBe('a**"b');
});

it('lets the closer replace the start of one already arriving', () => {
  expect(streamingMarkdown('Example: ``with a`')).toBe('Example: ``with a``');
  expect(streamingMarkdown('~~gone~')).toBe('~~gone~~');
  expect(streamingMarkdown('**bold*')).toBe('**bold**');
});

it('leaves out the start of a code block’s closing fence until it is whole', () => {
  expect(streamingMarkdown('```js\nx\n`')).toBe('```js\nx\n');
  expect(streamingMarkdown('```js\nx\n``')).toBe('```js\nx\n');
  expect(streamingMarkdown('> ~~~\n> x\n> ~~')).toBe('> ~~~\n> x\n');
  expect(streamingMarkdown('- a\n\n  ```\n  x\n  `')).toBe('- a\n\n  ```\n  x\n');
  expect(streamingMarkdown('- ```\n  x\n  `')).toBe('- ```\n  x\n');
  expect(streamingMarkdown('  ```\n  x\n   `')).toBe('  ```\n  x\n');
  // A quote marker the fence didn't open in, or an indent past three, makes the line code.
  expect(streamingMarkdown('```\nx\n> `')).toBe('```\nx\n> `');
  expect(streamingMarkdown('```\nx\n    `')).toBe('```\nx\n    `');
  // An indented code block has no fence to close.
  expect(streamingMarkdown('    ```x\n    `')).toBe('    ```x\n    `');
  // Whole, of another kind, or more than a fence.
  for (const text of ['```js\nx\n```', '```js\nx\n~~', '```js\nx\n`y', '````\nx\n```y']) {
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
