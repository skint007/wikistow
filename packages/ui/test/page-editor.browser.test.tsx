import { joinBackward } from '@milkdown/kit/prose/commands';
import { EditorView } from '@codemirror/view';
import { redo, undo } from '@milkdown/kit/prose/history';
import type { Node } from '@milkdown/kit/prose/model';
import { NodeSelection, TextSelection } from '@milkdown/kit/prose/state';
import { CellSelection } from '@milkdown/kit/prose/tables';
import { parseMarkdown } from '@wikistow/client/markdown';
import { act, createRef, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { cdp, userEvent } from 'vite-plus/test/browser/context';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vite-plus/test';
import * as Y from 'yjs';
import { i18n } from '../src/i18n';
import { PageEditor } from '../src/page/editor/page-editor.tsx';
import type { LiveSource } from '../src/page/editor/source/live.ts';
import { checkFidelity } from '../src/page/editor/visual-editor.tsx';
import type {
  EditorSurfaceHandle,
  EditorSurfaceProps,
  LinkAssist,
} from '../src/page/editor/surface.ts';
import '@milkdown/kit/prose/view/style/prosemirror.css';
import { pollActing } from './acting.ts';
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
  expand?: ComponentProps<typeof PageEditor>['expand'],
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
        expand={expand}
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

// Files pasted in split's source side, and typing in its visual side as they finish uploading.
const LINK = '[photo.png](wikistow:photo)';
/** Mount `initial` in `mode`, and paste a file in its source at the end of `after`, over the last `selected` characters. */
const addingAfter = async (
  after: string,
  initial: string,
  mode: 'source' | 'split',
  live: LiveSource | null = null,
  selected = 0,
) => {
  let place = (_markdown: string) => false;
  const m = mount(initial, mode, live, (_files, given) => {
    place = given;
    return new Promise<void>(() => {});
  });
  await expect.poll(() => !!sourceView(m) && (mode === 'source' || !!visual(m))).toBe(true);
  const code = sourceView(m);
  if (!code) throw new Error('No source editor');
  const data = new DataTransfer();
  data.items.add(new File(['x'], 'photo.png', { type: 'image/png' }));
  act(() => {
    code.focus();
    const head = initial.indexOf(after) + after.length;
    code.dispatch({ selection: { anchor: head - selected, head } });
    code.contentDOM.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
    );
  });
  return { m, code, place: (markdown: string) => place(markdown) };
};
/** Type NEW at the end of `after` in the visual side, the upload ending with the last key. */
const typeAsItEnds = (m: Mounted, after: string, place: (markdown: string) => boolean) => {
  const editor = visual(m);
  if (!editor) throw new Error('No visual editor');
  const view = viewOf(editor);
  act(() => {
    editor.focus();
    let at = 0;
    view.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === after) at = pos + after.length;
    });
    view.dispatch(view.state.tr.insertText('NEW', at));
    // Not reported yet, or there'd be nothing to lose.
    expect(m.changes.join()).not.toContain('NEW');
    expect(place(LINK)).toBe(true);
  });
  return editor;
};
/**
 * Type NEW at the end of `after` in the visual side as its element is put on
 * the page, before Milkdown says the editor is created.
 */
const typeAsItAppears = (m: Mounted, after: string, first = () => {}) =>
  new Promise<HTMLElement>((resolve) => {
    const seen = new MutationObserver(() => {
      const editor = visual(m);
      if (!editor) return;
      seen.disconnect();
      first();
      const view = viewOf(editor);
      view.dispatch(view.state.tr.insertText('NEW', after.length + 1));
      resolve(editor);
    });
    seen.observe(m.container, { childList: true, subtree: true });
  });
const turnToSplit = (m: Mounted) => {
  const button = [...m.container.querySelectorAll('button')].find((b) => b.textContent === 'Split');
  act(() => button?.click());
};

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

  it('keeps what is typed in the visual editor while text the session gave is checked, then shows both (#1602)', async () => {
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
    expect(view.state.doc.textContent).toBe('Start typed');
    expect(m.handle.read()).toBe(`Start typed\n\n${session}\n`);
    await expect.poll(() => view.state.doc.textContent).toBe(`Start typed${session}`);
    act(() => view.dispatch(view.state.tr.insertText('!', view.state.doc.content.size - 1)));
    await expect.poll(() => m.changes.at(-1)).toBe(`Start typed\n\n${session}!\n`);
    expect(m.editing.count).toBe(2);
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
  const pasteIn = (editor: HTMLElement, text: string) => {
    const data = new DataTransfer();
    data.setData('text/plain', text);
    act(() => {
      editor.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      );
    });
  };
  /** Mount `initial` in `mode`, the visual editor focused, its cursor at the end of `after`. */
  const typingAfter = async (
    after: string,
    initial: string,
    mode: 'split' | 'visual',
    live: LiveSource | null = null,
    onFiles?: EditorSurfaceProps['onFiles'],
  ) => {
    const m = mount(initial, mode, live, onFiles);
    await expect.poll(() => !!visual(m) && (mode === 'visual' || !!sourceView(m))).toBe(true);
    const editor = visual(m);
    if (!editor) throw new Error('No visual editor');
    const view = viewOf(editor);
    act(() => {
      editor.focus();
      const at = view.state.doc.textContent.indexOf(after) + after.length + 1;
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at)));
    });
    return { m, editor };
  };
  const isBusy = (editor: HTMLElement) => editor.closest('[aria-busy=true]') !== null;
  // Whether a screen reader is told so.
  const busySaid = (m: Mounted, words = 'Page (loading)') =>
    [...m.container.querySelectorAll('[role=status]')].some(
      (status) => status.textContent === words,
    );

  it('is shown as busy while long text the session gave is checked, the focus staying (#1317)', async () => {
    const { m, editor } = await typingAfter('Start', 'Start\n\nEnd\n', 'visual');
    const left: EventTarget[] = [];
    editor.addEventListener('blur', () => left.push(editor));
    act(() => m.handle.replace(`Start\n\n${LONG}\n\nEnd\n`));
    expect(isBusy(editor)).toBe(true);
    await expect.poll(() => isBusy(editor)).toBe(false);
    expect(editor.textContent).toBe(`Start${LONG}End`);
    // Never taken from it, which would end what's open there, as a formula half typed.
    expect(left).toEqual([]);
    await userEvent.keyboard('!');
    await expect.poll(() => m.handle.read()).toBe(`Start!\n\n${LONG}\n\nEnd\n`);
  });

  it('says it is busy once it has been a moment, in the language shown then (#1317)', async () => {
    const { m, editor } = await typingAfter('Start', 'Start\n', 'visual');
    await act(() => i18n.changeLanguage('de'));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      act(() => m.handle.replace(`Start\n\n${LONG}\n`));
      const words = 'Seite (wird geladen)';
      // Not yet: what covers it, as a merge being saved, may be still to close.
      vi.advanceTimersByTime(199);
      expect(busySaid(m, words)).toBe(false);
      vi.advanceTimersByTime(1);
      expect(busySaid(m, words)).toBe(true);
      vi.useRealTimers();
      await expect.poll(() => isBusy(editor)).toBe(false);
      expect(busySaid(m, words)).toBe(false);
    } finally {
      vi.useRealTimers();
      await act(() => i18n.changeLanguage('en'));
    }
  });

  // A guard: the cells are an edit of the editor's own, refused while it's held.
  it('gives a table in long text given the cells it lacks, to type in (#1317)', async () => {
    const { m, editor } = await typingAfter('Start', 'Start\n', 'visual');
    act(() => m.handle.replace(`${LONG}\n\n| A | B |\n| --- | --- |\n`));
    expect(isBusy(editor)).toBe(true);
    await expect.poll(() => isBusy(editor)).toBe(false);
    expect(editor.querySelectorAll('td')).toHaveLength(2);
  });

  // A guard: taking the focus away while it's busy would lose it.
  it('keeps a formula half typed while text the session gave is checked (#1317)', async () => {
    const { m, editor } = await typingAfter('Start', 'Start\n\nSo $x$ is\n', 'visual');
    act(() => {
      const math = editor.querySelector('.math-editable');
      math?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    const field = document.querySelector<HTMLTextAreaElement>('textarea.math-source');
    if (!field) throw new Error('No formula field');
    act(() => {
      field.focus();
      field.value = 'xy';
      field.dispatchEvent(new InputEvent('input', { bubbles: true }));
      m.handle.replace(`Start\n\nSo $x$ is\n\n${LONG}\n`);
    });
    expect(isBusy(editor)).toBe(true);
    await expect.poll(() => isBusy(editor)).toBe(false);
    expect(document.activeElement).toBe(field);
    act(() => field.blur());
    await expect.poll(() => m.handle.read()).toBe(`Start\n\nSo $xy$ is\n\n${LONG}\n`);
  });

  it('turned to split while text given is checked, takes edits on both sides after (#1317)', async () => {
    const { m } = await typingAfter('Start', 'Start\n', 'visual');
    const given = 'y'.repeat(20_000);
    act(() => m.handle.replace(`Start\n\n${given}\n`));
    const button = [...m.container.querySelectorAll('button')].find(
      (b) => b.textContent === 'Split',
    );
    act(() => button?.click());
    await expect.poll(() => !!sourceView(m)).toBe(true);
    act(() => sourceView(m)?.dispatch({ changes: { from: 0, insert: 'ABC' } }));
    expect(m.handle.read()).toBe(`ABCStart\n\n${given}\n`);
    await expect.poll(() => visual(m)?.textContent).toBe(`ABCStart${given}`);
    const made = visual(m);
    if (!made) throw new Error('No visual editor');
    await expect.poll(() => isBusy(made)).toBe(false);
    const view = viewOf(made);
    act(() => view.dispatch(view.state.tr.insertText('!', view.state.doc.content.size - 1)));
    await expect.poll(() => m.handle.read()).toBe(`ABCStart\n\n${given}!\n`);
  });

  it('in split, is shown as busy when the source changes with the person in the visual side (#1317)', async () => {
    const { m, editor } = await typingAfter('One', 'One\n', 'split');
    // As a file added in the source is once it's uploaded.
    act(() => sourceView(m)?.dispatch({ changes: { from: 3, insert: `\n\n${LONG}` } }));
    expect(isBusy(editor)).toBe(true);
    await expect.poll(() => isBusy(editor)).toBe(false);
    expect(document.activeElement).toBe(editor);
    expect(editor.textContent).toBe(`One${LONG}`);
  });

  it('in split, is no longer shown as busy, but on hold and why, when it can’t show the source’s text (#1317)', async () => {
    const { m, editor } = await typingAfter('One', 'One\n', 'split');
    act(() => sourceView(m)?.dispatch({ changes: { from: 4, insert: `\n${SOURCE_ONLY}` } }));
    expect(isBusy(editor)).toBe(true);
    await expect.poll(() => note(m)).toContain('on hold');
    expect(isBusy(editor)).toBe(false);
  });

  /**
   * Hold what's sent to the check's worker until `go`, so a check lasts just
   * as long: all of it, or from the check after the next `passing` on.
   */
  const holdChecks = (passing = 0) => {
    const send = Worker.prototype.postMessage;
    const waiting: (() => void)[] = [];
    let checks = 0;
    const spy = vi.spyOn(Worker.prototype, 'postMessage').mockImplementation(function (
      this: Worker,
      ...message: unknown[]
    ) {
      // Each check starts with an empty job, loading the worker.
      if ((message[0] as { input?: unknown }).input === '') checks++;
      if (checks <= passing) Reflect.apply(send, this, message);
      else waiting.push(() => Reflect.apply(send, this, message));
    });
    onTestFinished(() => spy.mockRestore());
    const go = () => {
      spy.mockRestore();
      for (const sent of waiting.splice(0)) sent();
    };
    return Object.assign(go, { held: () => waiting.length });
  };

  // The toolbar's link form, which the editor's box doesn't hold.
  const linkForm = () => document.querySelector<HTMLFormElement>('[role=dialog] form');
  const linkButton = (name: string) =>
    [...(linkForm()?.querySelectorAll('button') ?? [])].find((b) => b.textContent === name);
  const linkOff = (name: string) => linkButton(name)?.ariaDisabled === 'true';
  const linkField = () => linkForm()?.querySelector<HTMLInputElement>('input[id$=link-href]');
  const openLinkForm = (m: Mounted) =>
    act(async () => m.container.querySelector<HTMLElement>('[aria-label="Link"]')?.click());
  /** Select the first five characters, as `Start`. */
  const selectStart = (editor: HTMLElement) => {
    const { state, dispatch } = viewOf(editor);
    act(() => dispatch(state.tr.setSelection(TextSelection.create(state.doc, 1, 6))));
  };

  // What's written in the visual editor while text given to it is checked (#1602, #1308).
  describe('written while text given is checked', () => {
    const inSplit = async (after: string, initial: string) => {
      const { m, editor } = await typingAfter(after, initial, 'split');
      const code = sourceView(m);
      if (!code) throw new Error('No source editor');
      return { m, editor, code, view: viewOf(editor) };
    };
    /** Put `text` in split's source in place of all of it, as typing there would. */
    const rewrite = (code: EditorView, text: string) =>
      act(() => {
        code.focus();
        code.dispatch({ changes: { from: 0, to: code.state.doc.length, insert: text } });
      });
    const press = (m: Mounted, label: string) =>
      act(() =>
        [...m.container.querySelectorAll('button')].find((b) => b.textContent === label)?.click(),
      );

    const cells = (doc: Node) => {
      const at: number[] = [];
      doc.descendants((node, pos) => {
        if (node.type.name === 'table_cell') at.push(pos);
      });
      return CellSelection.create(doc, at[0] ?? 0, at[1]);
    };
    // Each as the paste is checked before the source's text goes in, and after.
    it('keeps keys as typed, going on at the cursor after, each still undone', async () => {
      const { m, editor } = await typingAfter('Start', 'Start\n\nEnd\n', 'visual');
      const go = holdChecks();
      act(() => m.handle.replace(`Start\n\n${LONG}\n\nEnd more\n`));
      await userEvent.keyboard(' typed');
      expect(isBusy(editor)).toBe(true);
      // The page has both already, for a save or leaving it now.
      expect(m.handle.read()).toBe(`Start typed\n\n${LONG}\n\nEnd more\n`);
      await expect.poll(() => m.changes.at(-1)).toBe(`Start typed\n\n${LONG}\n\nEnd more\n`);
      go();
      await expect.poll(() => isBusy(editor)).toBe(false);
      expect(editor.textContent).toBe(`Start typed${LONG}End more`);
      await userEvent.keyboard('!');
      await expect.poll(() => m.handle.read()).toBe(`Start typed!\n\n${LONG}\n\nEnd more\n`);
      act(() => {
        undo(viewOf(editor).state, viewOf(editor).dispatch);
        undo(viewOf(editor).state, viewOf(editor).dispatch);
      });
      await expect.poll(() => m.handle.read()).toBe(`Start\n\n${LONG}\n\nEnd more\n`);
    });

    it.each([
      [
        'with more given on its line and after it',
        `Start more given.\n\n${LONG}\n`,
        ' more given.',
      ],
      ['with paragraphs given after it', `Start\n\n${LONG}\n`, ''],
    ])('goes on in the word at the cursor, %s', async (_how, given, rest) => {
      const { m, editor } = await typingAfter('Start', 'Start\n', 'visual');
      const go = holdChecks();
      act(() => m.handle.replace(given));
      await userEvent.keyboard(' th');
      go();
      await expect.poll(() => isBusy(editor)).toBe(false);
      await userEvent.keyboard('ere');
      await expect.poll(() => m.handle.read()).toBe(`Start there${rest}\n\n${LONG}\n`);
    });

    it.each([
      [
        'other blocks given after it',
        'Start\n\nEnd\n',
        `Start\n\n## Head\n\n${LONG}\n\nEnd\n`,
        `Start\n\nthere\n\n## Head\n\n${LONG}\n\nEnd\n`,
      ],
      [
        'the paragraph before it given more',
        'Start\n\nEnd\n',
        `Start more\n\nEnd ${LONG}\n`,
        `Start more\n\nthere\n\nEnd ${LONG}\n`,
      ],
      [
        'in a quote',
        '> Start\n\nEnd\n',
        `> Start\n\n${LONG}\n\nEnd\n`,
        `> Start\n>\n> there\n\n${LONG}\n\nEnd\n`,
      ],
    ])(
      'waits for the first letter of a paragraph just begun, %s, and undo takes out only that',
      async (_how, shown, given, page) => {
        const { m, editor } = await typingAfter('Start', shown, 'visual');
        const view = viewOf(editor);
        // The end of its text, in a quote or not.
        act(() => {
          let at = 0;
          view.state.doc.descendants((node, pos) => {
            if (node.text === 'Start') at = pos + 5;
          });
          view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at)));
        });
        const was = editor.textContent;
        const go = holdChecks();
        act(() => m.handle.replace(given));
        await userEvent.keyboard('{Enter}');
        go();
        // Asked for after it, so that's checked too.
        await checkFidelity(LONG);
        expect(isBusy(editor)).toBe(true);
        expect(editor.textContent).toBe(was);
        // The page has it all the while.
        expect(m.handle.read()).toBe(given);
        await userEvent.keyboard('there');
        await expect.poll(() => isBusy(editor)).toBe(false);
        await expect.poll(() => m.handle.read()).toBe(page);
        act(() => {
          while (undo(view.state, view.dispatch));
        });
        expect(m.handle.read()).toBe(given);
        act(() => {
          while (redo(view.state, view.dispatch));
        });
        expect(m.handle.read()).toBe(page);
      },
    );

    it('keeps the boxes of their own version of a numbered list of tasks', async () => {
      const { m, editor } = await typingAfter('two', '1. [ ] one\n2. [x] two\n\nEnd\n', 'visual');
      const view = viewOf(editor);
      act(() => {
        let at = 0;
        view.state.doc.descendants((node, pos) => {
          if (node.text === 'two') at = pos + 3;
        });
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at)));
      });
      const go = holdChecks();
      const given = `1. [ ] one\n2. [x] two\n3. [ ] given\n\n`;
      act(() => m.handle.replace(`${given}${LONG}\n\nEnd\n`));
      await userEvent.keyboard('{Enter}mine');
      await expect.poll(() => m.handle.read()).toContain('mine');
      go();
      await expect.poll(() => isBusy(editor)).toBe(false);
      await userEvent.keyboard('!');
      const page = `${given}1) [ ] one\n2) [x] two\n3) [ ] mine!\n\n${LONG}\n\nEnd\n`;
      await expect.poll(() => m.handle.read()).toBe(page);
      expect((await checkFidelity(page)).visual).toBe(true);
    });

    it.each([
      [
        'a list',
        '- one\n- two\n',
        '- one\n- two\n- given\n',
        '{Enter}mine',
        '* one\n* mine\n* two\n',
      ],
      [
        'a numbered list',
        '1. one\n2. two\n',
        '1. zero\n2. one\n3. two\n',
        '{Enter}mine',
        '1) one\n2) mine\n3) two\n',
      ],
      [
        'a quote',
        '> one\n>\n> two\n',
        '> one\n>\n> two\n>\n> given\n',
        '{Enter}mine',
        '> one\n>\n> mine\n>\n> two\n',
      ],
      [
        'a list, a paragraph between its items',
        '- one\n- two\n',
        '- one\n- two given\n',
        '{Enter}{Enter}mine',
        null,
      ],
    ])(
      'keeps both versions of %s, and goes on in the person’s own',
      async (_what, list, more, keys, own) => {
        const { m, editor } = await typingAfter('one', `Top\n\n${list}\nEnd\n`, 'visual');
        const view = viewOf(editor);
        act(() => {
          let at = 0;
          view.state.doc.descendants((node, pos) => {
            if (node.text === 'one') at = pos + 3;
          });
          view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at)));
        });
        const go = holdChecks();
        const given = `Top\n\n${more}\n${LONG}\n\nEnd\n`;
        act(() => m.handle.replace(given));
        await userEvent.keyboard(keys);
        await expect.poll(() => m.handle.read()).toContain('mine');
        const both = m.handle.read();
        if (own) expect(both).toBe(`Top\n\n${more}\n${own}\n${LONG}\n\nEnd\n`);
        go();
        await expect.poll(() => isBusy(editor)).toBe(false);
        await userEvent.keyboard('!');
        const page = both.replace('mine', 'mine!');
        await expect.poll(() => m.handle.read()).toBe(page);
        // Read again from its text, there are as many lists.
        const kinds = view.state.doc.content.content.map((node) => node.type.name);
        expect(parseMarkdown(page).children).toHaveLength(kinds.length);
        act(() => {
          while (undo(view.state, view.dispatch));
        });
        expect(m.handle.read()).toContain(more);
      },
    );

    it.each([
      ['a list', '- one\n- two\n', '- one\n- two\n- given\n', '* one\n* two\n* mine\n'],
      [
        'a task list',
        '- [ ] one\n- [ ] two\n',
        '- [ ] one\n- [ ] two\n- [ ] given\n',
        '* [ ] one\n* [ ] two\n* [ ] mine\n',
      ],
      [
        'a numbered list',
        '1. one\n2. two\n',
        '1. one\n2. two\n3. given\n',
        '1) one\n2) two\n3) mine\n',
      ],
      [
        'a quote',
        '> one\n>\n> two\n',
        '> one\n>\n> two\n>\n> given\n',
        '> one\n>\n> two\n>\n> mine\n',
      ],
      ['a paragraph', 'two\n', 'two more\n\ngiven\n', null],
    ])(
      'undoes only what was written at the end of %s, given more too',
      async (_what, list, more, own) => {
        const { m, editor } = await typingAfter('two', `Top\n\n${list}\nEnd\n`, 'visual');
        const view = viewOf(editor);
        act(() => {
          let at = 0;
          view.state.doc.descendants((node, pos) => {
            if (node.text === 'two') at = pos + 3;
          });
          view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at)));
        });
        const go = holdChecks();
        act(() => m.handle.replace(`Top\n\n${more}\n${LONG}\n\nEnd more\n`));
        await userEvent.keyboard('{Enter}mine');
        await expect.poll(() => m.handle.read()).toContain('mine');
        go();
        await expect.poll(() => isBusy(editor)).toBe(false);
        const both = own
          ? `Top\n\n${more}\n${own}\n${LONG}\n\nEnd more\n`
          : `Top\n\ntwo more\n\nmine\n\ngiven\n\n${LONG}\n\nEnd more\n`;
        expect(m.handle.read()).toBe(both);
        act(() => {
          while (undo(view.state, view.dispatch));
        });
        // Their version is as it was then, if there are two.
        expect(m.handle.read()).toBe(
          both.replace(own ? /\n(?:>\n)?[^\n]*mine(?=\n)/ : 'mine\n\n', ''),
        );
        act(() => {
          while (redo(view.state, view.dispatch));
        });
        expect(m.handle.read()).toBe(both);
      },
    );

    it.each([
      ['a list', '- one\n- two\n', '- one\n- two\n- given\n', '* one!\n* mine\n* two\n'],
      [
        'a quote',
        '> one\n>\n> two\n',
        '> one\n>\n> two\n>\n> given\n',
        '> one!\n>\n> mine\n>\n> two\n',
      ],
    ])(
      'goes on in the person’s own version of %s, in a line both have',
      async (_what, list, more, own) => {
        const { m, editor } = await typingAfter('one', `Top\n\n${list}\nEnd\n`, 'visual');
        const view = viewOf(editor);
        const after = (words: string) =>
          act(() => {
            let at = 0;
            view.state.doc.descendants((node, pos) => {
              if (node.text === words) at = pos + words.length;
            });
            view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at)));
          });
        after('one');
        const go = holdChecks();
        act(() => m.handle.replace(`Top\n\n${more}\n${LONG}\n\nEnd\n`));
        await userEvent.keyboard('{Enter}mine');
        await expect.poll(() => m.handle.read()).toContain('mine');
        after('one');
        go();
        await expect.poll(() => isBusy(editor)).toBe(false);
        await userEvent.keyboard('!');
        await expect.poll(() => m.handle.read()).toBe(`Top\n\n${more}\n${own}\n${LONG}\n\nEnd\n`);
      },
    );

    describe('with a paragraph just begun', () => {
      const given = `Start\n\n${LONG}\n\nEnd\n`;
      /** Enter pressed after `Start` while `given` is checked, which is done once this is. */
      const begun = async (onFiles?: EditorSurfaceProps['onFiles']) => {
        const { m, editor } = await typingAfter('Start', 'Start\n\nEnd\n', 'visual', null, onFiles);
        const go = holdChecks();
        act(() => m.handle.replace(given));
        await userEvent.keyboard('{Enter}');
        return { m, editor, go };
      };
      const landed = (editor: HTMLElement) =>
        expect.poll(() => isBusy(editor), { timeout: 5_000 }).toBe(false);

      it('waits for a link sent from the form, which it leaves on once it is checked', async () => {
        const { m, editor, go } = await begun();
        await openLinkForm(m);
        expect(linkOff('Add link')).toBe(true);
        go();
        await pollActing(() => linkOff('Add link'), { timeout: 5_000 }).toBe(false);
        expect(isBusy(editor)).toBe(true);
        await act(async () => linkField()?.focus());
        await act(async () => userEvent.keyboard('site.test{Enter}'));
        await landed(editor);
        expect(m.handle.read()).toBe(`Start\n\n[site.test](https://site.test)\n\n${LONG}\n\nEnd\n`);
      });

      it('waits while a menu of the toolbar is open, whose style it then has', async () => {
        const { m, editor, go } = await begun();
        go();
        await checkFidelity(LONG);
        const style = m.container.querySelector<HTMLElement>('[data-control=heading]');
        // By keys: the pointer left over an editor drawn next would turn to it.
        await act(async () => {
          style?.focus();
          await userEvent.keyboard('{Enter}');
        });
        // Longer than it takes to look again (`COMPOSING_MS`): that it hasn't
        // gone in has no signal.
        await new Promise((resolve) => setTimeout(resolve, 700));
        expect(isBusy(editor)).toBe(true);
        const chosen = () => document.activeElement?.textContent ?? '';
        for (let i = 0; i < 9 && !chosen().startsWith('Heading 2'); i++)
          await act(async () => userEvent.keyboard('{ArrowDown}'));
        expect(chosen()).toMatch(/^Heading 2/);
        await act(async () => userEvent.keyboard('{Enter}'));
        await act(async () => userEvent.keyboard('there'));
        await landed(editor);
        expect(m.handle.read()).toMatch(/^Start\n\n## there\n\nx+\n\nEnd\n$/);
      });

      it.each([
        ['a file uploading into it', LINK],
        ['a long paste checked for it', 'y'.repeat(1_200)],
      ])('waits for %s, the person gone elsewhere', async (_what, put) => {
        let place = (_markdown: string) => false;
        const { m, editor, go } = await begun((_files, given) => {
          place = given;
          return new Promise<void>(() => {});
        });
        go();
        await checkFidelity(LONG);
        const pasted = holdChecks();
        if (put === LINK) {
          const data = new DataTransfer();
          data.items.add(new File(['x'], 'photo.png', { type: 'image/png' }));
          act(() => {
            editor.dispatchEvent(
              new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
            );
          });
        } else pasteIn(editor, put);
        act(() => editor.blur());
        // Longer than it takes to look again (`COMPOSING_MS`): that it hasn't
        // gone in has no signal.
        await new Promise((resolve) => setTimeout(resolve, 700));
        expect(isBusy(editor)).toBe(true);
        pasted();
        if (put === LINK) act(() => expect(place(LINK)).toBe(true));
        await landed(editor);
        expect(m.handle.read()).toBe(`Start\n\n${put}\n\n${LONG}\n\nEnd\n`);
      });
    });

    it('waits for the first letter of a line just begun', async () => {
      const { m, editor } = await typingAfter('Start', 'Start\n\nEnd\n', 'visual');
      const go = holdChecks();
      act(() => m.handle.replace(`Start\n\n${LONG}\n\nEnd\n`));
      await userEvent.keyboard('{Shift>}{Enter}{/Shift}');
      go();
      await checkFidelity(LONG);
      expect(isBusy(editor)).toBe(true);
      await userEvent.keyboard('b');
      await expect.poll(() => isBusy(editor)).toBe(false);
      expect(m.handle.read()).toBe(`Start\\\nb\n\n${LONG}\n\nEnd\n`);
    });

    it('goes in once the person leaves a paragraph just begun', async () => {
      const { m, editor } = await typingAfter('Start', 'Start\n\nEnd\n', 'visual');
      const go = holdChecks();
      act(() => m.handle.replace(`Start\n\n${LONG}\n\nEnd\n`));
      await userEvent.keyboard('{Enter}');
      go();
      await checkFidelity(LONG);
      expect(isBusy(editor)).toBe(true);
      act(() => editor.blur());
      await expect.poll(() => isBusy(editor)).toBe(false);
      expect(editor.textContent).toBe(`Start${LONG}End`);
      expect(m.handle.read()).toBe(`Start\n\n${LONG}\n\nEnd\n`);
    });

    // Whoever holds the page counts it as unsaved from the edit until it hears the text (`onEditing`).
    it.each([
      ['undone', '{Enter}{Backspace}'],
      ['left, the paragraph empty', '{Enter}'],
    ])('reports the text after an edit that changed nothing: %s', async (_, keys) => {
      const { m, editor } = await typingAfter('Start', 'Start\n\nEnd\n', 'visual');
      const go = holdChecks();
      const given = `Start\n\n${LONG}\n\nEnd\n`;
      act(() => m.handle.replace(given));
      const [heard, edits] = [m.changes.length, m.editing.count];
      await userEvent.keyboard(keys);
      expect(m.editing.count).toBeGreaterThan(edits);
      go();
      await checkFidelity(LONG);
      act(() => editor.blur());
      await expect.poll(() => isBusy(editor)).toBe(false);
      await expect.poll(() => m.changes.slice(heard)).not.toEqual([]);
      expect(m.changes.at(-1)).toBe(given);
    });

    it('in split, leaves blank lines typed in the source, the visual side in an empty paragraph', async () => {
      const { m, editor, code } = await inSplit('', '');
      rewrite(code, 'Hello there\n\n');
      await expect.poll(() => editor.textContent).toBe('Hello there');
      // An edit it has yet to report goes out as the page is hidden: none.
      act(() => void window.dispatchEvent(new Event('pagehide')));
      expect(code.state.doc.toString()).toBe('Hello there\n\n');
      act(() => code.dispatch({ changes: { from: code.state.doc.length, insert: 'More' } }));
      await expect.poll(() => editor.textContent).toBe('Hello thereMore');
      expect(m.handle.read()).toBe('Hello there\n\nMore');
    });

    it('says nothing of text given to an empty page as an edit', async () => {
      const { m, editor } = await typingAfter('', '', 'visual');
      act(() => m.handle.replace(`${LONG}\n\n\n`));
      await expect.poll(() => editor.textContent).toBe(LONG);
      await expect.poll(() => isBusy(editor)).toBe(false);
      expect(m.editing.count).toBe(0);
      expect(m.handle.read()).toBe(`${LONG}\n\n\n`);
      expect(editor.querySelectorAll('p')).toHaveLength(1);
    });

    it('keeps cells selected as the text goes in', async () => {
      const table = '| A |\n| --- |\n| one |\n| two |\n';
      const { m, editor } = await typingAfter('A', table, 'visual');
      const view = viewOf(editor);
      const go = holdChecks();
      act(() => m.handle.replace(`${table}\n${LONG}\n`));
      act(() => {
        view.dispatch(view.state.tr.insertText('!', 4));
        view.dispatch(view.state.tr.setSelection(cells(view.state.doc)));
      });
      go();
      await expect.poll(() => isBusy(editor)).toBe(false);
      expect(view.state.selection).toBeInstanceOf(CellSelection);
    });

    it('keeps a word an input method is composing as the text goes in, whole', async () => {
      const { m, editor } = await typingAfter('Start', 'Start\n\nEnd\n', 'visual');
      const go = holdChecks();
      act(() => m.handle.replace(`Start of it\n\n${LONG}\n\nEnd\n`));
      const ime = cdp() as unknown as {
        send(method: string, params: object): Promise<unknown>;
      };
      const compose = (text: string) =>
        ime.send('Input.imeSetComposition', {
          text,
          selectionStart: text.length,
          selectionEnd: text.length,
        });
      await compose('に');
      await compose('にほ');
      expect(viewOf(editor).composing).toBe(true);
      go();
      // Its paragraph was changed, so the text waits for the word: checked by then.
      await checkFidelity(LONG);
      await compose('にほん');
      expect(viewOf(editor).composing).toBe(true);
      expect(m.handle.read()).toContain('Startにほん of it');
      await ime.send('Input.insertText', { text: '日本' });
      await expect.poll(() => isBusy(editor)).toBe(false);
      expect(editor.textContent).toBe(`Start日本 of it${LONG}End`);
      expect(m.handle.read()).toBe(`Start日本 of it\n\n${LONG}\n\nEnd\n`);
    });

    it('keeps a formula finished meanwhile', async () => {
      const { m, editor } = await typingAfter('Start', 'Start\n\nSo $x$ is\n', 'visual');
      const go = holdChecks();
      act(() => m.handle.replace(`Start\n\nSo $x$ is\n\n${LONG}\n`));
      act(() => {
        const math = editor.querySelector('.math-editable');
        math?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
      const field = document.querySelector<HTMLTextAreaElement>('textarea.math-source');
      if (!field) throw new Error('No formula field');
      act(() => {
        field.focus();
        field.value = 'xy';
        field.blur();
      });
      go();
      await expect.poll(() => isBusy(editor)).toBe(false);
      expect(m.handle.read()).toBe(`Start\n\nSo $xy$ is\n\n${LONG}\n`);
    });

    it('puts a file uploaded meanwhile where it was added', async () => {
      let place = (_markdown: string) => false;
      const m = mount('Start\n\nEnd\n', 'visual', null, (_files, given) => {
        place = given;
        return new Promise<void>(() => {});
      });
      await expect.poll(() => !!visual(m)).toBe(true);
      const editor = visual(m);
      if (!editor) throw new Error('No visual editor');
      const view = viewOf(editor);
      act(() => {
        editor.focus();
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 6)));
      });
      const go = holdChecks();
      act(() => m.handle.replace(`Start\n\n${LONG}\n\nEnd\n`));
      const data = new DataTransfer();
      data.items.add(new File(['x'], 'photo.png', { type: 'image/png' }));
      act(() => {
        editor.dispatchEvent(
          new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
        );
        expect(place(LINK)).toBe(true);
      });
      go();
      await expect.poll(() => isBusy(editor)).toBe(false);
      expect(m.handle.read()).toBe(`Start${LINK}\n\n${LONG}\n\nEnd\n`);
    });

    it('keeps what is typed when the text turns the page to source mode', async () => {
      const { m } = await typingAfter('Start', 'Start\n', 'visual');
      const go = holdChecks();
      act(() => m.handle.replace(`Start\n\n${LONG}\n\n${SOURCE_ONLY}`));
      await userEvent.keyboard(' typed');
      go();
      await expect.poll(() => shown(m)).toBe('source');
      const page = `Start typed\n\n${LONG}\n\n${SOURCE_ONLY}`;
      expect(m.handle.read()).toBe(page);
      expect(m.changes.at(-1)).toBe(page);
      await expect.poll(() => sourceView(m)?.state.doc.toString()).toBe(page);
      await userEvent.keyboard('!');
      await expect.poll(() => m.handle.read()).toBe(page.replace('typed', 'typed!'));
    });

    it('in split, keeps it on both sides, and what the source has it can’t show', async () => {
      const { m, editor, code, view } = await inSplit('One', 'One\n\nTwo\n');
      const go = holdChecks();
      rewrite(code, `One\n\n${LONG}\n\nTwo\n`);
      act(() => editor.focus());
      await userEvent.keyboard(' typed');
      const both = `One typed\n\n${LONG}\n\nTwo\n`;
      await expect.poll(() => code.state.doc.toString()).toBe(both);
      expect(m.changes.at(-1)).toBe(both);
      // More in the source, going on from there.
      act(() => code.dispatch({ changes: { from: code.state.doc.length - 1, insert: ' more' } }));
      const all = `One typed\n\n${LONG}\n\nTwo more\n`;
      go();
      await expect.poll(() => editor.textContent).toBe(`One typed${LONG}Two more`);
      expect(m.handle.read()).toBe(all);
      expect(code.state.doc.toString()).toBe(all);
      // Text it can't show: what's typed while that's found out stays too.
      const later = holdChecks();
      rewrite(code, `${all}\n${SOURCE_ONLY}`);
      act(() => {
        editor.focus();
        view.dispatch(view.state.tr.insertText('X', 1));
      });
      later();
      await expect.poll(() => note(m)).toContain('on hold');
      expect(m.handle.read()).toBe(`X${all}\n${SOURCE_ONLY}`);
      expect(code.state.doc.toString()).toBe(`X${all}\n${SOURCE_ONLY}`);
      act(() => view.dispatch(view.state.tr.insertText('Y', 1)));
      expect(m.handle.read()).toBe(`X${all}\n${SOURCE_ONLY}`);
      // Shown again once it can be.
      rewrite(code, `X${all}`);
      await expect.poll(() => note(m)).toBe(null);
      await expect.poll(() => editor.textContent).toBe(`XOne typed${LONG}Two more`);
    });

    it('goes after text pasted into an empty page', async () => {
      const { m, editor } = await typingAfter('', '', 'split');
      const go = holdChecks();
      pasteIn(editor, `# Head\n\n${LONG}\n`);
      await userEvent.keyboard('abc');
      go();
      await expect.poll(() => isBusy(editor)).toBe(false);
      expect(m.handle.read()).toBe(`# Head\n\n${LONG}\n\nabc\n`);
      expect(editor.textContent).toBe(`Head${LONG}abc`);
      await userEvent.keyboard('d');
      await expect.poll(() => m.handle.read()).toBe(`# Head\n\n${LONG}\n\nabcd\n`);
    });

    it('keeps a long paste checked meanwhile where it was pasted, and one pasted meanwhile', async () => {
      const { m, editor } = await typingAfter('Start', 'Start\n\nEnd\n', 'visual');
      const second = 'y'.repeat(1_200);
      const go = holdChecks(1);
      pasteIn(editor, LONG);
      const given = 'z'.repeat(20_000);
      act(() => m.handle.replace(`Start\n\n${given}\n\nEnd\n`));
      await expect.poll(() => editor.textContent).toContain(LONG);
      pasteIn(editor, second);
      go();
      await m.handle.settled?.();
      await expect.poll(() => isBusy(editor)).toBe(false);
      expect(m.handle.read()).toBe(`Start${LONG}${second}\n\n${given}\n\nEnd\n`);
    });

    it('in split, keeps a long paste and what is typed in the source (#1308)', async () => {
      const { m, editor, code } = await inSplit('One', 'One\n\nTwo\n');
      pasteIn(editor, LONG);
      const typed = 'z'.repeat(1_500);
      act(() => {
        code.focus();
        code.dispatch({ changes: { from: code.state.doc.length - 1, insert: typed } });
      });
      await m.handle.settled?.();
      const both = `One${LONG}\n\nTwo${typed}\n`;
      expect(m.handle.read()).toBe(both);
      await expect.poll(() => editor.textContent).toBe(`One${LONG}Two${typed}`);
      expect(m.handle.read()).toBe(both);
      expect(code.state.doc.toString()).toBe(both);
      expect(m.changes.at(-1)).toBe(both);
    });

    it.each(['on hold', 'source mode'])(
      'puts a long paste at the page’s end once the visual side is gone or takes no edit: %s (#1308)',
      async (how) => {
        const { m, editor, code } = await inSplit('One', 'One\n');
        const go = holdChecks();
        const more = how === 'on hold' ? `\n${SOURCE_ONLY}` : '';
        if (how === 'on hold') {
          rewrite(code, `One\n${more}`);
          // Its check starts at once as the person turns there, so before the paste's.
          act(() => editor.focus());
          await expect.poll(() => go.held()).toBe(1);
          pasteIn(editor, LONG);
        } else {
          pasteIn(editor, LONG);
          press(m, 'Source');
        }
        go();
        await m.handle.settled?.();
        if (how === 'on hold') await expect.poll(() => note(m)).toContain('on hold');
        const page = `One\n${more}${LONG}\n`;
        await expect.poll(() => m.handle.read()).toBe(page);
        expect(m.changes.at(-1)).toBe(page);
        await expect.poll(() => sourceView(m)?.state.doc.toString()).toBe(page);
      },
    );

    it('leaves no long paste pending once the page has closed (#1308)', async () => {
      const { m, editor } = await typingAfter('One', 'One\n', 'visual');
      const go = holdChecks();
      pasteIn(editor, LONG);
      const settled = m.handle.settled?.();
      m.unmount();
      mounted.splice(mounted.indexOf(m), 1);
      go();
      await settled;
      expect(m.changes).toEqual([]);
    });

    it('leaves a paragraph rewritten meanwhile whole, the old one typed over', async () => {
      const old = 'The cat sat on the mat.';
      const { m, editor } = await typingAfter('The', `${old}\n`, 'visual');
      const view = viewOf(editor);
      const go = holdChecks();
      const theirs = 'A dog stood by the old door, and then it left.';
      act(() => m.handle.replace(`${theirs}\n\n${LONG}\n`));
      act(() => {
        const { doc, tr } = view.state;
        view.dispatch(tr.setSelection(TextSelection.create(doc, 1, 1 + old.length)));
      });
      await userEvent.keyboard('Z');
      go();
      await expect.poll(() => isBusy(editor)).toBe(false);
      expect(m.handle.read()).toBe(`${theirs}\n\nZ\n\n${LONG}\n`);
    });

    it('in split, keeps a long paste just in as a key is typed in the source (#1308)', async () => {
      const { m, editor, code } = await inSplit('One', 'One\n\nTwo\n');
      pasteIn(editor, LONG);
      await new Promise<void>((resolve) => {
        // As it's put in, before the editor says so in idle time.
        const seen = new MutationObserver(() => {
          if (!editor.textContent.includes(LONG)) return;
          seen.disconnect();
          expect(m.changes).toEqual([]);
          code.focus();
          code.dispatch({ changes: { from: code.state.doc.length - 1, insert: '!' } });
          resolve();
        });
        seen.observe(editor, { childList: true, subtree: true, characterData: true });
      });
      const both = `One${LONG}\n\nTwo!\n`;
      await expect.poll(() => code.state.doc.toString()).toBe(both);
      expect(m.handle.read()).toBe(both);
      await expect.poll(() => editor.textContent).toBe(`One${LONG}Two!`);
      expect(m.handle.read()).toBe(both);
    });

    it('in split, keeps a long paste just in as a key is typed, a live session just left (#1308)', async () => {
      const page = 'One\n\nTwo\n';
      const { live, session } = liveBody(page);
      const { m, editor } = await typingAfter('One', page, 'split', live);
      const code = sourceView(m);
      if (!code) throw new Error('No source editor');
      const go = holdChecks();
      pasteIn(editor, LONG);
      code.focus();
      session.active = false;
      m.rejoin(null);
      const typed = new Promise<void>((resolve) => {
        const seen = new MutationObserver(() => {
          if (!editor.textContent.includes(LONG)) return;
          seen.disconnect();
          code.dispatch({ changes: { from: code.state.doc.length - 1, insert: '!' } });
          resolve();
        });
        seen.observe(editor, { childList: true, subtree: true, characterData: true });
      });
      go();
      await typed;
      const both = `One${LONG}\n\nTwo!\n`;
      await expect.poll(() => code.state.doc.toString()).toBe(both);
      expect(m.handle.read()).toBe(both);
    });

    it('in split, a long paste over a link leaves it once it goes elsewhere (#1308)', async () => {
      const link = (to: string) => `A [Mine](https://${to}) end\n`;
      const { m, editor, code, view } = await inSplit('A', link('old.test/a'));
      act(() =>
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 3, 7))),
      );
      const go = holdChecks(1);
      pasteIn(editor, LONG);
      rewrite(code, link('new.test/b'));
      await m.handle.settled?.();
      go();
      await expect.poll(() => m.handle.read()).toContain(LONG);
      expect(m.handle.read()).toContain('[Mine](https://new.test/b)');
    });

    // A long paste over a selection goes over just what was selected, or nothing.
    const block = (doc: Node) => NodeSelection.create(doc, doc.firstChild?.nodeSize ?? 0);
    const words = (doc: Node) => {
      const from = (doc.firstChild?.nodeSize ?? 0) + 1;
      return TextSelection.create(doc, from, from + 4);
    };
    it.each([
      ['words, another block changed', words, 'A more\n\nMine\n', `A more\n\n${LONG}\n`, null],
      [
        'words, more put in after them',
        words,
        'A\n\nMine more\n',
        `A\n\n${LONG}Mine more\n`,
        `A\n\n${LONG} more\n`,
      ],
      [
        'words, some of them changed',
        words,
        'A\n\nMiXne\n',
        `A\n\nMiXne\n\n${LONG}Mine\n`,
        `A\n\n${LONG}MiXne\n`,
      ],
      ['words, all of them gone', words, 'A\n', `A\n\n${LONG}Mine\n`, `A${LONG}\n`],
      ['a block, more put in it', block, 'A\n\nMine more\n', `A\n\n${LONG}Mine more\n`, null],
    ])('in split, a long paste over %s (#1308)', async (_what, select, typed, first, after) => {
      for (const pasteFirst of [true, false]) {
        const { m, editor, code, view } = await inSplit('A', 'A\n\nMine\n');
        act(() => view.dispatch(view.state.tr.setSelection(select(view.state.doc))));
        if (pasteFirst) {
          // The source's text waits for its timer.
          vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
          try {
            pasteIn(editor, LONG);
            rewrite(code, typed);
            await m.handle.settled?.();
            vi.advanceTimersByTime(1_000);
          } finally {
            vi.useRealTimers();
          }
        } else {
          const go = holdChecks();
          pasteIn(editor, LONG);
          rewrite(code, typed);
          await expect.poll(() => editor.textContent).toBe(typed.replace(/\n/g, ''));
          go();
          await m.handle.settled?.();
        }
        const now = pasteFirst ? first : (after ?? first);
        await expect.poll(() => code.state.doc.toString()).toBe(now);
        expect(m.handle.read()).toBe(now);
        await expect.poll(() => editor.textContent).toBe(now.replace(/\n/g, ''));
      }
    });

    it.each([
      ['words', words],
      ['a block', block],
    ])('in split, a long paste goes over %s, nothing changed (#1308)', async (_what, select) => {
      const { m, editor, code, view } = await inSplit('A', 'A\n\nMine\n');
      act(() => view.dispatch(view.state.tr.setSelection(select(view.state.doc))));
      pasteIn(editor, LONG);
      await m.handle.settled?.();
      expect(m.handle.read()).toBe(`A\n\n${LONG}\n`);
      await expect.poll(() => code.state.doc.toString()).toBe(`A\n\n${LONG}\n`);
    });

    it.each([
      ['typing in one', '| A |\n| --- |\n| one |\n| two new |\n', ['one', 'two new']],
      ['a row between them', '| A |\n| --- |\n| one |\n| new |\n| two |\n', ['one', 'new', 'two']],
      [
        'cells put before and after them',
        '| A | B |\n| --- | --- |\n| new1 | one |\n| two | new2 |\n',
        ['new1', 'one', 'two', 'new2'],
      ],
    ])(
      'in split, a plugin’s long text over cells keeps them, with %s (#1308)',
      async (_what, typed, kept) => {
        const { m, code, view } = await inSplit('A', '| A |\n| --- |\n| one |\n| two |\n');
        act(() => view.dispatch(view.state.tr.setSelection(cells(view.state.doc))));
        const go = holdChecks(1);
        act(() => m.handle.insert?.(LONG));
        rewrite(code, typed);
        await m.handle.settled?.();
        go();
        await expect.poll(() => m.handle.read()).toContain(LONG);
        for (const text of kept) expect(m.handle.read()).toContain(text);
      },
    );

    it('a plugin’s long text over cells keeps a link undo put back in one (#1308)', async () => {
      const page = '| A |\n| --- |\n| [one](https://one.test/) |\n| two |\n';
      const { m, code, view } = await inSplit('A', page);
      const mark = view.state.schema.marks['link'];
      if (!mark) throw new Error('No link');
      act(() => {
        view.dispatch(view.state.tr.removeMark(0, view.state.doc.content.size, mark));
        view.dispatch(view.state.tr.setSelection(cells(view.state.doc)));
      });
      const go = holdChecks();
      act(() => m.handle.insert?.(LONG));
      act(() => {
        undo(view.state, view.dispatch);
        const at = code.state.doc.toString().indexOf('A');
        code.dispatch({ changes: { from: at + 1, insert: ' head' } });
      });
      go();
      await m.handle.settled?.();
      await expect.poll(() => m.handle.read()).toContain(LONG);
      expect(m.handle.read()).toContain('[one](https://one.test/)');
      expect(m.handle.read()).toContain('two');
      expect(m.handle.read()).toContain('A head');
    });

    it.each([
      ['a letter', (editor: HTMLElement) => (editor.focus(), userEvent.keyboard('Z')), 'Z'],
      ['a short paste', async (editor: HTMLElement) => pasteIn(editor, 'short'), 'short'],
    ])(
      'a long paste goes before %s put over the selection since (#1308)',
      async (_what, put, kept) => {
        const { m, editor } = await typingAfter('A', 'A\n\nMine\n', 'visual');
        const view = viewOf(editor);
        act(() => view.dispatch(view.state.tr.setSelection(words(view.state.doc))));
        const go = holdChecks();
        pasteIn(editor, LONG);
        await put(editor);
        go();
        await m.handle.settled?.();
        expect(m.handle.read()).toBe(`A\n\n${LONG}${kept}\n`);
      },
    );
  });

  it('keeps the link form open while long text given is checked, to be sent after (#1593)', async () => {
    const { m, editor } = await typingAfter('Start', 'Start\n', 'visual');
    await openLinkForm(m);
    await act(async () => linkField()?.focus());
    await act(async () => userEvent.keyboard('example.com'));
    expect(linkOff('Add link')).toBe(false);
    const go = holdChecks();
    await act(async () => m.handle.replace(`Start\n\n${LONG}\n`));
    expect(isBusy(editor)).toBe(true);
    expect(linkOff('Add link')).toBe(true);
    // Enter sends nothing either.
    await act(async () => userEvent.keyboard('{Enter}'));
    expect(linkField()?.value).toBe('example.com');
    go();
    await pollActing(() => linkOff('Add link')).toBe(false);
    expect(isBusy(editor)).toBe(false);
    expect(linkField()?.value).toBe('example.com');
    await act(async () => userEvent.keyboard('{Enter}'));
    expect(linkForm()).toBe(null);
    await expect
      .poll(() => m.handle.read())
      .toBe(`Start[example.com](https://example.com)\n\n${LONG}\n`);
  });

  it.each([
    ['shows its address if none was typed', '', 'https://new.test/', 'https://new.test/'],
    ['keeps the address typed', 'typed.test', 'typed.test', 'https://typed.test'],
  ])(
    'looks again at which link the form edits once text given is in, and %s (#1593)',
    async (_what, typed, shown, sent) => {
      const { m } = await typingAfter('Start', '[Start](https://old.test/)\n', 'visual');
      await openLinkForm(m);
      if (typed) {
        await act(async () => linkField()?.select());
        await act(async () => userEvent.keyboard(typed));
      }
      const go = holdChecks();
      await act(async () => m.handle.replace(`${LONG}\n\n[Start](https://new.test/)\n`));
      expect(linkOff('Save')).toBe(true);
      go();
      await pollActing(() => linkOff('Save'), { timeout: 5_000 }).toBe(false);
      expect(linkField()?.value).toBe(shown);
      await act(async () => linkButton('Save')?.click());
      expect(m.handle.read()).toBe(`${LONG}\n\n[Start](${sent})\n`);
    },
  );

  it.each([
    ['text given', (m: Mounted, text: string) => m.handle.replace(text)],
    [
      'someone else in a live session',
      (_m: Mounted, _text: string, shared: ReturnType<typeof liveBody>) =>
        shared.theirs('sam', (text) => {
          text.insert(5, '](https://new.test/)');
          text.insert(0, '[');
        }),
    ],
  ])('sends a link typed in the form to the one %s put there, at once', async (_who, change) => {
    const shared = liveBody('Start\n');
    const live = change.length > 2 ? shared.live : null;
    const { m, editor } = await typingAfter('Start', 'Start\n', 'visual', live);
    selectStart(editor);
    await openLinkForm(m);
    await act(async () => linkField()?.focus());
    await act(async () => userEvent.keyboard('typed.test'));
    await act(async () => change(m, '[Start](https://new.test/)\n', shared));
    await pollActing(() => !!linkButton('Save'), { timeout: 5_000 }).toBe(true);
    await act(async () => userEvent.keyboard('{Enter}'));
    await expect.poll(() => m.handle.read()).toBe('[Start](https://typed.test)\n');
  });

  it('shows the address of a link changed as its form is open, and sends that back', async () => {
    const { m } = await typingAfter('Start', '[Start](https://old.test/)\n', 'visual');
    await openLinkForm(m);
    await act(async () => m.handle.replace('[Start](https://new.test/)\n'));
    expect(linkField()?.value).toBe('https://new.test/');
    await act(async () => linkButton('Save')?.click());
    expect(m.handle.read()).toBe('[Start](https://new.test/)\n');
  });

  it('keeps the focus in the link form as what had it goes', async () => {
    const { m } = await typingAfter('Start', '[Start](https://old.test/)\n', 'visual');
    await openLinkForm(m);
    await act(async () => linkButton('Remove link')?.focus());
    await act(async () => m.handle.replace('Start\n'));
    expect(linkButton('Remove link')).toBe(undefined);
    expect(document.activeElement).toBe(linkField());
  });

  it('still puts in the link its form was opened to insert, beside one put there since', async () => {
    let place = (_markdown: string) => false;
    const m = mount('Start\n', 'visual', null, (_files, given) => {
      place = given;
      return new Promise<void>(() => {});
    });
    await expect.poll(() => !!visual(m)).toBe(true);
    const editor = visual(m);
    if (!editor) throw new Error('No visual editor');
    const view = viewOf(editor);
    const data = new DataTransfer();
    data.items.add(new File(['x'], 'photo.png', { type: 'image/png' }));
    act(() => {
      editor.focus();
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 6)));
      editor.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      );
    });
    await openLinkForm(m);
    const words = linkForm()?.querySelector<HTMLInputElement>('input[id$=link-text]');
    await act(async () => words?.focus());
    await act(async () => userEvent.keyboard('my words'));
    // The person's own upload ends, its link where the cursor is.
    await act(async () => void place(LINK));
    expect(words?.isConnected).toBe(true);
    await act(async () => linkField()?.focus());
    await act(async () => userEvent.keyboard('typed.test{Enter}'));
    expect(linkForm()).toBe(null);
    await expect.poll(() => m.handle.read()).toBe(`Start${LINK}[my words](https://typed.test)\n`);
  });

  it('puts a link in before one put just after the cursor since', async () => {
    const { m, editor } = await typingAfter('See ', 'See docs\n', 'visual');
    const view = viewOf(editor);
    act(() => view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 5))));
    await openLinkForm(m);
    await act(async () => linkField()?.focus());
    await act(async () => userEvent.keyboard('typed.test'));
    act(() => {
      const mark = view.state.schema.marks['link'];
      if (!mark) throw new Error('No link');
      const { tr } = view.state;
      view.dispatch(tr.addMark(5, 9, mark.create({ href: 'https://new.test/' })));
    });
    await act(async () => userEvent.keyboard('{Enter}'));
    await expect
      .poll(() => m.handle.read())
      .toBe('See [typed.test](https://typed.test)[docs](https://new.test/)\n');
  });

  it('keeps an address typed in the link form, though a link there had just that one for a while', async () => {
    const { m, editor } = await typingAfter('Start', 'Start\n', 'visual');
    selectStart(editor);
    await openLinkForm(m);
    await act(async () => linkField()?.focus());
    await act(async () => userEvent.keyboard('https://a.test/'));
    await act(async () => m.handle.replace('[Start](https://a.test/)\n'));
    await act(async () => m.handle.replace('[Start](https://b.test/)\n'));
    expect(linkField()?.value).toBe('https://a.test/');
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

  // Typed in split's visual side as the upload ends, before it says so in idle time.
  describe('a file added in the source side, uploaded just after a key in split’s visual side (#1595)', () => {
    it.each([
      ['before', 'Start', `StartNEW\n\nMiddle${LINK}\n\nEnd\n`],
      ['after', 'End', `Start\n\nMiddle${LINK}\n\nEndNEW\n`],
      // As typing in the source at the place goes after the files.
      ['at', 'Middle', `Start\n\nMiddle${LINK}NEW\n\nEnd\n`],
    ])('keeps what is typed %s it, the link where it was added', async (_where, typed, page) => {
      const { m, code, place } = await addingAfter('Middle', 'Start\n\nMiddle\n\nEnd\n', 'split');
      const editor = typeAsItEnds(m, typed, place);
      expect(m.handle.read()).toBe(page);
      await expect.poll(() => editor.textContent).toContain('photo.png');
      expect(editor.textContent).toContain('NEW');
      expect(m.handle.read()).toBe(page);
      expect(code.state.doc.toString()).toBe(page);
      expect(m.changes.at(-1)).toBe(page);
    });

    it('keeps it once a property is added, which the page has it from but the source side doesn’t', async () => {
      const { m, code, place } = await addingAfter('Middle', 'Start\n\nMiddle\n\nEnd\n', 'split');
      const editor = visual(m);
      if (!editor) throw new Error('No visual editor');
      const view = viewOf(editor);
      const add = [...m.container.querySelectorAll('button')].find(
        (b) => b.textContent === 'Add properties',
      );
      act(() => {
        editor.focus();
        view.dispatch(view.state.tr.insertText('NEW', 'Start'.length + 1));
        add?.click();
        // The page has it, and the source side has yet to be told.
        expect(m.changes.at(-1)).toContain('StartNEW');
        expect(code.state.doc.toString()).not.toContain('NEW');
        expect(place(LINK)).toBe(true);
      });
      const page = `StartNEW\n\nMiddle${LINK}\n\nEnd\n`;
      expect(code.state.doc.toString()).toBe(page);
      await expect.poll(() => editor.textContent).toContain('photo.png');
      expect(m.handle.parts?.().body).toBe(page);
      expect(m.changes.at(-1)).toContain('StartNEW');
    });

    describe('an edit around where it was added (#1607)', () => {
      /** Edit split's visual side as `edit` does, and once the source has that, end the upload. */
      const editing = async (
        { m, code, place }: Awaited<ReturnType<typeof addingAfter>>,
        edit: (view: ReturnType<typeof viewOf>) => void,
      ) => {
        const editor = visual(m);
        if (!editor) throw new Error('No visual editor');
        const was = code.state.doc.toString();
        act(() => {
          editor.focus();
          edit(viewOf(editor));
        });
        await expect.poll(() => code.state.doc.toString()).not.toBe(was);
        act(() => expect(place(LINK)).toBe(true));
        await expect.poll(() => editor.textContent).toContain('photo.png');
        expect(code.state.doc.toString()).toBe(m.handle.read());
        return m.handle.read();
      };

      it.each([
        ['before', 'approved ', 9, 'Open the approved LINK.\n'],
        ['after', ' app', 12, 'Open the LINK app.\n'],
        ['both ends of', 'app', 9, 'Open the appLINK.\n'],
      ])(
        'goes over what was selected, words that start alike typed %s it',
        async (_where, words, at, page) => {
          const added = await addingAfter('Open the app', 'Open the app.\n', 'split', null, 3);
          const now = await editing(added, (view) =>
            view.dispatch(view.state.tr.insertText(words, at + 1)),
          );
          expect(now).toBe(page.replace('LINK', LINK));
        },
      );

      it('goes over it though typed a letter at a time', async () => {
        const added = await addingAfter('Open the app', 'Open the app.\n', 'split', null, 3);
        const { m, code } = added;
        const editor = visual(m);
        if (!editor) throw new Error('No visual editor');
        const view = viewOf(editor);
        for (const [i, letter] of [...'approved'].entries()) {
          act(() => view.dispatch(view.state.tr.insertText(letter, 10 + i)));
          await expect.poll(() => code.state.doc.toString()).toBe(m.handle.read());
        }
        const now = await editing(added, (view) =>
          view.dispatch(view.state.tr.insertText(' ', 18)),
        );
        expect(now).toBe(`Open the approved ${LINK}.\n`);
      });

      it.each([
        ['words', 10, 13, 'happy place', `Open the ${LINK}happy place.\n`],
        ['its paragraph', 1, 14, 'What happened.', `What happened${LINK}.\n`],
      ])('goes beside %s written anew, never into them', async (_what, from, to, words, page) => {
        const added = await addingAfter('Open the app', 'Open the app.\n', 'split', null, 3);
        const now = await editing(added, (view) =>
          view.dispatch(view.state.tr.insertText(words, from, to)),
        );
        expect(now).toBe(page);
      });

      it('goes over what was selected, the visual side typed in while text is checked', async () => {
        const { m, code, place } = await addingAfter(
          'Open the app',
          'Open the app.\n',
          'split',
          null,
          3,
        );
        const editor = visual(m);
        if (!editor) throw new Error('No visual editor');
        const go = holdChecks();
        act(() => {
          code.dispatch({ changes: { from: code.state.doc.length, insert: `\n${LONG}\n` } });
          editor.focus();
          viewOf(editor).dispatch(viewOf(editor).state.tr.insertText('approved ', 10));
        });
        await expect.poll(() => code.state.doc.toString()).toContain('approved app');
        act(() => expect(place(LINK)).toBe(true));
        go();
        await expect.poll(() => isBusy(editor)).toBe(false);
        expect(m.handle.read()).toBe(`Open the approved ${LINK}.\n\n${LONG}\n`);
      });

      it('stays at the end of a bold line as a bold paragraph is written after it', async () => {
        const added = await addingAfter('**First point**', '**First point**\n\nEnd\n', 'split');
        const editor = visual(added.m);
        if (!editor) throw new Error('No visual editor');
        act(() => {
          editor.focus();
          const { state, dispatch } = viewOf(editor);
          dispatch(state.tr.setSelection(TextSelection.create(state.doc, 12)));
        });
        await userEvent.keyboard('{Enter}{Control>}b{/Control}Second');
        await expect.poll(() => added.code.state.doc.toString()).toContain('Second');
        const now = await editing(added, (view) =>
          view.dispatch(view.state.tr.insertText('!', view.state.selection.head)),
        );
        expect(now).toContain(`**First point**${LINK}\n\n`);
        expect(now).toContain('Second');
      });

      it('goes over what was selected, words before it in its line written anew', async () => {
        const added = await addingAfter('See the old app', 'See the old app.\n', 'split', null, 3);
        const now = await editing(added, (view) =>
          view.dispatch(view.state.tr.insertText('Open our new', 1, 12)),
        );
        expect(now).toBe(`Open our new ${LINK}.\n`);
      });

      it('stays in its words as their paragraph is made bold', async () => {
        const added = await addingAfter('Start', 'Start here.\n', 'split');
        const now = await editing(added, (view) => {
          const strong = view.state.schema.marks['strong'];
          if (!strong) throw new Error('No bold');
          view.dispatch(view.state.tr.addMark(1, 12, strong.create()));
        });
        expect(now).toBe(`**Start${LINK} here.**\n`);
      });

      /** Delete the top-level block numbered `index`, as its text selected with its breaks is. */
      const without = (index: number) => (view: ReturnType<typeof viewOf>) => {
        let from = 0;
        for (let i = 0; i < index; i++) from += view.state.doc.child(i).nodeSize;
        view.dispatch(view.state.tr.delete(from, from + view.state.doc.child(index).nodeSize));
      };

      it.each([
        ['text', 'End\n', 'End\n'],
        ['text that starts alike', 'More\n', 'More\n'],
        ['a heading', '# End\n', '# End\n'],
        ['a fence', '```\nx\n```\n', '```\nx\n```\n'],
        ['a table', '| A |\n| - |\n| b |\n', '| A |\n| - |\n| b |\n'],
        ['a list', '- one\n- two\n', '- one\n- two\n'],
      ])(
        'goes in a paragraph of its own before %s, its own deleted (#1829)',
        async (_what, next, page) => {
          const added = await addingAfter('Middle', `Start\n\nMiddle\n\n${next}`, 'split');
          expect(await editing(added, without(1))).toBe(`Start\n\n${LINK}\n\n${page}`);
        },
      );

      it('goes in a paragraph of its own at the end, its own, the last, deleted (#1829)', async () => {
        const added = await addingAfter('Middle', 'Start\n\nMiddle\n', 'split');
        expect(await editing(added, without(1))).toBe(`Start\n\n${LINK}\n`);
      });

      it('goes in a paragraph of its own before one begun where it was added (#1829)', async () => {
        const added = await addingAfter('Start\n\n', 'Start\n\n', 'split');
        const now = await editing(added, (view) => {
          const { schema, doc, tr } = view.state;
          const more = schema.nodes['paragraph']?.create(null, schema.text('More'));
          view.dispatch(tr.insert(doc.content.size, more ?? []));
        });
        expect(now.trimEnd()).toBe(`Start\n\n${LINK}\n\nMore`);
      });

      it('goes in a paragraph of its own before one begun under it, its line the last (#1829)', async () => {
        const added = await addingAfter('Start\n', 'Start\n', 'split');
        const now = await editing(added, (view) => {
          const { schema, doc, tr } = view.state;
          const more = schema.nodes['paragraph']?.create(null, schema.text('More'));
          view.dispatch(tr.insert(doc.content.size, more ?? []));
        });
        expect(now).toBe(`Start\n\n${LINK}\n\nMore\n`);
      });

      it('goes in a paragraph of its own, added over a whole line with its break, since deleted (#1829)', async () => {
        const added = await addingAfter(
          '# Mid\n',
          'Start\n\n# Mid\n## End\n',
          'split',
          null,
          '# Mid\n'.length,
        );
        expect(await editing(added, without(1))).toBe(`Start\n\n${LINK}\n\n## End\n`);
      });

      it('goes in a paragraph of its own, added over blocks of which the first was deleted (#1829)', async () => {
        const over = 'Middle\n\n# More';
        const page = `Start\n\n${over}\n\nEnd\n`;
        const added = await addingAfter(over, page, 'split', null, over.length);
        expect(await editing(added, without(1))).toBe(`Start\n\n${LINK}\n\n# More\n\nEnd\n`);
      });

      it.each([
        ['paragraphs', 'One here\n\nTwo here\n', `**One here**\n\n**Two here**${LINK}\n`],
        ['items', '- One here\n- Two here\n', `- **One here**\n- **Two here**${LINK}\n`],
        [
          'paragraphs, its word selected',
          'One here\n\nTwo here\n',
          `**One here**\n\n**Two here**${LINK}\n`,
          4,
        ],
      ])(
        'stays at the end of its own as all %s are made bold (#1829)',
        async (_what, was, page, selected = 0) => {
          const added = await addingAfter('Two here', was, 'split', null, selected);
          const now = await editing(added, (view) => {
            const strong = view.state.schema.marks['strong'];
            if (!strong) throw new Error('No bold');
            view.dispatch(view.state.tr.addMark(0, view.state.doc.content.size, strong.create()));
          });
          expect(now).toBe(page);
        },
      );

      it.each([
        ['added after it', 0],
        ['added over it', 3],
      ])(
        'goes in a paragraph of its own, the next starting with all its text, %s (#1829)',
        async (_how, selected) => {
          const added = await addingAfter(
            'App',
            'Start\n\nApp\n\nApp store\n',
            'split',
            null,
            selected,
          );
          expect(await editing(added, without(1))).toBe(`Start\n\n${LINK}\n\nApp store\n`);
        },
      );

      it('stays by its own text, the block before it, which starts with that, deleted (#1829)', async () => {
        const added = await addingAfter('May\n\nNotes', 'Notes for May\n\nNotes\n\nEnd\n', 'split');
        expect(await editing(added, without(0))).toBe(`Notes${LINK}\n\nEnd\n`);
      });

      it('stays by the first of two lines alike that end the page, the second deleted (#1829)', async () => {
        const added = await addingAfter('App', 'App\n\nApp', 'split');
        expect(await editing(added, without(1))).toBe(`App${LINK}`);
      });

      it('goes in a paragraph of its own before all it was added over, made bold (#1829)', async () => {
        const was = 'One here\n\nTwo here';
        const added = await addingAfter(was, `${was}\n`, 'split', null, was.length);
        const now = await editing(added, (view) => {
          const strong = view.state.schema.marks['strong'];
          if (!strong) throw new Error('No bold');
          view.dispatch(view.state.tr.addMark(0, view.state.doc.content.size, strong.create()));
        });
        expect(now).toBe(`${LINK}\n\n**One here**\n\n**Two here**\n`);
      });

      it('goes after its list, its item deleted (#1829)', async () => {
        const page = '- one\n- two\n- three\n\nEnd\n';
        const added = await addingAfter('two', page, 'split');
        const now = await editing(added, (view) => {
          const list = view.state.doc.child(0);
          const from = 1 + list.child(0).nodeSize;
          view.dispatch(view.state.tr.delete(from, from + list.child(1).nodeSize));
        });
        expect(now).toBe(`- one\n- three\n\n${LINK}\n\nEnd\n`);
      });

      it.each([
        ['header', 'Name', '| Name~ |'],
        ['row', 'ann', '| ann~ |'],
      ])(
        'stays in its cell of a table’s %s as another makes the table wider (#1829)',
        async (_where, word, cell) => {
          const page = '| Name | Job |\n| --- | --- |\n| ann | cook |\n| bob | baker |\n';
          const added = await addingAfter(word, page, 'split');
          const now = await editing(added, (view) => {
            let at = 0;
            view.state.doc.descendants((node, pos) => {
              if (node.text === 'cook') at = pos + 4;
            });
            view.dispatch(view.state.tr.insertText(' of the whole house', at));
          });
          expect(now).toContain('cook of the whole house');
          expect(now.replace(LINK, '~').replace(/ +/g, ' ')).toContain(cell);
        },
      );

      it('stays after its word as one like it is taken out before', async () => {
        const added = await addingAfter('go go', 'go go go\n', 'split');
        const now = await editing(added, (view) => view.dispatch(view.state.tr.delete(1, 4)));
        expect(now).toBe(`go${LINK} go\n`);
      });
    });

    it.each([
      ['filled', 'cat a |\r\nsort |', 'cat b | x\nsort | y'],
      ['emptied', 'cat b | x\r\nsort | y', 'cat a |\nsort |'],
      ['widened', '| a | b |\r\n| c | d |', '| a  | bb |\n| cc | d  |'],
    ])(
      'gives the source just what the page has, rows of a CRLF page %s (#1829)',
      async (_how, was, now) => {
        const m = mount(`Top\r\n\r\n\`\`\`\r\n${was}\r\n\`\`\`\r\n`, 'split');
        await expect.poll(() => !!visual(m) && !!sourceView(m)).toBe(true);
        const view = viewOf(visual(m) as HTMLElement);
        const from = view.state.doc.child(0).nodeSize + 1;
        const to = from + view.state.doc.child(1).content.size;
        act(() => view.dispatch(view.state.tr.insertText(now, from, to)));
        const page = `Top\r\n\r\n\`\`\`\r\n${now.replaceAll('\n', '\r\n')}\r\n\`\`\`\r\n`;
        await expect.poll(() => m.changes.at(-1)).toBe(page);
        expect(sourceView(m)?.state.sliceDoc()).toBe(page);
      },
    );

    it('keeps it for a file added before the page was turned to split', async () => {
      const { m, place } = await addingAfter('Middle', 'Start\n\nMiddle\n\nEnd\n', 'source');
      turnToSplit(m);
      await expect.poll(() => !!visual(m) && !!sourceView(m)).toBe(true);
      typeAsItEnds(m, 'Start', place);
      expect(m.handle.read()).toBe(`StartNEW\n\nMiddle${LINK}\n\nEnd\n`);
    });
  });

  it('keeps a key typed as the visual editor appears, the rest as written (#1660)', async () => {
    const m = mount('Start\n\n* one\n', 'visual');
    const editor = await typeAsItAppears(m, 'Start');
    const page = 'StartNEW\n\n* one\n';
    await expect.poll(() => m.changes.at(-1)).toBe(page);
    expect(m.handle.read()).toBe(page);
    expect(editor.textContent).toContain('StartNEW');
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

it('expanded, shrinks back as frontmatter pasted into an empty page goes to Properties (#1764)', async () => {
  const toggle = vi.fn();
  const m = mount('', 'visual', null, () => {}, { on: true, label: 'Shrink', toggle });
  await expect.poll(() => shown(m)).toBe('visual');
  const paste = (text: string) => {
    const data = new DataTransfer();
    data.setData('text/plain', text);
    act(() => {
      visual(m)?.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      );
    });
  };
  paste('---\ntags: [a]\n---\nBody');
  expect(toggle).toHaveBeenCalledOnce();
  await expect.poll(() => m.handle.read()).toBe('---\ntags: [a]\n---\nBody');
});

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

  it('puts a key typed as the visual editor appears in the shared text, beside someone else’s change (#1660)', async () => {
    const { text, live, theirs } = liveBody('Start\n\nEnd\n');
    const m = mount('Start\n\nEnd\n', 'visual', live);
    const before = m.changes.length;
    const editor = await typeAsItAppears(m, 'Start', () =>
      theirs('sam', (body) => body.insert(body.length - 1, ' Sam')),
    );
    const page = 'StartNEW\n\nEnd Sam\n';
    await expect.poll(() => text.toJSON()).toBe(page);
    await expect.poll(() => editor.textContent).toBe('StartNEWEnd Sam');
    expect(m.handle.read()).toBe(page);
    // The page is never given text without Sam's change, which would take it out.
    await expect.poll(() => m.changes.at(-1)).toBe(page);
    expect(m.changes.slice(before).filter((change) => !change.includes(' Sam'))).toEqual([]);
  });

  // A guard: the visual side's binding merges the two, with nothing taken first (#1595).
  it('in split, keeps a key typed in the visual side as a file added in the source is uploaded', async () => {
    const { text, live } = liveBody('Start\n\nMiddle\n\nEnd\n');
    const { m, code, place } = await addingAfter('Middle', text.toJSON(), 'split', live);
    const editor = typeAsItEnds(m, 'Start', place);
    const page = `StartNEW\n\nMiddle${LINK}\n\nEnd\n`;
    await expect.poll(() => text.toJSON()).toBe(page);
    await expect.poll(() => editor.textContent).toContain('photo.png');
    expect(editor.textContent).toContain('StartNEW');
    // The source side has the key once the visual side reports it, which can
    // be after its binding put it in the shared text.
    await expect.poll(() => code.state.doc.toString()).toBe(page);
    expect(m.handle.read()).toBe(page);
  });

  it('keeps someone else’s change when an upload ends as split opens, before its visual side has it (#1595)', async () => {
    const { text, live, theirs } = liveBody('Start\n\nEnd\n');
    const { m, place } = await addingAfter('End', text.toJSON(), 'source', live);
    // Once the visual side is there in place of the text shown while it
    // loads, and before its editor is made and bound to the session.
    let loading = false;
    const placed = new Promise<boolean>((resolve) => {
      const seen = new MutationObserver(() => {
        const shown = m.container.querySelector('textarea[aria-busy]') !== null;
        if (shown || !loading) return void (loading = shown);
        seen.disconnect();
        expect(visual(m)).toBeNull();
        resolve(place(LINK));
      });
      seen.observe(m.container, { childList: true, subtree: true });
    });
    turnToSplit(m);
    // While the text the visual editor opens on is checked, and given to the
    // page as the draft session gives it.
    theirs('sam', (body) => body.insert(0, 'Sam. '));
    act(() => m.handle.replace(text.toJSON()));
    const before = m.changes.length;
    expect(await placed).toBe(true);
    const page = `Sam. Start\n\nEnd${LINK}\n`;
    await expect.poll(() => visual(m)?.textContent).toContain('photo.png');
    expect(m.changes.slice(before).filter((change) => !change.startsWith('Sam. '))).toEqual([]);
    expect(m.handle.read()).toBe(page);
    expect(text.toJSON()).toBe(page);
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

  it.each([
    ['in the visual side', 'Middle', '# End', []],
    ['in the visual side, the next starting alike', '## the', '## things', []],
    ['by someone else', 'Middle', '# End', [[7, 8]]],
    // As their visual editor writes it, by characters.
    ['by someone else, the next starting alike', '## the', '## things', [[12, 8]]],
    [
      'by someone else, the next much alike',
      'of End here',
      'next here',
      [
        [16, 6],
        [12, 3],
        [7, 4],
      ],
    ],
  ])(
    'in split, puts a file in a paragraph of its own, its own deleted %s (#1829)',
    async (_who, own, next, pieces) => {
      const page = `Start\n\n${own}\n\n${next}\n`;
      const { text, live, theirs } = liveBody(page);
      const { m, place } = await addingAfter(own, page, 'split', live);
      const editor = visual(m);
      if (!editor) throw new Error('No visual editor');
      act(() => {
        if (pieces.length > 0)
          return theirs('sam', (body) => {
            for (const [at = 0, length = 0] of pieces) body.delete(at, length);
          });
        editor.focus();
        const { state, dispatch } = viewOf(editor);
        const from = state.doc.child(0).nodeSize;
        dispatch(state.tr.delete(from, from + state.doc.child(1).nodeSize));
      });
      await expect.poll(() => text.toJSON()).toBe(`Start\n\n${next}\n`);
      act(() => expect(place(LINK)).toBe(true));
      await expect.poll(() => text.toJSON()).toBe(`Start\n\n${LINK}\n\n${next}\n`);
      await expect.poll(() => editor.textContent).toContain('photo.png');
    },
  );

  it.each([
    [
      'after its own line, someone deleting one alike before it',
      '- [ ] a\n- [ ] a\n- b\n',
      15,
      0,
      (body: Y.Text) => body.delete(0, 8),
      `- [ ] a${LINK}\n- b\n`,
    ],
    [
      'before the next item, its own, which reads the same, deleted by someone',
      '- [ ] a\n- [ ] a\n- b\n',
      7,
      0,
      (body: Y.Text) => body.delete(0, 8),
      `${LINK}\n\n- [ ] a\n- b\n`,
    ],
    [
      'before the next paragraph, its own, which reads the same, deleted by someone',
      'Start\n\nTBD\n\nTBD\n\nEnd\n',
      10,
      0,
      (body: Y.Text) => body.delete(7, 5),
      `Start\n\n${LINK}\n\nTBD\n\nEnd\n`,
    ],
    [
      'after the paragraph before, its own deleted so',
      'Start\n\nTBD\n\nTBD\n\nEnd\n',
      10,
      0,
      (body: Y.Text) => body.delete(5, 5),
      `Start\n\n${LINK}\n\nTBD\n\nEnd\n`,
    ],
    [
      'over what was selected, someone typing on the empty line that starts it',
      'Start\n\nMiddle\n\nEnd\n',
      13,
      7,
      (body: Y.Text) => body.insert(6, 'x'),
      `Start\nx${LINK}\n\nEnd\n`,
    ],
    [
      'over what was selected, from an empty line, someone deleting the line before that',
      'A\nB\n\nTwo\n\nEnd\n',
      8,
      4,
      (body: Y.Text) => body.delete(2, 2),
      `A\n${LINK}\n\nEnd\n`,
    ],
  ])('in split, puts a file %s (#1829)', async (_where, page, head, selected, change, after) => {
    const { text, live, theirs } = liveBody(page);
    const { m, place } = await addingAfter(page.slice(0, head), page, 'split', live, selected);
    act(() => theirs('sam', change));
    act(() => expect(place(LINK)).toBe(true));
    await expect.poll(() => text.toJSON()).toBe(after);
    expect(sourceView(m)?.state.sliceDoc()).toBe(after);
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

  it('forgets the end of a paste still going in as a session is joined, for later (#1763)', async () => {
    const pasted = 'First words\n\nLast words';
    const { text, live, theirs } = liveBody(pasted);
    const m = mount('', 'split');
    await expect.poll(() => !!visual(m) && !!sourceView(m)).toBe(true);
    const editor = visual(m);
    const code = sourceView(m);
    if (!editor || !code) throw new Error('No editors');
    const data = new DataTransfer();
    data.setData('text/plain', `---\na: 1\n---\n${pasted}`);
    act(() => {
      editor.focus();
      editor.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      );
    });
    // Before the visual side has it.
    m.rejoin(live);
    theirs('sam', (body) => body.insert(body.length, '.'));
    await expect.poll(() => editor.textContent).toContain('Last words.');
    m.rejoin(null);
    const view = viewOf(editor);
    act(() => {
      editor.focus();
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)));
    });
    act(() => code.dispatch({ changes: { from: text.length, insert: ' More' } }));
    await expect.poll(() => editor.textContent).toContain('Last words. More');
    expect(view.state.selection.head).toBe(4);
  });
});
