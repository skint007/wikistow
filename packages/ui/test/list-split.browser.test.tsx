import { history, undo } from '@milkdown/kit/prose/history';
import type { Node } from '@milkdown/kit/prose/model';
import { EditorState, TextSelection } from '@milkdown/kit/prose/state';
import { act, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import { userEvent } from 'vite-plus/test/browser/context';
import type { EditorSurfaceHandle } from '../src/page/editor/surface.ts';
import { loadSyntaxNodes, transformer } from '../src/page/editor/visual/config.ts';
import { writesAsShown } from '../src/page/editor/visual/fidelity.ts';
import { FORMATS, type Format } from '../src/page/editor/visual/formatting.ts';
import VisualSurface from '../src/page/editor/visual/visual-surface.tsx';
import { viewOf } from './editor-view.ts';
import { pollActing } from './acting.ts';

// The list buttons on lines typed with Shift+Enter (#956): out of a list,
// a selection across line breaks makes an item of each line it covers.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const LINES = [
  'Gather all ingredients.',
  'Brown meats. Set aside.',
  'Sauté veggies until tender.',
  'Add-back meat and dry ingredients.',
  'Add wet ingredients and beans.',
  'Bring to a boil; reduce heat to medium-low. Cover the pot; simmer until meat and vegetables are very tender and flavors have developed, about 90 minutes, stirring occasionally.',
];
const RECIPE = `${LINES.join('\\\n')}\n`;

// Where `text` starts in `doc`, plus `offset`.
function at(doc: Node, text: string, offset = 0): number {
  let found = -1;
  doc.descendants((node, pos) => {
    const index = node.isText ? (node.text ?? '').indexOf(text) : -1;
    if (found < 0 && index >= 0) found = pos + index + offset;
  });
  if (found < 0) throw new Error(`No text ${text}`);
  return found;
}

const end = (doc: Node, text: string) => at(doc, text, text.length);

/** `markdown` read as the editor reads it, selected from `from` to `to` (a cursor if `to` is left out). */
async function opened(
  markdown: string,
  from: (doc: Node) => number,
  to: (doc: Node) => number = from,
): Promise<EditorState> {
  const doc = (await transformer()).parse(markdown);
  return EditorState.create({
    doc,
    plugins: [history()],
    selection: TextSelection.create(doc, from(doc), to(doc)),
  });
}

/**
 * `state` after `format`'s button, which must apply: asked first, as the
 * toolbar asks to enable it, with nothing done.
 */
function pressed(state: EditorState, format: Format): EditorState {
  expect(format.run(state)).toBe(true);
  let next = state;
  expect(format.run(state, (tr) => (next = state.apply(tr)))).toBe(true);
  return next;
}

const written = async (state: EditorState) => (await transformer()).serialize(state.doc);

// The six lines, whole.
const ALL: [(doc: Node) => number, (doc: Node) => number] = [
  (doc) => at(doc, LINES[0] as string),
  (doc) => end(doc, LINES[5] as string),
];

describe('a list button across Shift+Enter line breaks', () => {
  it('makes an item of each line selected whole, written as a plain list', async () => {
    const state = await opened(RECIPE, ...ALL);
    const next = pressed(state, FORMATS.orderedList);
    const list = next.doc.firstChild;
    expect(list?.type.name).toBe('ordered_list');
    expect(list?.childCount).toBe(6);
    expect(next.doc.childCount).toBe(1);
    const markdown = await written(next);
    expect(markdown).toBe(LINES.map((line, i) => `${i + 1}. ${line}\n`).join(''));
    expect(markdown).not.toContain('\\');
  });

  it.each([
    ['bulleted', FORMATS.bulletList, '- '],
    ['checklist', FORMATS.taskList, '- [ ] '],
  ])('does the same for a %s list, each line its own item', async (_, format, marker) => {
    const state = await opened(RECIPE, ...ALL);
    const markdown = await written(pressed(state, format));
    expect(markdown).toBe(LINES.map((line) => `${marker}${line}\n`).join(''));
  });

  it('gives each line of a checklist a box', async () => {
    const state = await opened(RECIPE, ...ALL);
    const list = pressed(state, FORMATS.taskList).doc.firstChild;
    const boxes: unknown[] = [];
    list?.forEach((item) => boxes.push(item.attrs['checked']));
    expect(boxes).toEqual([false, false, false, false, false, false]);
  });

  it('splits only the lines the selection covers, from part of one to part of another', async () => {
    const state = await opened(
      RECIPE,
      (doc) => at(doc, 'meat and dry'),
      (doc) => at(doc, 'boil'),
    );
    const markdown = await written(pressed(state, FORMATS.orderedList));
    expect(markdown).toBe(
      `${LINES.slice(0, 3).join('\\\n')}\n\n` +
        LINES.slice(3)
          .map((line, i) => `${i + 1}. ${line}\n`)
          .join(''),
    );
  });

  it('leaves the line breaks at the very edges of the selection, outside it', async () => {
    // From the end of the third line to the start of the last: the breaks
    // either side are in it, but no line before the fourth or after the fifth.
    const state = await opened(
      RECIPE,
      (doc) => end(doc, LINES[2] as string),
      (doc) => end(doc, LINES[4] as string),
    );
    const markdown = await written(pressed(state, FORMATS.bulletList));
    expect(markdown).toBe(
      `${LINES.slice(0, 3).join('\\\n')}\n\n- ${LINES[3]}\n- ${LINES[4]}\n\n${LINES[5]}\n`,
    );
  });

  it.each([
    ['a cursor', (doc: Node) => at(doc, 'meats'), undefined],
    [
      'a selection within one line',
      (doc: Node) => at(doc, 'Brown'),
      (doc: Node) => end(doc, 'meats'),
    ],
  ])('makes one item that keeps its line breaks for %s', async (_, from, to) => {
    const state = await opened(RECIPE, from, to);
    const list = pressed(state, FORMATS.orderedList).doc.firstChild;
    expect(list?.type.name).toBe('ordered_list');
    expect(list?.childCount).toBe(1);
    let breaks = 0;
    list?.descendants((node) => void (breaks += node.type.name === 'hardbreak' ? 1 : 0));
    expect(breaks).toBe(5);
  });

  it.each([
    [
      'a quote',
      '> One\\\n> two\n>\n> three\\\n> four\n',
      '> - One\n> - two\n> - three\n> - four\n',
      'One',
    ],
    ['an alert', '> [!NOTE]\n> One\\\n> two\n', '> [!NOTE]\n>\n> - One\n> - two\n', 'One'],
    // Its marker stays on its own line, out of the list.
    [
      'an alert from its marker',
      '> [!NOTE]\n> One\\\n> two\n',
      '> [!NOTE]\n>\n> - One\n> - two\n',
      '[!NOTE]',
    ],
  ])('splits each selected paragraph, in %s too', async (_, page, list, from) => {
    const state = await opened(
      page,
      (doc) => at(doc, from),
      (doc) => end(doc, page.includes('four') ? 'four' : 'two'),
    );
    expect(await written(pressed(state, FORMATS.bulletList))).toBe(list);
  });

  it('makes no item of an empty line, nor of the line break a paragraph ends with', async () => {
    const opening = await opened('One\\\n\\\ntwo\n', (doc) => at(doc, 'One'));
    // A line break at the end, which Markdown can't write.
    const lineBreak = opening.schema.nodes['hardbreak']!.create();
    const tr = opening.tr.insert(end(opening.doc, 'two'), lineBreak);
    const state = opening.apply(
      tr.setSelection(TextSelection.create(tr.doc, at(tr.doc, 'One'), tr.doc.content.size - 1)),
    );
    const list = pressed(state, FORMATS.orderedList).doc.firstChild;
    const items: string[] = [];
    list?.forEach((item) => items.push(item.textContent));
    expect(items).toEqual(['One', 'two']);
    let breaks = 0;
    list?.descendants((node) => void (breaks += node.type.name === 'hardbreak' ? 1 : 0));
    expect(breaks).toBe(0);
  });

  it('leaves a soft wrap, which the reader shows as a space, in its line', async () => {
    const state = await opened(
      'First line\ncontinues here.\\\nSecond\n',
      (doc) => at(doc, 'First'),
      (doc) => end(doc, 'Second'),
    );
    expect(await written(pressed(state, FORMATS.orderedList))).toBe(
      '1. First line\n   continues here.\n2. Second\n',
    );
  });

  it('splits no paragraph the selection only touches at its edge', async () => {
    // To the start of the third paragraph, from the end of the first.
    const state = await opened(
      'A\\\nB\n\nC\\\nD\n\nE\\\nF\n',
      (doc) => end(doc, 'B'),
      (doc) => at(doc, 'E'),
    );
    expect(await written(pressed(state, FORMATS.orderedList))).toBe(
      '1. A\\\n   B\n2. C\n3. D\n4. E\\\n   F\n',
    );
  });

  /** `state`'s first block, and how many items and line breaks (not soft wraps) it holds. */
  const oneItem = (state: EditorState) => {
    const list = state.doc.firstChild;
    let breaks = 0;
    list?.descendants((node) => {
      if (node.type.name === 'hardbreak' && !node.attrs['isInline']) breaks++;
    });
    return { kind: list?.type.name, items: list?.childCount, breaks };
  };

  it.each([
    ['a line break', 'A\\\nB\\\nC\n', 'B'],
    // The empty line between `A` and `B` alone, with the breaks either side.
    ['an empty line', 'A\\\n\\\nB\n', 'B'],
    ['two empty lines', 'A\\\n\\\n\\\nB\n', 'B'],
  ])('splits nothing for a selection of only %s', async (_, page, upTo) => {
    const state = await opened(
      page,
      (doc) => end(doc, 'A'),
      (doc) => at(doc, upTo),
    );
    expect(oneItem(pressed(state, FORMATS.orderedList))).toEqual({
      kind: 'ordered_list',
      items: 1,
      breaks: page.split('\\').length - 1,
    });
  });

  /**
   * `markdown` opened with each of `placed`'s letters in it replaced by its
   * text, which Markdown can't write as it is, selected from `from` to `to`.
   */
  async function placing(
    markdown: string,
    placed: Record<string, string>,
    from: (doc: Node) => number,
    to: (doc: Node) => number,
  ): Promise<EditorState> {
    const opening = await opened(markdown, () => 1);
    const tr = opening.tr;
    for (const [letter, text] of Object.entries(placed))
      tr.insertText(text, at(tr.doc, letter), end(tr.doc, letter));
    return opening.apply(tr.setSelection(TextSelection.create(tr.doc, from(tr.doc), to(tr.doc))));
  }

  const items = (state: EditorState) => {
    const lines: string[] = [];
    state.doc.firstChild?.forEach((item) => lines.push(item.textContent));
    return lines;
  };

  it.each([' ', '   ', ' \t '])('makes no item of a line of only spaces (%j)', async (spaces) => {
    const state = await placing(
      'A\\\nx\\\nB\n',
      { x: spaces },
      (doc) => at(doc, 'A'),
      (doc) => end(doc, 'B'),
    );
    expect(await written(pressed(state, FORMATS.bulletList))).toBe('- A\n- B\n');
  });

  it('makes an item of a line of a no-break space, which Markdown keeps', async () => {
    const state = await placing(
      'A\\\nx\\\nB\n',
      { x: ' ' },
      (doc) => at(doc, 'A'),
      (doc) => end(doc, 'B'),
    );
    expect(items(pressed(state, FORMATS.bulletList))).toEqual(['A', ' ', 'B']);
  });

  it('splits nothing for a selection of only breaks and spaces across paragraphs', async () => {
    const state = await placing(
      'A\\\nx\n\ny\\\nB\n',
      { x: ' ', y: ' ' },
      (doc) => end(doc, 'A'),
      (doc) => at(doc, 'B'),
    );
    const next = pressed(state, FORMATS.bulletList);
    expect(oneItem(next)).toEqual({ kind: 'bullet_list', items: 2, breaks: 2 });
  });

  it('keeps the lines after the selection, blank ones too', async () => {
    const state = await placing(
      'A\\\nB\\\n\\\nx\n',
      { x: ' ' },
      (doc) => at(doc, 'A'),
      (doc) => end(doc, 'B'),
    );
    const next = pressed(state, FORMATS.bulletList);
    expect(items(next)).toEqual(['A', 'B']);
    // Without the line break it would start with, which Markdown can't write.
    expect(next.doc.lastChild?.toString()).toBe('paragraph(" ")');
  });

  it('leaves no line break at the end of the lines before, which Markdown can’t write', async () => {
    const state = await opened(
      'A\\\n\\\n\\\nB\\\nC\n',
      (doc) => at(doc, 'B'),
      (doc) => end(doc, 'C'),
    );
    const next = pressed(state, FORMATS.bulletList);
    const t = await transformer();
    const markdown = t.serialize(next.doc);
    expect(markdown).toBe('A\n\n- B\n- C\n');
    // What it shows is what it writes, read back.
    expect(t.parse(markdown).toString()).toBe(next.doc.toString());
  });

  it('leaves no line break at the start of the lines after either', async () => {
    const state = await opened(
      'A\\\nB\\\n\\\nC\n',
      (doc) => at(doc, 'A'),
      (doc) => end(doc, 'B'),
    );
    const next = pressed(state, FORMATS.bulletList);
    const t = await transformer();
    const markdown = t.serialize(next.doc);
    expect(markdown).toBe('- A\n- B\n\nC\n');
    expect(t.parse(markdown).toString()).toBe(next.doc.toString());
  });

  it('wraps the blocks whole when the lines split can’t make a list', async () => {
    // Without its blank line the heading would be first, which no item can be.
    const state = await placing(
      'A\\\nx\n\n# H\n',
      { x: ' ' },
      (doc) => end(doc, 'A'),
      (doc) => end(doc, 'H'),
    );
    // As main wraps them: the heading can't start an item, so it joins the paragraph's.
    expect(pressed(state, FORMATS.bulletList).doc.toString()).toBe(
      'doc(bullet_list(list_item(paragraph("A", hardbreak, " "), heading("H"))))',
    );
  });

  it('makes no item of a paragraph of only blank lines among the selected', async () => {
    const state = await placing(
      'A\\\nB\n\nx\\\ny\n\nC\n',
      { x: ' ', y: ' ' },
      (doc) => at(doc, 'A'),
      (doc) => end(doc, 'C'),
    );
    expect(items(pressed(state, FORMATS.bulletList))).toEqual(['A', 'B', 'C']);
  });

  it.each([
    ['alone on its line', 'A\\\nB\\\n<span>\nD\n', 'x'],
    // Only a space after it, which Markdown doesn't count either.
    ['with only a space after it', 'A\\\nB\\\n<span>x\n', ' '],
    // First once the empty line before it goes.
    ['after an empty line', 'A\\\nB\\\n\\\n<span>\nD\n', 'x'],
  ])(
    'splits nothing that would make a line of HTML read as a block of it, %s',
    async (_, page, after) => {
      const opening = await opened(page, (doc) => at(doc, 'A'));
      const tr = page.includes('<span>x')
        ? opening.tr.insertText(after, at(opening.doc, 'x'), end(opening.doc, 'x'))
        : opening.tr;
      const state = opening.apply(
        tr.setSelection(TextSelection.create(tr.doc, at(tr.doc, 'A'), end(tr.doc, 'B'))),
      );
      const next = pressed(state, FORMATS.orderedList);
      const markdown = await written(next);
      expect(writesAsShown(next.doc, markdown, (await transformer()).parse)).toBe(true);
      expect(oneItem(next)).toEqual({
        kind: 'ordered_list',
        items: 1,
        breaks: page.split('\\').length - 1,
      });
    },
  );

  it.each([
    '# h',
    '- x',
    '1. y',
    '> q',
    '===',
    '---',
    '```',
    '    code',
    '| a |',
    '<kbd>K</kbd> key',
  ])('writes a line %s as it shows once it is an item or a paragraph of its own', async (line) => {
    const t = await transformer();
    for (const format of [FORMATS.orderedList, FORMATS.bulletList, FORMATS.taskList])
      for (const [from, to] of [
        ['A', 'Z'],
        ['A', 'A'],
      ]) {
        const state = await opened(
          `A\\\n${line}\\\nZ\n`,
          (doc) => at(doc, from as string),
          (doc) => end(doc, to as string),
        );
        // A selection within one line (`A`) still splits nothing.
        let next = state;
        format.run(state, (tr) => (next = state.apply(tr)));
        expect(writesAsShown(next.doc, t.serialize(next.doc), t.parse), `${line}`).toBe(true);
      }
  });

  it('keeps a selection made backwards backwards', async () => {
    const state = await opened(
      RECIPE,
      (doc) => end(doc, LINES[5] as string),
      (doc) => at(doc, LINES[0] as string),
    );
    const { selection } = pressed(state, FORMATS.orderedList);
    expect(selection.head).toBeLessThan(selection.anchor);
  });

  it('asks whether it applies, as the toolbar does, without making the split', async () => {
    const state = await opened(RECIPE, ...ALL);
    // Each split is a step over the whole paragraph: a long one took seconds.
    let made = 0;
    const tr = Object.getOwnPropertyDescriptor(EditorState.prototype, 'tr')!;
    Object.defineProperty(state, 'tr', { get: () => (made++, tr.get!.call(state)) });
    for (const format of [FORMATS.orderedList, FORMATS.bulletList, FORMATS.taskList])
      expect(format.run(state)).toBe(true);
    expect(made).toBe(0);
  });

  it('gives the paragraph back on one undo', async () => {
    const state = await opened(RECIPE, ...ALL);
    const next = pressed(state, FORMATS.orderedList);
    let undone = next;
    expect(undo(next, (tr) => (undone = next.apply(tr)))).toBe(true);
    expect(undone.doc.eq(state.doc)).toBe(true);
  });

  it('leaves an item with line breaks in a list of the same kind toggling the list off', async () => {
    const state = await opened(
      '1. One\\\n   two\n',
      (doc) => at(doc, 'One'),
      (doc) => end(doc, 'two'),
    );
    const markdown = await written(pressed(state, FORMATS.orderedList));
    expect(markdown).toBe('One\\\ntwo\n');
  });
});

// An alert's marker stays first in its quote, on its own line, out of a
// list made at a cursor or a selection within one line (#965).
describe('a list button in an alert', () => {
  const KINDS = [
    ['numbered list', FORMATS.orderedList, '1. '],
    ['bulleted list', FORMATS.bulletList, '- '],
    ['checklist', FORMATS.taskList, '- [ ] '],
  ] as const;

  it.each(KINDS)(
    'makes a %s of only the lines after the marker, at a cursor',
    async (_, format, marker) => {
      const state = await opened('> [!NOTE]\n> One\n', (doc) => at(doc, 'One', 1));
      expect(await written(pressed(state, format))).toBe(`> [!NOTE]\n>\n> ${marker}One\n`);
    },
  );

  it.each(KINDS)(
    'makes a %s of only the lines after the marker, for a selection within one line',
    async (_, format, marker) => {
      const state = await opened(
        '> [!NOTE]\n> One two\n',
        (doc) => at(doc, 'One'),
        (doc) => end(doc, 'One'),
      );
      expect(await written(pressed(state, format))).toBe(`> [!NOTE]\n>\n> ${marker}One two\n`);
    },
  );

  it.each(['NOTE', 'TIP', 'IMPORTANT', 'WARNING', 'CAUTION'])(
    'keeps a %s alert an alert',
    async (type) => {
      const state = await opened(`> [!${type}]\n> One\n`, (doc) => at(doc, 'One', 1));
      expect(await written(pressed(state, FORMATS.bulletList))).toBe(`> [!${type}]\n>\n> - One\n`);
    },
  );

  it('lists the lines after the marker with the cursor on the marker', async () => {
    const state = await opened('> [!NOTE]\n> One\n', (doc) => at(doc, 'NOTE'));
    const next = pressed(state, FORMATS.orderedList);
    expect(await written(next)).toBe('> [!NOTE]\n>\n> 1. One\n');
    // The cursor goes into the list, which its button shows.
    expect(FORMATS.orderedList.active(next)).toBe(true);
  });

  it('keeps the line breaks after the marker’s line in one item, at a cursor', async () => {
    const state = await opened('> [!NOTE]\n> One\\\n> two\n', (doc) => at(doc, 'One', 1));
    expect(await written(pressed(state, FORMATS.bulletList))).toBe(
      '> [!NOTE]\n>\n> - One\\\n>   two\n',
    );
  });

  it('leaves the marker out for a selection across paragraphs that crosses no line break', async () => {
    const state = await opened(
      '> [!NOTE]\n> One\n>\n> Two\n',
      (doc) => end(doc, 'One'),
      (doc) => end(doc, 'Two'),
    );
    expect(await written(pressed(state, FORMATS.bulletList))).toBe(
      '> [!NOTE]\n>\n> - One\n> - Two\n',
    );
  });

  describe('whose first line has only the marker', () => {
    it.each(KINDS)('makes a %s of the paragraph after it', async (_, format, marker) => {
      const state = await opened('> [!NOTE]\n>\n> One\n', (doc) => at(doc, 'One', 1));
      expect(await written(pressed(state, format))).toBe(`> [!NOTE]\n>\n> ${marker}One\n`);
    });

    it.each(KINDS)(
      'leaves the marker out of a %s from it to the paragraph after',
      async (_, format, marker) => {
        const state = await opened(
          '> [!NOTE]\n>\n> One\n',
          (doc) => at(doc, 'NOTE'),
          (doc) => end(doc, 'One'),
        );
        expect(await written(pressed(state, format))).toBe(`> [!NOTE]\n>\n> ${marker}One\n`);
      },
    );

    it.each(KINDS)('doesn’t apply to the marker alone, for a %s', async (_, format) => {
      for (const page of ['> [!NOTE]\n>\n> One\n', '> [!NOTE]\n'] as const) {
        const state = await opened(page, (doc) => at(doc, 'NOTE'));
        // Not to the toolbar, and not when pressed.
        expect(format.run(state), page).toBe(false);
        expect(
          format.run(state, () => {}),
          page,
        ).toBe(false);
      }
    });
  });

  it('doesn’t apply where the line after the marker would read as HTML of its own', async () => {
    const state = await opened('> [!NOTE]\n> <span>\n> One\n', (doc) => at(doc, 'One', 1));
    for (const format of [FORMATS.orderedList, FORMATS.bulletList, FORMATS.taskList]) {
      expect(format.run(state)).toBe(false);
      expect(format.run(state, () => {})).toBe(false);
    }
  });

  it('applies, as pressing it does, to lines split from an alert’s first line that can’t be listed', async () => {
    // `<span>` would start the lines after the marker, but only `Gamma` is selected.
    const page = '> [!NOTE]\n> <span>\n> Beta\\\n> Gamma\n';
    for (const [format, marker] of [
      [FORMATS.orderedList, '1. '],
      [FORMATS.bulletList, '- '],
      [FORMATS.taskList, '- [ ] '],
    ] as const) {
      const state = await opened(
        page,
        (doc) => end(doc, 'Beta'),
        (doc) => at(doc, 'Gamma', 1),
      );
      expect(await written(pressed(state, format))).toBe(
        `> [!NOTE]\n> <span>\n> Beta\n>\n> ${marker}Gamma\n`,
      );
    }
  });

  it('makes no list of a rule after a marker alone, which can’t start an item', async () => {
    const state = await opened(
      '> [!NOTE]\n>\n> ---\n>\n> Alpha\n',
      (doc) => at(doc, 'NOTE'),
      (doc) => end(doc, 'Alpha'),
    );
    // Not by taking the marker into the list either, as it did.
    for (const format of [FORMATS.orderedList, FORMATS.bulletList, FORMATS.taskList]) {
      expect(format.run(state)).toBe(false);
      expect(format.run(state, () => {})).toBe(false);
    }
  });

  it('gives the alert back on one undo', async () => {
    const state = await opened('> [!NOTE]\n> One\n', (doc) => at(doc, 'One', 1));
    const next = pressed(state, FORMATS.orderedList);
    let undone = next;
    expect(undo(next, (tr) => (undone = next.apply(tr)))).toBe(true);
    expect(undone.doc.eq(state.doc)).toBe(true);
  });
});

describe('the list shortcuts across Shift+Enter line breaks', () => {
  const unmounts: (() => void)[] = [];
  afterEach(() => {
    for (const unmount of unmounts.splice(0)) unmount();
  });

  async function mount(initial: string) {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const ref = createRef<EditorSurfaceHandle>();
    await loadSyntaxNodes();
    await act(async () =>
      root.render(
        <VisualSurface
          ref={ref}
          initial={initial}
          onChange={() => {}}
          links={{
            pages: [],
            targets: () => null,
            selfId: 'self',
            table: new Map(),
            headings: async () => [],
            ownHeadings: async () => [],
            create: () => {},
            pick: () => {},
            choose: () => {},
          }}
          attachments={{ list: [], url: async () => '' }}
          onFiles={() => {}}
          onUnfaithful={() => {}}
        />,
      ),
    );
    await pollActing(() => container.querySelectorAll('.ProseMirror').length, {
      timeout: 10_000,
    }).toBe(1);
    const dom = container.querySelector<HTMLElement>('#page-visual');
    const handle = ref.current;
    if (!handle || !dom) throw new Error('The editor did not mount');
    unmounts.push(() => {
      act(() => root.unmount());
      container.remove();
    });
    return { dom, handle };
  }

  it.each([
    ['7', LINES.map((line, i) => `${i + 1}. ${line}\n`).join('')],
    ['8', LINES.map((line) => `- ${line}\n`).join('')],
    ['9', LINES.map((line) => `- [ ] ${line}\n`).join('')],
  ])('Mod-Alt-%s makes an item of each line, as its button does', async (key, list) => {
    const { dom, handle } = await mount(RECIPE);
    const view = viewOf(dom);
    dom.focus();
    act(() => {
      const { doc } = view.state;
      const selection = TextSelection.create(
        doc,
        at(doc, LINES[0] as string),
        end(doc, LINES[5] as string),
      );
      view.dispatch(view.state.tr.setSelection(selection));
    });
    await act(() => userEvent.keyboard(`{Control>}{Alt>}${key}{/Alt}{/Control}`));
    await pollActing(() => handle.read()).toBe(list);
  });

  it.each([
    ['7', '1. '],
    ['8', '- '],
    ['9', '- [ ] '],
  ])(
    'Mod-Alt-%s keeps an alert’s marker out of the list, as its button does',
    async (key, marker) => {
      const { dom, handle } = await mount('> [!NOTE]\n> One\n');
      const view = viewOf(dom);
      dom.focus();
      act(() => {
        const selection = TextSelection.create(view.state.doc, at(view.state.doc, 'One', 1));
        view.dispatch(view.state.tr.setSelection(selection));
      });
      await act(() => userEvent.keyboard(`{Control>}{Alt>}${key}{/Alt}{/Control}`));
      await pollActing(() => handle.read()).toBe(`> [!NOTE]\n>\n> ${marker}One\n`);
    },
  );
});
