import { closeHistory, history, redo, undo } from '@milkdown/kit/prose/history';
import type { Node } from '@milkdown/kit/prose/model';
import { EditorState, TextSelection, type Transaction } from '@milkdown/kit/prose/state';
import { canSplit, Transform } from '@milkdown/kit/prose/transform';
import { expect, it } from 'vite-plus/test';
import { replaceIn, replacement, replacementBeside } from '../src/page/editor/visual/blocks.ts';
import { transformer } from '../src/page/editor/visual/config.ts';
import { undoablePlugin, undoesOver } from '../src/page/editor/visual/plugins.ts';
import { applyKeeping, givenPlugin } from '../src/page/editor/visual/undo-keeps.ts';

// Undo and redo in the visual editor beside text the page was given (#1822).
// It runs in a browser as the editor's schema needs one.

const BODY = `o0001z o0002z o0003z

- o0004z
- o0005z o0006z
  - o0007z

> o0008z
>
> o0009z o0010z

## o0011z o0012z

| o0013z | o0014z |
| ------ | ------ |
| o0015z | o0016z |

o0017z o0018z
`;

/** The words of a page, each with who wrote it: `o` there at first, `p` the person's, `g` given. */
const wordsOf = (doc: Node) =>
  new Set(doc.textBetween(0, doc.content.size, ' ', ' ').match(/[opg]\d{4}z/g) ?? []);

async function pages() {
  const t = await transformer();
  const doc = t.parse(BODY);
  const plugins = () => [history(), undoablePlugin(), givenPlugin()];
  return { doc, t, fresh: () => EditorState.create({ doc, plugins: plugins() }) };
}

/** `next`, given to the page as `putIn` and `show` do. */
function give(state: EditorState, next: Node, beside: boolean): EditorState {
  const change = (beside ? replacementBeside : replacement)(state.doc, next);
  if (!change) return state;
  const tr = replaceIn(state.tr, change, 0, undoesOver(state)).setMeta('addToHistory', false);
  return state.apply(tr);
}

/** Undo or redo once: what the page is then, and what the history alone made of it. */
function step(state: EditorState, command: typeof undo): { state: EditorState; raw: Node } | null {
  let tr: Transaction | null = null;
  command(state, (made) => (tr = made));
  return tr && { state: applyKeeping(state, tr), raw: (tr as Transaction).doc };
}

it('keeps every word given, and every word an undo brings back, in random orders', async () => {
  const { doc, fresh } = await pages();
  let [kept, undone] = [0, 0];
  for (let seed = 1; seed <= 400; seed++) {
    let random = seed;
    const pick = (below: number) => (random = (random * 48271) % 2147483647) % below;
    for (let i = 0; i < 4; i++) pick(2);
    let state = fresh();
    let count = 100;
    // Each made once: letters taken out between two can make one nobody wrote.
    const made = wordsOf(doc);
    const word = (by: 'p' | 'g') => {
      const one = `${by}${String(count++).padStart(4, '0')}z`;
      made.add(one);
      return one;
    };
    const words = (of: Node) => [...wordsOf(of)].filter((each) => made.has(each));
    const log: string[] = [];
    // Given words the person took out: redo may, again.
    const took = new Set<string>();
    // Words redo brought back, gone since: undoing that takes them out.
    const redone = new Set<string>();
    const blocks = (of: Node) => {
      const all: { node: Node; at: number }[] = [];
      of.descendants((node, at) => {
        if (node.isTextblock) all.push({ node, at: at + 1 });
        return !node.isTextblock;
      });
      return all;
    };
    const place = (of: Node) => {
      const all = blocks(of);
      const { node, at } = all[pick(all.length)]!;
      return at + pick(node.content.size + 1);
    };
    const { schema } = doc.type;
    const paragraph = (text: string) => schema.nodes['paragraph']!.create(null, schema.text(text));
    for (let turn = 0; turn < 24; turn++) {
      const before = state;
      const next = pick(12);
      if (next <= 4) {
        const { tr } = state;
        const at = place(state.doc);
        const to = pick(2) ? place(state.doc) : Math.min(at + pick(8), state.doc.content.size);
        tr.setSelection(TextSelection.between(tr.doc.resolve(at), tr.doc.resolve(to)));
        const kind = pick(5);
        const typed = word('p');
        if (kind === 0) tr.insertText(` ${typed} `, at);
        else if (kind === 1) tr.insertText(` ${typed} `);
        else if (kind === 2) tr.deleteSelection();
        else if (kind === 3 && canSplit(tr.doc, at)) tr.split(at);
        else tr.insert(tr.doc.resolve(at).before(1), paragraph(typed));
        if (pick(3) > 0) closeHistory(tr);
        state = state.apply(tr);
        const [was, now] = [new Set(words(before.doc)), new Set(words(state.doc))];
        for (const each of was) if (!now.has(each)) took.add(each);
        // Letters left beside each other can spell a word again: that one is theirs.
        for (const each of now) if (!was.has(each) && each !== typed) made.delete(each);
        log.push(`person ${kind} at ${at} to ${to}`);
      } else if (next <= 7) {
        const given = new Transform(state.doc);
        for (let n = pick(3); n >= 0; n--) {
          const all = blocks(given.doc);
          const { node, at } = all[pick(all.length)]!;
          const kind = pick(4);
          if (kind === 0) given.insert(at + node.content.size, schema.text(` ${word('g')}`));
          else if (kind === 1) given.insert(given.doc.resolve(at).before(1), paragraph(word('g')));
          else if (kind === 2)
            given.replaceWith(at, at + node.content.size, schema.text(`${word('g')} ${word('g')}`));
          else given.insert(at, schema.text(`${word('g')} `));
        }
        state = give(state, given.doc, pick(2) === 0);
        log.push('given');
      } else {
        const command = next <= 10 ? undo : redo;
        const stepped = step(state, command);
        if (!stepped) continue;
        state = stepped.state;
        state.doc.check();
        undone++;
        log.push(command === undo ? 'undo' : 'redo');
        const [was, raw, now] = [before.doc, stepped.raw, state.doc].map(
          (of) => new Set(words(of)),
        ) as [Set<string>, Set<string>, Set<string>];
        const told = `seed ${seed}: ${log.join(', ')}${[before.doc, stepped.raw, state.doc].map((of) => `\n${of.toString()}`).join('')}`;
        for (const each of was)
          if (each.startsWith('g') && !(command === redo ? took : redone).has(each)) {
            expect(now.has(each), `${each} given, ${told}`).toBe(true);
            if (!raw.has(each)) kept++;
          }
        if (command === redo) for (const each of now) if (!was.has(each)) redone.add(each);
        for (const each of raw)
          if (!was.has(each)) expect(now.has(each), `${each} back, ${told}`).toBe(true);
      }
    }
  }
  // Enough of each for the checks above to mean something.
  expect(undone).toBeGreaterThan(1000);
  expect(kept).toBeGreaterThan(100);
});

it('leaves undo to the history where nothing was given over a change', async () => {
  const { fresh, doc } = await pages();
  let state = fresh();
  const type = (text: string, at: number) =>
    (state = state.apply(closeHistory(state.tr.insertText(text, at))));
  type('p0001z ', 1);
  const next = new Transform(state.doc);
  next.insert(next.doc.content.size, doc.type.schema.nodes['paragraph']!.create());
  next.insert(next.doc.content.size - 1, doc.type.schema.text('g0001z'));
  state = give(state, next.doc, false);
  const made = step(state, undo)!;
  expect(made.state.doc.eq(made.raw)).toBe(true);
  expect(made.state.doc.textContent).toContain('g0001z');
  expect(made.state.doc.textContent).not.toContain('p0001z');
});
