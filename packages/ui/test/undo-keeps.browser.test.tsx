import { closeHistory, history, redo, undo } from '@milkdown/kit/prose/history';
import type { Node } from '@milkdown/kit/prose/model';
import { EditorState, TextSelection, type Transaction } from '@milkdown/kit/prose/state';
import {
  addColumnAfter,
  addRowAfter,
  CellSelection,
  cellAround,
  deleteCellSelection,
  deleteColumn,
  deleteRow,
  moveTableColumn,
  moveTableRow,
  tableEditing,
} from '@milkdown/kit/prose/tables';
import { canSplit, findWrapping, liftTarget, Transform } from '@milkdown/kit/prose/transform';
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

const textOf = (doc: Node) => doc.textBetween(0, doc.content.size, ' ', ' ');

/** The words of a page, each with who wrote it: `o` there at first, `p` the person's, `g` given. */
const wordsOf = (doc: Node) =>
  new Set(doc.textBetween(0, doc.content.size, ' ', ' ').match(/[opg]\d{4}z/g) ?? []);

const timesIn = (doc: Node, word: string) => textOf(doc).split(word).length;

/** `doc` as it shows, but for empty paragraphs, which the page's Markdown has none of. */
const shownIn = (doc: Node) => doc.toString().replace(/(, )?\bparagraph(?!\()/g, '');

/** Whether a table's row in `doc` has no cells. */
function cellless(doc: Node): boolean {
  let found = false;
  doc.descendants((node) => {
    found ||= node.type.spec['tableRole'] === 'row' && node.childCount === 0;
    return !found;
  });
  return found;
}

/** Whether `doc` has the end or start of `word` alone. */
const halfOf = (doc: Node, word: string) =>
  doc
    .textBetween(0, doc.content.size, ' ', ' ')
    .split(' ')
    .some((each) => each !== '' && (word.endsWith(each) || word.startsWith(each)));

async function pages(body = BODY) {
  const t = await transformer();
  const doc = t.parse(body);
  const plugins = () => [history(), undoablePlugin(), givenPlugin(), tableEditing()];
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
  return tr && { state: applyKeeping(state, tr), raw: state.apply(tr).doc };
}

it('keeps every word given, and every word an undo brings back, in random orders', async () => {
  const { doc, fresh } = await pages();
  /** What a press of `command` makes of `state` with the cursor in the cell `at` is in, if it's in one. */
  const inTable = (
    state: EditorState,
    at: number,
    command: (state: EditorState, dispatch: (tr: Transaction) => void) => boolean,
    cells = false,
  ) => {
    const $cell = cellAround(state.doc.resolve(at));
    if (!$cell) return null;
    const { tr } = state;
    let made = null as Transaction | null;
    try {
      if (cells) tr.setSelection(CellSelection.colSelection($cell));
      else tr.setSelection(TextSelection.near(tr.doc.resolve(at)));
      command(state.apply(tr), (one) => (made = one));
    } catch {
      // No such row or column to move, or a row left without cells.
    }
    return made && closeHistory(made);
  };
  const commands = [
    addColumnAfter,
    addRowAfter,
    deleteColumn,
    deleteRow,
    moveTableColumn({ from: 0, to: 1 }),
    moveTableRow({ from: 1, to: 2 }),
  ];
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
    // Given words the person took out, or undo brought back: redo may take them out, again.
    const took = new Set<string>();
    // Words redo brought back, gone since: undoing that takes them out.
    const redone = new Set<string>();
    // Words a given text took out: what was undone or redone in vain needn't bring those back.
    const gone = new Set<string>();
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
      // The table plugin mends a row without cells after each undo, and the history then loses its
      // place, given text or not.
      if (cellless(state.doc)) break;
      const before = state;
      const next = pick(12);
      if (next <= 4) {
        const { tr } = state;
        const at = place(state.doc);
        const to = pick(2) ? place(state.doc) : Math.min(at + pick(8), state.doc.content.size);
        tr.setSelection(TextSelection.between(tr.doc.resolve(at), tr.doc.resolve(to)));
        const chosen = pick(12);
        // No wrapping or lifting in a table, which the editor never does.
        const kind =
          (chosen === 6 || chosen === 7) && cellAround(state.doc.resolve(at)) ? 5 : chosen;
        const typed = word('p');
        if (kind === 0) tr.insertText(` ${typed} `, at);
        else if (kind === 1) tr.insertText(` ${typed} `);
        else if (kind === 2) tr.deleteSelection();
        else if (kind === 3 && canSplit(tr.doc, at)) tr.split(at);
        else if (kind === 4) tr.insert(tr.doc.resolve(at).before(1), paragraph(typed));
        else if (kind === 5) tr.setBlockType(at, at, schema.nodes['heading']!, { level: 2 });
        else if (kind === 6) {
          const range = tr.doc.resolve(at).blockRange();
          const wrap = range && findWrapping(range, schema.nodes['blockquote']!);
          if (range && wrap) tr.wrap(range, wrap);
        } else if (kind === 7) {
          const range = tr.doc.resolve(at).blockRange();
          const target = range && liftTarget(range);
          if (range && typeof target === 'number') tr.lift(range, target);
        } else if (kind === 8) {
          const $at = tr.doc.resolve(at);
          for (let depth = $at.depth; depth > 0; depth--)
            if ($at.node(depth).type.name === 'list_item') {
              tr.setNodeMarkup($at.before(depth), null, {
                ...$at.node(depth).attrs,
                checked: true,
              });
              break;
            }
        }
        if (pick(3) > 0) closeHistory(tr);
        const table =
          kind === 9 || kind === 10
            ? inTable(state, at, commands[pick(commands.length)]!)
            : kind === 11
              ? inTable(state, at, deleteCellSelection, true)
              : null;
        state = table ? state.applyTransaction(table).state : state.apply(tr);
        const [was, now] = [new Set(words(before.doc)), new Set(words(state.doc))];
        for (const each of was) if (!now.has(each)) took.add(each);
        // Letters left beside each other can spell a word again: that one is theirs.
        for (const each of now)
          if (each !== typed && timesIn(state.doc, each) > timesIn(before.doc, each))
            made.delete(each);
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
        const now = new Set(words(state.doc));
        for (const each of words(before.doc)) if (!now.has(each)) gone.add(each);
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
        // Where the history alone takes out and puts in no word, it's right as it is.
        const texts = [before.doc, stepped.raw].map((of) =>
          (textOf(of).match(/\S+/g) ?? []).toSorted().join(' '),
        );
        const told = `seed ${seed}: ${log.join(', ')}${[before.doc, stepped.raw, state.doc].map((of) => `\n${of.toString()}`).join('')}`;
        if (texts[0] === texts[1])
          expect(shownIn(state.doc), `left alone, ${told}`).toBe(shownIn(stepped.raw));
        for (const each of was)
          // Text there at first is nobody's to take out either.
          if (!each.startsWith('p') && !(command === redo ? took : redone).has(each)) {
            expect(now.has(each), `${each} given, ${told}`).toBe(true);
            if (!raw.has(each)) kept++;
          }
        // What one brings back, the other takes out.
        for (const each of now) if (!was.has(each)) (command === redo ? redone : took).add(each);
        for (const each of raw)
          // Not one made whole by letters that stayed there.
          if (!was.has(each) && !halfOf(before.doc, each) && !gone.has(each))
            expect(now.has(each), `${each} back, ${told}`).toBe(true);
      }
    }
  }
  // Enough of each for the checks above to mean something.
  expect(undone).toBeGreaterThan(1000);
  expect(kept).toBeGreaterThan(50);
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

/** A page of `body`: what the person does, what it's given as Markdown, and undo. */
async function page(body: string) {
  const { t, fresh } = await pages(body);
  let state = fresh();
  const at = (text: string) => {
    let found = -1;
    state.doc.descendants((node, pos) => {
      const i = node.isTextblock ? node.textContent.indexOf(text) : -1;
      if (i >= 0 && found < 0) found = pos + 1 + i;
    });
    if (found < 0) throw new Error(`No ${text}`);
    return found;
  };
  const own = (tr: Transaction) => void (state = applyKeeping(state, closeHistory(tr)));
  return {
    text: () => t.serialize(state.doc),
    /** Replace from the start of `from` to the end of `to` with `text`. */
    over(from: string, to: string, text: string) {
      const [start, end] = [at(from), at(to) + to.length];
      const { tr } = state;
      tr.setSelection(TextSelection.create(tr.doc, start, end));
      own(text === '' ? tr.deleteSelection() : tr.insertText(text));
    },
    after: (text: string, more: string) => own(state.tr.insertText(more, at(text) + text.length)),
    /** One change of many steps. */
    each(change: (tr: Transaction) => void) {
      const { tr } = state;
      change(tr);
      own(tr);
    },
    /** Press `command` with the cursor in `text`. */
    command(
      text: string,
      command: (state: EditorState, dispatch: (tr: Transaction) => void) => boolean,
    ) {
      state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, at(text))));
      let made = null as Transaction | null;
      command(state, (tr) => (made = tr));
      if (!made) throw new Error('Nothing done');
      own(made);
    },
    give: (markdown: string) => void (state = give(state, t.parse(markdown), false)),
    undo() {
      const stepped = step(state, undo);
      if (!stepped) return false;
      state = stepped.state;
      state.doc.check();
      return true;
    },
    redo() {
      const stepped = step(state, redo);
      if (stepped) state = stepped.state;
    },
    head: () => state.selection.$head.parent.textContent,
  };
}

it.each([
  ['an item', '- apple pie\n- banana\n- cherry\n', '- cherry', ' pie'],
  ['a sentence', 'apple pie, banana and cherry\n', 'cherry', ' pie'],
])('still undoes what was done before in %s of the same block', async (_what, body, last, gone) => {
  const p = await page(body);
  p.over(gone, gone, '');
  p.after('cherry', ' helo there');
  p.give(p.text().replace('helo', 'hello'));
  p.undo();
  expect(p.text()).toContain(`${last} hello there`);
  expect(p.head()).toContain('cherry');
  p.undo();
  expect(p.text()).toBe(body.replace('cherry', 'cherry hello there'));
});

it('adds nothing where undo only takes out', async () => {
  const p = await page('The cat sat.\n');
  p.after('The', ' quick bronw');
  p.give('The quick brown cat sat.\n');
  p.undo();
  expect(p.text()).toBe('The quick brown cat sat.\n');
});

it('undoes a change made in many places in all but those given text since', async () => {
  const p = await page('- a foo\n- b foo\n- c foo\n');
  p.each((tr) => {
    const places: number[] = [];
    tr.doc.descendants((node, pos) => {
      if (node.isText) places.push(pos + 2);
    });
    for (const at of places.toReversed()) tr.insertText('bar', at, at + 3);
  });
  expect(p.text()).toBe('- a bar\n- b bar\n- c bar\n');
  p.give('- a bar\n- b bars\n- c bar\n');
  p.undo();
  expect(p.text()).toContain('- a foo\n- b bars\n- c foo\n');
});

it('gives back what they took out, though a block elsewhere says it', async () => {
  const p = await page('- milk\n- eggs\n- almond milk\n');
  p.over('milk', 'eggs', 'typed words');
  p.give('- typed given words\n- almond milk\n');
  p.undo();
  expect(p.text()).toBe('- typed given words\n- almond milk\n\nmilk\n\neggs\n');
});

it.each([
  ['the same words are in another', '- no\n- so mine big words end\n', 'so mine big words end'],
  ['it is a link', '- no\n- other\n', '[so mine words end](https://given.test/)'],
])('keeps an item given where %s', async (_what, body, given) => {
  const p = await page(body);
  p.over('no', 'no', 'so mine words end');
  const now = body.replace('no', given);
  p.give(now);
  p.undo();
  expect(p.text()).toContain(now);
});

it('puts nothing in twice, undone and redone', async () => {
  const p = await page('Start one\n\nEnd\n');
  p.over('Start one', 'Start one', 'other');
  p.give('Start one given\n\nMore given\n\nEnd\n');
  for (let i = 0; i < 3; i++) {
    p.undo();
    expect(p.text()).toBe('Start one given\n\nMore given\n\nEnd\n');
    p.redo();
    expect(p.text()).toBe('Start one given\n\nMore given\n\nEnd\n');
  }
});

it('undoes what nobody touched, however much was given around it', async () => {
  const p = await page('Top\n\nMiddle\n\nEnd\n');
  p.after('Middle', ' mine');
  for (let i = 0; i < 2100; i++) {
    p.give(`Top${' a'.repeat(i + 1)}\n\nMiddle mine\n\nEnd${' b'.repeat(i)}\n`);
  }
  p.undo();
  expect(p.text()).toContain('\n\nMiddle\n\n');
});

it('undoes a tick, and what was typed before it, with a word given under it', async () => {
  const p = await page('- [ ] milk\n  - [ ] eggs\n  - [ ] ham\n');
  p.after('ham', ' mine');
  p.each((tr) => {
    tr.setNodeMarkup(1, null, { ...tr.doc.nodeAt(1)?.attrs, checked: true });
  });
  expect(p.text()).toContain('- [x] milk');
  p.give(p.text().replace('eggs', 'eggs given'));
  p.undo();
  expect(p.text()).toBe('- [ ] milk\n  - [ ] eggs given\n  - [ ] ham mine\n');
  p.undo();
  expect(p.text()).toBe('- [ ] milk\n  - [ ] eggs given\n  - [ ] ham\n');
});

it('gives back a selection typed over into a list as it was, with a word given after it', async () => {
  const p = await page('Para one\n\n- first second\n- third\n\nEnd\n');
  p.over('one', 'first', 'x');
  const now = p.text();
  p.give(now.replace('second', 'second given'));
  expect(p.text()).not.toBe(now);
  p.undo();
  expect(p.text()).toBe('Para one\n\n- first second given\n- third\n\nEnd\n');
});

it('keeps a column added whole once a cell of it was given text', async () => {
  const p = await page('| Name | City |\n| --- | --- |\n| Ann | Rome |\n| Bob | Oslo |\n');
  p.each((tr) => {
    const after: number[] = [];
    tr.doc.descendants((node, pos, _parent, index) => {
      if (/^table_(cell|header)$/.test(node.type.name) && index === 0)
        after.push(pos + node.nodeSize);
    });
    for (const at of after.toReversed()) {
      const { type } = tr.doc.resolve(at).nodeBefore!;
      tr.insert(at, type.createAndFill()!);
    }
  });
  const rows = (text: string) =>
    text.split('\n').map((row) => row.split('|').map((cell) => cell.trim()));
  p.give(p.text().replace(/(\| Ann +\|) +\|/, '$1 given |'));
  const given = rows(p.text());
  expect(given[2]).toEqual(['', 'Ann', 'given', 'Rome', '']);
  p.undo();
  expect(rows(p.text())).toEqual(given);
});

it('brings nothing back twice where code was made text', async () => {
  const p = await page('```\nfirst line\nsecond line\n```\n');
  p.each((tr) => {
    const { nodes } = tr.doc.type.schema;
    const line = (text: string) => nodes['paragraph']!.create(null, tr.doc.type.schema.text(text));
    tr.replaceWith(0, tr.doc.content.size, [line('first line'), line('second line')]);
  });
  p.give('first line\n\nsecond given line\n');
  p.undo();
  expect(p.text()).toBe('first line\n\nsecond given line\n');
});

it('brings a table back whole', async () => {
  const table = '| a | b |\n| --- | --- |\n| c | d |\n';
  const p = await page(`${table}\nEnd\n`);
  const whole = p.text();
  p.each((tr) => {
    const { schema } = tr.doc.type;
    tr.replaceWith(
      0,
      tr.doc.child(0).nodeSize,
      schema.nodes['paragraph']!.create(null, schema.text('typed words')),
    );
  });
  p.give('typed given words\n\nEnd\n');
  p.undo();
  expect(p.text()).toBe(`typed given words\n\n${whole}`);
});

/** A table of `rows`, and what the page then says as rows of cells. */
const tableOf = (rows: string[][]) =>
  [rows[0]!, rows[0]!.map(() => '---'), ...rows.slice(1)]
    .map((row) => `| ${row.join(' | ')} |\n`)
    .join('');
const rowsOf = (text: string) =>
  text
    .split('\n')
    .filter((row) => row.startsWith('|') && !/^\|[ :|-]+\|$/.test(row))
    .map((row) =>
      row
        .split('|')
        .slice(1, -1)
        .map((cell) => cell.trim()),
    );

const LETTERS = [
  ['a1', 'b1', 'c1'],
  ['a2', 'b2', 'c2'],
  ['a3', 'b3', 'c3'],
];

it('undoes what was typed before a column was added, once a cell of that was given text', async () => {
  const p = await page(tableOf(LETTERS));
  p.after('c3', ' mine');
  p.command('a1', addColumnAfter);
  const wide = rowsOf(p.text());
  p.give(tableOf(wide.map((row, i) => (i === 1 ? [row[0]!, 'given', ...row.slice(2)] : row))));
  const now = [
    ['a1', '', 'b1', 'c1'],
    ['a2', 'given', 'b2', 'c2'],
  ];
  p.undo();
  expect(rowsOf(p.text())).toEqual([...now, ['a3', '', 'b3', 'c3 mine']]);
  p.redo();
  expect(rowsOf(p.text())).toEqual([...now, ['a3', '', 'b3', 'c3 mine']]);
  p.undo();
  p.undo();
  expect(rowsOf(p.text())).toEqual([...now, ['a3', '', 'b3', 'c3']]);
});

it('keeps the other headers where a column was moved twice, with one given since', async () => {
  const p = await page(
    tableOf([
      ['Ann', 'Bob', 'Cy'],
      ['a2', 'b2', 'c2'],
      ['a3', 'b3', 'c3'],
    ]),
  );
  p.give(p.text().replace('Ann', 'Ann early').replace('Bob', 'Bob earlier'));
  p.command('Ann', moveTableColumn({ from: 0, to: 1 }));
  p.command('Ann', moveTableColumn({ from: 1, to: 2 }));
  p.give(p.text().replace('Cy', 'Cy given'));
  while (p.undo()) {
    for (const header of ['Ann early', 'Bob earlier', 'Cy given'])
      expect(p.text()).toContain(header);
  }
});

it('gives back the cells cleared but for one given text since', async () => {
  const p = await page(
    tableOf([
      ['Task', 'Done', 'Paid'],
      ['t1', 'yes', 'no'],
      ['t2', 'no', 'yes'],
      ['t3', 'yes', 'no'],
      ['t4', 'later', 'yes'],
    ]),
  );
  p.command('yes', (state, dispatch) => {
    const place = (text: string) => {
      let found = 0;
      state.doc.descendants((node, pos) => {
        if (node.isTextblock && node.textContent === text) found = pos;
      });
      return state.doc.resolve(found);
    };
    const first = cellAround(state.selection.$from)!;
    const { tr } = state;
    tr.setSelection(new CellSelection(first, cellAround(place('later'))!));
    return deleteCellSelection(state.apply(tr), dispatch);
  });
  const cleared = rowsOf(p.text());
  expect(cleared.map((row) => row[1])).toEqual(['Done', '', '', '', '']);
  p.give(tableOf(cleared.map((row, i) => (i === 2 ? [row[0]!, 'maybe', row[2]!] : row))));
  p.undo();
  expect(rowsOf(p.text()).map((row) => row[1])).toEqual(['Done', 'yes', 'maybe', 'yes', 'later']);
  expect(p.text().trimEnd().split('\n').at(-1)).toBe('no');
});

it.each([
  ['We land here.', 'We', ' is', 'We this land here.', 'is land', 'this land'],
  ['one two', 'one', ' note', 'one notes two', 'note', 'notes'],
])(
  'adds no part of a word where one typed was mended, in %s',
  async (body, after, typed, _now, was, given) => {
    const p = await page(`${body}\n`);
    p.after(after, typed);
    p.give(p.text().replace(was, given));
    const now = p.text();
    p.undo();
    expect(p.text()).toBe(now);
  },
);

it('keeps all that was given in several places one step wrapped', async () => {
  const p = await page('one\n\ntwo\n\nthree\n\nend\n');
  p.each((tr) => {
    const { schema } = tr.doc.type;
    const line = schema.nodes['paragraph']!.create(null, schema.text('mineC words'));
    const ends: number[] = [];
    tr.doc.forEach((node, at) => void ends.push(at + node.nodeSize));
    tr.insert(ends[2]!, line);
    tr.insertText(' mineB', ends[1]! - 1).insertText(' mineA', ends[0]! - 1);
    const range = tr.doc.resolve(1).blockRange(tr.doc.resolve(tr.doc.content.size - 6))!;
    tr.wrap(range, findWrapping(range, schema.nodes['blockquote']!)!);
  });
  const now = p.text();
  p.give(now.replace('mineA', 'mineGAA').replace('mineB', 'mineGBB').replace('mineC', 'mineC GC'));
  p.undo();
  for (const given of ['mineGAA', 'mineGBB', 'GC']) expect(p.text()).toContain(given);
});

it('puts nothing beside a table where a column kept is redone', async () => {
  const p = await page(tableOf(LETTERS));
  p.command('a1', addColumnAfter);
  p.give(
    tableOf(rowsOf(p.text()).map((row, i) => (i > 0 ? [row[0]!, 'given', ...row.slice(2)] : row))),
  );
  const now = p.text();
  for (let i = 0; i < 2; i++) {
    p.undo();
    expect(p.text()).toBe(now);
    p.redo();
    expect(p.text()).toBe(now);
  }
});
