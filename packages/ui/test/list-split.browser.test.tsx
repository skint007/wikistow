import { history, undo } from '@milkdown/kit/prose/history';
import type { Node } from '@milkdown/kit/prose/model';
import { EditorState, TextSelection } from '@milkdown/kit/prose/state';
import { act, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import { userEvent } from 'vite-plus/test/browser/context';
import type { EditorSurfaceHandle } from '../src/page/editor/surface.ts';
import { loadSyntaxNodes, transformer } from '../src/page/editor/visual/config.ts';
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
    ],
    ['an alert', '> [!NOTE]\n> One\\\n> two\n', '> [!NOTE]\n>\n> - One\n> - two\n'],
  ])('splits each selected paragraph, in %s too', async (_, page, list) => {
    const state = await opened(
      page,
      (doc) => at(doc, 'One'),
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
});
