import { readComment } from '@wikistow/client/reader';
import type { Nodes } from 'mdast';

/** Blocks that hold other blocks: the last block is found inside the last of them. */
const CONTAINERS = new Set(['root', 'blockquote', 'list', 'listItem', 'table', 'tableRow']);
/** Blocks whose text is inline Markdown, where a mark can be left open. */
const INLINE = new Set(['paragraph', 'heading', 'tableCell']);
/** Inline nodes no mark outlasts, whose addresses may hold `*` or `~`. */
const OPAQUE = new Set([
  'link',
  'linkReference',
  'wikilink',
  'image',
  'imageReference',
  'html',
  'inlineCode',
]);

/**
 * A reply's text while it streams in, read as it will be once the rest
 * arrives (#879): emphasis (`*`, `**`), strikethrough (`~~`) or a code span
 * left open at the end of its last block is closed, and one just opened,
 * with nothing after it yet, is left out, as is a link whose address is
 * still arriving, and the start of a code block's closing fence. Without
 * this, `**Note` would show its asterisks until the closing pair arrived,
 * then jump to bold. The last block is the one the reader finds
 * (`readComment`), so a code block's text, a fence left open included, is
 * never changed; nor are link addresses, wikilinks or HTML. Only for the
 * reply still arriving: a finished one reads as written.
 */
export function streamingMarkdown(text: string): string {
  let block: Nodes = readComment(text);
  while (CONTAINERS.has(block.type) && 'children' in block && block.children.length > 0) {
    block = block.children.at(-1)!;
  }
  if (block.type === 'code') return withoutPartFence(text, block.position?.start.offset);
  if (!INLINE.has(block.type) || !('children' in block)) return text;
  const from = block.position?.start.offset;
  // Closers go after the text, before a heading's underline or a cell's pipe.
  const to = block.children.at(-1)?.position?.end.offset;
  if (from === undefined || to === undefined) return text;
  const closed = closeInline(text.slice(from, to), opaque(block, from));
  return closed === null ? text : text.slice(0, from) + closed + text.slice(to);
}

/**
 * A code block left open, without a last line that is the start of its
 * closing fence (a backtick or two of three), which would otherwise show
 * as a line of code until the fence was whole.
 */
function withoutPartFence(text: string, from: number | undefined): string {
  if (from === undefined) return text;
  // A fenced block starts at its fence; an indented one, at its indent.
  const opening = /^(`{3,}|~{3,})/.exec(text.slice(from))?.[1];
  const cut = text.lastIndexOf('\n') + 1;
  if (!opening || cut <= from) return text;
  const before = text.slice(text.lastIndexOf('\n', from - 1) + 1, from);
  const last = /^([ \t>]*)(`+|~+)[ \t]*$/.exec(text.slice(cut));
  // Only in the opening line's quote (a `>` more or less is the fence's text), and
  // indented at most three spaces past where its block's text starts.
  const quotes = (prefix: string) => prefix.split('>').length;
  const indent = (prefix: string) => {
    const quote = prefix.lastIndexOf('>');
    return quote === -1 ? prefix : prefix.slice(quote + 1).replace(/^ /, '');
  };
  const fence = last?.[2];
  const part =
    fence &&
    quotes(last[1]!) === quotes(before) &&
    indent(last[1]!).length <= (/^[ \t>]*$/.test(before) ? 3 : indent(before).length + 3) &&
    fence[0] === opening[0] &&
    fence.length < opening.length;
  return part ? text.slice(0, cut) : text;
}

/**
 * Where in the block (from `from`) no mark can be: a link, autolink,
 * reference link, wikilink, image, inline HTML or code, which a mark opened
 * inside can't outlast, and whose address may hold `*` or `~`.
 */
function opaque(block: Nodes, from: number): [number, number][] {
  const ranges: [number, number][] = [];
  const walk = (node: Nodes) => {
    const { start, end } = node.position ?? {};
    if (start?.offset === undefined || end?.offset === undefined) return;
    if (OPAQUE.has(node.type)) {
      ranges.push([start.offset - from, end.offset - from]);
    } else if ('children' in node) {
      for (const child of node.children) walk(child as Nodes);
    }
  };
  if ('children' in block) for (const child of block.children) walk(child as Nodes);
  return ranges.sort((a, b) => a[0] - b[0]);
}

/** The `[` that opens the link text ending at `end`: unescaped, outside anything opaque; or -1. */
function opener(source: string, end: number, skip: readonly [number, number][]): number {
  for (let at = source.lastIndexOf('[', end); at !== -1; at = source.lastIndexOf('[', at - 1)) {
    let slashes = 0;
    while (source[at - 1 - slashes] === '\\') slashes++;
    if (slashes % 2 === 0 && !skip.some(([start, stop]) => start <= at && at < stop)) return at;
    if (at === 0) break;
  }
  return -1;
}

const space = (char: string | undefined) => char !== undefined && /\s/.test(char);
const punctuation = (char: string | undefined) => char !== undefined && /[\p{P}\p{S}]/u.test(char);

/**
 * The block's text with its open marks closed, innermost first, or its
 * dangling opener dropped; null when nothing is open.
 */
function closeInline(source: string, skip: readonly [number, number][]): string | null {
  // Each open mark and where it starts.
  const open: { mark: string; at: number }[] = [];
  let i = 0;
  let next = 0;
  while (i < source.length) {
    while (next < skip.length && skip[next]![1] <= i) next++;
    if (next < skip.length && skip[next]![0] <= i) {
      i = skip[next]![1];
      continue;
    }
    const char = source[i]!;
    if (char === '\\') {
      i += 2;
      continue;
    }
    // A link's address still arriving (a link above is skipped once whole): a link with
    // no address yet, which shows its text and goes nowhere, so the text is read as a
    // link's (never a list item or an address of its own) until the address is whole.
    if (char === ']' && source[i + 1] === '(') {
      const close = source.indexOf(')', i + 2);
      const bracket = close === -1 ? opener(source, i, skip) : -1;
      if (bracket !== -1) {
        // Marks opened in its text close there.
        const inner = source.slice(bracket + 1, i);
        const within = skip
          .filter(([start]) => start > bracket && start < i)
          .map(([start, end]): [number, number] => [start - bracket - 1, end - bracket - 1]);
        const link = `${source.slice(0, bracket + 1)}${closeInline(inner, within) ?? inner}]()`;
        const before = skip.filter(([start]) => start < bracket);
        return closeInline(link, before) ?? link;
      }
      i = close === -1 ? source.length : close + 1;
      continue;
    }
    let run = 1;
    while (source[i + run] === char) run++;
    if (char === '`') {
      // A code span runs to the next run of exactly as many backticks; inside it nothing is a mark.
      let close = -1;
      for (let j = i + run; j < source.length;) {
        if (source[j] !== '`') {
          j++;
          continue;
        }
        let other = 1;
        while (source[j + other] === '`') other++;
        if (other === run) {
          close = j;
          break;
        }
        j += other;
      }
      if (close === -1) {
        open.push({ mark: '`'.repeat(run), at: i });
        break;
      }
      i = close + run;
      continue;
    }
    // `*`, `**` and `***` runs, and `~~` (a lone `~` is too often "about" to close).
    if (char === '*' || (char === '~' && run === 2)) {
      const marks = char === '~' ? ['~~'] : ['*', '**'];
      // CommonMark's flanking rules, where the end of the text may be followed by a word.
      const before = source[i - 1];
      const after = source[i + run];
      const edge = (c: string | undefined) => c === undefined || space(c) || punctuation(c);
      const canClose =
        before !== undefined && !space(before) && (!punctuation(before) || edge(after));
      const canOpen =
        after === undefined || (!space(after) && (!punctuation(after) || edge(before)));
      let left = run;
      while (canClose && left > 0) {
        const index = open.findLastIndex((item) => marks.includes(item.mark));
        if (index === -1 || open[index]!.mark.length > left) break;
        left -= open[index]!.mark.length;
        open.length = index;
      }
      if (canOpen && left > 0) {
        const at = i + run - left;
        if (left >= 2) open.push({ mark: char.repeat(2), at });
        if (left % 2 === 1) open.push({ mark: char, at: at + left - 1 });
      }
      i += run;
      continue;
    }
    i += run;
  }
  if (open.length === 0) return null;

  let body = source.trimEnd();
  // An opener with nothing after it yet: leave it out until its text arrives.
  const lastOpen = open.at(-1)!;
  if (lastOpen.at + lastOpen.mark.length >= body.length) {
    const cut = source.slice(0, lastOpen.at);
    return (closeInline(cut, skip) ?? cut) + source.slice(body.length);
  }
  // The start of its closer, as `~` or a backtick short of the run: the closer replaces it.
  const innermost = lastOpen.mark;
  if (innermost[0] !== '*') {
    const tail = /[`~]+$/.exec(body)?.[0] ?? '';
    if (tail && tail[0] === innermost[0] && tail.length < innermost.length) {
      body = body.slice(0, -tail.length);
    }
  }
  const closers = open
    .map((item) => item.mark)
    .reverse()
    .join('');
  return body + closers + source.slice(source.trimEnd().length);
}
