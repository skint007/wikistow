import { EditorView } from '@codemirror/view';
import { EditorSelection } from '@codemirror/state';
import { undoDepth } from '@codemirror/commands';
import { undoDepth as visualUndoDepth } from '@milkdown/kit/prose/history';
import type { Node } from '@milkdown/kit/prose/model';
import { NodeSelection, TextSelection } from '@milkdown/kit/prose/state';
import { act, createRef, Fragment, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import { PageEditor, type EditorMode } from '../src/page/editor/page-editor.tsx';
import type { EditorSurfaceHandle, LinkAssist } from '../src/page/editor/surface.ts';
import '@milkdown/kit/prose/view/style/prosemirror.css';
import { viewOf } from './editor-view.ts';
import { openVault, PAGE_REF } from './page-view.ts';

// Turning from one editor to another keeps the person's place (#1763): the
// cursor, what's selected, and the height of the line they're looking at.

const links: LinkAssist = {
  pages: [],
  targets: () => null,
  selfId: 'self',
  table: new Map(),
  headings: async () => [],
  ownHeadings: async () => [],
  create: () => {},
  pick: () => {},
  choose: () => {},
};

// The classes that lay the editor out in a box of its own, as Tailwind writes them.
const LAYOUT = `
.page { display: flex; width: 900px; height: 600px; font: 16px/1.5 sans-serif; }
.page .flex { display: flex; } .page .flex-1 { flex: 1 1 0%; } .page .flex-col { flex-direction: column; }
.page .relative { position: relative; } .page .absolute { position: absolute; } .page .inset-0 { inset: 0; }
.page .grid { display: grid; } .page .min-h-0 { min-height: 0; } .page .min-w-0 { min-width: 0; }
.page .h-full { height: 100%; } .page .w-full { width: 100%; }
.page .overflow-hidden { overflow: hidden; } .page .overflow-y-auto { overflow-y: auto; }
.page .split { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.page [class*='grid-rows-2'] { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.page .milkdown, .page [data-milkdown-root] { height: 100%; }
`;

const filler = (name: string, count: number) =>
  Array.from(
    { length: count },
    (_, i) => `${name} ${i} ${'some words that fill a line '.repeat(6)}`,
  );
const PAGE = [
  '# Title',
  ...filler('Early', 40),
  'Here is **the target** to find.',
  '- One item\n- Two items\n- Three items',
  '$$\nx^2 + y^2\n$$',
  'After the sum.',
  ...filler('Late', 40),
  'Ending.',
]
  .join('\n\n')
  .concat('\n');

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
openVault();

type Mounted = Awaited<ReturnType<typeof mount>>;
const unmounts: (() => void)[] = [];
afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
  window.localStorage.clear();
});

async function mount(initial: string, mode: EditorMode, strict = false) {
  window.localStorage.setItem('wikistow.editor', mode);
  const container = document.createElement('div');
  container.className = 'page';
  const style = document.createElement('style');
  style.textContent = LAYOUT;
  const elsewhere = document.createElement('input');
  document.body.append(style, elsewhere, container);
  const root = createRoot(container);
  const ref = createRef<EditorSurfaceHandle>();
  const changes: string[] = [];
  let editing = 0;
  const Around = strict ? StrictMode : Fragment;
  act(() =>
    root.render(
      <Around>
        <PageEditor
          ref={ref}
          initial={initial}
          onChange={(markdown) => changes.push(markdown)}
          onEditing={() => (editing += 1)}
          status={null}
          links={links}
          attachments={{ list: [], url: async () => null }}
          onFiles={() => {}}
          page={PAGE_REF}
        />
      </Around>,
    ),
  );
  unmounts.push(() => {
    act(() => root.unmount());
    for (const element of [container, style, elsewhere]) element.remove();
  });
  const m = {
    container,
    elsewhere,
    changes,
    editing: () => editing,
    handle: () => {
      if (!ref.current) throw new Error('The editor did not mount');
      return ref.current;
    },
  };
  await until(m, mode);
  return m;
}

const visualDom = (m: { container: HTMLElement }) =>
  m.container.querySelector<HTMLElement>('#page-visual');
const sourceIn = (m: { container: HTMLElement }) => {
  for (const div of m.container.querySelectorAll('div')) {
    const editor = div.shadowRoot?.querySelector<HTMLElement>('.cm-editor');
    if (editor) return EditorView.findFromDOM(editor);
  }
  return null;
};
/** The visual editor, or the source's. */
const visual = (m: Mounted) => {
  const dom = visualDom(m);
  if (!dom) throw new Error('No visual editor');
  return viewOf(dom);
};
const source = (m: Mounted) => {
  const view = sourceIn(m);
  if (!view) throw new Error('No source editor');
  return view;
};
const until = (m: { container: HTMLElement }, mode: EditorMode) =>
  expect
    .poll(() => [!!sourceIn(m), !!visualDom(m)])
    .toEqual([mode !== 'visual', mode !== 'source']);
const button = (m: Mounted, name: string) => {
  const found = [...m.container.querySelectorAll('button')].find((b) => b.textContent === name);
  if (!found) throw new Error(`No ${name}`);
  return found;
};
/** Choose `mode` as a person does: the button has the focus. */
const choose = (m: Mounted, mode: EditorMode) =>
  act(() => {
    const one = button(m, `${mode[0]?.toUpperCase()}${mode.slice(1)}`);
    one.focus();
    one.click();
  });
const turnTo = async (m: Mounted, mode: EditorMode) => {
  choose(m, mode);
  await until(m, mode);
};

function posOf(doc: Node, text: string): number {
  let found = -1;
  doc.descendants((node, pos) => {
    const at = node.isText && found < 0 ? (node.text ?? '').indexOf(text) : -1;
    if (at >= 0) found = pos + at;
  });
  if (found < 0) throw new Error(`No ${text}`);
  return found;
}

// Where a line is below the top of what each editor shows.
const sourceTop = (m: Mounted, text: string) => {
  const view = source(m);
  const at = view.coordsAtPos(view.state.doc.toString().indexOf(text));
  return at && Math.round(at.top - view.scrollDOM.getBoundingClientRect().top);
};
const scrollerOf = (m: Mounted) => {
  const found = visualDom(m)?.closest<HTMLElement>('.overflow-y-auto');
  if (!found) throw new Error('No scroller');
  return found;
};
const visualTop = (m: Mounted, text: string) => {
  const view = visual(m);
  const top = view.coordsAtPos(posOf(view.state.doc, text)).top;
  return Math.round(top - scrollerOf(m).getBoundingClientRect().top);
};
const near = (expected: number) => ({
  asymmetricMatch: (got: unknown) => typeof got === 'number' && Math.abs(got - expected) <= 24,
  toString: () => `near ${expected}`,
});

/** Select `text` in the source, or put the cursor `by` characters in it, its line `top` below the top. */
const inSource = async (m: Mounted, text: string, by: number | 'all', top = 200) => {
  const view = source(m);
  const at = view.state.doc.toString().indexOf(text);
  const selection =
    by === 'all' ? { anchor: at, head: at + text.length } : { anchor: at + by, head: at + by };
  act(() => {
    view.focus();
    view.dispatch({
      selection,
      effects: EditorView.scrollIntoView(at, { y: 'start', yMargin: top }),
    });
  });
  await expect.poll(() => sourceTop(m, text)).toEqual(near(top));
};
const inVisual = (m: Mounted, text: string, by: number | 'all', top = 200) => {
  const view = visual(m);
  const at = posOf(view.state.doc, text);
  const [anchor, head] = by === 'all' ? [at, at + text.length] : [at + by, at + by];
  act(() => {
    view.focus();
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, anchor, head)));
  });
  scrollerOf(m).scrollTop += visualTop(m, text) - top;
};
const sourceSelected = (m: Mounted) => {
  const { state } = source(m);
  const { from, to } = state.selection.main;
  return state.sliceDoc(from, to);
};
const visualSelected = (m: Mounted) => {
  const { doc, selection } = visual(m).state;
  return doc.textBetween(selection.from, selection.to);
};
/** The text just before the cursor. */
const beforeCursor = (m: Mounted, side: 'source' | 'visual') => {
  if (side === 'source') {
    const { state } = source(m);
    return state.sliceDoc(
      state.doc.lineAt(state.selection.main.head).from,
      state.selection.main.head,
    );
  }
  const { $head } = visual(m).state.selection;
  return $head.parent.textBetween(0, $head.parentOffset);
};
const focused = (m: Mounted, side: 'source' | 'visual') =>
  side === 'source' ? source(m).hasFocus : visual(m).hasFocus();
/** Nothing was edited, so nothing's to be saved or undone. */
const untouched = (m: Mounted, text = PAGE) => {
  expect(m.changes).toEqual([]);
  expect(m.editing()).toBe(0);
  expect(m.handle().read()).toBe(text);
  if (sourceIn(m)) expect(undoDepth(source(m).state)).toBe(0);
  if (visualDom(m)) expect(visualUndoDepth(visual(m).state)).toBe(0);
};

describe('turning from one editor to another', () => {
  // First here: only the first visual editor made waits for what it's made with.
  it('keeps the place turned back from an editor not there yet', async () => {
    const m = await mount(PAGE, 'source');
    await inSource(m, 'Here is', 4);
    // Turned back as soon as the switch works again, the check over.
    const turnedBack = new Promise<boolean>((resolve) => {
      const seen = new MutationObserver(() => {
        if (button(m, 'Source').ariaDisabled !== 'false') return;
        seen.disconnect();
        const there = visualDom(m) !== null;
        choose(m, 'source');
        resolve(there);
      });
      seen.observe(m.container, { attributes: true, subtree: true });
      choose(m, 'visual');
    });
    expect(await turnedBack).toBe(false);
    await until(m, 'source');
    await expect.poll(() => beforeCursor(m, 'source')).toBe('Here');
    await expect.poll(() => sourceTop(m, 'Here is')).toEqual(near(200));
    expect(focused(m, 'source')).toBe(true);
  });

  it('keeps the cursor, at its height and focused, from source to visual and back', async () => {
    const m = await mount(PAGE, 'source');
    await inSource(m, 'Here is', 'Here is **the tar'.length);
    await turnTo(m, 'visual');
    await expect.poll(() => beforeCursor(m, 'visual')).toBe('Here is the tar');
    expect(visualTop(m, 'Here is')).toEqual(near(200));
    expect(focused(m, 'visual')).toBe(true);
    await turnTo(m, 'source');
    await expect.poll(() => beforeCursor(m, 'source')).toBe('Here is **the tar');
    await expect.poll(() => sourceTop(m, 'Here is')).toEqual(near(200));
    expect(focused(m, 'source')).toBe(true);
    untouched(m);
  });

  it('keeps what’s selected, without the marks beside it', async () => {
    const m = await mount(PAGE, 'visual');
    inVisual(m, 'the target', 'all');
    await turnTo(m, 'source');
    await expect.poll(() => sourceSelected(m)).toBe('the target');
    await expect.poll(() => sourceTop(m, 'Here is')).toEqual(near(200));
    await turnTo(m, 'visual');
    await expect.poll(() => visualSelected(m)).toBe('the target');
    expect(visualTop(m, 'the target')).toEqual(near(200));
    expect(focused(m, 'visual')).toBe(true);
    untouched(m);
  });

  it('keeps the part looked at once the cursor is scrolled out of sight, and leaves the focus', async () => {
    const m = await mount(PAGE, 'visual');
    inVisual(m, 'Early 1 ', 3);
    scrollerOf(m).scrollTop += visualTop(m, 'Late 20 ');
    await turnTo(m, 'source');
    await expect.poll(() => sourceTop(m, 'Late 20 ')).toEqual(near(0));
    expect(beforeCursor(m, 'source')).toBe('Ear');
    expect(document.activeElement).toBe(button(m, 'Source'));
    await turnTo(m, 'visual');
    await expect.poll(() => visualTop(m, 'Late 20 ')).toEqual(near(0));
    expect(beforeCursor(m, 'visual')).toBe('Ear');
    untouched(m);
  });

  it('keeps the part looked at with no cursor ever put in, wherever its line breaks', async () => {
    const m = await mount(PAGE, 'source');
    const view = source(m);
    act(() =>
      view.dispatch({
        effects: EditorView.scrollIntoView(PAGE.indexOf('Late 9 '), { y: 'start', yMargin: 30 }),
      }),
    );
    await expect.poll(() => sourceTop(m, 'Late 9 ')).toEqual(near(30));
    await turnTo(m, 'visual');
    await expect.poll(() => visualTop(m, 'Late 9 ')).toEqual(near(30));
    expect(focused(m, 'visual')).toBe(false);
    untouched(m);
  });

  it('keeps to the line at the start of a list’s item', async () => {
    const m = await mount(PAGE, 'visual');
    inVisual(m, 'Two items', 0);
    await turnTo(m, 'source');
    await expect.poll(() => beforeCursor(m, 'source')).toBe('- ');
    expect(source(m).state.selection.main.head).toBe(PAGE.indexOf('Two items'));
  });

  it('puts a cursor in a block drawn whole beside it, never on it, for the next key', async () => {
    const m = await mount(PAGE, 'source');
    await inSource(m, 'x^2', 2);
    await turnTo(m, 'visual');
    await expect.poll(() => focused(m, 'visual')).toBe(true);
    const view = visual(m);
    expect(view.state.selection).toBeInstanceOf(TextSelection);
    expect(view.state.selection.$head.parent.textContent).toBe('After the sum.');
    // The sum is where its source was.
    expect(visualTop(m, 'After the sum.')).toBeGreaterThan(150);
    expect(visualTop(m, 'After the sum.')).toBeLessThan(400);
    // And from the block selected whole, its source.
    act(() => {
      let pos = -1;
      view.state.doc.forEach((node, at) => {
        if (node.type.name === 'math_block') pos = at;
      });
      view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)));
    });
    await turnTo(m, 'source');
    await expect
      .poll(() => source(m).state.selection.main)
      .toMatchObject({ from: PAGE.indexOf('$$'), to: PAGE.indexOf('$$') });
    untouched(m);
  });

  it('opens split’s new side at the same place, the one that stays as it was', async () => {
    const m = await mount(PAGE, 'source');
    await inSource(m, 'Here is', 4);
    // Several cursors, which only the source has.
    act(() => {
      const { state } = source(m);
      const at = state.selection.main.head;
      source(m).dispatch({
        selection: EditorSelection.create(
          [EditorSelection.cursor(at - 2), EditorSelection.cursor(at)],
          1,
        ),
      });
    });
    await turnTo(m, 'split');
    await expect.poll(() => beforeCursor(m, 'visual')).toBe('Here');
    await expect.poll(() => visualTop(m, 'Here is')).toEqual(near(200));
    await expect.poll(() => sourceTop(m, 'Here is')).toEqual(near(200));
    // And they stay there, as CodeMirror measures its lines at their new
    // width. Frames, as staying put has no signal.
    for (let i = 0; i < 10; i++) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      expect([sourceTop(m, 'Here is'), visualTop(m, 'Here is')]).toEqual([near(200), near(200)]);
    }
    expect(focused(m, 'source')).toBe(true);
    // To the visual editor from the source side: it goes where the source was.
    await inSource(m, 'Late 5 ', 4);
    await turnTo(m, 'visual');
    await expect.poll(() => beforeCursor(m, 'visual')).toBe('Late');
    await expect.poll(() => visualTop(m, 'Late 5 ')).toEqual(near(200));
    expect(focused(m, 'visual')).toBe(true);
    // And split again from there, the source beside it.
    await turnTo(m, 'split');
    await expect.poll(() => beforeCursor(m, 'source')).toBe('Late');
    await expect.poll(() => sourceTop(m, 'Late 5 ')).toEqual(near(200));
    expect(focused(m, 'visual')).toBe(true);
    untouched(m);
  });

  it('keeps the source’s lines where they are as text is given twice at once, split just opened (#1790)', async () => {
    const m = await mount(PAGE, 'source');
    await inSource(m, 'Here is', 4);
    await turnTo(m, 'split');
    await expect.poll(() => sourceTop(m, 'Here is')).toEqual(near(200));
    const theirs = PAGE.replace('Early 3 ', 'Someone put this in.\n\nEarly 3 ');
    act(() => {
      m.handle().replace(theirs);
      m.handle().replace(theirs.replace('Early 2 ', 'And this.\n\nEarly 2 '));
    });
    for (let i = 0; i < 5; i++) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      expect(sourceTop(m, 'Here is')).toEqual(near(200));
    }
  });

  it('keeps several cursors in the source as split opens', async () => {
    const m = await mount('One line\n\nTwo lines\n', 'source');
    act(() => {
      source(m).focus();
      source(m).dispatch({
        selection: EditorSelection.create(
          [EditorSelection.cursor(1), EditorSelection.cursor(12)],
          1,
        ),
      });
    });
    await turnTo(m, 'split');
    await expect.poll(() => beforeCursor(m, 'visual')).toBe('Tw');
    expect(source(m).state.selection.ranges.map((range) => range.head)).toEqual([1, 12]);
  });

  it('stays at its place when the page can’t be shown in the visual editor', async () => {
    const page = `${PAGE}\n[a][r]\n\n[r]: https://example.test/\n`;
    const m = await mount(page, 'source');
    await inSource(m, 'Here is', 4);
    choose(m, 'visual');
    await expect.poll(() => m.container.textContent).toContain('stays in source mode');
    await until(m, 'source');
    await expect.poll(() => sourceTop(m, 'Here is')).toEqual(near(200));
    expect(beforeCursor(m, 'source')).toBe('Here');
    expect(focused(m, 'source')).toBe(true);
    untouched(m, page);
  });

  it('moves the place with what others change as the page is checked', async () => {
    const m = await mount(PAGE, 'source');
    await inSource(m, 'Here is', 4);
    choose(m, 'visual');
    expect(visualDom(m)).toBeNull();
    const theirs = PAGE.replace('Early 3 ', 'Someone put this in.\n\nEarly 3 ');
    act(() => m.handle().replace(theirs));
    await until(m, 'visual');
    await expect.poll(() => beforeCursor(m, 'visual')).toBe('Here');
    expect(visualTop(m, 'Here is')).toEqual(near(200));
    untouched(m, theirs);
  });

  it('leaves the focus where the person took it as the page was checked', async () => {
    const m = await mount(PAGE, 'source');
    await inSource(m, 'Here is', 4);
    choose(m, 'visual');
    act(() => m.elsewhere.focus());
    await until(m, 'visual');
    await expect.poll(() => beforeCursor(m, 'visual')).toBe('Here');
    expect(document.activeElement).toBe(m.elsewhere);
  });

  it('leaves the source where the person moved on to as split was refused', async () => {
    const page = `${PAGE}\n[a][r]\n\n[r]: https://example.test/\n`;
    const m = await mount(page, 'source');
    await inSource(m, 'Here is', 4);
    choose(m, 'split');
    // A press there, which what's still scrolling to their place gives way to.
    act(() => {
      source(m).contentDOM.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    });
    await inSource(m, 'Late 9 ', 4, 100);
    await expect.poll(() => m.container.textContent).toContain('stays in source mode');
    for (let i = 0; i < 5; i++) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      expect(sourceTop(m, 'Late 9 ')).toEqual(near(100));
    }
    expect(beforeCursor(m, 'source')).toBe('Late');
  });

  it('keeps the place as text given turns the page to source mode', async () => {
    const m = await mount(PAGE, 'visual');
    inVisual(m, 'Here is', 4);
    const theirs = `${PAGE}\n[a][r]\n\n[r]: https://example.test/\n`;
    act(() => m.handle().replace(theirs));
    await until(m, 'source');
    await expect.poll(() => beforeCursor(m, 'source')).toBe('Here');
    await expect.poll(() => sourceTop(m, 'Here is')).toEqual(near(200));
    expect(focused(m, 'source')).toBe(true);
    untouched(m, theirs);
  });

  it('keeps the place in Strict Mode, which makes each editor twice', async () => {
    const m = await mount(PAGE, 'visual', true);
    inVisual(m, 'Here is', 4);
    await turnTo(m, 'source');
    await expect.poll(() => beforeCursor(m, 'source')).toBe('Here');
    await expect.poll(() => sourceTop(m, 'Here is')).toEqual(near(200));
    await turnTo(m, 'visual');
    await expect.poll(() => beforeCursor(m, 'visual')).toBe('Here');
    expect(visualTop(m, 'Here is')).toEqual(near(200));
  });
});

describe('an editor given another size', () => {
  it.each(['source', 'split', 'visual'] as const)(
    'keeps the cursor’s line at its height, its selection and focus, in %s (#1764)',
    async (mode) => {
      const m = await mount(PAGE, mode);
      const side = mode === 'source' ? 'source' : 'visual';
      if (side === 'source') await inSource(m, 'Here is', 'Here is **the tar'.length);
      else inVisual(m, 'the target', 'all');
      const top = side === 'source' ? sourceTop : visualTop;
      const at = side === 'source' ? 'Here is' : 'the target';
      await expect.poll(() => top(m, at)).toEqual(near(200));
      const editor = visualDom(m) ?? source(m).dom;
      // Wide, then as it was.
      for (const width of ['1300px', '500px']) {
        act(() =>
          m.handle().keepPlace?.(() => {
            m.container.style.width = width;
          }),
        );
        for (let i = 0; i < 6; i++) {
          await new Promise((resolve) => requestAnimationFrame(resolve));
          expect(top(m, at)).toEqual(near(200));
        }
      }
      // The same editor, not one made again.
      expect(visualDom(m) ?? source(m).dom).toBe(editor);
      expect(focused(m, side)).toBe(true);
      if (side === 'source') expect(beforeCursor(m, side)).toBe('Here is **the tar');
      else expect(visualSelected(m)).toBe('the target');
      untouched(m);
    },
  );
});
