import type { Nodes, Parents } from 'mdast';
import { describe, expect, it } from 'vite-plus/test';
import { markdownText, parseMarkdown } from '@wikistow/client/markdown';
import { GivenText } from '../src/page/editor/given-text.ts';

// That each block stays in the item, quote, footnote or table it was in, on
// the side it's from, when what's written is merged into text given (#1602).
// Pages are made as trees, so where each block belongs is known.

type Leaf = { id: number; kind: 'text' | 'code' | 'heading'; lines: string[] };
type Item = { id: number; kind: 'item'; children: Node[] };
type List = { id: number; kind: 'list'; ordered: boolean; children: Item[] };
type Box = { id: number; kind: 'quote' | 'footnote'; children: Node[] };
type Row = { id: number; kind: 'row'; lines: string[] };
type Table = { id: number; kind: 'table'; children: Row[] };
type Node = Leaf | List | Box | Table;
type Any = Node | Item | Row;
type Page = { id: number; kind: 'page'; children: Node[] };

/**
 * `nodes`, a blank line between each, but a list right under its item's own
 * line, and with `close`, none around a heading.
 */
function write(nodes: readonly Node[], tight = false, close = false): string {
  let bullet = '*';
  return nodes
    .map((node, i) => {
      // Two lists side by side are two by their markers.
      if (node.kind !== 'list') bullet = '*';
      else bullet = bullet === '*' ? '-' : '*';
      const heading = [node, nodes[i - 1]].some((each) => each?.kind === 'heading');
      const under = tight && i === 1 && node.kind === 'list';
      const apart = i === 0 || under || (close && heading) ? '' : '\n';
      return apart + writeOne(node, bullet);
    })
    .join('');
}

const indented = (text: string, by: string) =>
  text.replace(/^(?=.)/gm, by).replace(/^ +/, (start) => start.slice(by.length));

function writeOne(node: Node, bullet: string): string {
  const row = (words: string) => `| ${words} |\n`;
  switch (node.kind) {
    case 'text':
      return `${node.lines.join('\n')}\n`;
    case 'heading':
      return `## ${node.lines.join(' ')}\n`;
    case 'code':
      return `\`\`\`\n${node.lines.join('\n')}\n\`\`\`\n`;
    case 'table':
      return node.children
        .map(({ lines }, i) => row(lines.join(' ')) + (i ? '' : row('---')))
        .join('');
    case 'quote':
      return write(node.children)
        .replace(/^(?=.)/gm, '> ')
        .replace(/^$(?=\n)/gm, '>');
    case 'footnote':
      return `[^n${node.id}]: ${indented(write(node.children), '    ')}`;
    case 'list':
      return node.children
        .map(({ children }, i) => {
          const marker = node.ordered ? `${i + 1}${bullet === '*' ? ')' : '.'} ` : `${bullet} `;
          return marker + indented(write(children, true), ' '.repeat(marker.length));
        })
        .join('');
  }
}

const MARK = /\b[bWG]\d+[bWG]\b/g;
/** The items, quotes, footnotes and tables a block is in, outermost first, and what it is. */
type Place = { kinds: string; ids: number[] };

/** Where each marked word of `page` is. */
function placesIn(page: Page): Map<string, Place> {
  const found = new Map<string, Place>();
  const visit = (node: Any | Page, kinds: string[], ids: number[]) => {
    if ('lines' in node) {
      for (const [mark] of node.lines.join(' ').matchAll(MARK))
        found.set(mark, { kinds: [...kinds, node.kind].join('>'), ids });
      return;
    }
    const holds = node.kind !== 'list' && node.kind !== 'page';
    for (const child of node.children)
      visit(child, holds ? [...kinds, node.kind] : kinds, holds ? [...ids, node.id] : ids);
  };
  visit(page, [], []);
  return found;
}

/**
 * What's wrong with where the blocks of `text` are, if anything: each is to
 * be in what one of `sides` has it in, by the words an item or table starts
 * with, and a quote or footnote's blocks all in one. What that is in itself
 * is as whichever side moved it has it.
 */
function misplaced(text: string, sides: readonly Map<string, Place>[]): string | null {
  let wrong: string | null = null;
  const marksIn = (node: Nodes) =>
    [...('value' in node ? node.value : markdownText(node)).matchAll(MARK)].map(([mark]) => mark);
  type Around = { kind: string; marks: string[] | null; options: Set<number> | null };
  const leaf = (node: Nodes, kind: string, around: readonly Around[]) => {
    const kinds = [...around.map((each) => each.kind), kind].join('>');
    const marks = marksIn(node);
    // Words put in a block go where it goes, if the other side moved it.
    const old = marks.filter((mark) => mark.startsWith('b'));
    for (const mark of old.length > 0 ? old : marks) {
      const places = sides.flatMap((side) => side.get(mark) ?? []);
      const fits = places.filter(
        (place) =>
          place.kinds === kinds &&
          around.every(
            ({ marks }, k) =>
              marks === null ||
              // What an item outside its own is in is for that one to say.
              k < around.length - 1 ||
              marks.every((head) => sides.some((side) => side.get(head)?.ids[k] === place.ids[k])),
          ),
      );
      if (fits.length === 0) wrong ??= `${mark} is in ${kinds}, not ${places[0]?.kinds}`;
      for (const [k, each] of around.entries()) {
        if (k < around.length - 1) continue;
        const ids = new Set(fits.flatMap(({ ids }) => ids[k] ?? []));
        each.options = each.options ? new Set([...each.options].filter((id) => ids.has(id))) : ids;
        if (each.options.size === 0) wrong ??= `${mark} is in another ${each.kind}`;
      }
    }
  };
  const visit = (parent: Parents, around: readonly Around[]) => {
    for (const child of parent.children as Nodes[]) {
      const holds = (kind: string, head: Nodes | undefined): Around[] => [
        ...around,
        { kind, marks: head ? marksIn(head) : null, options: null },
      ];
      if (child.type === 'list') visit(child, around);
      else if (child.type === 'listItem') visit(child, holds('item', child.children[0]));
      else if (child.type === 'blockquote') visit(child, holds('quote', undefined));
      else if (child.type === 'footnoteDefinition') visit(child, holds('footnote', undefined));
      else if (child.type === 'table') {
        const within = holds('table', child.children[0]);
        for (const row of child.children) leaf(row, 'row', within);
      } else
        leaf(child, { code: 'code', heading: 'heading' }[child.type as string] ?? 'text', around);
    }
  };
  visit(parseMarkdown(text), []);
  return wrong;
}

/** Pages from the seed `from`; if `much` is so, whose blocks say much the same, and none goes. */
function random(from: number, much: boolean) {
  let seed = from;
  const next = (most: number) => (seed = (seed * 16807) % 2147483647) % most;
  const WORDS = ['the', 'cat', 'then', 'at', 'a', 'mat', 'he', 'ate', 'tea', 'ten'];
  let last = 0;
  const id = () => ++last;
  /** Words no other block has, `letter` saying who wrote them. */
  const words = (letter: string) =>
    `${much ? `Step ${1 + next(4)} of the ` : ''}${WORDS[next(10)]} ${letter}${id()}${letter}`;
  const textOf = (letter: string): Leaf => ({ id: id(), kind: 'text', lines: [words(letter)] });
  const itemOf = (letter: string, deep: number): Item => {
    const children: Node[] = [textOf(letter)];
    for (let more = next(5); more > 2 && deep < 2; more--) children.push(node(letter, deep + 1));
    return { id: id(), kind: 'item', children };
  };
  const rowOf = (letter: string): Row => ({ id: id(), kind: 'row', lines: [words(letter)] });
  const some = <T>(make: () => T) => Array.from({ length: 1 + next(3) }, make);
  const node = (letter: string, deep: number): Node => {
    const kind = next(deep > 1 ? 4 : 10);
    if (kind < 2) return textOf(letter);
    if (kind === 2) return { ...textOf(letter), kind: 'code' };
    if (kind === 3) return { ...textOf(letter), kind: deep ? 'text' : 'heading' };
    if (kind === 4)
      return { id: id(), kind: 'table', children: [rowOf(letter), ...some(() => rowOf(letter))] };
    if (kind === 5)
      return { id: id(), kind: 'quote', children: some(() => node(letter, deep + 1)) };
    if (kind === 6 && deep === 0)
      return { id: id(), kind: 'footnote', children: [textOf(letter), node(letter, 1)] };
    return {
      id: id(),
      kind: 'list',
      ordered: next(3) === 0,
      children: some(() => itemOf(letter, deep)),
    };
  };
  const page = (): Page => ({ id: 0, kind: 'page', children: some(() => node('b', 0)) });

  /** `page` with a few changes, some beside each other. */
  const changed = (from: Page, letter: 'W' | 'G'): Page => {
    const out = structuredClone(from);
    let near = next(100);
    for (let edits = 1 + next(3); edits > 0; edits--) {
      type Spot = { all: Any[]; at: number; parent: Any | Page; up: Spot | null };
      const spots: Spot[] = [];
      const visit = (parent: Any | Page, up: Spot | null) => {
        if (!('children' in parent)) return;
        const all = parent.children as Any[];
        for (const [at, child] of all.entries()) {
          const spot = { all, at, parent, up };
          spots.push(spot);
          visit(child, spot);
        }
      };
      visit(out, null);
      // By the last one, as often as not.
      near = next(2) ? near + next(3) : next(100);
      const spot = spots[near % spots.length];
      if (!spot) {
        out.children.push(textOf(letter));
        continue;
      }
      const { all, at, parent, up } = spot;
      const here = all[at] as Any;
      const deep = parent.kind === 'page' ? 0 : 2;
      const head = parent.kind === 'item' && at === 0;
      const beside = (): Any =>
        parent.kind === 'list'
          ? itemOf(letter, letter === 'W' ? 2 : 1)
          : parent.kind === 'table'
            ? rowOf(letter)
            : letter === 'W' && next(2)
              ? textOf(letter)
              : node(letter, deep);
      const what = next(11);
      if (what > 8) {
        // A list in two, with something between, or an item of it out of it,
        // or in the one before.
        if (here.kind !== 'item' || !up) continue;
        const [before, after] = [all.slice(0, at), all.slice(at + 1)] as [Item[], Item[]];
        const list = (children: Item[]): Node[] =>
          children.length ? [{ ...(parent as List), id: id(), children }] : [];
        const last = before.at(-1);
        if (what === 9 && last) {
          last.children.push(...here.children);
          all.splice(at, 1);
        } else if (what === 9) up.all.splice(up.at, 1, ...here.children, ...list(after));
        else
          up.all.splice(
            up.at,
            1,
            ...list(before),
            ...(next(2) ? here.children : [textOf(letter), ...list([here])]),
            ...list(after),
          );
        continue;
      }
      // Of those much alike, which is which can't be told once one is gone.
      if (much && (what === 2 || what === 5 || what === 8)) continue;
      if (
        what === 6 &&
        letter === 'W' &&
        (here.kind === 'text' || here.kind === 'heading') &&
        !head
      ) {
        here.kind = here.kind === 'text' ? 'heading' : 'text';
        here.lines = [here.lines.join(' ')];
        continue;
      }
      if (what === 8 && head && 'lines' in here) {
        here.lines = [''];
        continue;
      }
      if (what < 2) all.splice(at + 1, 0, beside());
      else if (what === 2 && !head && !(parent.kind === 'table' && at === 0)) all.splice(at, 1);
      else if (what === 3 && !head && parent.kind !== 'table') all.splice(at, 0, beside());
      else if ('lines' in here) {
        const end = here.lines.length - 1;
        if (what === 4) here.lines[0] = `${words(letter)} ${here.lines[0]}`;
        else if (what === 5) here.lines = [words(letter)];
        else if (what === 6 && here.kind !== 'heading' && here.kind !== 'row')
          here.lines.push(words(letter));
        else here.lines[end] = `${here.lines[end]} ${words(letter)}`;
        // Words at its end, then Enter: a new item takes what's under the old one's line.
        if (what === 7 && head && up) {
          const under = (parent as Item).children.splice(1);
          const item: Item = { id: id(), kind: 'item', children: [textOf(letter), ...under] };
          up.all.splice(up.at + 1, 0, item);
        } else if (what === 7 && parent.kind === 'table' && up)
          up.all.splice(up.at + 1, 0, textOf(letter));
        else if (what === 7) all.splice(at + 1, 0, textOf(letter));
      } else if (here.kind === 'item') here.children.push(node(letter, 2));
    }
    // An empty item is written only where nothing is in it, or right over it.
    const filled = (nodes: readonly Any[], under: boolean) => {
      for (const [i, each] of nodes.entries()) {
        const [first] = 'children' in each ? each.children : [];
        if (each.kind === 'item' && first && 'lines' in first) {
          const bare = first.lines[0]?.trim() === '';
          if (bare && (each.children.length > 1 || (under && i === 0)))
            first.lines = [words(letter)];
          else first.lines[0] = first.lines[0]?.trimStart() ?? '';
        }
        if ('children' in each) filled(each.children, under || each.kind === 'item');
      }
    };
    // No quote, list or table with nothing in it is left.
    const prune = (nodes: Any[]): Any[] =>
      nodes.filter((each) => {
        if (!('children' in each)) return true;
        const left = prune(each.children);
        each.children = left as never;
        return left.length > 0;
      });
    out.children = prune(out.children) as Node[];
    filled(out.children, false);
    return out;
  };
  return { page, changed };
}

/** `written` in an editor that showed `shown`, merged into `given`. */
function merged(shown: string, written: string, given: string): string {
  const text = new GivenText(given, shown);
  text.write(written);
  return text.text;
}

/** The top-level blocks of `text`, whichever marker a list of them has. */
const topsOf = (text: string) =>
  parseMarkdown(text).children.map(({ position }) =>
    text
      .slice(position?.start.offset, position?.end.offset)
      .replace(/^(?:[-*+]|(\d+)[.)])(?= |$)/gm, (_, number?: string) =>
        number ? `${number}.` : '-',
      ),
  );

/**
 * What's wrong with the top-level blocks of `text`, if anything: those of
 * the text given are all there, in order, without those of it the person
 * changed or took out, and but for lines they changed the words of; and
 * any other is one they wrote.
 */
function changedGiven(text: string, shown: string, written: string, given: string): string | null {
  const [old, mine, theirs] = [shown, written, given].map(topsOf) as [string[], string[], string[]];
  const kept = theirs.filter((block) => !old.includes(block) || mine.includes(block));
  const same = (a: string, b = '') => {
    const [one, two] = [a, b].map((block) => block.split('\n')) as [string[], string[]];
    return (
      one.length === two.length && one.every((line, i) => line === two[i] || /W\d+W/.test(line))
    );
  };
  for (const block of topsOf(text))
    if (block === kept[0] || (!mine.includes(block) && same(block, kept[0]))) kept.shift();
    else if (!mine.includes(block)) return `${block.split('\n')[0]} is in neither`;
  return kept[0] === undefined ? null : `given ${kept[0].split('\n')[0]} isn't there`;
}

/** What's wrong with the merge of a page made from `seed`, if anything. */
function wrongAt(seed: number, much = false): { wrong: string; said: string } | null {
  const { page, changed } = random(seed, much);
  const shown = page();
  const [mine, theirs] = [changed(shown, 'W'), changed(shown, 'G')];
  const [old, written, given] = [shown, mine, theirs].map(({ children }) =>
    write(children, false, seed % 3 === 0),
  ) as [string, string, string];
  const sides = [placesIn(theirs), placesIn(mine)];
  // The page as made reads as it was made, or the test is wrong.
  for (const [text, side] of [
    [given, sides[0]],
    [written, sides[1]],
  ] as const) {
    const bad = side && misplaced(text, [side]);
    if (bad) return { wrong: `the test: ${bad}`, said: text };
  }
  const text = merged(old, written, given);
  const said = `\nshown\n${old}\nwritten\n${written}\ngiven\n${given}\nmerged\n${text}`;
  const all = new Set(text.match(MARK));
  const [inGiven, inMine] = sides as [Map<string, Place>, Map<string, Place>];
  for (const mark of [...inGiven.keys(), ...inMine.keys()])
    if (!all.has(mark) && (!mark.startsWith('b') || (inGiven.has(mark) && inMine.has(mark))))
      return { wrong: `${mark} is gone`, said };
  const wrong = misplaced(text, sides) ?? changedGiven(text, old, written, given);
  return wrong ? { wrong, said } : null;
}

describe('each block of a page both changed', () => {
  const HEAD = '| a | b |\n| - | - |\n';
  it.each([
    [
      'an item under the one before',
      '- [ ] Buy paint\n- [ ] Call Ann\n',
      '- [ ] Buy paint\n- [ ] Book van\n- [ ] Call Ann\n',
      '- [ ] Buy paint\n  - [ ] white, 5 l\n- [ ] Call Ann\n',
      '- [ ] Buy paint\n  - [ ] white, 5 l\n- [ ] Call Ann\n\n* [ ] Buy paint\n* [ ] Book van\n* [ ] Call Ann\n',
    ],
    [
      'one more item under it',
      '- a\n  - b\n- c\n',
      '- a\n  - b\n- mine\n- c\n',
      '- a\n  - b\n  - given\n- c\n',
      '- a\n  - b\n  - given\n- c\n\n* a\n  - b\n* mine\n* c\n',
    ],
    [
      'a second paragraph of an item',
      '- a\n- c\n',
      '- a\n- mine\n- c\n',
      '- a\n\n  given\n- c\n',
      '- a\n\n  given\n- c\n\n* a\n* mine\n* c\n',
    ],
    [
      'code in an item',
      '- a\n- c\n',
      '- a\n- mine\n- c\n',
      '- a\n\n  ```\n  given\n  ```\n- c\n',
      '- a\n\n  ```\n  given\n  ```\n- c\n\n* a\n* mine\n* c\n',
    ],
    [
      'a row, words and a paragraph written after the last',
      `${HEAD}| c | d |\n`,
      `${HEAD}| c w | d |\n\nmine\n`,
      `${HEAD}| c | d |\n| given | e |\n`,
      `${HEAD}| c w | d |\n| given | e |\n\nmine\n`,
    ],
    [
      'a second line, words and a paragraph written after the first',
      'First line\n',
      'First line w\n\nmine\n',
      'First line\ngiven\n',
      'First line w\ngiven\n\nmine\n',
    ],
    [
      'a second paragraph, words and an item written after the first',
      '- a\n- c\n',
      '- a w\n- mine\n- c\n',
      '- a\n\n  given\n- c\n',
      '- a\n\n  given\n- c\n\n* a w\n* mine\n* c\n',
    ],
    [
      'more in an item, a new one taking what was in it',
      '- a\n  - b\n',
      '- a\n- mine\n  - b\n',
      '- a\n  - b\n  - given\n',
      '- a\n  - b\n  - given\n\n* a\n* mine\n  - b\n',
    ],
    [
      'an item under one taken out, which stays with it',
      '- a\n- b\n- c\n',
      '- a\n- c\n',
      '- a\n- b\n  - given\n- c\n',
      '- a\n- b\n  - given\n- c\n\n* a\n* c\n',
    ],
    [
      'a row of a table taken out, whose header stays with it',
      `Start\n\n${HEAD}| c | d |\n\nEnd\n`,
      'Start\n\nEnd\n',
      `Start\n\n${HEAD}| c | d |\n| given | e |\n\nEnd\n`,
      'Start\n\n| a | b |\n| - | - |\n| c | d |\n| given | e |\n\nEnd\n',
    ],
    [
      'one more in a quote',
      '> a\n\nEnd\n',
      '> a w\n\nmine\n\nEnd\n',
      '> a\n>\n> given\n\nEnd\n',
      '> a w\n>\n> given\n\nmine\n\nEnd\n',
    ],
    [
      'an item, and a paragraph after the list, an item written at its end',
      '- a\n\nEnd\n',
      '- a\n- mine\n\nEnd\n',
      '- a more\n\ngiven\n\nEnd\n',
      '- a more\n\n* a\n* mine\n\ngiven\n\nEnd\n',
    ],
    [
      'words in the last item, one taken out and one written',
      '1. a\n2. b\n3. c\n',
      '1. b\n2. mine\n3. c\n',
      '1. a\n2. b\n3. c given\n',
      '1. a\n2. b\n3. c given\n\n1) b\n2) mine\n3) c\n',
    ],
    [
      'another list, both markers taken by those beside it',
      'Top\n\n1. one\n2. two\n\nEnd\n',
      'Top\n\n1. one\n2. twop\n\n1) q\n\n1. r\n\nEnd\n',
      'Top\n\n1. zero\n2. one\n3. two\n\nEnd\n',
      'Top\n\n1. zero\n2. one\n3. two\n\n1) one\n2) twop\n\n1. q\n\n1) r\n\nEnd\n',
    ],
    [
      'an item after code at the page’s edge, which is left as it is',
      '- Create file:\n```yaml\n- name: a\n```\n- Run\n',
      '- Create file:\n```yaml\n- name: a\n```\n- Run\n- mine\n',
      '- Create file:\n```yaml\n- name: a\n```\n- Run\n- Given\n',
      '- Create file:\n```yaml\n- name: a\n```\n- Run\n- Given\n\n* Create file:\n```yaml\n- name: a\n```\n* Run\n* mine\n',
    ],
    [
      'code in an item, with lines like items in it',
      '- a\n\n  ```\n  - x\n  ```\n- b\n',
      '- a\n\n  ```\n  - x\n  ```\n- b\n- mine\n',
      '- a\n\n  ```\n  - x\n  ```\n- b\n- given\n',
      '- a\n\n  ```\n  - x\n  ```\n- b\n- given\n\n* a\n\n  ```\n  - x\n  ```\n* b\n* mine\n',
    ],
    [
      'an item, the list made two with a paragraph between',
      'Top\n\n- a\n- b\n- c\n\nEnd\n',
      'Top\n\n- a\n\nmine\n\n- b\n- c\n\nEnd\n',
      'Top\n\n- a\n- b\n- c\n- given\n\nEnd\n',
      'Top\n\n- a\n- b\n- c\n- given\n\n* a\n\nmine\n\n- b\n- c\n\nEnd\n',
    ],
    [
      'an item, a paragraph written before the list and one in it',
      'Top\n\n- a\n- b\n',
      'Top\n\nmine\n\n- a\n- mine too\n- b\n',
      'Top\n\n- a\n- b\n- given\n',
      'Top\n\nmine\n\n- a\n- b\n- given\n\n* a\n* mine too\n* b\n',
    ],
    [
      'an item whose text goes on at the page’s edge',
      '- one\nlong\n- two\nlong\n',
      '- one\n- mine\n  long\n- two\n  long\n',
      '- one\nlong\n- two\nlong\n- given\nlong\n',
      '- one\nlong\n- two\nlong\n- given\nlong\n\n* one\n* mine\n  long\n* two\n  long\n',
    ],
    [
      'an item in a list a little in',
      ' - a\n - b\n',
      ' - a\n - mine\n - b\n',
      ' - a\n - b\n - given\n',
      ' - a\n - b\n - given\n\n * a\n * mine\n * b\n',
    ],
    [
      'words, one paragraph of an item written and one taken out',
      '- a\n\n  b\n\n  c\n',
      '- a\n\n  mine\n\n  b\n',
      '- a given\n\n  b\n\n  c\n',
      '- a given\n\n  b\n\n  c\n\n* a\n\n  mine\n\n  b\n',
    ],
    [
      'an item taken out, with what was written in it',
      '- a\n- b\n- c\n',
      '- a\n- b\n\n  mine\n- c\n',
      '- a\n- c\n',
      '- a\n- c\n\n* a\n* b\n\n  mine\n* c\n',
    ],
    [
      'an item, one indented and emptied before it',
      '1. one\n2. two\n   - x\n',
      '1. one\n   1. two\n      - x\n2.\n',
      '1. one\n2. two\n   - x\n3. given\n',
      '1. one\n2. two\n   - x\n3. given\n\n1) one\n   1. two\n      - x\n2)\n',
    ],
    [
      'more in an item’s quote, and before it',
      '- Step one\n\n  > q\n\nEnd\n',
      '- Step\n\n  > q\n  >\n  > mine\n\nEnd\n',
      '- Step one more\n\n  > q\n  >\n  > given\n\nEnd\n',
      '- Step one more\n\n  > q\n  >\n  > given\n\n* Step\n\n  > q\n  >\n  > mine\n\nEnd\n',
    ],
    [
      'more in an item’s quote, others after it',
      '- one\n- two\n  > said\n- three\n- four\n',
      '- one\n- two\n  > said\n  >\n  > mine\n- three\n- four\n',
      '- one\n- two\n  > said\n  >\n  > given\n- three\n- four\n',
      '- one\n- two\n  > said\n  >\n  > given\n- three\n- four\n\n* one\n* two\n  > said\n  >\n  > mine\n* three\n* four\n',
    ],
    [
      'a paragraph before it, and a word put right',
      'Buy white pant today\n',
      'Buy white pant today\n\nmine\n',
      'top\n\nBuy white paint today\n',
      'top\n\nBuy white paint today\n\nmine\n',
    ],
    [
      'a footnote anew',
      '[^1]: See the old report\n',
      '[^1]: See the old report\n\n    mine\n',
      '[^1]: Read chapter two\n',
      '[^1]: Read chapter two\n\n[^1]: See the old report\n\n    mine\n',
    ],
  ])('is in what it was, given %s', (_what, shown, written, given, page) => {
    expect(merged(shown, written, given)).toBe(page);
  });

  // Which block is which, where more than one could be.
  it.each([
    [
      'under the item it was, one like it given above',
      '- Email Ann about it\n',
      '- Email Ann about it\n  - mine\n',
      '- Email Bob\n- Email Ann today about it\n',
      '- Email Bob\n- Email Ann today about it\n\n* Email Ann about it\n  - mine\n',
    ],
    [
      'under the step it was, now of another number',
      '- Step 2 paint\n- Step 3 dry\n',
      '- Step 2 paint\n  - mine\n- Step 3 dry\n',
      '- Step 2 dig\n- Step 3 paint\n- Step 4 dry\n',
      '- Step 2 dig\n- Step 3 paint\n- Step 4 dry\n\n* Step 2 paint\n  - mine\n* Step 3 dry\n',
    ],
    [
      'after the paragraph it was, one like it given above',
      'The plan for May is set\n',
      'The plan for May is set\n\nmine\n',
      'The plan for June\n\nThe plan for May is now set\n',
      'The plan for June\n\nThe plan for May is now set\n\nmine\n',
    ],
    [
      'in the item it was, one like it given above',
      '- Email Ann about it\n',
      '- Urgent: Email Ann about it\n',
      '- Email Bob\n- Email Ann about it today\n',
      '- Email Bob\n- Email Ann about it today\n\n* Urgent: Email Ann about it\n',
    ],
    ...['## Milk', '- Milk', '> Milk'].map((milk): [string, string, string, string, string] => [
      `where it was, made ${milk}, with others given above`,
      'Milk\n\nis white\n',
      `${milk}\n\nis white\n`,
      'One\n\nTwo\n\nMilk\n\nis white\n',
      `One\n\nTwo\n\n${milk}\n\nis white\n`,
    ]),
    [
      'where what it’s put in for was',
      'Milk\n\nis white\n',
      '```\ncode\n```\n\nis white\n',
      'One\n\nMilk\n\nis white\n',
      'One\n\n```\ncode\n```\n\nis white\n',
    ],
    [
      'on the task it was, one like it given above',
      '- [ ] Step 2 paint wall\n',
      '- [x] Step 2 paint wall\n',
      '- [ ] Step 1\n- [ ] Step 2 paint the wall\n',
      '- [ ] Step 1\n- [ ] Step 2 paint the wall\n\n* [x] Step 2 paint wall\n',
    ],
    [
      'on no other task',
      '- [ ] Buy milk\n',
      '- [x] Buy milk\n',
      '- [ ] Pay rent\n',
      '- [ ] Pay rent\n\n* [x] Buy milk\n',
    ],
    [
      'after the paragraph a footnote had, one given before that',
      '[^1]: See the report\n',
      '[^1]: See the report\n\n    mine\n',
      '[^1]: First, read this\n\n    See the report\n',
      '[^1]: First, read this\n\n    See the report\n\n[^1]: See the report\n\n    mine\n',
    ],
    [
      'either side of an item, others given in its place',
      '- Buy milk\n',
      '- Pay rent\n- Buy milk\n- Call Ann\n',
      '- Get oat drink\n- Post letter\n',
      '- Get oat drink\n- Post letter\n\n* Pay rent\n* Buy milk\n* Call Ann\n',
    ],
    [
      'on in the word it was, much given after it',
      'Start\n\nEnd\n',
      `Start${'x'.repeat(2_000)}\n\nEnd\n`,
      `Start\n\n${'z'.repeat(20_000)}\n\nEnd\n`,
      `Start${'x'.repeat(2_000)}\n\n${'z'.repeat(20_000)}\n\nEnd\n`,
    ],
    [
      'after its paragraph, many given before it',
      'Milk is white\n',
      'Milk is white\n\nmine\n',
      `${'other\n\n'.repeat(60)}Milk is so white\n`,
      `${'other\n\n'.repeat(60)}Milk is so white\n\nmine\n`,
    ],
    [
      'in a line that had no line break after it',
      '## a b',
      '## a b w\n\nmine',
      '## a b g\r\n',
      '## a b w g\r\n\r\nmine\r\n',
    ],
    [
      'beside what was given in an empty item',
      '- a\n-\n',
      '- a\n- mine\n',
      '- a\n- given\n',
      '- a\n- given\n\n* a\n* mine\n',
    ],
  ])('keeps what is written %s', (_where, shown, written, given, page) => {
    expect(merged(shown, written, given)).toBe(page);
  });

  it('is as given, with nothing written', () => {
    const given = '<!-- a\n- x -->\n\n- b\n\nEnd\n';
    expect(merged('b\n', 'b\n', given)).toBe(given);
    const code = '* a\n```\n- x\n```\n* b\n';
    expect(merged(code, code.replace('- x', '* x'), code)).toContain('\n* x\n');
  });

  it.each([
    ['a paragraph', 'Notes\n\ntext\n', 'Notes\n\ntext\n'],
    ['an item', '- Notes\n\ntext\n', '- Notes\n\ntext\n'],
    ['a quote', '> Notes\n\ntext\n', '> Notes\n\ntext\n'],
    ['another heading', '## Notes\n\ntext\n', '## Notes\ntext\n'],
  ])('keeps a heading made %s apart from the text right under it', (_what, written, page) => {
    const more = '\nmore\n';
    expect(merged('# Notes\ntext\n', written, `# Notes\ntext\n${more}`)).toBe(page + more);
    expect(
      merged('intro\n# Notes\ntext\n', `intro\n\n${written}`, `intro\n# Notes\ntext\n${more}`),
    ).toBe(`intro\n${page.startsWith('#') ? '' : '\n'}${page}${more}`);
  });

  it('puts blank lines around a new heading, whatever is beside it', () => {
    const page = (more: string) => `# A\ntext\n${more}\nEnd\n`;
    expect(merged(page(''), page('\n## mine\n'), page('\ngiven\n'))).toBe(
      page('\n## mine\n\ngiven\n'),
    );
  });

  it('puts a word in a table, its columns wider for it, another cell given', () => {
    const table = (width: number, ...rows: string[]) =>
      ['Name', '-'.repeat(width), ...rows].map((cell) => `| ${cell.padEnd(width)} |\n`).join('');
    expect(
      merged(
        table(4, 'Ann', 'Bob', 'Carl'),
        table(9, 'Ann Marie', 'Bob', 'Carl'),
        table(4, 'Ann', 'Bob', 'Cara'),
      ),
    ).toBe(`${table(9, 'Ann Marie', 'Bob')}| Cara |\n`);
    // But not in the same cell.
    const [mine, given] = [table(4, 'Ann M'), table(4, 'Ann G')];
    expect(merged(table(4, 'Ann'), mine, given)).toBe(`${given}\n${mine}`);
  });

  it('makes no rule of an item, nor puts words where a line is code now', () => {
    expect(merged('- ***\n- a\n', '- ***\n- a\n- mine\n', '- ***\n- a\n- given\n')).toBe(
      '- ***\n- a\n- given\n\n+ ***\n+ a\n+ mine\n',
    );
    expect(merged('a b\n', 'a b mine\n', '```\na b\n```\n')).toBe('```\na b\n```\n\na b mine\n');
  });

  it.each([
    ['a link', 'See https://a.test\n', 'See https://a.test now\n', 'See https://a.test/page\n'],
    ['a number', 'Cost 5\n', 'Cost 5 USD\n', 'Cost 5.50\n'],
  ])('keeps both versions of a line given more of %s', (_what, shown, written, given) => {
    expect(merged(shown, written, given)).toBe(`${given}\n${written}`);
  });

  it('keeps apart what headings with no blank lines around do', () => {
    const page = (a: string, b: string) => `# A\n${a}\n## B\n${b}\n`;
    expect(
      merged(page('One', '- x'), page('One', '- x\n- mine'), page('One', '- x\n- given')),
    ).toBe(`${page('One', '- x\n- given')}\n* x\n* mine\n`);
  });

  it.each([
    ['', false],
    [', whose blocks say much the same', true],
  ])('stays in the item, quote, footnote or table it was in%s', (_what, much) => {
    for (let seed = 1; seed <= 1_500; seed++) {
      const found = wrongAt(seed, much);
      expect(found?.wrong, `seed ${seed}${found?.said}`).toBeUndefined();
    }
  });
});
