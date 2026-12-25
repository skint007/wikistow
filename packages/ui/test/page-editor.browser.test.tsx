import { joinBackward } from '@milkdown/kit/prose/commands';
import { EditorView } from '@codemirror/view';
import type { Node } from '@milkdown/kit/prose/model';
import { NodeSelection, TextSelection, type Selection } from '@milkdown/kit/prose/state';
import { CellSelection } from '@milkdown/kit/prose/tables';
import { act, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { userEvent } from 'vite-plus/test/browser/context';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import * as Y from 'yjs';
import { PageEditor } from '../src/page/editor/page-editor.tsx';
import { checkFidelity } from '../src/page/editor/visual-editor.tsx';
import type { LiveSource } from '../src/page/editor/source/live.ts';
import type {
  EditorSurfaceHandle,
  EditorSurfaceProps,
  LinkAssist,
} from '../src/page/editor/surface.ts';
import '@milkdown/kit/prose/view/style/prosemirror.css';
import { viewOf } from './editor-view.ts';
import { openVault, PAGE_REF } from './page-view.ts';

// The page editor, mounted for real: which editor it shows, and the text
// it gives back, as the session pushes text in and the person switches.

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

// Text the visual editor would write meaning something else.
const SOURCE_ONLY = '[a][r]\n\n[r]: https://example.test/\n';
const STAYS =
  'This page stays in source mode, because the visual editor would change its reference links.';
const UNFAITHFUL =
  'The visual editor couldn’t write your last change exactly, so this page is in source mode. Check the text below.';

type Mounted = {
  handle: EditorSurfaceHandle;
  container: HTMLElement;
  changes: string[];
  /** How often the person was said to have edited, before it was reported. */
  editing: { count: number };
  /** Draw it again, in `live` (or none). */
  rejoin: (live: LiveSource | null) => void;
  unmount: () => void;
};

const mounted: Mounted[] = [];
afterEach(() => {
  for (const m of mounted.splice(0)) m.unmount();
  window.localStorage.clear();
});

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
openVault();

function mount(
  initial: string,
  mode: 'source' | 'split' | 'visual',
  live: LiveSource | null = null,
  onFiles: EditorSurfaceProps['onFiles'] = () => {},
): Mounted {
  window.localStorage.setItem('wikistow.editor', mode);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const ref = createRef<EditorSurfaceHandle>();
  const changes: string[] = [];
  const editing = { count: 0 };
  const draw = (live: LiveSource | null) =>
    root.render(
      <PageEditor
        ref={ref}
        initial={initial}
        onChange={(markdown) => changes.push(markdown)}
        onEditing={() => (editing.count += 1)}
        status={null}
        links={links}
        attachments={{ list: [], url: async () => null }}
        onFiles={onFiles}
        page={PAGE_REF}
        live={live}
      />,
    );
  act(() => draw(live));
  if (!ref.current) throw new Error('The editor did not mount');
  const m: Mounted = {
    handle: ref.current,
    container,
    changes,
    editing,
    rejoin: (live) => act(() => draw(live)),
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
  mounted.push(m);
  return m;
}

const visual = (m: Mounted) => m.container.querySelector<HTMLElement>('#page-visual');
const source = (m: Mounted) =>
  [...m.container.querySelectorAll('div')].some((div) =>
    div.shadowRoot?.querySelector('.cm-editor'),
  );
// The source editor's view, in its shadow root.
const sourceView = (m: Mounted) => {
  const editor = [...m.container.querySelectorAll('div')]
    .map((div) => div.shadowRoot?.querySelector('.cm-editor'))
    .find((found) => found instanceof HTMLElement);
  return editor instanceof HTMLElement ? EditorView.findFromDOM(editor) : null;
};
const shown = (m: Mounted) => (visual(m) ? 'visual' : source(m) ? 'source' : 'loading');
const note = (m: Mounted) => m.container.querySelector('[role=status]')?.textContent || null;

describe('the page editor', () => {
  it('checks text pasted while the visual editor loads, keeping it in source mode if it must', async () => {
    const m = mount('', 'visual');
    const loading = m.container.querySelector('textarea');
    const data = new DataTransfer();
    data.setData('text/plain', `---\ntitle: x\n---\n${SOURCE_ONLY}`);
    act(() => {
      loading?.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      );
    });
    await expect.poll(() => shown(m)).toBe('source');
    expect(m.handle.read()).toBe(`---\ntitle: x\n---\n${SOURCE_ONLY}`);
  });

  it('turns to source mode, text unchanged, when the session gives the visual editor text it would change', async () => {
    const m = mount('Start\n', 'visual');
    await expect.poll(() => shown(m)).toBe('visual');
    act(() => m.handle.replace(`Start\n\n${SOURCE_ONLY}`));
    await expect.poll(() => note(m)).toBe(STAYS);
    await expect.poll(() => shown(m)).toBe('source');
    expect(m.handle.read()).toBe(`Start\n\n${SOURCE_ONLY}`);
  });

  it('takes no edit in the visual editor while text the session gave is checked, then shows it', async () => {
    const m = mount('Start\n', 'visual');
    await expect.poll(() => shown(m)).toBe('visual');
    const editor = visual(m);
    if (!editor) throw new Error('No visual editor');
    const view = viewOf(editor);
    // So much new at once, it's checked as a page is before it goes in.
    const session = `From the session${' and more'.repeat(130)}`;
    act(() => {
      m.handle.replace(`Start\n\n${session}\n`);
      view.dispatch(view.state.tr.insertText(' typed', view.state.doc.content.size - 1));
    });
    expect(view.state.doc.textContent).toBe('Start');
    expect(m.handle.read()).toBe(`Start\n\n${session}\n`);
    await expect.poll(() => view.state.doc.textContent).toBe(`Start${session}`);
    act(() => view.dispatch(view.state.tr.insertText('!', view.state.doc.content.size - 1)));
    await expect.poll(() => m.changes.at(-1)).toBe(`Start\n\n${session}!\n`);
    expect(m.editing.count).toBe(1);
  });

  it('shows text the session gives a block at a time, taking edits again at once', async () => {
    const m = mount('Start\n\nEnd\n', 'visual');
    await expect.poll(() => shown(m)).toBe('visual');
    const editor = visual(m);
    if (!editor) throw new Error('No visual editor');
    const view = viewOf(editor);
    act(() => m.handle.replace('Start\n\nFrom the session\n\nEnd\n'));
    expect(view.state.doc.textContent).toBe('StartFrom the sessionEnd');
    act(() => view.dispatch(view.state.tr.insertText('!', view.state.doc.content.size - 1)));
    await expect.poll(() => m.changes.at(-1)).toBe('Start\n\nFrom the session\n\nEnd!\n');
  });

  it('in split, gives the visual side the source’s typing a block at a time, its blocks as written', async () => {
    const m = mount('Title\n=====\n\n* one\n\nBody\n', 'split');
    await expect.poll(() => !!visual(m) && !!sourceView(m)).toBe(true);
    const code = sourceView(m);
    const editor = visual(m);
    if (!code || !editor) throw new Error('No editors');
    act(() => code.dispatch({ changes: { from: code.state.doc.length - 1, insert: ' typed' } }));
    await expect.poll(() => editor.textContent).toContain('Body typed');
    // Edited there, the blocks it didn't change keep the source's writing.
    const view = viewOf(editor);
    act(() => view.dispatch(view.state.tr.insertText('!', view.state.doc.content.size - 1)));
    await expect.poll(() => m.changes.at(-1)).toBe('Title\n=====\n\n* one\n\nBody typed!\n');
    await expect
      .poll(() => code.state.doc.toString())
      .toBe('Title\n=====\n\n* one\n\nBody typed!\n');
  });

  it('in split, shows the newest of the source’s texts, whichever way each goes in', async () => {
    const m = mount('One\n\nTwo\n\nThree\n', 'split');
    await expect.poll(() => !!visual(m) && !!sourceView(m)).toBe(true);
    const code = sourceView(m);
    const editor = visual(m);
    if (!code || !editor) throw new Error('No editors');
    const at = (text: string) => code.state.doc.toString().indexOf(text);
    // A fence left open, read whole; closed, a block at a time; then more.
    // Timed on purpose, no signal: each change comes while the one before
    // may still be read whole, the race this checks.
    act(() => code.dispatch({ changes: { from: at('Two'), insert: '```\n' } }));
    await new Promise((resolve) => setTimeout(resolve, 150));
    act(() => code.dispatch({ changes: { from: at('Two') + 3, insert: '\n```' } }));
    await new Promise((resolve) => setTimeout(resolve, 150));
    act(() => code.dispatch({ changes: { from: at('Three') + 5, insert: ' more' } }));
    const view = viewOf(editor);
    const blocks = () =>
      view.state.doc.content.content.map((node) => [node.type.name, node.textContent]);
    const last = [
      ['paragraph', 'One'],
      ['code_block', 'Two'],
      ['paragraph', 'Three more'],
    ];
    await expect.poll(blocks).toEqual(last);
    // No older text read whole goes in after it. A wait, as a read that
    // must not land has no signal; 1.5 s outlasts a whole read here.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(blocks()).toEqual(last);
    expect(m.handle.read()).toBe('One\n\n```\nTwo\n```\n\nThree more\n');
  });

  it('counts a long paste as pending until it is checked and in, which settled waits for', async () => {
    const m = mount('Start\n', 'visual');
    await expect.poll(() => shown(m)).toBe('visual');
    const editor = visual(m);
    if (!editor) throw new Error('No visual editor');
    editor.focus();
    const long = 'x'.repeat(1_100);
    const data = new DataTransfer();
    data.setData('text/plain', long);
    act(() => {
      editor.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      );
    });
    // Checked off the page's thread: not in the text yet, but pending.
    expect(m.handle.pending?.()).toBe(true);
    expect(m.handle.read()).not.toContain(long);
    await m.handle.settled?.();
    expect(m.handle.pending?.()).toBe(false);
    expect(m.handle.read()).toContain(long);
  });

  // Long enough to be checked off the page's thread before it goes in.
  const LONG = 'x'.repeat(1_100);
  /** Mount `initial` in `mode`, the visual editor focused, its cursor at the end of `after`. */
  const typingAfter = async (after: string, initial: string, mode: 'split' | 'visual') => {
    const m = mount(initial, mode);
    await expect.poll(() => !!visual(m) && (mode === 'visual' || !!sourceView(m))).toBe(true);
    const editor = visual(m);
    if (!editor) throw new Error('No visual editor');
    const view = viewOf(editor);
    act(() => {
      editor.focus();
      const at = view.state.doc.textContent.indexOf(after) + after.length + 1;
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at)));
    });
    return { m, editor, view };
  };
  const pasteIn = (editor: HTMLElement, text: string) => {
    const data = new DataTransfer();
    data.setData('text/plain', text);
    act(() => {
      editor.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      );
    });
  };
  const outOfReach = (editor: HTMLElement) => editor.closest('[inert][aria-busy=true]') !== null;

  it('is out of reach while long text the session gave is checked, then has the focus again (#1317)', async () => {
    const { m, editor } = await typingAfter('Start', 'Start\n', 'visual');
    act(() => m.handle.replace(`Start\n\n${LONG}\n`));
    expect(outOfReach(editor)).toBe(true);
    expect(editor.contains(document.activeElement)).toBe(false);
    await expect.poll(() => outOfReach(editor)).toBe(false);
    expect(editor.textContent).toBe(`Start${LONG}`);
    expect(document.activeElement).toBe(editor);
    await userEvent.keyboard('!');
    await expect.poll(() => m.handle.read()).toBe(`Start!\n\n${LONG}\n`);
  });

  it('leaves the focus where the person went while text given was checked (#1317)', async () => {
    const { m, editor } = await typingAfter('Start', 'Start\n', 'visual');
    const title = document.createElement('input');
    m.container.append(title);
    act(() => m.handle.replace(`Start\n\n${LONG}\n`));
    expect(outOfReach(editor)).toBe(true);
    title.focus();
    await expect.poll(() => editor.textContent).toBe(`Start${LONG}`);
    expect(outOfReach(editor)).toBe(false);
    expect(document.activeElement).toBe(title);
  });

  it('puts a long paste in the text the session gave meanwhile (#1317)', async () => {
    const { m, editor } = await typingAfter('Start', 'Start\n', 'visual');
    pasteIn(editor, LONG);
    const given = 'y'.repeat(20_000);
    act(() => m.handle.replace(`Start\n\n${given}\n`));
    await m.handle.settled?.();
    expect(m.handle.read()).toBe(`Start${LONG}\n\n${given}\n`);
    await expect.poll(() => m.changes.at(-1)).toBe(`Start${LONG}\n\n${given}\n`);
  });

  it('keeps a long paste at the end when the text given meanwhile turns the page to source mode (#1317)', async () => {
    const { m, editor } = await typingAfter('Start', 'Start\n', 'visual');
    pasteIn(editor, LONG);
    act(() => m.handle.replace(`Start\n\n${SOURCE_ONLY}`));
    await expect.poll(() => shown(m)).toBe('source');
    await expect.poll(() => m.handle.read()).toBe(`Start\n\n${SOURCE_ONLY}${LONG}\n`);
    expect(m.changes.at(-1)).toBe(`Start\n\n${SOURCE_ONLY}${LONG}\n`);
    await expect.poll(() => sourceView(m)?.state.doc.toString()).toContain(LONG);
  });

  it('in split, keeps both a long paste and what is typed in the source while it is checked (#1308)', async () => {
    const { m, editor } = await typingAfter('One', 'One\n\nTwo\n', 'split');
    pasteIn(editor, LONG);
    const code = sourceView(m);
    if (!code) throw new Error('No source editor');
    // So much that it's checked too.
    const typed = 'z'.repeat(1_500);
    act(() => {
      code.focus();
      code.dispatch({ changes: { from: code.state.doc.length - 1, insert: typed } });
    });
    await m.handle.settled?.();
    const both = `One${LONG}\n\nTwo${typed}\n`;
    // At once in the page and the source, which typing on would else go over.
    expect(m.handle.read()).toBe(both);
    expect(code.state.doc.toString()).toBe(both);
    act(() => code.dispatch({ changes: { from: code.state.doc.length - 1, insert: '!' } }));
    await expect.poll(() => editor.textContent).toBe(`One${LONG}Two${typed}!`);
    expect(m.changes.at(-1)).toBe(`One${LONG}\n\nTwo${typed}!\n`);
  });

  it('in split, puts a long paste at the end when the source has what the visual side can’t show (#1308)', async () => {
    const { m, editor } = await typingAfter('One', 'One\n', 'split');
    pasteIn(editor, LONG);
    const code = sourceView(m);
    if (!code) throw new Error('No source editor');
    act(() => {
      code.focus();
      code.dispatch({ changes: { from: code.state.doc.length, insert: `\n${SOURCE_ONLY}` } });
    });
    await m.handle.settled?.();
    expect(m.handle.read()).toBe(`One\n\n${SOURCE_ONLY}${LONG}\n`);
    expect(code.state.doc.toString()).toBe(`One\n\n${SOURCE_ONLY}${LONG}\n`);
  });

  it('keeps a long paste when the person turns to source mode before it is checked', async () => {
    const { m, editor } = await typingAfter('Start', 'Start\n', 'visual');
    pasteIn(editor, LONG);
    const button = [...m.container.querySelectorAll('button')].find(
      (b) => b.textContent === 'Source',
    );
    act(() => button?.click());
    await m.handle.settled?.();
    expect(m.handle.read()).toBe(`Start\n${LONG}\n`);
    expect(m.changes.at(-1)).toBe(`Start\n${LONG}\n`);
  });

  it('turned to split while text given is checked, keeps a long paste and what is typed in the source (#1317)', async () => {
    const { m, editor } = await typingAfter('Start', 'Start\n', 'visual');
    pasteIn(editor, LONG);
    const given = 'y'.repeat(20_000);
    act(() => m.handle.replace(`Start\n\n${given}\n`));
    const button = [...m.container.querySelectorAll('button')].find(
      (b) => b.textContent === 'Split',
    );
    act(() => button?.click());
    await expect.poll(() => !!sourceView(m)).toBe(true);
    act(() => sourceView(m)?.dispatch({ changes: { from: 0, insert: 'ABC' } }));
    await m.handle.settled?.();
    const all = `ABCStart\n\n${given}\n${LONG}\n`;
    await expect.poll(() => m.handle.read()).toBe(all);
    expect(sourceView(m)?.state.doc.toString()).toBe(all);
    // The visual side has it all, and takes edits.
    await expect.poll(() => visual(m)?.textContent).toContain(LONG);
    const made = visual(m);
    if (!made) throw new Error('No visual editor');
    await expect.poll(() => outOfReach(made)).toBe(false);
    const view = viewOf(made);
    act(() => view.dispatch(view.state.tr.insertText('!', view.state.doc.content.size - 1)));
    await expect.poll(() => m.handle.read()).toBe(`ABCStart\n\n${given}\n${LONG}!\n`);
  });

  /** Split on `page`, the visual side's selection as `select` makes it, and `typed` put in the source as `put` waits. */
  const waitingOver = async (
    page: string,
    select: (doc: Node) => Selection,
    put: (m: Mounted, editor: HTMLElement) => void,
    typed: string,
  ) => {
    const { m, editor, view } = await typingAfter('A', page, 'split');
    act(() => view.dispatch(view.state.tr.setSelection(select(view.state.doc))));
    put(m, editor);
    const code = sourceView(m);
    if (!code) throw new Error('No source editor');
    if (typed !== page)
      act(() => {
        code.focus();
        code.dispatch({ changes: { from: 0, to: code.state.doc.length, insert: typed } });
      });
    await m.handle.settled?.();
    expect(code.state.doc.toString()).toBe(m.handle.read());
    return m.handle.read();
  };

  it.each([
    ['replaces it, nothing else changed', 'A\n\nMine\n', `A\n\n${LONG}\n`],
    ['keeps what is typed in it', 'A\n\nMine more\n', `A\n\n${LONG}Mine more\n`],
    ['replaces it as another block changes', 'A more\n\nMine\n', `A more\n\n${LONG}\n`],
  ])(
    'in split, a long paste waiting over a selected block %s (#1308)',
    async (_what, typed, now) => {
      const block = (doc: Node) => NodeSelection.create(doc, doc.firstChild?.nodeSize ?? 0);
      const paste = (_m: Mounted, editor: HTMLElement) => pasteIn(editor, LONG);
      expect(await waitingOver('A\n\nMine\n', block, paste, typed)).toBe(now);
    },
  );

  it.each([
    ['typing in one', '| A |\n| --- |\n| one |\n| two new |\n', ['one', 'two new']],
    ['a row between them', '| A |\n| --- |\n| one |\n| new |\n| two |\n', ['one', 'new', 'two']],
    [
      'cells put before and after them',
      '| A | B |\n| --- | --- |\n| new1 | one |\n| two | new2 |\n',
      ['new1', 'one', 'two', 'new2'],
    ],
  ])(
    'in split, a plugin’s long text waiting over selected cells keeps %s (#1308)',
    async (_what, typed, kept) => {
      const cells = (doc: Node) => {
        const at: number[] = [];
        doc.descendants((node, pos) => {
          if (node.type.name === 'table_cell') at.push(pos);
        });
        return CellSelection.create(doc, at[0] ?? 0, at[1]);
      };
      const insert = (m: Mounted) => act(() => m.handle.insert?.(LONG));
      const page = '| A |\n| --- |\n| one |\n| two |\n';
      const now = await waitingOver(page, cells, insert, typed);
      for (const text of [...kept, LONG]) expect(now).toContain(text);
    },
  );

  it('in split, is out of reach when the source changes with the person in the visual side (#1317)', async () => {
    const { m, editor } = await typingAfter('One', 'One\n', 'split');
    // As a file added in the source is once it's uploaded.
    act(() => sourceView(m)?.dispatch({ changes: { from: 3, insert: `\n\n${LONG}` } }));
    expect(outOfReach(editor)).toBe(true);
    await expect.poll(() => outOfReach(editor)).toBe(false);
    expect(document.activeElement).toBe(editor);
    expect(editor.textContent).toBe(`One${LONG}`);
  });

  it('leaves no long paste pending once the page has closed (#1308)', async () => {
    const { m, editor } = await typingAfter('One', 'One\n', 'split');
    const code = sourceView(m);
    if (!code) throw new Error('No source editor');
    // The source's text never goes in: the page closes while the paste waits for it.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      pasteIn(editor, LONG);
      const checked = checkFidelity('y'.repeat(1_100));
      act(() => {
        code.focus();
        code.dispatch({ changes: { from: 3, insert: ' more' } });
      });
      // Asked for after the paste's check, so that's over too.
      await checked;
      expect(m.handle.pending?.()).toBe(true);
      const settled = m.handle.settled?.();
      m.unmount();
      mounted.splice(mounted.indexOf(m), 1);
      await settled;
    } finally {
      vi.useRealTimers();
    }
  });

  it('counts files being added as pending until their links are in', async () => {
    let finish = () => {};
    const m = mount('Start\n', 'visual', null, (_files, place) => {
      return new Promise<void>((resolve) => {
        finish = () => {
          place('[photo.png](wikistow:photo)');
          resolve();
        };
      });
    });
    await expect.poll(() => shown(m)).toBe('visual');
    const editor = visual(m);
    if (!editor) throw new Error('No visual editor');
    editor.focus();
    expect(m.handle.pending?.()).toBe(false);
    const data = new DataTransfer();
    data.items.add(new File(['x'], 'photo.png', { type: 'image/png' }));
    act(() => {
      editor.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      );
    });
    expect(m.handle.pending?.()).toBe(true);
    let settled = false;
    void m.handle.settled?.().then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);
    act(() => finish());
    await expect.poll(() => settled).toBe(true);
    expect(m.handle.pending?.()).toBe(false);
    expect(m.handle.read()).toContain('wikistow:photo');
  });

  it('holds the newest text the session gives while text pasted is checked', async () => {
    const m = mount('', 'visual');
    await expect.poll(() => shown(m)).toBe('visual');
    const data = new DataTransfer();
    data.setData('text/plain', 'Pasted');
    act(() => {
      visual(m)?.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      );
      m.handle.replace('From the session\n');
    });
    expect(m.handle.read()).toBe('From the session\n');
    await expect.poll(() => shown(m)).toBe('visual');
    await expect.poll(() => visual(m)?.textContent).toBe('From the session');
    expect(m.handle.read()).toBe('From the session\n');
  });

  it('keeps every key typed through an edit it can’t write, going on in source mode at the cursor', async () => {
    const m = mount('# Title\n\n<div>\nx\n</div>\n\nEnd\n', 'visual');
    await expect.poll(() => shown(m)).toBe('visual');
    const editor = visual(m);
    if (!editor) throw new Error('No visual editor');
    const view = viewOf(editor);
    editor.focus();
    getSelection()?.selectAllChildren(editor);
    getSelection()?.collapseToEnd();
    document.dispatchEvent(new Event('selectionchange'));
    await userEvent.keyboard('abc');
    // Backspace at the HTML's start joins it to the heading, which can't
    // hold it, and typing goes on there, before and after the switch.
    act(() => {
      const start = (view.state.doc.firstChild?.nodeSize ?? 0) + 1;
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, start)));
      joinBackward(view.state, view.dispatch);
    });
    for (const key of 'defgh') {
      await userEvent.keyboard(key);
      // Typing's pace, not a wait for something: keys keep coming while the
      // edit it can't write is checked.
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    await expect.poll(() => shown(m)).toBe('source');
    expect(note(m)).toBe(UNFAITHFUL);
    await userEvent.keyboard('ij');
    const page = 'Titledefghij<div>\nx\n</div>\n======\n\nEndabc\n';
    await expect.poll(() => m.handle.read()).toBe(page);
    // What's saved is what's shown.
    expect(m.changes.at(-1)).toBe(page);
  });
});

// A live session's `body` (ADR 0015 decision 3), and someone else's changes to it.
function liveBody(initial: string) {
  const LOCAL = Symbol('local');
  const doc = new Y.Doc();
  const text = doc.getText('body');
  text.insert(0, initial);
  const remote = new Y.Doc();
  const before = new Set<(sender: string) => void>();
  const session = { active: true };
  const live: LiveSource = {
    text,
    // As the participant does: nothing once the session isn't live.
    edit: (change) => {
      if (session.active) doc.transact(change, LOCAL);
    },
    active: () => session.active,
    localOrigin: LOCAL,
    carets: () => [],
    onCarets: () => () => {},
    cursor: () => {},
    onBeforeRemote(listener) {
      before.add(listener);
      return () => void before.delete(listener);
    },
    nameOf: (id) => (id === 'sam' ? 'Sam' : 'Someone'),
  };
  const theirs = (sender: string, change: (text: Y.Text) => void) => {
    Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc, Y.encodeStateVector(remote)));
    change(remote.getText('body'));
    const update = Y.encodeStateAsUpdate(remote, Y.encodeStateVector(doc));
    for (const listener of before) listener(sender);
    Y.applyUpdate(doc, update, 'remote');
  };
  return { text, live, theirs, session };
}

describe('in a live session', () => {
  it('in split, both sides show the shared text, each taking the other’s changes', async () => {
    const { text, live, theirs } = liveBody('One.\n\nTwo.\n');
    const m = mount('One.\n\nTwo.\n', 'split', live);
    await expect.poll(() => !!visual(m) && !!sourceView(m)).toBe(true);
    const code = sourceView(m);
    const editor = visual(m);
    if (!code || !editor) throw new Error('No editors');
    // The source side's typing, into the shared text and the visual side.
    act(() => code.dispatch({ changes: { from: 4, insert: ' Source' } }));
    expect(text.toJSON()).toBe('One. Source\n\nTwo.\n');
    await expect.poll(() => editor.textContent).toContain('One. Source');
    // The visual side's, into the shared text and the source side.
    const view = viewOf(editor);
    act(() => view.dispatch(view.state.tr.insertText('!', view.state.doc.content.size - 1)));
    await expect.poll(() => text.toJSON()).toBe('One. Source\n\nTwo.!\n');
    await expect.poll(() => code.state.doc.toString()).toBe('One. Source\n\nTwo.!\n');
    // Someone else's, into both.
    theirs('sam', (body) => body.insert(0, 'Sam. '));
    await expect.poll(() => code.state.doc.toString()).toBe('Sam. One. Source\n\nTwo.!\n');
    await expect.poll(() => editor.textContent).toContain('Sam. One. Source');
  });

  it('in split, keeps the source side’s keystroke as the session ends, for the draft and the visual side (#513)', async () => {
    const { text, live, session } = liveBody('One.\n\nTwo.\n');
    const m = mount('One.\n\nTwo.\n', 'split', live);
    await expect.poll(() => !!visual(m) && !!sourceView(m)).toBe(true);
    const code = sourceView(m);
    const editor = visual(m);
    if (!code || !editor) throw new Error('No editors');
    // Ended, but not unbound yet: the session takes nothing more.
    session.active = false;
    act(() => code.dispatch({ changes: { from: 4, insert: '!' } }));
    // What the draft reads is the keystroke, at once, and the visual side takes it.
    expect(m.handle.read()).toBe('One.!\n\nTwo.\n');
    await expect.poll(() => editor.textContent).toContain('One.!');
    expect(m.handle.read()).toBe('One.!\n\nTwo.\n');
    expect(code.state.doc.toString()).toBe('One.!\n\nTwo.\n');
    expect(text.toJSON()).toBe('One.\n\nTwo.\n');
    // Unbound once the draft has gone on outside the session: it stays.
    m.rejoin(null);
    expect(m.handle.read()).toBe('One.!\n\nTwo.\n');
    expect(code.state.doc.toString()).toBe('One.!\n\nTwo.\n');
  });

  it('in split, keeps that keystroke when unbound with the visual side still behind (#513)', async () => {
    const { live, theirs, session } = liveBody('One.\n\nTwo.\n');
    const m = mount('One.\n\nTwo.\n', 'split', live);
    await expect.poll(() => !!visual(m) && !!sourceView(m)).toBe(true);
    const code = sourceView(m);
    if (!code) throw new Error('No source editor');
    // Someone else's change, which the visual side hasn't taken in yet.
    theirs('sam', (body) => body.insert(0, 'Sam. '));
    session.active = false;
    act(() => code.dispatch({ changes: { from: 9, insert: '!' } }));
    m.rejoin(null);
    expect(code.state.doc.toString()).toBe('Sam. One.!\n\nTwo.\n');
    expect(m.handle.read()).toBe('Sam. One.!\n\nTwo.\n');
    await expect.poll(() => visual(m)?.textContent).toContain('Sam. One.!');
    expect(m.handle.read()).toBe('Sam. One.!\n\nTwo.\n');
  });

  it('joined with the visual editor open, takes others’ text in once, and typing after', async () => {
    const long = `${'A long paragraph of words. '.repeat(55)}`.trim();
    const page = `One.\n\n${long}\n\nTwo.\n`;
    const shared = page.replace(long, `${long} Sam added this.`);
    const { text, live, theirs } = liveBody(shared);
    const m = mount(page, 'visual');
    await expect.poll(() => shown(m)).toBe('visual');
    // The session gives the page its text, then the page is drawn in it.
    act(() => m.handle.replace(shared));
    m.rejoin(live);
    await expect.poll(() => visual(m)?.textContent).toContain('Sam added this.');
    theirs('sam', (body) => body.insert(0, 'Zero. '));
    act(() => m.handle.replace(text.toJSON()));
    const editor = visual(m);
    if (!editor) throw new Error('No visual editor');
    await expect.poll(() => editor.textContent).toContain('Zero. One.');
    await expect.poll(() => editor.textContent).toContain('Sam added this.');
    expect(text.toJSON().split('Sam added this.')).toHaveLength(2);
    const view = viewOf(editor);
    act(() => view.dispatch(view.state.tr.insertText('!', view.state.doc.content.size - 1)));
    await expect.poll(() => text.toJSON().endsWith('Two.!\n')).toBe(true);
    expect(text.toJSON().split('Sam added this.')).toHaveLength(2);
  });

  it('turns to the visual editor while others type, opening on the text it checked', async () => {
    const { text, live, theirs } = liveBody('One.\n\nTwo.\n');
    const m = mount('One.\n\nTwo.\n', 'source', live);
    await expect.poll(() => shown(m)).toBe('source');
    const typing = setInterval(() => {
      theirs('sam', (body) => body.insert(body.length - 1, 'x'));
      act(() => m.handle.replace(text.toJSON()));
    }, 30);
    try {
      const button = [...m.container.querySelectorAll('button')].find(
        (b) => b.textContent === 'Visual',
      );
      act(() => button?.click());
      await expect.poll(() => shown(m)).toBe('visual');
    } finally {
      clearInterval(typing);
    }
    await expect.poll(() => visual(m)?.textContent).toBe(`One.${text.toJSON().slice(6, -1)}`);
  });

  it('turning to the visual editor, never shows unchecked what someone adds meanwhile', async () => {
    const { text, live, theirs } = liveBody('One.\n\nTwo.\n');
    const m = mount('One.\n\nTwo.\n', 'source', live);
    await expect.poll(() => shown(m)).toBe('source');
    const button = [...m.container.querySelectorAll('button')].find(
      (b) => b.textContent === 'Visual',
    );
    act(() => button?.click());
    // While it's checked, Sam adds what the visual editor can't show.
    expect(shown(m)).toBe('loading');
    theirs('sam', (body) => body.insert(body.length, '\n[r]: https://example.test/\n'));
    act(() => m.handle.replace(text.toJSON()));
    // Checked as it's taken in, never shown unchecked: added before it was
    // bound, it can't say who, so it says why, as a page opening so does.
    await expect.poll(() => m.container.textContent).toContain(STAYS);
    expect(shown(m)).toBe('source');
  });

  it('checks text it’s given once the session has been left, as ever', async () => {
    const { live } = liveBody('One.\n\nTwo.\n');
    let active = true;
    const m = mount('One.\n\nTwo.\n', 'visual', { ...live, active: () => active });
    await expect.poll(() => shown(m)).toBe('visual');
    active = false;
    act(() => m.handle.replace('One.\n\nTwo.\n\n[r]: https://example.test/\n'));
    await expect.poll(() => shown(m)).toBe('source');
    expect(m.container.textContent).not.toContain('added something');
  });

  it('turns to source mode when someone adds what the visual editor can’t show', async () => {
    const { live, theirs } = liveBody('One.\n\nTwo.\n');
    const m = mount('One.\n\nTwo.\n', 'visual', live);
    await expect.poll(() => shown(m)).toBe('visual');
    theirs('sam', (body) => body.insert(body.length, '\n[r]: https://example.test/\n'));
    await expect.poll(() => shown(m)).toBe('source');
    expect(m.container.textContent).toContain('Sam added something the visual editor can’t show.');
    await expect
      .poll(() => sourceView(m)?.state.doc.toString())
      .toBe('One.\n\nTwo.\n\n[r]: https://example.test/\n');
  });

  it('in split, holds the visual side while the shared text is one it can’t show', async () => {
    const { live, theirs } = liveBody('One.\n\nTwo.\n');
    const m = mount('One.\n\nTwo.\n', 'split', live);
    await expect.poll(() => !!visual(m) && !!sourceView(m)).toBe(true);
    theirs('sam', (body) => body.insert(body.length, '\n[r]: https://example.test/\n'));
    await expect
      .poll(() => m.container.textContent)
      .toContain('The visual side is on hold. Sam added something the visual editor can’t show.');
    theirs('sam', (body) => body.delete(body.toJSON().indexOf('\n[r]'), 28));
    await expect.poll(() => m.container.textContent).not.toContain('on hold');
  });

  it('takes typing again once it turns from a held split to the visual editor', async () => {
    const { text, live, theirs } = liveBody('One.\n\nTwo.\n');
    const m = mount('One.\n\nTwo.\n', 'split', live);
    await expect.poll(() => !!visual(m) && !!sourceView(m)).toBe(true);
    theirs('sam', (body) => body.insert(body.length, '\n[r]: https://example.test/\n'));
    await expect.poll(() => m.container.textContent).toContain('on hold');
    const button = (name: string) =>
      [...m.container.querySelectorAll('button')].find((b) => b.textContent === name);
    // Source, then the line goes, then Visual: nothing still holds it back.
    act(() => button('Source')?.click());
    await expect.poll(() => shown(m)).toBe('source');
    theirs('sam', (body) => body.delete(body.toJSON().indexOf('\n[r]'), 28));
    act(() => button('Visual')?.click());
    await expect.poll(() => shown(m)).toBe('visual');
    const editor = visual(m);
    if (!editor) throw new Error('No visual editor');
    const view = viewOf(editor);
    act(() => view.dispatch(view.state.tr.insertText('!', view.state.doc.content.size - 1)));
    await expect.poll(() => text.toJSON()).toBe('One.\n\nTwo.!\n');
  });
});
