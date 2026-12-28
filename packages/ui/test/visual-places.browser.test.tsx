import { splitFrontmatter } from '@wikistow/client';
import type { Node } from '@milkdown/kit/prose/model';
import { beforeAll, describe, expect, it } from 'vite-plus/test';
import { transformer } from '../src/page/editor/visual/config.ts';
import { endsInLine, withLf } from '../src/page/editor/visual/fidelity.ts';
import { inText, spansOf } from '../src/page/editor/visual/sources.ts';
import { Writer } from '../src/page/editor/visual/writer.ts';

// Places in the visual editor's document and in the page's Markdown, each
// as the other (`Places`), which keep the person's place as they turn from
// one editor to another (#1763).

const corpus = import.meta.glob<string>('../../client/test/corpus/*.md', {
  eager: true,
  query: '?raw',
  import: 'default',
});
// Text that looks like marks where it isn't: in code, escaped, or as an entity.
const LOOKALIKES = [
  'The `<mark>` tag marks text, and the word target is here, with more after it.',
  '```xml\n<a>x &amp; y</a>\n\n  target &lt;\n```',
  'An array\\[0](x) note and the word target is here (y).',
  'Use `a[0](b)` and then call foo(bar) to finish.',
  'A `` ` &amp; `` tick, a&nbsp;target&nbsp;b and &copy; **c** <mark style="background: red">ark</mark> rk',
  '> - Quoted `a&nbsp;b`\n>   goes on\n>\n>   > and in\n',
  'Source [see https://x.org/a] says **the** words here go on for a while.',
  '- [https://x.org/a] one\n- **b** [me@x.org] *two* -www.x.org and [see www.x.org',
  '**Tag** &lt;b and more words here, where x < y at the end',
  '**Say "yes"**&#x61;nd the next one, say *"yes"*&#x6E;o and `c`&nbsp;[l](https://u.v)&amp; on',
  'me@x.org &nbsp; `and (so) on` &copy; \\\\ `` ` `` &copy; \\\\ &#x61; www.x.org&#x61; b',
  '> [!NOTE]\n> &copy; `i_j_k` [the](https://x.org/3(a)) *5 \\* 3*  &nbsp; [[Page|mark]] end',
  '## &lt; [see https://x.org/3] and *[see https://x.org/4]* &#x61;',
  '| a | <b>x</b> ~~amp~~ $x^2$ p |\n| - | - |\n| c ![lt](https://x.org/i.png) d | |',
  'Get https://x.org/list?a=1&amp;b=2 for\nThe second says a map; is here.\nThe third has <https://x.org/?a&amp;b> in it.\nA fourth; ends.',
  'See **bold**\nnext `code`\n[the link](https://x.org/a/long/address)\nwith \\\\ a break\\\nand two  \n*spaces*\nlast',
  '- See **bold**\n  next `code`\n  last\n- [l](u)\\\n  end',
  '| &copy; | no table',
  'Ends [with a link](https://x.org/a) ',
  '## Ends **bold** ',
  '- **bold**  \n- `code` ',
  '![alt text](https://x.org/alt "a title") text [a **b** c](https://a.b/c) c',
].join('\n\n');
const samples = [...Object.entries(corpus), ['lookalikes', LOOKALIKES] as const].flatMap(
  ([path, markdown]) => {
    const name = path.split('/').at(-1) ?? path;
    const { body } = splitFrontmatter(markdown);
    const lf = withLf(body);
    return [
      { name, body: lf },
      { name: `${name} (CRLF)`, body: lf.replaceAll('\n', '\r\n') },
    ];
  },
);

let t: Awaited<ReturnType<typeof transformer>>;
beforeAll(async () => {
  t = await transformer();
});

/** `body` as the editor reads it, with its places; `asWritten` in the editor's own style, as edited. */
function read(body: string, asWritten = false) {
  const doc = t.parse(withLf(body));
  const write = new Writer(t);
  const spans = spansOf(doc);
  if (!asWritten && spans?.length === doc.childCount)
    write.source({ doc, text: body, spans: inText(body, spans) });
  return { doc, places: write.places(doc, endsInLine(body)) };
}

/** The document position of `text`, `by` characters in. */
function posOf(doc: Node, text: string, by = 0): number {
  let found = -1;
  doc.descendants((node, pos) => {
    const at = node.isText && found < 0 ? (node.text ?? '').indexOf(text) : -1;
    if (at >= 0) found = pos + at + by;
  });
  if (found < 0) throw new Error(`No ${text}`);
  return found;
}

describe('places in the visual editor and in the Markdown', () => {
  it.each([false, true])('finds each character of the corpus, and back (as written: %s)', (own) => {
    let characters = 0;
    for (const { name, body } of samples) {
      const { doc, places } = read(body, own);
      doc.descendants((node, pos) => {
        if (!node.isText) return;
        let at = pos;
        for (const char of node.text ?? '') {
          const from = places.toText(at, 'start');
          const there = places.text.slice(from, from + char.length);
          const where = `${name}, ${JSON.stringify(char)} at ${at}`;
          // An entity stands for its character.
          if (/\s/.test(char)) expect(there, where).toMatch(/^[\s&]$/);
          else if (there !== '&') expect(there, where).toBe(char);
          expect(places.toDoc(places.toText(at)), where).toBe(at);
          characters++;
          at += char.length;
        }
      });
    }
    expect(characters).toBeGreaterThan(1_000);
  });

  it.each([false, true])(
    'keeps a cursor on its line from anywhere in it (as written: %s)',
    (own) => {
      let offsets = 0;
      for (const { name, body } of samples) {
        const { doc, places } = read(body, own);
        const { text } = places;
        const lineOf = (at: number) => text.slice(0, at).split('\n').length;
        // The lines with text on them: others, as a table's dashes, have no place of their own.
        const lines = new Set<number>();
        doc.descendants((node, pos) => {
          if (!node.isText) return;
          let at = pos;
          for (const char of node.text ?? '') {
            if (!/\s/.test(char)) lines.add(lineOf(places.toText(at, 'start')));
            at += char.length;
          }
        });
        for (let at = 0; at <= text.length; at++) {
          if (!lines.has(lineOf(at))) continue;
          const back = places.toText(places.toDoc(at));
          expect(
            lineOf(back),
            `${name}, from ${at}: ${JSON.stringify(text.slice(at - 9, at + 9))}`,
          ).toBe(lineOf(at));
          offsets++;
        }
      }
      expect(offsets).toBeGreaterThan(2_000);
    },
  );

  it('ends a selection past the marks that close a line there, not on the next', () => {
    const body = 'See **bold**\nnext line\n';
    const { doc, places } = read(body);
    expect(places.toDoc(body.indexOf('\n'), 'end')).toBe(posOf(doc, 'bold', 4));
    expect(places.toDoc(body.indexOf('\n'))).toBe(posOf(doc, 'bold', 4));
    expect(places.toDoc(body.indexOf('next'))).toBe(posOf(doc, 'next'));
  });

  it('keeps a cursor on its line, at the start of an item, a cell or a line after a break', () => {
    const body = '- One\n- Two\n\n| A | Bee |\n| - | --- |\n| C | Dee |\n\nEnd\\\nLast\n';
    const { doc, places } = read(body);
    for (const text of ['One', 'Two', 'Bee', 'Dee', 'Last'])
      expect(places.toText(posOf(doc, text)), text).toBe(body.indexOf(text));
    // From before an item's bullet, a row's first line, or the blank line after a block.
    expect(places.toDoc(body.indexOf('- Two'))).toBe(posOf(doc, 'Two'));
    expect(places.toDoc(body.indexOf('| C'))).toBe(posOf(doc, 'C'));
    expect(places.toDoc(body.indexOf('\n| A'))).toBe(posOf(doc, 'Two', 3));
  });

  it('places a cursor in an empty item and cell', () => {
    const body = '- One\n-\n- Three\n\n| A | B |\n| - | - |\n|  | D |\n';
    const { doc, places } = read(body);
    const empty: number[] = [];
    doc.descendants((node, pos) => {
      if (node.isTextblock && node.content.size === 0) empty.push(pos + 1);
    });
    const [item = -1, cell = -1] = empty;
    expect(places.toText(item)).toBe(body.indexOf('-\n') + 1);
    expect(places.toDoc(places.toText(item))).toBe(item);
    const at = places.toText(cell);
    expect(at).toBe(body.indexOf('|  | D') + 2);
    expect(places.toDoc(at)).toBe(cell);
  });

  it('selects the words selected, not the marks beside them', () => {
    const body = 'Some **bold** and [a link](https://b.example) `code` [[Page|word]]\n';
    const { doc, places } = read(body);
    for (const text of ['bold', 'a link', 'code']) {
      const [from, to] = [posOf(doc, text), posOf(doc, text, text.length)];
      const [start, end] = [places.toText(from, 'start'), places.toText(to, 'end')];
      expect(body.slice(start, end)).toBe(text);
      expect([places.toDoc(start, 'start'), places.toDoc(end, 'end')]).toEqual([from, to]);
    }
    // Selected with its marks, the same words.
    const start = body.indexOf('**bold**');
    expect(places.toDoc(start, 'start')).toBe(posOf(doc, 'bold'));
    expect(places.toDoc(start + 8, 'end')).toBe(posOf(doc, 'bold', 4));
    // A wikilink is whole: its nearer side.
    const link = body.indexOf('[[Page');
    let pos = -1;
    doc.descendants((node, at) => {
      if (node.isInline && !node.isText) pos = at;
    });
    expect(places.toDoc(link + 2)).toBe(pos);
    expect(places.toDoc(link + 11)).toBe(pos + 1);
    expect(places.toText(pos + 1, 'end')).toBe(body.length - 1);
  });

  it('takes a place in a block drawn whole for that block', () => {
    const body = 'Before\n\n$$\nx^2\n$$\n\n---\n\nAfter\n';
    const { doc, places } = read(body);
    const pos = (type: string) => {
      let found = -1;
      doc.forEach((node, at) => {
        if (node.type.name === type) found = at;
      });
      return found;
    };
    for (const at of [body.indexOf('$$'), body.indexOf('x^2'), body.lastIndexOf('$$') + 1])
      expect(places.toDoc(at), String(at)).toBe(pos('math_block'));
    expect(places.toDoc(body.indexOf('---') + 1)).toBe(pos('hr'));
    expect(places.toText(pos('math_block'))).toBe(body.indexOf('$$'));
    // A diagram's code is there to be edited: past its fence's first line.
    const fence = 'Before\n\n```mermaid\nm --> n\n```\n';
    const diagram = read(fence);
    expect(diagram.places.toText(posOf(diagram.doc, 'm -->'))).toBe(fence.indexOf('m -->'));
    expect(diagram.places.toDoc(fence.indexOf('mermaid'))).toBe(posOf(diagram.doc, 'm -->'));
  });

  it('finds text as written with escapes, entities and colours', () => {
    const body = 'A\\*b &amp; amp <mark style="background: red">ark</mark> a&nbsp;target end\n';
    const { doc, places } = read(body);
    const target = posOf(doc, 'target');
    const [from, to] = [places.toText(target, 'start'), places.toText(target + 6, 'end')];
    expect(body.slice(from, to)).toBe('target');
    expect(places.toDoc(from)).toBe(target);
    const last = posOf(doc, 'end');
    expect(places.toText(last, 'start')).toBe(body.indexOf('end'));
    expect(places.toText(posOf(doc, ' amp', 1), 'start')).toBe(body.indexOf('amp <'));
  });

  it('gives an empty page its start', () => {
    const { places } = read('');
    expect(places.toText(1)).toBe(0);
    expect(places.toDoc(0)).toBe(0);
  });
});
