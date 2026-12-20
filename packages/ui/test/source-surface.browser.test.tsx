import {
  currentCompletions,
  moveCompletionSelection,
  selectedCompletion,
} from '@codemirror/autocomplete';
import { deleteCharBackward, insertNewline, undo } from '@codemirror/commands';
import { EditorSelection } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { act, createRef, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import CodeMirrorSurface from '../src/page/editor/source/codemirror.tsx';
import type { EditorSurfaceHandle, LinkAssist } from '../src/page/editor/surface.ts';
import type { Found } from '../src/page/find/match.ts';

// The real source surface, in Chromium: the text that leaves it is the
// page's exact bytes.

const links: LinkAssist = {
  pages: null,
  targets: () => null,
  selfId: 'p-self',
  table: new Map(),
  headings: async () => [],
  ownHeadings: async () => [],
  create: () => {},
  pick: () => {},
  choose: () => {},
};

type Mounted = {
  handle: EditorSurfaceHandle;
  view: EditorView;
  changes: string[];
  /** Each upload asked for: its files, and `place`; `over` says it's over, placed or refused. */
  uploads: { files: File[]; place: (markdown: string) => boolean; over: () => void }[];
  unmount: () => void;
};

const mounted: Mounted[] = [];
afterEach(() => {
  for (const m of mounted.splice(0)) m.unmount();
});

// React's `act` warns unless it's told it runs in a test.
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function mount(initial: string, assist: LinkAssist = links): Mounted {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const ref = createRef<EditorSurfaceHandle>();
  const changes: string[] = [];
  const uploads: Mounted['uploads'] = [];
  // Strict Mode mounts the editor, unmounts it and mounts it again.
  act(() =>
    root.render(
      <StrictMode>
        <CodeMirrorSurface
          ref={ref}
          initial={initial}
          onChange={(markdown) => changes.push(markdown)}
          links={assist}
          attachments={{ list: [], url: async () => null }}
          onFiles={(files, place) =>
            new Promise<void>((over) => void uploads.push({ files, place, over }))
          }
        />
      </StrictMode>,
    ),
  );
  const host = [...container.querySelectorAll('div')].find((div) => div.shadowRoot);
  const editor = host?.shadowRoot?.querySelector('.cm-editor');
  const view = editor instanceof HTMLElement ? EditorView.findFromDOM(editor) : null;
  if (!ref.current || !view) throw new Error('The editor did not mount');
  const m: Mounted = {
    handle: ref.current,
    view,
    changes,
    uploads,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
  mounted.push(m);
  return m;
}

const pageTexts = {
  CRLF: 'One\r\nTwo\r\n',
  'lone CR': 'One\rTwo\n',
  'tabs, trailing spaces and no final line break': '\tIndented  \n  Hard break  \ntrailing \t',
};

describe('the source surface', () => {
  // As the phone's are, a lookup in the index it was sent (#1355).
  describe('headings looked up in what’s here', () => {
    // `offer` is what the index has now; `answer` how a lookup answers.
    const cheap = () => {
      const state = {
        offer: ['Dates', 'Days'] as string[] | null,
        asks: 0,
        answer: null as null | (() => Promise<string[]>),
      };
      const m = mount('Go ', {
        ...links,
        pages: [{ id: 'plan', title: 'Plan', folders: [] }],
        headings: async () => {
          state.asks++;
          return state.answer ? state.answer() : (state.offer ?? []);
        },
        headingsNow: () => state.offer,
      });
      m.view.focus();
      const typed = (text: string) =>
        act(() =>
          m.view.dispatch({
            changes: { from: m.view.state.doc.length, insert: text },
            selection: { anchor: m.view.state.doc.length + text.length },
            userEvent: 'input.type',
          }),
        );
      const labels = () => currentCompletions(m.view.state).map((option) => option.label);
      const tooltip = () =>
        m.view.dom.querySelector<HTMLElement>('.cm-tooltip-autocomplete') ?? null;
      return { m, state, typed, labels, tooltip };
    };

    it('finds them again once the page’s change, so one taken away isn’t offered', async () => {
      const { state, typed, labels } = cheap();
      typed('[[Plan#');
      await expect.poll(labels).toEqual(['Dates', 'Days']);
      state.offer = ['Days'];
      typed('D');
      await expect.poll(labels).toEqual(['Days']);
      expect(state.asks).toBe(2);
    });

    it('keeps the list, and the option chosen, while the page has the same', async () => {
      const { m, state, typed, labels } = cheap();
      typed('[[Plan#');
      await expect.poll(labels).toEqual(['Dates', 'Days']);
      act(() => void moveCompletionSelection(true)(m.view));
      typed('D');
      await expect.poll(labels).toEqual(['Dates', 'Days']);
      expect(selectedCompletion(m.view.state)?.label).toBe('Days');
      // Back to the `#`: all of them again.
      act(() => void deleteCharBackward(m.view));
      await expect.poll(labels).toEqual(['Dates', 'Days']);
      expect(state.asks).toBe(1);
    });

    it('shows no list while they’re found again', async () => {
      const { state, typed, labels, tooltip } = cheap();
      typed('[[Plan#');
      await expect.poll(labels).toEqual(['Dates', 'Days']);
      let found: (names: string[]) => void = () => {};
      state.answer = () => new Promise((resolve) => (found = resolve));
      state.offer = null;
      typed('D');
      // The list of what may be gone isn't shown while the page's are read.
      await expect.poll(() => state.asks).toBe(2);
      const shown = tooltip();
      expect(shown === null || getComputedStyle(shown).visibility === 'hidden').toBe(true);
      state.offer = ['Days'];
      found(['Days']);
      await expect.poll(labels).toEqual(['Days']);
      expect(getComputedStyle(tooltip()!).visibility).toBe('visible');
    });

    it('opens no list once the editor lost focus while they were found', async () => {
      const { m, state, typed, labels, tooltip } = cheap();
      let found: (names: string[]) => void = () => {};
      state.answer = () => new Promise((resolve) => (found = resolve));
      typed('[[Plan#');
      await expect.poll(() => state.asks).toBe(1);
      m.view.contentDOM.blur();
      found(['Dates', 'Days']);
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(labels()).toEqual([]);
      expect(tooltip()).toBeNull();
    });
  });

  for (const [name, text] of Object.entries(pageTexts)) {
    it(`gives back ${name} text exactly, and reports no edit for opening it`, () => {
      const m = mount(text);
      expect(m.handle.read()).toBe(text);
      expect(m.changes).toEqual([]);
    });

    it(`reports ${name} text exactly after an edit`, () => {
      const m = mount(text);
      act(() => m.view.dispatch({ changes: { from: 0, insert: '# ' } }));
      expect(m.changes).toEqual([`# ${text}`]);
      expect(m.handle.read()).toBe(`# ${text}`);
    });
  }

  it('makes new lines with the line break most lines end with', () => {
    for (const [text, lineBreak] of [
      ['One\r\nTwo\nThree\r\n', '\r\n'],
      ['One\nTwo\r\nThree\n', '\n'],
    ] as const) {
      const m = mount(text);
      act(() => {
        m.view.dispatch({ selection: { anchor: 3 } });
        insertNewline(m.view);
      });
      expect(m.handle.read()).toBe(`One${lineBreak}${text.slice(3)}`);
    }
  });

  it('shows a renamed link without changing any other byte, or reporting an edit', () => {
    const m = mount('See [[Old]]\r\nthen\nmore\r\n');
    act(() => m.handle.replace('See [[New title]]\r\nthen\nmore\r\n'));
    expect(m.handle.read()).toBe('See [[New title]]\r\nthen\nmore\r\n');
    act(() => m.handle.replace('See [[New title]]\r\nthen\nmore\r\n\r\n[a](attachment:a)'));
    expect(m.handle.read()).toBe('See [[New title]]\r\nthen\nmore\r\n\r\n[a](attachment:a)');
    expect(m.changes).toEqual([]);
  });

  describe('typing over several lines', () => {
    const beforeInput = (m: Mounted, init: InputEventInit) => {
      const event = new InputEvent('beforeinput', { bubbles: true, cancelable: true, ...init });
      act(() => void m.view.contentDOM.dispatchEvent(event));
      return event;
    };
    const textOfLine = (m: Mounted, n: number) => {
      const node = m.view.contentDOM.querySelectorAll('.cm-line')[n]?.firstChild;
      if (!(node instanceof Text)) throw new Error(`No text on line ${n}`);
      return node;
    };
    const replacement = (text: string) => {
      const data = new DataTransfer();
      data.setData('text/plain', text);
      return data;
    };

    const range = (start: Text, startOffset: number, end: Text, endOffset: number) =>
      new StaticRange({ startContainer: start, startOffset, endContainer: end, endOffset });

    it('goes by the range the browser names, not the selection', () => {
      const m = mount('one two\nthree fuor');
      act(() => m.view.dispatch({ selection: { anchor: 0, head: m.view.state.doc.length } }));
      const [first, second] = [textOfLine(m, 0), textOfLine(m, 1)];
      // A spellcheck fix for one word: the browser can make it without joining lines.
      const fix = beforeInput(m, {
        inputType: 'insertReplacementText',
        dataTransfer: replacement('four'),
        targetRanges: [range(second, 6, second, 10)],
      });
      expect(fix.defaultPrevented).toBe(false);
      expect(m.handle.read()).toBe('one two\nthree fuor');
      // One across the lines, which the editor makes.
      const across = beforeInput(m, {
        inputType: 'insertReplacementText',
        dataTransfer: replacement('2, 3'),
        targetRanges: [range(first, 4, second, 5)],
      });
      expect(across.defaultPrevented).toBe(true);
      expect(m.handle.read()).toBe('one 2, 3 fuor');
    });
  });

  describe('files pasted', () => {
    const paste = (m: Mounted, fill: (data: DataTransfer) => void) => {
      const data = new DataTransfer();
      fill(data);
      const event = new ClipboardEvent('paste', {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      });
      act(() => void m.view.contentDOM.dispatchEvent(event));
    };
    const photo = (data: DataTransfer) =>
      data.items.add(new File([new Uint8Array([1])], 'photo.png', { type: 'image/png' }));

    it('land where they went, leaving the cursor where the person typed meanwhile', () => {
      const m = mount('Before after\n\nElsewhere');
      act(() => m.view.dispatch({ selection: { anchor: 7, head: 12 } }));
      paste(m, photo);
      // What was selected stays until the files are placed.
      expect(m.handle.read()).toBe('Before after\n\nElsewhere');
      // Typed over: what was typed stays, and the files go before it.
      act(() => m.view.dispatch(m.view.state.replaceSelection('typed at the spot ')));
      act(() => m.view.dispatch({ selection: { anchor: m.view.state.doc.length } }));
      act(() => m.view.dispatch(m.view.state.replaceSelection(' and')));
      act(() => void m.uploads[0]?.place('![photo.png](attachment:a)'));
      act(() => m.view.dispatch(m.view.state.replaceSelection(' here')));
      expect(m.handle.read()).toBe(
        'Before ![photo.png](attachment:a)typed at the spot \n\nElsewhere and here',
      );
    });
  });

  describe('files pasted over a selection (#1037)', () => {
    const paste = (m: Mounted) => {
      const data = new DataTransfer();
      data.items.add(new File([new Uint8Array([1])], 'photo.png', { type: 'image/png' }));
      const event = new ClipboardEvent('paste', {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      });
      act(() => void m.view.contentDOM.dispatchEvent(event));
    };
    const LINE = 'Meeting notes I want to keep.';

    it('leave it as it was when none is added', () => {
      const m = mount(LINE);
      act(() => m.view.dispatch({ selection: { anchor: 0, head: 7 } }));
      paste(m);
      expect(m.uploads).toHaveLength(1);
      // Every file refused: `place` is never called.
      expect(m.handle.read()).toBe(LINE);
      expect(m.changes).toEqual([]);
      expect(m.view.state.selection.main).toMatchObject({ from: 0, to: 7 });
    });

    it('forget where they go once the upload is over with none added (#1053)', async () => {
      const m = mount(LINE);
      act(() => m.view.dispatch({ selection: { anchor: 0, head: 7 } }));
      paste(m);
      const [upload] = m.uploads;
      await act(async () => upload?.over());
      // Nothing goes there now: a place it kept would take these.
      expect(upload?.place('![photo.png](attachment:a)')).toBe(false);
      expect(m.handle.read()).toBe(LINE);
    });

    it('replace it once placed, after edits beside it, as an edit undone alone', () => {
      const m = mount(LINE);
      act(() => m.view.dispatch({ selection: { anchor: 0, head: 7 } }));
      paste(m);
      // Typed just before it and just after it, each its own step.
      act(() => m.view.dispatch({ changes: { from: 0, insert: 'My ' } }));
      act(() => m.view.dispatch({ changes: { from: 10, insert: ',' } }));
      expect(m.handle.read()).toBe('My Meeting, notes I want to keep.');
      act(() => void m.uploads[0]?.place('![photo.png](attachment:a)'));
      expect(m.handle.read()).toBe('My ![photo.png](attachment:a), notes I want to keep.');
      act(() => void undo(m.view));
      expect(m.handle.read()).toBe('My Meeting, notes I want to keep.');
    });

    it('replace it as an edit undone apart from what is typed straight after', () => {
      const m = mount(LINE);
      act(() => m.view.dispatch({ selection: { anchor: 0, head: 7 } }));
      paste(m);
      act(() => void m.uploads[0]?.place('![photo.png](attachment:a)'));
      act(() => m.view.dispatch(m.view.state.replaceSelection('x')));
      expect(m.handle.read()).toBe('![photo.png](attachment:a)x notes I want to keep.');
      act(() => void undo(m.view));
      expect(m.handle.read()).toBe('![photo.png](attachment:a) notes I want to keep.');
      act(() => void undo(m.view));
      expect(m.handle.read()).toBe(LINE);
    });

    it('leave it, with the files before it, once typed over with the same text', () => {
      const m = mount('A day');
      act(() => m.view.dispatch({ selection: { anchor: 0, head: 1 } }));
      paste(m);
      act(() => m.view.dispatch(m.view.state.replaceSelection('A')));
      act(() => m.view.dispatch(m.view.state.replaceSelection('nother')));
      act(() => void m.uploads[0]?.place('![photo.png](attachment:a)'));
      expect(m.handle.read()).toBe('![photo.png](attachment:a)Another day');
    });

    it('replace the main one of several, and leave one cursor after the files', () => {
      const m = mount(LINE);
      act(() =>
        m.view.dispatch({
          selection: EditorSelection.create(
            [EditorSelection.range(0, 7), EditorSelection.range(8, 13)],
            0,
          ),
        }),
      );
      expect(m.view.state.selection.ranges).toHaveLength(2);
      paste(m);
      act(() => void m.uploads[0]?.place('![photo.png](attachment:a)'));
      act(() => m.view.dispatch(m.view.state.replaceSelection('x')));
      expect(m.handle.read()).toBe('![photo.png](attachment:a)x notes I want to keep.');
    });

    it('leave the cursor where the person types after deleting it', () => {
      const m = mount(LINE);
      act(() => m.view.dispatch({ selection: { anchor: 0, head: 7 } }));
      paste(m);
      act(() => m.view.dispatch(m.view.state.replaceSelection('')));
      act(() => m.view.dispatch(m.view.state.replaceSelection('Call')));
      act(() => void m.uploads[0]?.place('![photo.png](attachment:a)'));
      act(() => m.view.dispatch(m.view.state.replaceSelection('s')));
      expect(m.handle.read()).toBe('![photo.png](attachment:a)Calls notes I want to keep.');
    });

    it('put the cursor moved to its start after the files', () => {
      const m = mount(LINE);
      act(() => m.view.dispatch({ selection: { anchor: 0, head: 7 } }));
      paste(m);
      act(() => m.view.dispatch({ selection: { anchor: 0 } }));
      act(() => void m.uploads[0]?.place('![photo.png](attachment:a)'));
      act(() => m.view.dispatch(m.view.state.replaceSelection('x')));
      expect(m.handle.read()).toBe('![photo.png](attachment:a)x notes I want to keep.');
    });

    it('leave it, with the files before it, once someone changed it', () => {
      const m = mount(LINE);
      act(() => m.view.dispatch({ selection: { anchor: 0, head: 7 } }));
      paste(m);
      act(() => m.view.dispatch({ changes: { from: 4, insert: 's' } }));
      act(() => void m.uploads[0]?.place('![photo.png](attachment:a)'));
      expect(m.handle.read()).toBe('![photo.png](attachment:a)Meetsing notes I want to keep.');
      // The person still on it goes after the files: what they type next leaves the edit.
      act(() => m.view.dispatch(m.view.state.replaceSelection('x')));
      expect(m.handle.read()).toBe('![photo.png](attachment:a)xMeetsing notes I want to keep.');
    });
  });

  describe('Find on page', () => {
    const finding = (m: Mounted) => {
      const found: Found[] = [];
      const findable = m.handle.findable;
      if (!findable) throw new Error('The source surface finds nothing');
      const session = findable.open((f) => found.push(f));
      return { session, last: () => found.at(-1) };
    };
    const selected = (m: Mounted) => {
      const { from, to } = m.view.state.selection.main;
      return m.view.state.sliceDoc(from, to);
    };
    const marked = (m: Mounted) =>
      [...m.view.contentDOM.querySelectorAll('.cm-find-match')].map((span) => span.textContent);

    it('marks every match and selects the first after the cursor, going round them', () => {
      const m = mount('Rose\r\nrose and ROSE\r\n');
      act(() => m.view.dispatch({ selection: { anchor: 3 } }));
      const { session, last } = finding(m);
      act(() => session.search({ text: 'rose', matchCase: false }));
      expect(last()).toEqual({ count: 3, current: 1 });
      expect(marked(m)).toEqual(['Rose', 'rose', 'ROSE']);
      expect(selected(m)).toBe('rose');
      act(() => session.step(1));
      act(() => session.step(1));
      expect(last()).toEqual({ count: 3, current: 0 });
      act(() => session.search({ text: 'ROSE', matchCase: true }));
      expect(last()).toEqual({ count: 1, current: 0 });
      // The cursor moved off it: nothing is current, until a step.
      act(() => m.view.dispatch({ selection: { anchor: 0 } }));
      expect(last()).toEqual({ count: 1, current: null });
      act(() => session.end());
      expect(marked(m)).toEqual([]);
      expect(m.changes).toEqual([]);
    });

    it('counts again as the text is edited', () => {
      const m = mount('one pea\n');
      const { session, last } = finding(m);
      act(() => session.search({ text: 'pea', matchCase: false }));
      act(() => m.view.dispatch({ changes: { from: 0, insert: 'pea and ' } }));
      expect(last()?.count).toBe(2);
    });

    it('replaces the current match and goes to the next, each an edit undone alone', () => {
      const m = mount('cat, cat\r\ncat\r\n');
      const { session, last } = finding(m);
      act(() => session.search({ text: 'cat', matchCase: false }));
      act(() => session.replace('dog'));
      expect(m.handle.read()).toBe('dog, cat\r\ncat\r\n');
      expect(last()).toEqual({ count: 2, current: 0 });
      expect(m.changes.at(-1)).toBe('dog, cat\r\ncat\r\n');
      act(() => void undo(m.view));
      expect(m.handle.read()).toBe('cat, cat\r\ncat\r\n');
    });

    it('replaces every match as one edit, line breaks kept', () => {
      const m = mount('cat, Cat\r\ncat\r\n');
      const { session, last } = finding(m);
      act(() => session.search({ text: 'cat', matchCase: false }));
      let count = 0;
      act(() => void (count = session.replaceAll('a\nb')));
      expect(count).toBe(3);
      expect(m.handle.read()).toBe('a\r\nb, a\r\nb\r\na\r\nb\r\n');
      expect(last()).toEqual({ count: 0, current: null });
      act(() => void undo(m.view));
      expect(m.handle.read()).toBe('cat, Cat\r\ncat\r\n');
    });
  });
});
