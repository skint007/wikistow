import { undo } from '@milkdown/kit/prose/history';
import type { Node } from '@milkdown/kit/prose/model';
import { TextSelection } from '@milkdown/kit/prose/state';
import { act, createRef, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import * as Y from 'yjs';
import type { LiveSource, RemoteCaret } from '../src/page/editor/source/live.ts';
import { resolveIn } from '../src/page/editor/live-cursor.ts';
import type { EditorSurfaceHandle, LinkAssist } from '../src/page/editor/surface.ts';
import { transformer } from '../src/page/editor/visual/config.ts';
import { withLf } from '../src/page/editor/visual/fidelity.ts';
import { alignColumns, changeTable } from '../src/page/editor/visual/tables.ts';
import VisualSurface from '../src/page/editor/visual/visual-surface.tsx';
import '@milkdown/kit/prose/view/style/prosemirror.css';
import { viewOf } from './editor-view.ts';
import { pollActing } from './acting.ts';

// The visual editor in a live session (ADR 0015 decision 3), mounted for
// real over a real Yjs `body`: its own edits go in as the blocks it
// changed, others' come in a block at a time, a composition waits, a change
// past its block is read whole, what it can't show is said, and others'
// carets show as bars beside their blocks (decision 7).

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

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const LOCAL = Symbol('local');

type Session = {
  doc: Y.Doc;
  text: Y.Text;
  live: LiveSource;
  /** Someone else's change, as the participant applies it. */
  theirs: (sender: string, change: (text: Y.Text) => void) => void;
  carets: RemoteCaret[];
  setCarets: (carets: RemoteCaret[]) => void;
  sent: { cursor: { anchor: Uint8Array; head: Uint8Array } | null; editor: string | undefined }[];
  /** Whether the session still takes the person's changes. */
  active: boolean;
  /** Someone else's update, from their own editor (`linked`). */
  hear: (sender: string, update: Uint8Array) => void;
};

function session(initial: string, from?: Y.Doc): Session {
  const doc = new Y.Doc();
  const text = doc.getText('body');
  if (from) Y.applyUpdate(doc, Y.encodeStateAsUpdate(from));
  else text.insert(0, initial);
  const remote = new Y.Doc();
  Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc));
  const before = new Set<(sender: string) => void>();
  const listeners = new Set<() => void>();
  const s: Session = {
    doc,
    text,
    carets: [],
    sent: [],
    active: true,
    setCarets: (carets) => {
      s.carets = carets;
      for (const listener of listeners) listener();
    },
    hear: (sender, update) => {
      for (const listener of before) listener(sender);
      Y.applyUpdate(doc, update, 'remote');
    },
    theirs: (sender, change) => {
      Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc, Y.encodeStateVector(remote)));
      change(remote.getText('body'));
      const update = Y.encodeStateAsUpdate(remote, Y.encodeStateVector(doc));
      for (const listener of before) listener(sender);
      Y.applyUpdate(doc, update, 'remote');
    },
    live: {
      text,
      edit: (change) => {
        if (s.active) doc.transact(change, LOCAL);
      },
      active: () => s.active,
      localOrigin: LOCAL,
      carets: () => s.carets,
      onCarets(listener) {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
      cursor: (cursor, editor) => void s.sent.push({ cursor, editor }),
      onBeforeRemote(listener) {
        before.add(listener);
        return () => void before.delete(listener);
      },
      nameOf: (id) => (id === 'sam' ? 'Sam' : 'Someone'),
    },
  };
  return s;
}

type Mounted = {
  handle: EditorSurfaceHandle;
  dom: HTMLElement;
  changes: string[];
  cantShow: (readonly (string | null)[])[];
  behind: string[];
  /** Draw it again, bound to `live` (or none). */
  rebind: (live: LiveSource | null) => void;
  unmount: () => void;
};

const mounted: Mounted[] = [];
afterEach(() => {
  for (const m of mounted.splice(0)) m.unmount();
});

async function mount(s: Session): Promise<Mounted> {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const ref = createRef<EditorSurfaceHandle>();
  const changes: string[] = [];
  const cantShow: (readonly (string | null)[])[] = [];
  const behind: string[] = [];
  const attachments = { list: [], url: async () => null };
  const draw = (live: LiveSource | null) =>
    root.render(
      <StrictMode>
        <VisualSurface
          ref={ref}
          initial={s.text.toJSON()}
          onChange={(markdown) => changes.push(markdown)}
          links={links}
          attachments={attachments}
          onFiles={() => {}}
          live={live}
          onCantShow={(by) => cantShow.push(by)}
          onBehind={(text) => behind.push(text)}
        />
      </StrictMode>,
    );
  await act(async () => draw(s.live));
  await pollActing(() => container.querySelectorAll('.ProseMirror').length).toBe(1);
  const dom = container.querySelector<HTMLElement>('#page-visual');
  if (!ref.current || !dom) throw new Error('The editor did not mount');
  await act(() => expect.poll(() => viewOf(dom).state.doc.childCount).toBeGreaterThan(0));
  let gone = false;
  const m: Mounted = {
    handle: ref.current,
    dom,
    changes,
    cantShow,
    behind,
    rebind: (live) => act(() => draw(live)),
    unmount: () => {
      if (gone) return;
      gone = true;
      act(() => root.unmount());
      container.remove();
    },
  };
  mounted.push(m);
  return m;
}

// The first text node with `text` in it, and where `text` is in it.
function find(doc: Node, text: string): number {
  let at = -1;
  doc.descendants((node, pos) => {
    const i = node.isText ? (node.text ?? '').indexOf(text) : -1;
    if (at < 0 && i >= 0) at = pos + i;
  });
  if (at < 0) throw new Error(`No text ${text}`);
  return at;
}

const shownText = (m: Mounted) => viewOf(m.dom).state.doc.textContent;

// Type `text` at the place `before` names, as the person does.
function type(m: Mounted, before: string, text: string, offset = 0) {
  const view = viewOf(m.dom);
  const at = find(view.state.doc, before) + offset;
  act(() => view.dispatch(view.state.tr.insertText(text, at)));
}

describe('its own edits', () => {
  it('go into body as the blocks it changed, others kept as written', async () => {
    const page = '* one\n* two\n\nA __bold__ word.\n\nLast.\n';
    const s = session(page);
    const m = await mount(s);
    const started = performance.now();
    type(m, 'Last.', ' Edited', 4);
    await expect
      .poll(() => s.text.toJSON())
      .toBe('* one\n* two\n\nA __bold__ word.\n\nLast Edited.\n');
    // Within the report's 150 ms, and a little time for the test.
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(m.changes.at(-1)).toBe(s.text.toJSON());
  });

  it('carry through someone else’s change it hasn’t taken in yet', async () => {
    const s = session('The cat sat.\n\nNext.\n');
    const m = await mount(s);
    s.theirs('sam', (text) => text.insert(4, 'black '));
    // Typed before the tenth of a second it waits for others' changes.
    type(m, 'sat', ' down', 3);
    m.handle.read();
    expect(s.text.toJSON()).toBe('The black cat sat down.\n\nNext.\n');
    await expect.poll(() => shownText(m)).toContain('The black cat sat down.');
  });

  it('keep a space typed at a block’s end when someone else changes it or the next', async () => {
    // Read again, the block lost the space, and the next letter typed took its place (#691).
    const s = session('Beans in May.\n\nCompost in March.\n');
    const m = await mount(s);
    type(m, 'May.', ' Water ', 4);
    s.theirs('sam', (text) => text.insert(text.length - 1, ' Peas'));
    await expect.poll(() => shownText(m)).toBe('Beans in May. Water Compost in March. Peas');
    type(m, 'Water', 'd', 6);
    s.theirs('sam', (text) => text.insert(0, 'Big '));
    await expect.poll(() => shownText(m)).toBe('Big Beans in May. Water dCompost in March. Peas');
    type(m, 'Water', 'aily. ', 7);
    m.handle.read();
    s.theirs('sam', (text) => text.insert(0, 'Two '));
    await expect.poll(() => shownText(m)).toContain('Two Big');
    type(m, 'daily.', '!', 7);
    m.handle.read();
    expect(s.text.toJSON()).toBe(
      'Two Big Beans in May. Water daily. !\n\nCompost in March. Peas\n',
    );
  });

  it('keep a line break a block ends with when someone else changes it or the next', async () => {
    // Read again, the block came back without the break, which Markdown
    // can't end a paragraph with, and what was typed next joined its line (#889).
    const s = session('Beans in May.\n\nCompost in March.\n');
    const m = await mount(s);
    const view = viewOf(m.dom);
    act(() => {
      const at = find(view.state.doc, 'May.') + 4;
      const tr = view.state.tr.insert(at, view.state.schema.node('hardbreak'));
      view.dispatch(tr.setSelection(TextSelection.create(tr.doc, at + 1)));
    });
    s.theirs('sam', (text) => text.insert(text.length - 1, ' Peas'));
    await expect.poll(() => shownText(m)).toBe('Beans in May.\nCompost in March. Peas');
    s.theirs('sam', (text) => text.insert(0, 'Big '));
    await expect.poll(() => shownText(m)).toBe('Big Beans in May.\nCompost in March. Peas');
    act(() => view.dispatch(view.state.tr.insertText('Water')));
    m.handle.read();
    expect(s.text.toJSON()).toBe('Big Beans in May.\\\nWater\n\nCompost in March. Peas\n');
    expect(m.cantShow).toEqual([]);
  });

  it('keep as written a block ending in a line break that someone else changes', async () => {
    // Shown with the break it kept, it no longer read as what was read, and
    // the next edit anywhere wrote it in the editor's style.
    const s = session('Beans.\n\nPeas.\n');
    const m = await mount(s);
    const view = viewOf(m.dom);
    act(() => {
      const at = find(view.state.doc, 'Beans.') + 6;
      const tr = view.state.tr.insert(at, view.state.schema.node('hardbreak'));
      view.dispatch(tr.setSelection(TextSelection.create(tr.doc, at + 1)));
    });
    s.theirs('sam', (text) => text.insert(0, 'Now __bold__ '));
    await expect.poll(() => shownText(m)).toBe('Now bold Beans.\nPeas.');
    type(m, 'Peas', ' too', 4);
    m.handle.read();
    expect(s.text.toJSON()).toBe('Now __bold__ Beans.\n\nPeas too.\n');
  });

  it('keep an emoji whole on a CRLF page', async () => {
    const s = session('Smile 😀 here.\r\n\r\nNext.\r\n');
    const m = await mount(s);
    type(m, 'here', '😁', 0);
    await expect.poll(() => s.text.toJSON()).toBe('Smile 😀 😁here.\r\n\r\nNext.\r\n');
    expect(s.text.toJSON().isWellFormed()).toBe(true);
  });
});

describe('others’ changes', () => {
  it('go in by block, the cursor where it was, and out of undo', async () => {
    const s = session('First block.\n\nSecond block.\n');
    const m = await mount(s);
    const view = viewOf(m.dom);
    const caret = find(view.state.doc, 'Second') + 3;
    act(() =>
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, caret))),
    );
    s.theirs('sam', (text) => text.insert(0, 'Sam: '));
    await expect.poll(() => shownText(m)).toBe('Sam: First block.Second block.');
    // The caret is still after "Sec".
    const now = viewOf(m.dom).state;
    expect(now.doc.textBetween(now.selection.from - 3, now.selection.from)).toBe('Sec');
    // Undo has nothing of theirs to undo.
    act(() => void undo(now, view.dispatch));
    expect(shownText(m)).toBe('Sam: First block.Second block.');
  });

  it('wait for a composition in their block to end', async () => {
    const s = session('Typing here.\n\nOther.\n');
    const m = await mount(s);
    const view = viewOf(m.dom);
    const at = find(view.state.doc, 'here');
    act(() => {
      view.focus();
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at)));
    });
    act(() => void m.dom.dispatchEvent(new CompositionEvent('compositionstart', { data: '' })));
    expect(view.composing).toBe(true);
    s.theirs('sam', (text) => text.insert(0, 'Hi. '));
    s.theirs('sam', (text) => text.insert(text.length - 1, ' Too'));
    // The other block goes in; the one being composed in waits. A wait, as
    // a change that must not show yet has no signal.
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(shownText(m)).toBe('Typing here.Other.');
    act(() => void m.dom.dispatchEvent(new CompositionEvent('compositionend', { data: '' })));
    await expect.poll(() => shownText(m)).toBe('Hi. Typing here.Other. Too');
  });

  it('read whole when a change reaches past its block', async () => {
    const s = session('One.\n\nTwo.\n\nThree.\n');
    const m = await mount(s);
    s.theirs('sam', (text) => text.insert(text.toJSON().indexOf('Two'), '```\n'));
    await expect.poll(() => viewOf(m.dom).state.doc.lastChild?.type.name).toBe('code_block');
    expect(viewOf(m.dom).state.doc.lastChild?.textContent).toBe('Two.\n\nThree.');
    expect(m.cantShow).toEqual([]);
  });

  it('say who added what it can’t show', async () => {
    const s = session('One.\n\nTwo.\n');
    const m = await mount(s);
    // A link definition nothing uses, which the visual editor would drop.
    s.theirs('sam', (text) => text.insert(text.length, '\n[unused]: https://example.com\n'));
    await expect.poll(() => m.cantShow).toEqual([['sam']]);
  });

  it('left a session, shows the text the page is given, not body’s', async () => {
    const s = session('One.\n\nTwo.\n');
    const m = await mount(s);
    s.theirs('sam', (text) => text.insert(0, 'Unsaved. '));
    await expect.poll(() => shownText(m)).toBe('Unsaved. One.Two.');
    s.active = false;
    act(() => m.handle.replace('One.\n\nTwo.\n'));
    await expect.poll(() => shownText(m)).toBe('One.Two.');
    // And it reports its edits as its own text, not body's.
    type(m, 'Two', '!', 4);
    await expect.poll(() => m.changes.at(-1)).toBe('One.\n\nTwo.!\n');
  });

  it('left a session, what wasn’t taken in yet goes to the page', async () => {
    const s = session('One.\n\nTwo.\n');
    const m = await mount(s);
    s.theirs('sam', (text) => text.insert(0, 'New. '));
    m.rebind(null);
    expect(m.behind).toEqual(['New. One.\n\nTwo.\n']);
  });
});

/**
 * Two people's sessions on `initial`, each one's changes going to the
 * other in order, a moment later, as the server passes them on.
 */
function linked(initial: string): [Session, Session] {
  const a = session(initial);
  const b = session('', a.doc);
  const send = (to: Session, sender: string) => (update: Uint8Array, origin: unknown) => {
    if (origin === LOCAL) setTimeout(() => to.hear(sender, update), 0);
  };
  a.doc.on('update', send(b, 'ana'));
  b.doc.on('update', send(a, 'sam'));
  return [a, b];
}

describe('tables', () => {
  const TABLE =
    'Garden.\n\n| Plant | When | Bed |\n| ----- | ---- | --- |\n| Beans | May  | 1   |\n| Peas  | June | 2   |\n\nAfter.\n';

  async function both(initial: string) {
    const [a, b] = linked(initial);
    const ma = await mount(a);
    const mb = await mount(b);
    return { a, b, ma, mb, va: viewOf(ma.dom), vb: viewOf(mb.dom) };
  }

  function caret(m: Mounted, text: string, offset = 1) {
    const view = viewOf(m.dom);
    act(() => {
      const at = find(view.state.doc, text) + offset;
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at)));
    });
  }

  // Both sessions and both editors the same, still a table holding every word in `words`.
  async function agreed(t: Awaited<ReturnType<typeof both>>, words: readonly string[]) {
    await expect.poll(() => t.b.text.toJSON() === t.a.text.toJSON()).toBe(true);
    // Each editor has its own schema, so they're compared as JSON.
    const shown = (doc: Node) => JSON.stringify(doc.toJSON());
    await expect.poll(() => shown(t.vb.state.doc) === shown(t.va.state.doc)).toBe(true);
    // And what each shows is the text they share.
    const t2 = await transformer();
    await expect.poll(() => shown(t2.parse(withLf(t.a.text.toJSON())))).toBe(shown(t.va.state.doc));
    const table = t.va.state.doc.child(1);
    expect(table.type.name).toBe('table');
    for (const word of words) expect(table.textContent).toContain(word);
    expect(t.ma.cantShow).toEqual([]);
    expect(t.mb.cantShow).toEqual([]);
  }

  it('take a row one person adds while another types in a cell, in both editors', async () => {
    const t = await both(TABLE);
    act(() => t.va.focus());
    caret(t.ma, 'Beans');
    // Ana adds a row under Beans as Sam types in its other cell, neither
    // having heard the other yet.
    act(() => void changeTable('rowBelow')(t.va.state, t.va.dispatch));
    type(t.mb, 'May', ' and July', 3);
    act(() => void changeTable('rowAbove')(t.va.state, t.va.dispatch));
    type(t.mb, 'Plant', 's', 5);
    await agreed(t, ['Plants', 'May and July', 'Beans', 'Peas', 'June']);
    // One row above Beans and one under it, each where Ana put it.
    const rows = t.va.state.doc.child(1);
    expect(rows.childCount).toBe(5);
    expect([1, 2, 3, 4].map((i) => rows.child(i).textContent)).toEqual([
      '',
      'BeansMay and July1',
      '',
      'PeasJune2',
    ]);
    // Ana's cursor is still in Beans.
    expect(t.va.state.selection.$head.parent.textContent).toBe('Beans');
  });

  it('take each change to a table one person makes while another types in a cell', async () => {
    const all = ['Plant', 'When', 'Bed', 'Beans', 'May', '1', 'Pease', 'June', '2'];
    // A row or column moved as someone types in it can take their typing
    // into its neighbour, as the text merges; nothing typed is lost.
    for (const [change, kept] of [
      [alignColumns('right'), all],
      [changeTable('columnRight'), all],
      [changeTable('columnLeftward'), all],
      [changeTable('rowBelow'), all],
      [changeTable('deleteColumn'), ['Plant', 'Bed', 'Beans', '1', 'Pease', '2']],
      [changeTable('deleteRow'), ['Plant', 'When', 'Bed', 'Pease', 'June', '2']],
    ] as const) {
      const t = await both(TABLE);
      caret(t.ma, 'May');
      act(() => void change(t.va.state, t.va.dispatch));
      type(t.mb, 'Peas', 'e', 4);
      await agreed(t, kept);
    }
  });

  it('take rows both add at once', async () => {
    const t = await both(TABLE);
    caret(t.ma, 'May');
    caret(t.mb, 'June');
    act(() => void changeTable('rowBelow')(t.va.state, t.va.dispatch));
    act(() => void changeTable('rowBelow')(t.vb.state, t.vb.dispatch));
    await agreed(t, ['Beans', 'Peas']);
    expect(t.va.state.doc.child(1).childCount).toBe(5);
  });

  it('leave a header-only table between someone else’s changes as it was written', async () => {
    // Their change reached the blocks both sides, and was taken in as one
    // replacement spanning the table, which then got an empty row (#901).
    const s = session('Beans.\n\n| H |\n| - |\n\nPeas.\n');
    const m = await mount(s);
    const table = viewOf(m.dom).state.doc.child(1);
    s.theirs('sam', (text) => {
      text.insert(text.length - 2, ' too');
      text.insert(5, ' too');
    });
    await expect.poll(() => shownText(m)).toBe('Beans too.HPeas too.');
    // The table is the one it was.
    expect(viewOf(m.dom).state.doc.child(1)).toBe(table);
    type(m, 'Beans', 'Big ');
    m.handle.read();
    expect(s.text.toJSON()).toBe('Big Beans too.\n\n| H |\n| - |\n\nPeas too.\n');
    expect(m.cantShow).toEqual([]);
  });
});

describe('presence', () => {
  it('shows a bar by the block someone’s caret is in', async () => {
    const s = session('One.\n\nTwo.\n\nThree.\n');
    const m = await mount(s);
    const at = s.text.toJSON().indexOf('Two') + 2;
    const position = Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(s.text, at));
    act(() =>
      s.setCarets([{ key: 'sam 1', name: 'Sam', colour: 3, anchor: position, head: position }]),
    );
    await expect
      .poll(() => m.dom.querySelector('.live-block')?.getAttribute('data-live-block'))
      .toBe('Sam');
    const bar = m.dom.querySelector('.live-block');
    expect(bar?.textContent).toBe('Two.');
    expect(bar?.classList.contains('live-block-3')).toBe(true);
    expect(bar?.hasAttribute('style')).toBe(false);
    // It follows their caret as the text moves under it.
    s.theirs('sam', (text) => text.insert(0, 'Zero.\n\n'));
    await expect.poll(() => m.dom.querySelector('.live-block')?.textContent).toBe('Two.');
  });

  it('sends the person’s caret, from the visual editor', async () => {
    const s = session('One.\n\nTwo.\n');
    const m = await mount(s);
    const view = viewOf(m.dom);
    act(() => {
      view.focus();
      const at = find(view.state.doc, 'Two') + 1;
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at)));
    });
    await expect.poll(() => s.sent.at(-1)?.cursor !== null && s.sent.at(-1)?.editor).toBe('visual');
    const head = s.sent.at(-1)?.cursor?.head;
    if (!head) throw new Error('No caret sent');
    expect(resolveIn(s.text, head)).toBe(s.text.toJSON().indexOf('Two') + 1);
  });
});
