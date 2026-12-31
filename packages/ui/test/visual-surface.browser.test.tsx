import { splitFrontmatter, type AttachmentRef, type LinkablePage } from '@wikistow/client';
import { readBody } from '@wikistow/client/reader';
import { joinBackward } from '@milkdown/kit/prose/commands';
import { closeHistory, redo, undo } from '@milkdown/kit/prose/history';
import { Fragment, Mark, Slice, type Node } from '@milkdown/kit/prose/model';
import { AllSelection, NodeSelection, TextSelection } from '@milkdown/kit/prose/state';
import { CellSelection } from '@milkdown/kit/prose/tables';
import type { EditorView } from '@milkdown/kit/prose/view';
import { act, createRef, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { userEvent } from 'vite-plus/test/browser/context';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import type { EditorSurfaceHandle, LinkAssist } from '../src/page/editor/surface.ts';
import type { Found } from '../src/page/find/match.ts';
import { loadSyntaxNodes, transformer, writingLiterals } from '../src/page/editor/visual/config.ts';
import { fidelityOf, withLf, writesAsShown } from '../src/page/editor/visual/fidelity.ts';
import { MARKDOWN_MARK, markOf } from '../src/page/editor/visual/copy-marks.ts';
import VisualSurface from '../src/page/editor/visual/visual-surface.tsx';
import { Writer } from '../src/page/editor/visual/writer.ts';
// The app's stylesheet brings it; without it, spaces typed at a line's end collapse.
import '@milkdown/kit/prose/view/style/prosemirror.css';
import { viewOf } from './editor-view.ts';
// What Word puts on the clipboard: its styles, list paragraphs and conditional comments.
import WORD from './word-paste.html?raw';
import { pollActing } from './acting.ts';

// The real visual surface, in Chromium: an unchanged document gives back
// the page's exact bytes, and edits come back as Markdown the reader reads
// the same way.

const corpus = import.meta.glob<string>('../../client/test/corpus/*.md', {
  eager: true,
  query: '?raw',
  import: 'default',
});
const samples = Object.entries(corpus)
  .map(([path, markdown]) => ({ name: path.split('/').at(-1) ?? path, markdown }))
  .sort((a, b) => a.name.localeCompare(b.name));

const pages: LinkablePage[] = [
  { id: 'self', title: 'Garden', folders: [] },
  { id: 'plan', title: 'Plan', folders: [] },
  { id: 'notes-work', title: 'Notes', folders: ['Work'] },
  { id: 'notes-home', title: 'Notes', folders: ['Home'] },
];

// Another page's headings, as a test gives them.
let headingsOf: LinkAssist['headings'] = async () => [];

const links: LinkAssist = {
  pages,
  targets: () => null,
  selfId: 'self',
  table: new Map(),
  headings: (pageId) => headingsOf(pageId),
  ownHeadings: async () => [],
  create: () => {},
  pick: () => {},
  choose: () => {},
};

// A 1×1 PNG.
const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  ),
  (c) => c.charCodeAt(0),
);
const picture = { id: 'a1', name: 'bed.png', mediaType: 'image/png', size: 70 } as AttachmentRef;

type Mounted = {
  handle: EditorSurfaceHandle;
  dom: HTMLElement;
  changes: string[];
  /** Each time it said the person edited: how many edits it had reported then. */
  editing: number[];
  /** Each upload asked for: its files, and `place`; `over` says it's over, placed or refused. */
  uploads: { files: File[]; place: (markdown: string) => boolean; over: () => void }[];
  /** What it wrote that doesn't read as it shows. */
  unfaithful: string[];
  /** Render it again with the same links in a new object, as when the tree loads again. */
  relink: () => Promise<void>;
  unmount: () => void;
};

const mounted: Mounted[] = [];
afterEach(() => {
  for (const m of mounted.splice(0)) m.unmount();
});

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

async function mount(
  initial: string,
  // Done as soon as it's on screen, maybe before the editor is made.
  first?: (handle: EditorSurfaceHandle) => void,
): Promise<Mounted> {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const ref = createRef<EditorSurfaceHandle>();
  const changes: string[] = [];
  const editing: number[] = [];
  const uploads: Mounted['uploads'] = [];
  const unfaithful: string[] = [];
  const attachments = {
    list: [picture],
    url: async () => URL.createObjectURL(new Blob([PNG], { type: 'image/png' })),
  };
  // On screen at once, `first` before the editor's made, once the
  // syntaxes' editor nodes it waits for have loaded.
  if (first) await loadSyntaxNodes();
  // Strict Mode makes the editor twice; one stays. It's made a moment later.
  const render = (assist: LinkAssist) =>
    act(async () =>
      root.render(
        <StrictMode>
          <VisualSurface
            ref={ref}
            initial={initial}
            onChange={(markdown) => changes.push(markdown)}
            onEditing={() => editing.push(changes.length)}
            links={assist}
            attachments={attachments}
            onFiles={(files, place) =>
              new Promise<void>((over) => void uploads.push({ files, place, over }))
            }
            onUnfaithful={(markdown) => unfaithful.push(markdown)}
          />
        </StrictMode>,
      ),
    );
  await render(links);
  if (first) {
    if (!ref.current) throw new Error('The editor is not on screen');
    act(() => first(ref.current as EditorSurfaceHandle));
  }
  // The first loads Milkdown, which takes a while under load.
  await pollActing(() => container.querySelectorAll('.ProseMirror').length).toBe(1);
  const dom = container.querySelector<HTMLElement>('#page-visual');
  if (!ref.current || !dom) throw new Error('The editor did not mount');
  let gone = false;
  const m: Mounted = {
    handle: ref.current,
    dom,
    changes,
    editing,
    uploads,
    unfaithful,
    relink: () => render({ ...links }),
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

/** Type `text` as it is: brackets and braces aren't keys to press. */
const type = (text: string) => userEvent.keyboard(text.replace(/[[{]/g, '$&$&'));

/**
 * Put the cursor at the end of the document, read by ProseMirror at once,
 * and type `text`. Moved by a key, it's read a moment later, and a change
 * shown meanwhile, or the editor's being focused, puts it back.
 */
async function typeAtEnd(m: Mounted, text: string) {
  m.dom.focus();
  getSelection()?.selectAllChildren(m.dom);
  getSelection()?.collapseToEnd();
  document.dispatchEvent(new Event('selectionchange'));
  if (text) await type(text);
}

/** Paste `data`, by type, and `files`. */
const paste = (m: Mounted, data: Record<string, string>, files: File[] = []) => {
  const transfer = new DataTransfer();
  for (const [type, value] of Object.entries(data)) transfer.setData(type, value);
  for (const file of files) transfer.items.add(file);
  m.dom.dispatchEvent(
    new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }),
  );
};

/** Copy all of `m`, as Ctrl+A then Ctrl+C would. */
const copyAll = (m: Mounted) => {
  const view = viewOf(m.dom);
  act(() => view.dispatch(view.state.tr.setSelection(new AllSelection(view.state.doc))));
  const copied = new DataTransfer();
  m.dom.dispatchEvent(
    new ClipboardEvent('copy', { clipboardData: copied, bubbles: true, cancelable: true }),
  );
  return copied;
};

// The images shown, not the ones ProseMirror puts beside atoms for the cursor.
const images = (m: Mounted) => [...m.dom.querySelectorAll('img:not(.ProseMirror-separator)')];

// The samples the visual editor would change: reference links, a callout
// title and comments.
const SOURCE_ONLY = [
  '15-references.md',
  '16-unused-definition.md',
  '26-obsidian.md',
  '32-math-comments.md',
];

// The samples the visual editor opens, as one page.
const corpusPage = () =>
  samples
    .filter(({ name }) => !SOURCE_ONLY.includes(name))
    .map(({ markdown }) => withLf(splitFrontmatter(markdown).body))
    .join('\n\n');

describe('the fidelity check', () => {
  it('keeps in source mode only the corpus samples the visual editor would change', async () => {
    const t = await transformer();
    const kept = samples
      .filter(({ markdown }) => !fidelityOf(splitFrontmatter(markdown).body, t).visual)
      .map(({ name }) => name);
    expect(kept).toEqual(SOURCE_ONLY);
  });

  it('keeps Obsidian syntax that Markdown reads as text in source mode', async () => {
    const t = await transformer();
    const visual = (body: string) => fidelityOf(body, t).visual;
    for (const body of [
      '> [!note] Title\n> body\n',
      'Hidden %%note%% text\n',
      '#project starts a line\n',
      '[a][r]\n\n[r]: https://example.test\n',
    ])
      expect(visual(body), body).toBe(false);
    // Text Markdown writes back the same stays visual, as does math, a
    // price beside it too, and highlights and colours (#403), one starting
    // a line too.
    for (const body of [
      'A #tag mid-line, $5 and $10, ==marked== and ^block\n',
      '==marked== starts a line\n',
      'Text\n==marked== starts its second line, and a == b, x==y==z and ===\n',
      '- ==**item**== <span data-color="red">red</span> <mark data-color="blue">blue</mark>\n',
      '| a |\n| - |\n| ==b== <span data-color="green">c</span> |\n',
      '<span data-color="pink">not a colour</span> <span data-color="red">open\n',
      // Marks around a highlight or colour at their start, and around all of it.
      '**==a== b**\n',
      '*==a== b*, ~~==a== b~~\n',
      '**<span data-color="red">a</span> b** <span data-color="red">==a== b</span>\n',
      '<span data-color="red"><mark data-color="blue">a</mark> b</span>\n',
      '[==a==](https://x.test) [<span data-color="red">a</span>](https://x.test)\n',
      '**==x ~~*a*~~==** and **==x *~~a~~*==**\n',
      // Two of a colour side by side, which the editor shows as one.
      '<span data-color="red">a</span><span data-color="red">b</span> <mark data-color="red">c</mark><mark data-color="red">d</mark>\n',
      // A colour's HTML holds spaces at its ends.
      'x <span data-color="red"> a</span> y <span data-color="red">a </span>b x<mark data-color="red"> a</mark>\n',
      '> [!NOTE]\n> body\n',
      'Speed is $v = d / t$ here.\n',
      'It costs \\$5, so $x^2$ more.\n',
      '$$\n\\sum_{i=1}^n i\n$$\n',
    ])
      expect(visual(body), body).toBe(true);
  });
});

describe('writing an edit', () => {
  // The first text node that is `text`, as a range.
  const find = (doc: Node, text: string) => {
    let at = -1;
    doc.descendants((node, pos) => {
      if (at < 0 && node.isText && node.text === text) at = pos;
    });
    if (at < 0) throw new Error(`No text ${text}`);
    return { from: at, to: at + text.length };
  };
  const without = (doc: Node, text: string) => {
    const { from, to } = find(doc, text);
    return doc.replace(from, to, Slice.empty);
  };
  const insert = (doc: Node, at: number, nodes: Node | Node[]) =>
    doc.replace(at, at, new Slice(Fragment.from(nodes), 0, 0));

  it('turns away what Markdown can’t hold as it shows', async () => {
    const t = await transformer();
    const { schema } = t.parse('x').type;
    // A list item's first paragraph emptied, its blocks then out of it.
    expect(writesAsShown(without(t.parse('- a\n\n  b\n'), 'a'), '-\n\n  b\n', t.parse)).toBe(false);
    // Spaces starting a line, or before a soft line break, which two make hard.
    const spaced = insert(t.parse('**bold**\n'), 1, schema.text('    '));
    expect(writesAsShown(spaced, '    **bold**\n', t.parse)).toBe(false);
    const soft = t.parse('**x**\nnext\n');
    const hard = insert(soft, find(soft, 'x').to, schema.text('  '));
    expect(writesAsShown(hard, '**x**  \nnext\n', t.parse)).toBe(false);
    // Code in a table cell with a backslash before a bar, which GFM can't hold:
    // a cell reads `\|` in code as the bar, and `\\` as both backslashes.
    const table = t.parse('| a |\n| - |\n| `x` |\n');
    const { from, to } = find(table, 'x');
    const code = schema.marks['inlineCode']?.create();
    const text = schema.text('a\\|b', code ? [code] : []);
    const cell = table.replace(from, to, new Slice(Fragment.from(text), 0, 0));
    expect(writesAsShown(cell, t.serialize(cell), t.parse)).toBe(false);
    // One link written as two, or two as one, whatever ids they have.
    const strong = schema.marks['strong']?.create();
    const link = schema.marks['link']?.create({ href: 'https://bank.example.evil.example' });
    if (!strong || !link) throw new Error('No marks');
    const boldStart = schema.topNodeType.create(
      null,
      schema.node('paragraph', null, [
        schema.text('https://bank.example', [strong, link]),
        schema.text('.evil.example', [link]),
      ]),
    );
    const two =
      '**[https://bank.example](https://bank.example.evil.example)**[.evil.example](https://bank.example.evil.example)\n';
    expect(writesAsShown(boldStart, two, t.parse)).toBe(false);
    expect(writesAsShown(t.parse(two), two, t.parse)).toBe(true);
    expect(writesAsShown(t.parse('[a](u)[b](u)\n'), '[ab](u)\n', t.parse)).toBe(false);
  });
});

describe('writing a block at a time', () => {
  it('writes each corpus page as writing it whole would, and finds it reads as it shows', async () => {
    const t = await transformer();
    for (const { name, markdown } of samples) {
      if (SOURCE_ONLY.includes(name)) continue;
      const doc = t.parse(withLf(splitFrontmatter(markdown).body));
      const written = new Writer(t).write(doc);
      expect(written.markdown, name).toBe(writingLiterals(() => t.serialize(doc)).written);
      expect(written.faithful, name).toBe(true);
    }
  });

  it('reads blocks beside each other, as HTML left open takes the next', async () => {
    const t = await transformer();
    const open = t.parse('<!-- note\n');
    const doc = open.replace(
      open.content.size,
      open.content.size,
      new Slice(t.parse('After\n').content, 0, 0),
    );
    const written = new Writer(t).write(doc);
    expect(written.markdown).toBe(t.serialize(doc));
    expect(written.faithful).toBe(false);
    // Checked against the page it was put in, on a page not yet read, the same.
    const base = t.parse('One.\n\nTwo.\n');
    const at = base.child(0).nodeSize;
    const put = base.replace(at, at, new Slice(t.parse('<!-- open\n').content, 0, 0));
    expect(new Writer(t).check(put, base)).toBe(false);
    // A footnote named in one block and defined in another is one.
    const notes = t.parse('One[^a].\n\nTwo.\n\n[^a]: Note.\n');
    expect(new Writer(t).write(notes).faithful).toBe(true);
  });

  it('reads the last block with the line break a writing ends with, as HTML left open takes it', async () => {
    const t = await transformer();
    for (const [page, faithful] of [
      ['Text\n\n<!-- note', false],
      ['Text\n\n<!-- note -->', true],
    ] as const) {
      const doc = t.parse(page);
      const written = new Writer(t).write(doc);
      expect(written.faithful, page).toBe(faithful);
      expect(writesAsShown(doc, written.markdown, t.parse), page).toBe(faithful);
      // With no final line break, as a page that has none is written, it's
      // read as that, where nothing takes it in.
      const bare = new Writer(t).write(doc, false);
      expect(bare.markdown, page).toBe(written.markdown.replace(/\n$/, ''));
      expect(bare.faithful, page).toBe(true);
      expect(writesAsShown(doc, bare.markdown, t.parse), page).toBe(true);
      // Put at the end, as a paste is.
      const base = t.parse('Text\n');
      const end = base.content.size;
      const put = base.replace(end, end, new Slice(t.parse(page).content, 0, 0));
      expect(new Writer(t).check(put, base), page).toBe(faithful);
    }
  });

  it('writes empty paragraphs, which write as nothing, a block at a time too', async () => {
    const t = await transformer();
    const page = Array.from({ length: 300 }, (_, i) => `Line ${i}.`).join('\n\n');
    const writer = new Writer(t);
    let doc = t.parse(page);
    writer.write(doc);
    const empty = () => doc.type.schema.nodes['paragraph']?.create() ?? doc;
    const lists = [...t.parse('- a\n').content.content];
    // Each before the top-level block at an index, or at the end.
    const edits: [number, Node[]][] = [
      [0, [empty()]],
      [150, [empty(), empty()]],
      // Lists apart only by an empty paragraph are next to each other once written.
      [Infinity, lists],
      [Infinity, [empty(), ...lists]],
    ];
    for (const [index, nodes] of edits) {
      let at = 0;
      doc.forEach((node, offset, i) => {
        if (i < index) at = offset + node.nodeSize;
      });
      doc = doc.replace(at, at, new Slice(Fragment.from(nodes), 0, 0));
      const markdown = writingLiterals(() => t.serialize(doc)).written;
      expect(writer.write(doc)).toEqual({ markdown, faithful: true });
    }
    expect(writer.write(doc).markdown).toMatch(/^Line 0\.\n[^]*\n- a\n\n\* a\n$/);
  });

  it('writes a block a document has more than once a block at a time, as a copy dragged is', async () => {
    const t = await transformer();
    const [one, two, three] = t.parse('One.\n\nTwo.\n\nThree.\n').content.content;
    const empty = one?.type.create();
    if (!one || !two || !three || !empty) throw new Error('No blocks');
    // `One.` after two blocks, and alone and with an empty paragraph after it.
    const doc = t.parse('').type.create(null, [one, two, one, three, one, empty]);
    expect(new Writer(t).write(doc)).toEqual({
      markdown: 'One.\n\nTwo.\n\nOne.\n\nThree.\n\nOne.\n',
      faithful: true,
    });
  });
});

describe('the visual surface', () => {
  it('gives back every corpus sample it opens exactly, reporting no edit', async () => {
    for (const { name, markdown } of samples) {
      if (SOURCE_ONLY.includes(name)) continue;
      const { body } = splitFrontmatter(markdown);
      const m = await mount(body);
      expect(m.handle.read(), name).toBe(body);
      expect(m.changes, name).toEqual([]);
      m.unmount();
    }
  });

  it('writes an edit in the page’s line breaks, with no final one if it had none', async () => {
    const m = await mount('One\r\n\r\nTwo');
    await typeAtEnd(m, ' more');
    await expect.poll(() => m.changes.at(-1)).toBe('One\r\n\r\nTwo more');
    expect(m.handle.read()).toBe('One\r\n\r\nTwo more');
  });

  it('opens each corpus sample written in CRLF, giving it back unchanged and editing it in CRLF', async () => {
    const t = await transformer();
    for (const { name, markdown } of samples) {
      if (SOURCE_ONLY.includes(name)) continue;
      const body = splitFrontmatter(markdown).body.replace(/\r?\n/g, '\r\n');
      expect(fidelityOf(body, t), name).toEqual({ visual: true });
      const m = await mount(body);
      expect(m.handle.read(), name).toBe(body);
      await typeAtEnd(m, 'x');
      await expect.poll(() => m.handle.read(), { message: name }).not.toBe(body);
      const edited = m.handle.read();
      expect(edited.replace(/\r\n/g, ''), name).not.toMatch(/[\r\n]/);
      expect(fidelityOf(edited, t), name).toEqual({ visual: true });
      m.unmount();
    }
  });

  it('gives back the original bytes once an edit is undone', async () => {
    const text = 'Title\n=====\n\n* one\n* two\n';
    const m = await mount(text);
    await typeAtEnd(m, 'x');
    await expect.poll(() => m.handle.read()).not.toBe(text);
    await userEvent.keyboard('{Control>}z{/Control}');
    await expect.poll(() => m.handle.read()).toBe(text);
  });

  it(
    'reports an edit on a long page just opened without reading it all back, writing only what changed',
    { timeout: 60_000 },
    async () => {
      const t = await transformer();
      const chunk = corpusPage();
      const body = Array.from({ length: Math.ceil(100_000 / chunk.length) }, () => chunk).join(
        '\n\n',
      );
      // Its first block written anew would be `<https://x.org>\_`: it's kept as written.
      const page = `See https://x.org_ and more.\n\n${body}\n\nEnd\n`;
      const m = await mount(page);
      const view = viewOf(m.dom);
      await typeAtEnd(m, ' more ');
      paste(m, { 'text/plain': '*word*' });
      expect(view.state.doc.lastChild?.textContent).toBe('End more word');
      await expect.poll(() => m.changes.length).toBeGreaterThan(0);
      window.dispatchEvent(new PageTransitionEvent('pagehide'));
      const written = page.replace(/End\n$/, 'End more *word*\n');
      expect(m.changes.at(-1)).toBe(written);
      expect(writesAsShown(view.state.doc, withLf(written), t.parse)).toBe(true);
      expect(m.unfaithful).toEqual([]);
    },
  );

  it('reports an edit as soon as the page is hidden', async () => {
    const m = await mount('Start.\n');
    await typeAtEnd(m, ' more');
    window.dispatchEvent(new PageTransitionEvent('pagehide'));
    expect(m.changes.at(-1)).toBe('Start. more\n');
  });

  it('reports its last edit as it unmounts', async () => {
    const m = await mount('Draft');
    await typeAtEnd(m, '!');
    m.unmount();
    expect(m.changes.at(-1)).toBe('Draft!');
  });

  it('shows a renamed link without reporting an edit', async () => {
    const m = await mount('See [[Old]] first.\n');
    act(() => m.handle.replace('See [[New title]] first.\n'));
    expect(m.handle.read()).toBe('See [[New title]] first.\n');
    expect(m.dom.querySelector('[data-wikilink]')?.getAttribute('data-wikilink')).toBe(
      '[[New title]]',
    );
    expect(m.changes).toEqual([]);
  });

  it('shows text it was given while the editor was being made, read whole if it must be', async () => {
    const next = 'One.\n\n```\nTwo.\n\nThree.\n';
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    let handle: EditorSurfaceHandle | null = null;
    const given = (made: EditorSurfaceHandle | null) => void (handle ??= made);
    // Given as soon as its page is there, before Milkdown says it's made.
    let sent = false;
    const watch = new MutationObserver(() => {
      if (sent || !handle || !container.querySelector('#page-visual')) return;
      sent = true;
      handle.replace(next);
    });
    watch.observe(container, { childList: true, subtree: true });
    await act(async () =>
      root.render(
        <VisualSurface
          ref={given}
          initial={'One.\n\nTwo.\n\nThree.\n'}
          onChange={() => {}}
          links={links}
          attachments={{ list: [], url: async () => null }}
          onFiles={() => {}}
        />,
      ),
    );
    await pollActing(() => container.querySelector('#page-visual')).not.toBeNull();
    const dom = container.querySelector<HTMLElement>('#page-visual');
    if (!dom || !handle) throw new Error('The editor did not mount');
    const view = viewOf(dom);
    await expect.poll(() => view.state.doc.maybeChild(1)?.type.name).toBe('code_block');
    expect((handle as EditorSurfaceHandle).read()).toBe(next);
    expect(sent).toBe(true);
    watch.disconnect();
    act(() => root.unmount());
    container.remove();
  });

  it('says at once that the person edited, before it reports the edit', async () => {
    const m = await mount('One\n');
    const view = viewOf(m.dom);
    act(() => view.dispatch(view.state.tr.insertText(' more', view.state.doc.content.size - 1)));
    expect(m.editing).toEqual([0]);
    await expect.poll(() => m.changes.at(-1)).toBe('One more\n');
  });

  it('shows text it was given while the editor was being made', async () => {
    const m = await mount('See [[Old]]\n', (handle) => handle.replace('See [[New]]\n'));
    await expect
      .poll(() => m.dom.querySelector('[data-wikilink]')?.getAttribute('data-wikilink'))
      .toBe('[[New]]');
    expect(m.handle.read()).toBe('See [[New]]\n');
    expect(m.changes).toEqual([]);
  });

  describe('autolinks', () => {
    const links = (m: Mounted) =>
      [...m.dom.querySelectorAll('a')].map((a) => [a.textContent, a.getAttribute('href')]);

    it('links an address typed where the reader would, writing it as typed', async () => {
      for (const [typed, shown] of [
        [
          ' See https://example.com/a for more.',
          [['https://example.com/a', 'https://example.com/a']],
        ],
        [' Mail me@example.com.', [['me@example.com', 'mailto:me@example.com']]],
      ] as const) {
        const m = await mount('Start.\n');
        await typeAtEnd(m, typed);
        await expect.poll(() => m.handle.read(), { message: typed }).toBe(`Start.${typed}\n`);
        expect(links(m), typed).toEqual(shown);
        await act(async () => {});
        expect(m.unfaithful, typed).toEqual([]);
        m.unmount();
      }
    });

    it('keeps a link of the page’s own where it goes, as written, whatever is typed beside it', async () => {
      const t = await transformer();
      const m = await mount('<https://bank.example>.evil.example\n');
      await typeAtEnd(m, ' and www.more.example');
      await expect
        .poll(() => m.handle.read())
        .toBe('<https://bank.example>.evil.example and www.more.example\n');
      expect(links(m)).toEqual([
        ['https://bank.example', 'https://bank.example'],
        ['www.more.example', 'http://www.more.example'],
      ]);
      await act(async () => {});
      const view = viewOf(m.dom);
      expect(writesAsShown(view.state.doc, m.handle.read(), t.parse)).toBe(true);
      expect(m.unfaithful).toEqual([]);
    });

    it('takes a link of the page’s own where its text says, edited inside, over just its text', async () => {
      const t = await transformer();
      const exazmple = [['https://exazmple.com', 'https://exazmple.com']];
      // Each page, the text it shows after which some is cut and some typed,
      // and the links it then shows and is written as.
      for (const [page, after, cut, typed, shown, written] of [
        ['<https://example.com>', 'https://exa', 0, 'z', exazmple, '<https://exazmple.com>'],
        // Text not an address keeps where it goes, though `<…>` would link it.
        [
          'See [site](https://example.com/) now',
          'See si',
          0,
          'z',
          [['sizte', 'https://example.com/']],
          'See [sizte](https://example.com/) now',
        ],
        [
          'See [Re:Plan](https://x.example/plan)',
          'See Re:Pla',
          0,
          's',
          [['Re:Plasn', 'https://x.example/plan']],
          'See [Re:Plasn](https://x.example/plan)',
        ],
      ] as const) {
        const m = await mount(`${page}\n`);
        const view = viewOf(m.dom);
        const [from, to] = [after.length + 1, after.length + 1 + cut];
        const { tr } = view.state;
        act(() => view.dispatch(typed ? tr.insertText(typed, from, to) : tr.delete(from, to)));
        await expect.poll(() => m.handle.read(), { message: page }).toBe(`${written}\n`);
        expect(links(m), page).toEqual(shown);
        await act(async () => {});
        expect(writesAsShown(view.state.doc, m.handle.read(), t.parse), page).toBe(true);
        expect(m.unfaithful, page).toEqual([]);
        m.unmount();
      }
    });
  });

  it('gives what it can’t write as it shows to onUnfaithful, as its text', async () => {
    const m = await mount('# Title\n\n<div>\nx\n</div>\n');
    const view = viewOf(m.dom);
    const start = (view.state.doc.firstChild?.nodeSize ?? 0) + 1;
    // Backspace at the HTML's start joins it to the heading, which can't hold it.
    act(() => {
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, start)));
      joinBackward(view.state, view.dispatch);
    });
    const written = m.handle.read();
    expect(written).toBe('Title<div>\nx\n</div>\n======\n');
    await expect.poll(() => m.unfaithful).toEqual([written]);
    // Once for what it shows, however often it's read.
    m.handle.read();
    await act(async () => {});
    expect(m.unfaithful).toEqual([written]);
  });

  describe('wikilinks', () => {
    it('holds each as an atom that writes back its source, showing what it names', async () => {
      const m = await mount('[[Plan#Dates|when]] and [[Notes]] and ![[bed.png]]\n');
      const atoms = [...m.dom.querySelectorAll('[data-wikilink]')];
      expect(atoms.map((a) => a.getAttribute('data-wikilink'))).toEqual([
        '[[Plan#Dates|when]]',
        '[[Notes]]',
        '![[bed.png]]',
      ]);
      expect(atoms[0]?.textContent).toBe('when');
      await expect
        .poll(() => atoms[2]?.querySelector('img')?.getAttribute('src'))
        .toMatch(/^blob:/);
      await typeAtEnd(m, 'x');
      await expect
        .poll(() => m.handle.read())
        .toBe('[[Plan#Dates|when]] and [[Notes]] and ![[bed.png]]x\n');
    });
  });

  it('shows attachment images decrypted, and never loads one from another host', async () => {
    const m = await mount('![remote](https://example.test/x.png)\n\n![bed](attachment:a1)\n');
    await expect
      .poll(() => images(m).map((img) => img.getAttribute('src')))
      .toEqual([expect.stringMatching(/^blob:/)]);
    expect(images(m).map((img) => img.getAttribute('alt'))).toEqual(['bed']);
    expect(m.dom.textContent).toContain('Image not loaded: remote');
    expect(m.dom.innerHTML).not.toContain('example.test');
  });

  it('writes GitHub’s alerts with their markers as they are, edited or not', async () => {
    const body = '> Plain.\n\n> [!NOTE]\n> Read *this*.\n\n> [!warning]\n>\n> Two.\n';
    const t = await transformer();
    expect(t.serialize(t.parse(body))).toBe(body);
    const m = await mount(body);
    await typeAtEnd(m, ' More.');
    await expect.poll(() => m.handle.read()).toBe(body.replace('Two.', 'Two. More.'));
  });

  describe('pasting', () => {
    it('keeps text the editor would change as the text it is', async () => {
      const m = await mount('');
      m.dom.focus();
      paste(m, { 'text/plain': '[a][r]\n\n[r]: https://example.test/' });
      // Escaped, so it reads as the text pasted, its address a link as the reader reads it.
      await expect.poll(() => m.handle.read()).toBe('\\[a]\\[r]\n\n\\[r]: https://example.test/\n');
      expect(m.dom.querySelector('a')?.getAttribute('href')).toBe('https://example.test/');
      await act(async () => {});
      expect(m.unfaithful).toEqual([]);
    });

    it('reads wikilinks, images and footnotes from HTML as this tab copied them', async () => {
      const page = 'See [[Plan|the plan]] and ![bed](attachment:a1) and A[^1].\n\n[^1]: Note.\n';
      const m = await mount(page);
      const copied = copyAll(m);
      const html = copied.getData('text/html');
      m.unmount();
      const into = await mount('');
      into.dom.focus();
      paste(into, { 'text/html': html, 'text/plain': copied.getData('text/plain') });
      await expect.poll(() => into.handle.read()).toBe(page);
    });

    it('keeps the headings, bold, italics and lists pasted from Word', async () => {
      const m = await mount('');
      m.dom.focus();
      paste(m, { 'text/html': WORD, 'text/plain': 'Garden plan' });
      await expect
        .poll(() => m.handle.read())
        .toBe(
          [
            '# Garden plan',
            '',
            '# Spring',
            '',
            'Sow the **tomatoes** early and the *beans* late.',
            '',
            '- Tomatoes',
            '  - Cherry',
            '- Beans',
            '',
            'Then:',
            '',
            '1. Water',
            '2. Mulch',
            '',
          ].join('\n'),
        );
      expect(m.unfaithful).toEqual([]);
    });

    it('gives a footnote pasted under a label the page has a free one', async () => {
      const m = await mount('Text[^1].\n\n[^1]: Mine.\n\nEnd\n');
      await typeAtEnd(m, '');
      paste(m, { 'text/plain': 'More[^1].\n\n[^1]: Theirs.\n' });
      await expect
        .poll(() => m.handle.read())
        .toBe('Text[^1].\n\n[^1]: Mine.\n\nEndMore[^1-2].\n\n[^1-2]: Theirs.\n');
      expect(m.dom.querySelector('.footnote-hidden')).toBeNull();
      await act(async () => {});
      expect(m.unfaithful).toEqual([]);
    });

    it('puts long text pasted in place of a selection another put a word after (#1067)', async () => {
      const m = await mount('An early Meeting\n');
      m.dom.focus();
      const view = viewOf(m.dom);
      let at = -1;
      view.state.doc.descendants((node, pos) => {
        if (at < 0 && node.isText) at = pos + (node.text ?? '').indexOf('Meeting');
      });
      act(() =>
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at, at + 7))),
      );
      // Checked in the worker first, it goes in later.
      const long = 'x'.repeat(1_100);
      paste(m, { 'text/plain': long });
      await act(async () => {
        expect(await m.handle.take?.('An urgent Meeting today.\n')).toBe(true);
      });
      // In its place, their ` today.` kept.
      await expect.poll(() => m.handle.read()).toBe(`An urgent ${long} today.\n`);
    });

    it('puts long text pasted in place of a selection another put a longer name before (#1067)', async () => {
      const m = await mount('Please phone Alice now.\n');
      m.dom.focus();
      const view = viewOf(m.dom);
      const at = view.state.doc.textContent.indexOf('Alice') + 1;
      act(() =>
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at, at + 5))),
      );
      const long = 'x'.repeat(1_100);
      paste(m, { 'text/plain': long });
      await act(async () => {
        expect(await m.handle.take?.('We should phone Alicia and Alice now!\n')).toBe(true);
      });
      await expect.poll(() => m.handle.read()).toBe(`We should phone Alicia and ${long} now!\n`);
    });

    it('puts long text pasted where it was, though another took out its paragraph (#1056)', async () => {
      const m = await mount('Before\n\nTyped here\n\n---\n\nAfter\n');
      m.dom.focus();
      const view = viewOf(m.dom);
      let at = -1;
      view.state.doc.descendants((node, pos) => {
        if (at < 0 && node.isText && node.text === 'Typed here') at = pos + node.nodeSize;
      });
      act(() =>
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at))),
      );
      const long = 'x'.repeat(1_100);
      paste(m, { 'text/plain': long });
      await act(async () => {
        expect(await m.handle.take?.('Before\n\n---\n\nAfter\n')).toBe(true);
      });
      // Near where it was, the rule after it left as it is.
      await expect.poll(() => m.handle.read()).toBe(`Before\n\n---\n\n${long}After\n`);
    });

    it('puts long text pasted where it was, though another put text after it and took it out (#1056)', async () => {
      const m = await mount('Book Plan\n');
      m.dom.focus();
      const view = viewOf(m.dom);
      act(() =>
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 6, 10))),
      );
      expect(view.state.doc.textBetween(6, 10)).toBe('Plan');
      const long = 'x'.repeat(1_100);
      paste(m, { 'text/plain': long });
      await act(async () => {
        expect(await m.handle.take?.('Book Plan soon\n')).toBe(true);
        expect(await m.handle.take?.('Book soon\n')).toBe(true);
      });
      await expect.poll(() => m.handle.read()).toBe(`Book ${long}soon\n`);
    });

    it('puts long text pasted before what is left of paragraphs another changed the ends of (#1308)', async () => {
      const m = await mount('First\n\nKept\n\nPlan\n');
      m.dom.focus();
      const view = viewOf(m.dom);
      const { doc } = view.state;
      act(() =>
        view.dispatch(
          view.state.tr.setSelection(TextSelection.create(doc, 1, doc.content.size - 1)),
        ),
      );
      expect(view.state.doc.textBetween(view.state.selection.from, view.state.selection.to)).toBe(
        'FirstKeptPlan',
      );
      const long = 'x'.repeat(1_100);
      paste(m, { 'text/plain': long });
      await act(async () => {
        expect(await m.handle.take?.('Kept\n\nPlan soon\n')).toBe(true);
      });
      // Not what was selected any more, so all of it stays.
      await expect.poll(() => m.handle.read()).toBe(`${long}Kept\n\nPlan soon\n`);
    });

    /** Select `text`, the first found, by the editor's selection. */
    const selectText = (m: Mounted, text: string) => {
      const view = viewOf(m.dom);
      let at = -1;
      view.state.doc.descendants((node, pos) => {
        const found = node.isText ? (node.text ?? '').indexOf(text) : -1;
        if (at < 0 && found >= 0) at = pos + found;
      });
      const { doc, tr } = view.state;
      act(() => view.dispatch(tr.setSelection(TextSelection.create(doc, at, at + text.length))));
    };

    it('puts long text pasted in text, not over a rule, once another took out its paragraph (#1056)', async () => {
      const m = await mount('Before\n\n---\n\nTyped here\n\n# After\n');
      m.dom.focus();
      selectText(m, 'Typed');
      const long = 'x'.repeat(1_100);
      paste(m, { 'text/plain': long });
      await act(async () => {
        expect(await m.handle.take?.('Before\n\n---\n\n# After\n')).toBe(true);
      });
      await expect.poll(() => m.handle.read()).toBe(`Before\n\n---\n\n# ${long}After\n`);
    });

    it('puts long text pasted before what another put in place of all it was over (#1056)', async () => {
      const m = await mount('Please send Plan by Monday.\n');
      m.dom.focus();
      selectText(m, 'Plan');
      const long = 'x'.repeat(1_100);
      paste(m, { 'text/plain': long });
      await act(async () => {
        expect(await m.handle.take?.('Kindly send List by Friday.\n')).toBe(true);
      });
      await expect.poll(() => m.handle.read()).toBe(`Kindly send ${long}List by Friday.\n`);
    });

    it('puts long text pasted in its own paragraph, though another changed the one before too (#1056)', async () => {
      const m = await mount('First\n\nSecond\n');
      m.dom.focus();
      selectText(m, 'Second');
      const long = 'x'.repeat(1_100);
      paste(m, { 'text/plain': long });
      await act(async () => {
        expect(await m.handle.take?.('# First\n\n# Changed\n')).toBe(true);
      });
      // In place of `Second`, which became their `Changed`: before it, both headings kept.
      await expect.poll(() => m.handle.read()).toBe(`# First\n\n# ${long}Changed\n`);
    });

    it('puts long text pasted before a selection whose end another replaced, replacing none (#1056)', async () => {
      const m = await mount('Please send Plan by Monday.\n');
      m.dom.focus();
      selectText(m, 'send Plan');
      const long = 'x'.repeat(1_100);
      paste(m, { 'text/plain': long });
      await act(async () => {
        expect(await m.handle.take?.('Kindly send List by Friday.\n')).toBe(true);
      });
      await expect.poll(() => m.handle.read()).toBe(`Kindly ${long}send List by Friday.\n`);
    });

    it('puts long text pasted beside a rule, though for a while there was no text (#1056)', async () => {
      const m = await mount('Plan\n\n---\n');
      m.dom.focus();
      selectText(m, 'Plan');
      const long = 'x'.repeat(1_100);
      paste(m, { 'text/plain': long });
      await act(async () => {
        expect(await m.handle.take?.('---\n')).toBe(true);
        expect(await m.handle.take?.('---\n\nAfter\n')).toBe(true);
      });
      await expect.poll(() => m.handle.read()).toBe(`---\n\n${long}After\n`);
    });

    it.each([
      ['an empty code block', '```js\n```\n', (text: string) => `\`\`\`js\n${text}\n\`\`\`\n`],
      [
        'code with text in it',
        '```js\nrun()\n```\n',
        (text: string) => `\`\`\`js\n${text}run()\n\`\`\`\n`,
      ],
    ])(
      'puts long text pasted as only its text where another made its place %s meanwhile (#1238)',
      async (_what, theirs, now) => {
        const m = await mount('Mine\n');
        m.dom.focus();
        selectText(m, 'Mine');
        const long = `---\n\n${'x'.repeat(1_100)}`;
        paste(m, { 'text/plain': long });
        await act(async () => {
          expect(await m.handle.take?.(theirs)).toBe(true);
        });
        await expect.poll(() => m.handle.read()).toBe(now(long));
      },
    );

    it('puts long Markdown another tab dragged as only its text where the person made its place code meanwhile (#1238)', async () => {
      const m = await mount('Mine\n');
      const long = `---\n\n${'x'.repeat(1_100)}`;
      const data = new DataTransfer();
      data.setData('text/plain', long);
      data.setData('text/html', `<hr data-copied="0123456789abcdef"><p>${'x'.repeat(1_100)}</p>`);
      data.setData(MARKDOWN_MARK, markOf(long) ?? '');
      const box = m.dom.querySelector('p')?.getBoundingClientRect();
      if (!box) throw new Error('No paragraph');
      m.dom.querySelector('p')?.dispatchEvent(
        new DragEvent('drop', {
          dataTransfer: data,
          clientX: box.left + 1,
          clientY: box.top + box.height / 2,
          bubbles: true,
          cancelable: true,
        }),
      );
      const view = viewOf(m.dom);
      const code = view.state.schema.nodes['code_block'];
      if (!code) throw new Error('No code block');
      act(() => view.dispatch(view.state.tr.setBlockType(1, 1, code, { language: 'js' })));
      await expect.poll(() => m.handle.read()).toBe(`\`\`\`js\n${long}Mine\n\`\`\`\n`);
    });

    it('attaches files, and puts their Markdown where they landed', async () => {
      const m = await mount('Before\n');
      await typeAtEnd(m, '');
      paste(m, {}, [new File([PNG], 'bed.png', { type: 'image/png' })]);
      expect(m.uploads.map((u) => u.files.map((f) => f.name))).toEqual([['bed.png']]);
      // Typed while it uploads: it goes after the file.
      await type('x');
      act(() => void m.uploads[0]?.place('![bed.png](attachment:a1)'));
      await expect.poll(() => m.handle.read()).toBe('Before![bed.png](attachment:a1)x\n');
    });

    it('puts a file pasted in a code block after it, linked (#1055)', async () => {
      const m = await mount('```\nlet a = 1;\n```\n');
      await typeAtEnd(m, '');
      paste(m, {}, [new File(['%PDF'], 'plan.pdf', { type: 'application/pdf' })]);
      act(() => void m.uploads[0]?.place('[plan.pdf](attachment:a2)'));
      // The cursor after it, as after any paste.
      await type('x');
      expect(m.handle.read()).toBe('```\nlet a = 1;\n```\n\n[plan.pdf](attachment:a2)x\n');
    });

    describe('over a selection (#1037)', () => {
      const LINE = 'Meeting notes I want to keep.\n';
      const bed = () => new File([PNG], 'bed.png', { type: 'image/png' });
      const LINK = '![bed.png](attachment:a1)';

      /** Select the first `text` in `m`, by the editor's selection. */
      const select = (m: Mounted, text: string) => {
        const view = viewOf(m.dom);
        let at = -1;
        view.state.doc.descendants((node, pos) => {
          const found = node.isText ? (node.text ?? '').indexOf(text) : -1;
          if (at < 0 && found >= 0) at = pos + found;
        });
        if (at < 0) throw new Error(`No text ${text}`);
        const { doc, tr } = view.state;
        act(() => view.dispatch(tr.setSelection(TextSelection.create(doc, at, at + text.length))));
      };

      it('leaves the text as it was while the files upload, and when none is added', async () => {
        const m = await mount(LINE);
        m.dom.focus();
        select(m, 'Meeting');
        paste(m, {}, [bed()]);
        expect(m.uploads).toHaveLength(1);
        // Every file refused: `place` is never called.
        await act(async () => {});
        expect(m.handle.read()).toBe(LINE);
        expect(m.changes).toEqual([]);
        expect(m.editing).toEqual([]);
        const { state } = viewOf(m.dom);
        expect(state.doc.textBetween(state.selection.from, state.selection.to)).toBe('Meeting');
      });

      it('forgets where they go once the upload is over with none added (#1053)', async () => {
        const m = await mount(LINE);
        m.dom.focus();
        select(m, 'Meeting');
        paste(m, {}, [bed()]);
        const [upload] = m.uploads;
        await act(async () => upload?.over());
        // Nothing goes there now: a place it kept would take these.
        expect(upload?.place(LINK)).toBe(false);
        expect(m.handle.read()).toBe(LINE);
      });

      it('replaces it once the files are placed, as an edit undone alone', async () => {
        const m = await mount(LINE);
        m.dom.focus();
        // Typed just before, which a step of its own leaves.
        const view = viewOf(m.dom);
        act(() => view.dispatch(view.state.tr.insertText('My ', 1, 1)));
        select(m, 'Meeting');
        paste(m, {}, [bed()]);
        act(() => void m.uploads[0]?.place(LINK));
        expect(m.handle.read()).toBe(`My ${LINK} notes I want to keep.\n`);
        act(() => void undo(view.state, view.dispatch));
        expect(m.handle.read()).toBe(`My ${LINE}`);
        act(() => void undo(view.state, view.dispatch));
        expect(m.handle.read()).toBe(LINE);
      });

      it('puts the cursor that was on it after the files', async () => {
        const m = await mount(LINE);
        m.dom.focus();
        select(m, 'Meeting');
        paste(m, {}, [bed()]);
        act(() => void m.uploads[0]?.place(LINK));
        await type('x');
        expect(m.handle.read()).toBe(`${LINK}x notes I want to keep.\n`);
        // What's typed straight after is undone alone.
        const view = viewOf(m.dom);
        act(() => void undo(view.state, view.dispatch));
        expect(m.handle.read()).toBe(`${LINK} notes I want to keep.\n`);
      });

      it('puts it after the files though another typed just after it meanwhile', async () => {
        const m = await mount(LINE);
        m.dom.focus();
        select(m, 'Meeting');
        paste(m, {}, [bed()]);
        // Another's comma, which the selection takes in as the editor maps it.
        const view = viewOf(m.dom);
        const end = view.state.selection.to;
        act(() =>
          view.dispatch(
            view.state.tr.insert(end, view.state.schema.text(',')).setMeta('addToHistory', false),
          ),
        );
        act(() => void m.uploads[0]?.place(LINK));
        await type('x');
        expect(m.handle.read()).toBe(`${LINK}x, notes I want to keep.\n`);
      });

      describe('of table cells', () => {
        const TABLE = '| Day | Task |\n| --- | --- |\n| Mon | Sow |\n';

        /** Select the cells `a` to `b`, by their text, as a drag across them does. */
        const cells = (m: Mounted, a: string, b: string) => {
          const view = viewOf(m.dom);
          const cell = (text: string) => {
            let found = -1;
            view.state.doc.descendants((node, pos) => {
              if (
                found < 0 &&
                node.type.spec.tableRole?.includes('cell') &&
                node.textContent === text
              )
                found = pos;
            });
            if (found < 0) throw new Error(`No cell ${text}`);
            return found;
          };
          const { doc, tr } = view.state;
          act(() => view.dispatch(tr.setSelection(CellSelection.create(doc, cell(a), cell(b)))));
          expect(view.state.selection).toBeInstanceOf(CellSelection);
        };

        const cellCount = (m: Mounted) => {
          let count = 0;
          viewOf(m.dom).state.doc.descendants((node) => {
            if (node.type.spec.tableRole?.includes('cell')) count++;
          });
          return count;
        };

        it('leaves them as they were when none is added, and empties them once placed', async () => {
          const m = await mount(TABLE);
          m.dom.focus();
          const was = m.handle.read();
          cells(m, 'Mon', 'Sow');
          paste(m, {}, [bed()]);
          expect(m.uploads).toHaveLength(1);
          await act(async () => {});
          expect(m.handle.read()).toBe(was);
          act(() => void m.uploads[0]?.place(LINK));
          const now = m.handle.read();
          expect(now).toContain(LINK);
          expect(now).not.toContain('Mon');
          expect(now).not.toContain('Sow');
        });

        it.each(['Mon', 'Sow'])(
          'leaves them all, the table as it was, once another changed %s',
          async (changed) => {
            const m = await mount(TABLE);
            m.dom.focus();
            cells(m, 'Mon', 'Sow');
            paste(m, {}, [bed()]);
            const edited = m.handle.read().replace(changed, 'Reap');
            await act(async () => {
              expect(await m.handle.take?.(edited)).toBe(true);
            });
            act(() => void m.uploads[0]?.place(LINK));
            const now = m.handle.read();
            expect(now).toContain(LINK);
            for (const text of ['Mon', 'Sow'].filter((cell) => cell !== changed))
              expect(now).toContain(text);
            expect(now).toContain('Reap');
            // In the first cell's text, not a column of their own.
            expect(cellCount(m)).toBe(4);
          },
        );

        it('puts the person still on a row after the files, though another added a column', async () => {
          const m = await mount(TABLE);
          m.dom.focus();
          cells(m, 'Mon', 'Sow');
          paste(m, {}, [bed()]);
          await act(async () => {
            const wider = '| Day | Task | Where |\n| --- | --- | --- |\n| Mon | Sow | Farm |\n';
            expect(await m.handle.take?.(wider)).toBe(true);
          });
          expect(cellCount(m)).toBe(6);
          act(() => void m.uploads[0]?.place(LINK));
          await type('x');
          const now = m.handle.read();
          expect(now).toContain(`${LINK}x`);
          expect(now).toContain('Farm');
        });

        it('puts long Markdown checked meanwhile in the cells selected, not a column another added (#1056)', async () => {
          const m = await mount(TABLE);
          m.dom.focus();
          cells(m, 'Mon', 'Sow');
          // Checked in the worker first, it goes in later, as a plugin's does.
          const long = 'x'.repeat(1_100);
          act(() => m.handle.insert?.(long));
          await act(async () => {
            const wider = '| Day | Task | Where |\n| --- | --- | --- |\n| Mon | Sow | Farm |\n';
            expect(await m.handle.take?.(wider)).toBe(true);
          });
          await expect.poll(() => m.handle.read()).toContain(long);
          // The cells selected replaced, the column another added as they wrote it.
          const row = m.handle.read().trimEnd().split('\n').at(-1) ?? '';
          expect(row.split('|').map((cell) => cell.trim())).toEqual(['', '', long, 'Farm', '']);
        });

        it('empties a column once placed, though another changed a cell beside it', async () => {
          const m = await mount(TABLE);
          m.dom.focus();
          cells(m, 'Day', 'Mon');
          paste(m, {}, [bed()]);
          const edited = m.handle.read().replace('Task', 'Job');
          await act(async () => {
            expect(await m.handle.take?.(edited)).toBe(true);
          });
          act(() => void m.uploads[0]?.place(LINK));
          const now = m.handle.read();
          expect(now).toContain(LINK);
          expect(now).toContain('Job');
          expect(now).toContain('Sow');
          expect(now).not.toContain('Day');
          expect(now).not.toContain('Mon');
          expect(cellCount(m)).toBe(4);
        });
      });

      it('still replaces it after edits beside it and elsewhere', async () => {
        const m = await mount(LINE);
        m.dom.focus();
        select(m, 'Meeting');
        paste(m, {}, [bed()]);
        // Typed just before it and just after it, and taken in from outside, as another's edit.
        const view = viewOf(m.dom);
        act(() => view.dispatch(view.state.tr.insertText('My ', 1, 1)));
        select(m, 'Meeting');
        const end = view.state.selection.to;
        act(() => view.dispatch(view.state.tr.insertText(',', end, end)));
        expect(m.handle.read()).toBe('My Meeting, notes I want to keep.\n');
        await act(async () => {
          expect(await m.handle.take?.('My Meeting, notes I want to keep, said Ann.\n')).toBe(true);
        });
        expect(m.handle.read()).toBe('My Meeting, notes I want to keep, said Ann.\n');
        act(() => void m.uploads[0]?.place(LINK));
        expect(m.handle.read()).toBe(`My ${LINK}, notes I want to keep, said Ann.\n`);
      });

      it('replaces it though another changed the text either side of it (#1056)', async () => {
        const m = await mount('An early Meeting tonight.\n');
        m.dom.focus();
        select(m, 'Meeting');
        paste(m, {}, [bed()]);
        await act(async () => {
          expect(await m.handle.take?.('An urgent Meeting today.\n')).toBe(true);
        });
        // Still on it, though their edits were on both sides.
        const { state } = viewOf(m.dom);
        expect(state.doc.textBetween(state.selection.from, state.selection.to)).toBe('Meeting');
        act(() => void m.uploads[0]?.place(LINK));
        expect(m.handle.read()).toBe(`An urgent ${LINK} today.\n`);
      });

      it('keeps text another put in among what was typed when undo is asked for, as on main (#1056)', async () => {
        const m = await mount('Choose now.\n');
        m.dom.focus();
        const view = viewOf(m.dom);
        act(() => view.dispatch(view.state.tr.insertText('red blue ', 8, 8)));
        expect(m.handle.read()).toBe('Choose red blue now.\n');
        await act(async () => {
          expect(await m.handle.take?.('Pick red green blue today!\n')).toBe(true);
        });
        act(() => void undo(view.state, view.dispatch));
        // Their `green`, between the words typed, stays: undo maps through the change whole.
        expect(m.handle.read()).toBe('Pick red green blue today!\n');
      });

      it('keeps a selection another put a word after (#1067)', async () => {
        const m = await mount('An early Meeting\n');
        m.dom.focus();
        select(m, 'Meeting');
        await act(async () => {
          expect(await m.handle.take?.('An urgent Meeting today.\n')).toBe(true);
        });
        // So the next keystroke replaces `Meeting`, not their ` today.`.
        await type('Notes');
        expect(m.handle.read()).toBe('An urgent Notes today.\n');
      });

      it('leaves a cursor at the start of a selection another put again beside a numeral (#1067)', async () => {
        const m = await mount('Check Plan now.\n');
        m.dom.focus();
        select(m, 'Plan');
        await act(async () => {
          expect(await m.handle.take?.('Review PlanⅢ and Plan today.\n')).toBe(true);
        });
        // `Ⅲ` is no part of the word, so both are `Plan`: which is theirs can't be told.
        expect(viewOf(m.dom).state.selection.empty).toBe(true);
      });

      it('leaves a cursor at the start of a selection another made part of a longer word (#1067)', async () => {
        const m = await mount('Please call Ann now.\n');
        m.dom.focus();
        select(m, 'Ann');
        await act(async () => {
          expect(await m.handle.take?.('Please call Anna now.\n')).toBe(true);
        });
        expect(viewOf(m.dom).state.selection.empty).toBe(true);
        await type('X');
        expect(m.handle.read()).toBe('Please call XAnna now.\n');
      });

      it('keeps a selection another put words before and after, splitting the word they changed (#1065)', async () => {
        const m = await mount('Next: May.\n');
        m.dom.focus();
        select(m, 'May');
        await act(async () => {
          expect(await m.handle.take?.('Next: My May holiday.\n')).toBe(true);
        });
        await type('June');
        expect(m.handle.read()).toBe('Next: My June holiday.\n');
      });

      it('keeps a selection the diff of another change would have cut into (#1067)', async () => {
        const m = await mount('Next: Meeting.\n');
        m.dom.focus();
        select(m, 'Meeting');
        await act(async () => {
          expect(await m.handle.take?.('Next: My Meeting this evening.\n')).toBe(true);
        });
        await type('Call');
        expect(m.handle.read()).toBe('Next: My Call this evening.\n');
      });

      it('keeps a selected word whose script puts vowel signs on letters (#1067)', async () => {
        const m = await mount('मिलो किरण से।\n');
        m.dom.focus();
        select(m, 'किरण');
        await act(async () => {
          expect(await m.handle.take?.('मिलो किशोर और किरण से।\n')).toBe(true);
        });
        await type('X');
        expect(m.handle.read()).toBe('मिलो किशोर और X से।\n');
      });

      it('puts the cursor after the files though another changed the selection and its end (#1056)', async () => {
        const m = await mount('An early Meeting\n');
        m.dom.focus();
        select(m, 'Meeting');
        paste(m, {}, [bed()]);
        await act(async () => {
          expect(await m.handle.take?.('An urgent MeetXing today.\n')).toBe(true);
        });
        act(() => void m.uploads[0]?.place(LINK));
        await type('x');
        // Changed inside, it stays, and the files go before it.
        expect(m.handle.read()).toBe(`An urgent ${LINK}xMeetXing today.\n`);
      });

      it('puts the cursor after the files where they go, once another took out what was selected (#1056)', async () => {
        const m = await mount('Before\n\nSelected\n\n# After\n');
        m.dom.focus();
        select(m, 'Selected');
        paste(m, {}, [bed()]);
        await act(async () => {
          expect(await m.handle.take?.('Before\n\n# After\n')).toBe(true);
        });
        act(() => void m.uploads[0]?.place(LINK));
        await type('x');
        expect(m.handle.read()).toBe(`Before\n\n# ${LINK}xAfter\n`);
      });

      it('keeps a selection another put a longer name before (#1067)', async () => {
        const m = await mount('Please phone Alice now.\n');
        m.dom.focus();
        select(m, 'Alice');
        await act(async () => {
          expect(await m.handle.take?.('We should phone Alicia and Alice now!\n')).toBe(true);
        });
        await type('Bob');
        expect(m.handle.read()).toBe('We should phone Alicia and Bob now!\n');
      });

      it('leaves a cursor at the start of a selection another put text inside (#1056)', async () => {
        const m = await mount('Please phone Alice now.\n');
        m.dom.focus();
        select(m, 'Alice');
        await act(async () => {
          expect(await m.handle.take?.('Please phone Alxice now.\n')).toBe(true);
        });
        expect(viewOf(m.dom).state.selection.empty).toBe(true);
        await type('Bob');
        expect(m.handle.read()).toBe('Please phone BobAlxice now.\n');
      });

      it('leaves a cursor at the start of a selection another put the same text inside, in other marks (#1056)', async () => {
        const m = await mount('Please call Alice Smith.\n');
        m.dom.focus();
        select(m, 'Alice Smith');
        await act(async () => {
          const read = 'We should call Alice **Smith** and Alice Smith!\n';
          expect(await m.handle.take?.(read)).toBe(true);
        });
        await type('Bob');
        // A run as long, ` call Alice `, comes first, and their ` **Smith** and Alice` goes inside.
        expect(m.handle.read()).toBe('We should call BobAlice **Smith** and Alice Smith!\n');
      });

      it('puts the files in place of a selection another put a longer name before (#1067)', async () => {
        const m = await mount('Please phone Alice now.\n');
        m.dom.focus();
        select(m, 'Alice');
        paste(m, {}, [bed()]);
        await act(async () => {
          expect(await m.handle.take?.('We should phone Alicia and Alice now!\n')).toBe(true);
        });
        act(() => void m.uploads[0]?.place(LINK));
        expect(m.handle.read()).toBe(`We should phone Alicia and ${LINK} now!\n`);
      });

      it('keeps what another put in inside the selection, though it reads as the selection (#1056)', async () => {
        const m = await mount('Choose red blue now.\n');
        m.dom.focus();
        select(m, 'red blue');
        paste(m, {}, [bed()]);
        await act(async () => {
          expect(await m.handle.take?.('Pick red green (red blue) orange blue now!\n')).toBe(true);
        });
        act(() => void m.uploads[0]?.place(LINK));
        expect(m.handle.read()).toBe(`Pick ${LINK}red green (red blue) orange blue now!\n`);
      });

      it('leaves a cursor at the start of a selection text put in beside it could as well have gone over (#1056)', async () => {
        const m = await mount('Send the invoice to Alex Lee today.\n');
        m.dom.focus();
        select(m, 'Alex');
        await act(async () => {
          const read = 'Forward the invoice to Alex Jones and Alex Lee today!\n';
          expect(await m.handle.take?.(read)).toBe(true);
        });
        expect(viewOf(m.dom).state.selection.empty).toBe(true);
        await type('X');
        expect(m.handle.read()).toBe('Forward the invoice to XAlex Jones and Alex Lee today!\n');
      });

      it('puts the files at the start of a selection text put in beside it could as well have gone over (#1056)', async () => {
        const m = await mount('Send the invoice to Alex Lee today.\n');
        m.dom.focus();
        select(m, 'Alex');
        paste(m, {}, [bed()]);
        await act(async () => {
          const read = 'Forward the invoice to Alex Jones and Alex Lee today!\n';
          expect(await m.handle.take?.(read)).toBe(true);
        });
        act(() => void m.uploads[0]?.place(LINK));
        expect(m.handle.read()).toBe(
          `Forward the invoice to ${LINK}Alex Jones and Alex Lee today!\n`,
        );
      });

      it('leaves a cursor at the start of a selection text taken out beside it could as well have taken (#1056)', async () => {
        const m = await mount('Send the invoice to Alex Jones and Alex Lee today.\n');
        m.dom.focus();
        select(m, 'Alex');
        paste(m, {}, [bed()]);
        await act(async () => {
          expect(await m.handle.take?.('Forward the invoice to Alex Lee today!\n')).toBe(true);
        });
        expect(viewOf(m.dom).state.selection.empty).toBe(true);
        act(() => void m.uploads[0]?.place(LINK));
        expect(m.handle.read()).toBe(`Forward the invoice to ${LINK}Alex Lee today!\n`);
      });

      it('leaves a cursor before a wikilink selected that text put in beside it could as well have gone over (#1056)', async () => {
        const m = await mount('Please review the attached [[Plan]] for June.\n');
        m.dom.focus();
        const view = viewOf(m.dom);
        let at = -1;
        view.state.doc.descendants((node, pos) => {
          if (at < 0 && node.isInline && !node.isText) at = pos;
        });
        act(() =>
          view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, at))),
        );
        paste(m, {}, [bed()]);
        await act(async () => {
          const read = 'Kindly review the attached [[Plan]] for May and [[Plan]] for June!\n';
          expect(await m.handle.take?.(read)).toBe(true);
        });
        expect(viewOf(m.dom).state.selection.empty).toBe(true);
        act(() => void m.uploads[0]?.place(LINK));
        expect(m.handle.read()).toBe(
          `Kindly review the attached ${LINK}[[Plan]] for May and [[Plan]] for June!\n`,
        );
      });

      it('leaves a cursor at the start of a selection whose text another put in again beside it (#1056)', async () => {
        const m = await mount('Please review Plan A.\n');
        m.dom.focus();
        select(m, 'Plan');
        await act(async () => {
          expect(await m.handle.take?.('Kindly review Plan B and Plan A!\n')).toBe(true);
        });
        expect(viewOf(m.dom).state.selection.empty).toBe(true);
        await type('X');
        expect(m.handle.read()).toBe('Kindly review XPlan B and Plan A!\n');
      });

      it('leaves a cursor at the start of a selection whose text is found once after, but elsewhere (#1056)', async () => {
        const m = await mount('Please review Plan A before the meeting.\n');
        m.dom.focus();
        select(m, 'Plan A');
        await act(async () => {
          const read = 'Kindly review Plan before the meeting and Plan A after lunch!\n';
          expect(await m.handle.take?.(read)).toBe(true);
        });
        expect(viewOf(m.dom).state.selection.empty).toBe(true);
        await type('X');
        expect(m.handle.read()).toBe(
          'Kindly review XPlan before the meeting and Plan A after lunch!\n',
        );
      });

      it('leaves a cursor at the start of a selection whose end another took out (#1056)', async () => {
        const m = await mount('Please review Plan A and Annex A before the meeting.\n');
        m.dom.focus();
        select(m, 'Plan A');
        await act(async () => {
          expect(await m.handle.take?.('Kindly review Plan A before the meeting!\n')).toBe(true);
        });
        expect(viewOf(m.dom).state.selection.empty).toBe(true);
        await type('X');
        expect(m.handle.read()).toBe('Kindly review XPlan A before the meeting!\n');
      });

      it('leaves a cursor at the start of a selection across paragraphs, one of them split (#1056)', async () => {
        const m = await mount(
          'I called Alex. Then we called Alex. We left!\n\nNext week\n\nMore\n',
        );
        m.dom.focus();
        const view = viewOf(m.dom);
        const { doc } = view.state;
        let [from, to] = [-1, -1];
        doc.descendants((node, pos) => {
          if (!node.isText) return;
          const text = node.text ?? '';
          if (text.startsWith('I called')) from = pos + text.lastIndexOf('Alex');
          if (text === 'Next week') to = pos + 4;
        });
        act(() => view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, from, to))));
        await act(async () => {
          expect(await m.handle.take?.('She called Alex.\n\nMore!\n')).toBe(true);
        });
        expect(viewOf(m.dom).state.selection.empty).toBe(true);
        await type('X');
        // Their `Alex.` and `More!` both kept.
        expect(m.handle.read()).toBe('She called XAlex.\n\nMore!\n');
      });

      it('replaces a link selected though another changed the text either side of it (#1056)', async () => {
        const m = await mount('An early [Meeting](https://a.test/) tonight.\n');
        m.dom.focus();
        select(m, 'Meeting');
        paste(m, {}, [bed()]);
        await act(async () => {
          const read = 'An urgent [Meeting](https://a.test/) today.\n';
          expect(await m.handle.take?.(read)).toBe(true);
        });
        act(() => void m.uploads[0]?.place(LINK));
        // Read again, the link has a new id, but it's the same text.
        expect(m.handle.read()).toBe(`An urgent ${LINK} today.\n`);
      });

      it('keeps the selection where it was though a link beside it is read again (#1056)', async () => {
        const m = await mount('An early [link](https://a.test/) Meeting tonight.\n');
        m.dom.focus();
        select(m, 'Meeting');
        await act(async () => {
          const read = 'An urgent [link](https://a.test/) Meeting today.\n';
          expect(await m.handle.take?.(read)).toBe(true);
        });
        await type('X');
        expect(m.handle.read()).toBe('An urgent [link](https://a.test/) X today.\n');
      });

      it('puts the files in place of the name selected, keeping the longer one another put before it (#1067)', async () => {
        const m = await mount('Please call Ann now.\n');
        m.dom.focus();
        select(m, 'Ann');
        paste(m, {}, [bed()]);
        await act(async () => {
          expect(await m.handle.take?.('We should call Anna and Ann today.\n')).toBe(true);
        });
        act(() => void m.uploads[0]?.place(LINK));
        expect(m.handle.read()).toBe(`We should call Anna and ${LINK} today.\n`);
      });

      it('puts the files in place of the link selected, keeping the word another made of a copy before it (#1108)', async () => {
        const m = await mount('Review [API](https://a.test/) docs.\n');
        m.dom.focus();
        select(m, 'API');
        paste(m, {}, [bed()]);
        await act(async () => {
          const text = 'Review [API](https://a.test/)s and [API](https://a.test/) docs.\n';
          expect(await m.handle.take?.(text)).toBe(true);
        });
        act(() => void m.uploads[0]?.place(LINK));
        // A link and the text after it are one word: `APIs` is theirs, no copy of `API`.
        expect(m.handle.read()).toBe(`Review [API](https://a.test/)s and ${LINK} docs.\n`);
      });

      it.each([
        ['a copy of it', 'Review API and API docs.\n', `Review ${LINK}API and API docs.\n`],
        [
          'a copy of it and more',
          'Review API v2 and API docs.\n',
          `Review ${LINK}API v2 and API docs.\n`,
        ],
        [
          'a copy of the link and more',
          'Review [API](https://a.test/)[v2](https://b.test/) and [API](https://a.test/) docs.\n',
          `Review ${LINK}[API](https://a.test/)[v2](https://b.test/) and [API](https://a.test/) docs.\n`,
        ],
      ])(
        'puts the files at the start of a selection another put %s beside (#1164)',
        async (_what, text, now) => {
          const link = text.includes('](');
          const m = await mount(
            link ? 'Review [API](https://a.test/) docs.\n' : 'Review API docs.\n',
          );
          m.dom.focus();
          select(m, 'API');
          paste(m, {}, [bed()]);
          await act(async () => {
            expect(await m.handle.take?.(text)).toBe(true);
          });
          // Which `API` was the person's can't be told: a cursor, both copies left.
          expect(viewOf(m.dom).state.selection.empty).toBe(true);
          act(() => void m.uploads[0]?.place(LINK));
          expect(m.handle.read()).toBe(now);
        },
      );

      it.each([
        [
          'a long link split by bold',
          (runs: number) => `[${'a **b** '.repeat(runs)}](https://a.test/${'u'.repeat(4 * runs)})`,
          // Its URL written out once a run.
          'chars' as const,
        ],
        [
          'many links',
          (runs: number) =>
            Array.from({ length: runs }, (_, i) => `[l${i}](https://a.test/${i})`).join(' '),
          // Each link compared with all the others.
          'compared' as const,
        ],
      ])(
        'counts copies of a selection beside %s in work that grows with it (#1164)',
        async (_what, links, counted) => {
          // What's written as JSON, and how often marks are compared, while
          // another's change is taken in: counts, not a time
          // (docs/testing.md). Writing a link once a run it marks, or
          // comparing each link with all the others, does four times as
          // much at twice the size.
          const work = async (runs: number) => {
            const page = `Review API docs ${links(runs)}\n`;
            const m = await mount(page);
            m.dom.focus();
            select(m, 'API');
            paste(m, {}, [bed()]);
            const stringify = JSON.stringify;
            const eq = Object.getOwnPropertyDescriptor(Mark.prototype, 'eq');
            const compare = eq?.value as (this: Mark, other: Mark) => boolean;
            let [chars, compared] = [0, 0];
            JSON.stringify = ((...args: Parameters<typeof stringify>) => {
              const out = stringify(...args);
              chars += out?.length ?? 0;
              return out;
            }) as typeof stringify;
            Object.defineProperty(Mark.prototype, 'eq', {
              ...eq,
              value(this: Mark, other: Mark) {
                compared++;
                return compare.call(this, other);
              },
            });
            try {
              await act(async () => {
                expect(await m.handle.take?.(page.replace(/\n$/, '!\n'))).toBe(true);
              });
            } finally {
              JSON.stringify = stringify;
              if (eq) Object.defineProperty(Mark.prototype, 'eq', eq);
            }
            m.unmount();
            return { chars, compared };
          };
          const [few, more] = [await work(300), await work(600)];
          expect(more[counted]).toBeLessThan(few[counted] * 3);
        },
      );

      it('keeps a selection whose copies another changed none of, though one was already there (#1164)', async () => {
        const m = await mount('API and API docs.\n');
        m.dom.focus();
        select(m, 'API');
        await act(async () => {
          expect(await m.handle.take?.('API and API documents.\n')).toBe(true);
        });
        await type('SDK');
        expect(m.handle.read()).toBe('SDK and API documents.\n');
      });

      it('keeps a selection another put a different word after (#1164)', async () => {
        const m = await mount('Review API docs.\n');
        m.dom.focus();
        select(m, 'API');
        await act(async () => {
          expect(await m.handle.take?.('Review API v2 and REST docs.\n')).toBe(true);
        });
        await type('SDK');
        expect(m.handle.read()).toBe('Review SDK v2 and REST docs.\n');
      });

      it('puts the files and the cursor in one place once another replaced the selection and before it (#1056)', async () => {
        const m = await mount('Please send the Plan by Monday.\n');
        m.dom.focus();
        select(m, 'Plan');
        paste(m, {}, [bed()]);
        await act(async () => {
          expect(await m.handle.take?.('Kindly send List by Friday.\n')).toBe(true);
        });
        act(() => void m.uploads[0]?.place(LINK));
        await type('x');
        expect(m.handle.read()).toBe(`Kindly send ${LINK}xList by Friday.\n`);
      });

      it('keeps the files with the cursor through another change after the selection went (#1056)', async () => {
        const m = await mount('Please send Plan by Monday.\n');
        m.dom.focus();
        select(m, 'Plan');
        paste(m, {}, [bed()]);
        await act(async () => {
          expect(await m.handle.take?.('Please send List by Monday.\n')).toBe(true);
          expect(await m.handle.take?.('Please send New List by Monday.\n')).toBe(true);
        });
        act(() => void m.uploads[0]?.place(LINK));
        await type('x');
        expect(m.handle.read()).toBe(`Please send New ${LINK}xList by Monday.\n`);
      });

      it('leaves the cursor where the person types after deleting it', async () => {
        const m = await mount(LINE);
        m.dom.focus();
        select(m, 'Meeting');
        paste(m, {}, [bed()]);
        const view = viewOf(m.dom);
        act(() => view.dispatch(view.state.tr.deleteSelection()));
        act(() => view.dispatch(view.state.tr.insertText('Call')));
        act(() => void m.uploads[0]?.place(LINK));
        await type('s');
        expect(m.handle.read()).toBe(`${LINK}Calls notes I want to keep.\n`);
      });

      it('keeps it, with the files before it, once typed over with the same text', async () => {
        const m = await mount('A day\n');
        m.dom.focus();
        select(m, 'A');
        paste(m, {}, [bed()]);
        const view = viewOf(m.dom);
        // The first key puts back the very letter it replaces.
        act(() => view.dispatch(view.state.tr.insertText('A')));
        act(() => view.dispatch(view.state.tr.insertText('nother')));
        act(() => void m.uploads[0]?.place(LINK));
        expect(m.handle.read()).toBe(`${LINK}Another day\n`);
      });

      it.each([
        [
          'typed over by the person',
          (view: EditorView) => view.state.tr.insertText('Call'),
          // The person left it, typing: the cursor stays after what they typed.
          'Callx notes I want to keep.',
        ],
        [
          'changed inside by another',
          (view: EditorView) => {
            const { from } = view.state.selection;
            const s = view.state.schema.text('s');
            return view.state.tr.insert(from + 4, s).setMeta('addToHistory', false);
          },
          // The person still on it: the cursor goes after the files, and
          // what they type next leaves the other's edit.
          'xMeetsing notes I want to keep.',
        ],
      ])('keeps it, with the files before it, once %s', async (_how, edit, now) => {
        const m = await mount(LINE);
        m.dom.focus();
        select(m, 'Meeting');
        paste(m, {}, [bed()]);
        const view = viewOf(m.dom);
        act(() => view.dispatch(edit(view)));
        act(() => void m.uploads[0]?.place(LINK));
        await type('x');
        expect(m.handle.read()).toBe(`${LINK}${now}\n`);
      });

      describe('once another took out the paragraph it was in (#1067)', () => {
        /** Where `text` starts, the first found. */
        const at = (m: Mounted, text: string) => {
          let found = -1;
          viewOf(m.dom).state.doc.descendants((node, pos) => {
            const i = node.isText ? (node.text ?? '').indexOf(text) : -1;
            if (found < 0 && i >= 0) found = pos + i;
          });
          if (found < 0) throw new Error(`No text ${text}`);
          return found;
        };
        const take = async (m: Mounted, text: string) =>
          act(async () => {
            expect(await m.handle.take?.(text)).toBe(true);
          });

        it('puts a cursor in the nearest text, not on a rule', async () => {
          const m = await mount('Before\n\n---\n\nMine\n\n---\n\nAfter\n');
          m.dom.focus();
          const view = viewOf(m.dom);
          const end = at(m, 'Mine') + 4;
          act(() =>
            view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end))),
          );
          await take(m, 'Before\n\n---\n\n---\n\nAfter\n');
          expect(view.state.selection).toBeInstanceOf(TextSelection);
          await type('x');
          expect(m.handle.read()).toBe('Before\n\n---\n\n---\n\nxAfter\n');
        });

        it.each([
          // Typed with no text on the page: a paragraph of its own, the rule kept.
          ['no text yet', ['---\n'], 'x\n\n---\n'],
          // Once there's text again, in it, as a cursor whose text went goes.
          ['text again', ['---\n', '---\n\nAfter\n'], '---\n\nxAfter\n'],
        ])(
          'never selects a rule once the page has no text, with %s (#1116)',
          async (_how, texts, now) => {
            const m = await mount('Mine\n\n---\n');
            m.dom.focus();
            const view = viewOf(m.dom);
            const end = at(m, 'Mine') + 4;
            act(() =>
              view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end))),
            );
            for (const text of texts) await take(m, text);
            expect(view.state.selection).not.toBeInstanceOf(NodeSelection);
            // Drawn as a line between blocks while there's no text to put it in.
            const drawn = m.dom.querySelector('.ProseMirror-gapcursor');
            expect(drawn !== null, 'gap cursor drawn').toBe(texts.length === 1);
            await type('x');
            expect(m.handle.read()).toBe(now);
          },
        );

        /** `Mine\n\n---\n` with the cursor at the end of `Mine`, which another then takes out. */
        const noText = async () => {
          const m = await mount('Mine\n\n---\n');
          m.dom.focus();
          const view = viewOf(m.dom);
          const end = at(m, 'Mine') + 4;
          act(() =>
            view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end))),
          );
          return { m, view };
        };

        it('puts text composed with no text on the page in a paragraph of its own (#1116)', async () => {
          const { m, view } = await noText();
          await take(m, '---\n');
          // As an input method starts: the browser then composes into what's selected.
          const composing = new InputEvent('beforeinput', {
            inputType: 'insertCompositionText',
            data: 'n',
            bubbles: true,
            cancelable: true,
          });
          act(() => void m.dom.dispatchEvent(composing));
          const { selection, doc } = view.state;
          expect(selection).toBeInstanceOf(TextSelection);
          expect(selection.$from.parent.type.name).toBe('paragraph');
          expect(doc.child(1).type.name).toBe('hr');
        });

        it('puts long text pasted between blocks in the text that comes back there, not over the rule (#1116)', async () => {
          const { m } = await noText();
          await take(m, '---\n');
          const long = 'x'.repeat(1_100);
          paste(m, { 'text/plain': long });
          // Text brought in a quote's turn, the paste still checked.
          await take(m, '> ---\n\nAfter\n');
          await expect.poll(() => m.handle.read()).toBe(`> ---\n\n${long}After\n`);
        });

        it('leaves a place after a rule pasted between blocks, not the rule selected (#1116)', async () => {
          const { m } = await noText();
          await take(m, '---\n');
          paste(m, { 'text/plain': '---' });
          await type('x');
          expect(m.handle.read()).toBe('---\n\nx\n\n---\n');
        });

        it('puts long text pasted after files that finished first, with no text on the page, not over the rule (#1116)', async () => {
          const { m } = await noText();
          paste(m, {}, [bed()]);
          const long = 'x'.repeat(1_100);
          paste(m, { 'text/plain': long });
          // The files go in while the paste is still checked: a change of the person's own.
          await act(async () => {
            expect(await m.handle.take?.('---\n')).toBe(true);
            m.uploads[0]?.place(LINK);
          });
          await expect.poll(() => m.handle.read()).toBe(`${LINK}${long}\n\n---\n`);
        });

        it('gives back a place in text on undo, not the rule, once another brought text (#1116)', async () => {
          const { m, view } = await noText();
          await take(m, '---\n');
          await type('x');
          await take(m, '## Heading\n\nx\n\n---\n');
          act(() => void undo(view.state, view.dispatch));
          expect(view.state.selection).not.toBeInstanceOf(NodeSelection);
          await type('y');
          expect(m.handle.read()).toBe('## Headingy\n\n---\n');
        });

        it('puts the cursor after files that finished with no text on the page, not on the rule (#1116)', async () => {
          const { m } = await noText();
          paste(m, {}, [bed()]);
          await take(m, '---\n');
          act(() => void m.uploads[0]?.place(LINK));
          await type('x');
          expect(m.handle.read()).toBe(`${LINK}x\n\n---\n`);
        });

        it('keeps files pasted at a cursor with it, once the page had no text for a while (#1116)', async () => {
          const m = await mount('Mine\n\n---\n');
          m.dom.focus();
          const view = viewOf(m.dom);
          const end = at(m, 'Mine') + 4;
          act(() =>
            view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end))),
          );
          paste(m, {}, [bed()]);
          await take(m, '---\n');
          await take(m, '---\n\nAfter\n');
          act(() => void m.uploads[0]?.place(LINK));
          await type('x');
          expect(m.handle.read()).toBe(`---\n\n${LINK}xAfter\n`);
        });

        it.each([
          ['a cursor', false],
          ['a selection', true],
        ])(
          'puts long text pasted at %s before the rule, once another took out the last text, not over the rule (#1181)',
          async (_what, selected) => {
            const { m } = await noText();
            if (selected) select(m, 'Mine');
            const long = 'x'.repeat(1_100);
            paste(m, { 'text/plain': long });
            await take(m, '---\n');
            await expect.poll(() => m.handle.read()).toBe(`${long}\n\n---\n`);
          },
        );

        it.each([
          ['a cursor', false],
          ['a selection', true],
        ])(
          'puts long text pasted at %s where it was, once undo took out the last text, not over the rule (#1181)',
          async (_what, selected) => {
            const { m, view } = await noText();
            await take(m, '---\n');
            await type('Mine');
            expect(m.handle.read()).toBe('Mine\n\n---\n');
            if (selected) select(m, 'Mine');
            const long = 'x'.repeat(1_100);
            paste(m, { 'text/plain': long });
            act(() => void undo(view.state, view.dispatch));
            await expect.poll(() => m.handle.read()).toBe(`${long}\n\n---\n`);
          },
        );

        it('puts long text pasted between blocks where the cursor goes, as text comes back and changes (#1181)', async () => {
          const { m, view } = await noText();
          await take(m, '---\n');
          const long = 'x'.repeat(1_100);
          paste(m, { 'text/plain': long });
          await take(m, '---\n\nAfter\n');
          await take(m, '---\n\nBefore\n\nAfter\n');
          expect(view.state.selection.$from.parent.textContent).toBe('After');
          await expect.poll(() => m.handle.read()).toBe(`---\n\nBefore\n\n${long}After\n`);
        });

        it('gives back a place on undo, not the rule, once another left the page no text (#1176)', async () => {
          const { m, view } = await noText();
          await type('x');
          await take(m, '---\n');
          act(() => void undo(view.state, view.dispatch));
          expect(view.state.selection).not.toBeInstanceOf(NodeSelection);
          await type('y');
          expect(m.handle.read()).toBe('y\n\n---\n');
        });

        it('gives back a place on undo on the side of the rule a long paste waits, with no text on the page (#1176)', async () => {
          const m = await mount('---\n\nMine\n');
          m.dom.focus();
          const view = viewOf(m.dom);
          await typeAtEnd(m, 'x');
          await take(m, '---\n');
          const long = 'x'.repeat(1_100);
          paste(m, { 'text/plain': long });
          act(() => void undo(view.state, view.dispatch));
          // After the rule, where the cursor was and the paste waits.
          expect(view.state.selection.head).toBe(view.state.doc.content.size);
          await expect.poll(() => m.handle.read()).toBe(`---\n\n${long}\n`);
        });

        it('puts long text pasted at the cursor where undo puts the cursor back, with no text on the page (#1181)', async () => {
          const { m, view } = await noText();
          await take(m, '---\n');
          await type('x');
          const long = 'x'.repeat(1_100);
          paste(m, { 'text/plain': long });
          await take(m, '---\n\nAfter\n');
          await take(m, '---\n');
          act(() => void undo(view.state, view.dispatch));
          // Before the rule, where undo put the cursor, which the paste was at.
          expect(view.state.selection.head).toBe(0);
          await expect.poll(() => m.handle.read()).toBe(`${long}\n\n---\n`);
        });

        it('puts long text pasted over a selection across a rule where it was, once another left the page no text (#1181)', async () => {
          const m = await mount('Before\n\nFirst\n\n---\n\nPlan\n');
          m.dom.focus();
          const view = viewOf(m.dom);
          const [first, plan] = [at(m, 'First'), at(m, 'Plan') + 4];
          act(() =>
            view.dispatch(
              view.state.tr.setSelection(TextSelection.create(view.state.doc, first, plan)),
            ),
          );
          const long = 'x'.repeat(1_100);
          paste(m, { 'text/plain': long });
          await take(m, 'Before\n\n---\n');
          await take(m, '---\n');
          await expect.poll(() => m.handle.read()).toBe(`${long}\n\n---\n`);
        });

        it('puts long text pasted over a selection whose ends left text where the cursor goes, as the page loses its text (#1181)', async () => {
          const m = await mount('A\n\n---\n\nB\n\n---\n\nC\n');
          m.dom.focus();
          const view = viewOf(m.dom);
          const [end, b] = [at(m, 'A') + 1, at(m, 'B') + 1];
          act(() =>
            view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end, b))),
          );
          const long = 'x'.repeat(1_100);
          paste(m, { 'text/plain': long });
          await take(m, 'A\n\n---\n\nC\n');
          // None of its text left: a place at its start, after `A` (#1223).
          expect(view.state.selection.empty).toBe(true);
          expect(view.state.selection.$from.parent.textContent).toBe('A');
          await take(m, '---\n');
          // Before the rule, as the cursor is.
          expect(view.state.selection.head).toBe(0);
          await expect.poll(() => m.handle.read()).toBe(`${long}\n\n---\n`);
        });

        it('still selects a rule undo puts back, with no text on the page (#1176)', async () => {
          const m = await mount('Mine\n\n---\n\n---\n');
          m.dom.focus();
          const view = viewOf(m.dom);
          await take(m, '---\n\n---\n');
          act(() =>
            view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, 0))),
          );
          act(() => view.dispatch(view.state.tr.deleteSelection()));
          expect(m.handle.read()).toBe('---\n');
          act(() => void undo(view.state, view.dispatch));
          expect(m.handle.read()).toBe('---\n\n---\n');
          expect(view.state.selection).toBeInstanceOf(NodeSelection);
          expect(view.state.selection.from).toBe(0);
        });

        it('puts long text pasted over a selection whose start undo took out before what is left of it (#1181, #1308)', async () => {
          const m = await mount('```\ncode\n```\n\nAfter\n');
          m.dom.focus();
          const view = viewOf(m.dom);
          const end = at(m, 'code') + 4;
          act(() =>
            view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end))),
          );
          paste(m, {}, [bed()]);
          act(() => void m.uploads[0]?.place(LINK));
          expect(m.handle.read()).toBe(`\`\`\`\ncode\n\`\`\`\n\n${LINK}\n\nAfter\n`);
          // From before the files to the end of `After`.
          const { doc } = view.state;
          const start = doc.child(0).nodeSize + 1;
          act(() =>
            view.dispatch(
              view.state.tr.setSelection(TextSelection.create(doc, start, doc.content.size - 1)),
            ),
          );
          const long = 'x'.repeat(1_100);
          paste(m, { 'text/plain': long });
          act(() => void undo(view.state, view.dispatch));
          await expect.poll(() => m.handle.read()).toBe(`\`\`\`\ncode\n\`\`\`\n\n${long}After\n`);
        });

        it('puts long text pasted over a selection across a rule where it was, not over theirs', async () => {
          const m = await mount('Before\n\nFirst\n\n---\n\nPlan\n');
          m.dom.focus();
          const view = viewOf(m.dom);
          const [first, plan] = [at(m, 'First'), at(m, 'Plan') + 4];
          act(() =>
            view.dispatch(
              view.state.tr.setSelection(TextSelection.create(view.state.doc, first, plan)),
            ),
          );
          const long = 'x'.repeat(1_100);
          paste(m, { 'text/plain': long });
          await take(m, 'Before\n\n---\n\nNew Plan\n');
          await expect.poll(() => m.handle.read()).toContain(long);
          expect(m.handle.read()).toContain('New Plan');
          expect(m.handle.read()).toContain('---');
        });

        it('keeps files pasted at a cursor with it, in the nearest text', async () => {
          const m = await mount('Before\n\n---\n\nMine\n\n---\n\nAfter\n');
          m.dom.focus();
          const view = viewOf(m.dom);
          const end = at(m, 'Mine') + 4;
          act(() =>
            view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end))),
          );
          paste(m, {}, [bed()]);
          await take(m, 'Before\n\n---\n\n---\n\nAfter\n');
          act(() => void m.uploads[0]?.place(LINK));
          await type('x');
          expect(m.handle.read()).toBe(`Before\n\n---\n\n---\n\n${LINK}xAfter\n`);
        });

        it.each([
          ['code', '```\nAfter\n```\n', `\`\`\`\nAfter\n\`\`\`\n\n${LINK}x\n`],
          ['a rule', '---\n\nAfter\n', `---\n\n${LINK}xAfter\n`],
          ['a heading', '# After\n', `# ${LINK}xAfter\n`],
        ])(
          'keeps files over a selection and the cursor together before %s',
          async (_what, rest, now) => {
            const m = await mount(`Before\n\nSelected\n\n${rest}`);
            m.dom.focus();
            select(m, 'Selected');
            paste(m, {}, [bed()]);
            await take(m, `Before\n\n${rest}`);
            act(() => void m.uploads[0]?.place(LINK));
            await type('x');
            expect(m.handle.read()).toBe(`Before\n\n${now}`);
          },
        );

        it.each([
          ['no text left', 'Mine\n\n---\n\nYours\n', '---\n', 'y\n\n---\n'],
          // Only the end of the paragraph it starts in left, no text of it.
          [
            'its first paragraph cut short',
            'Mine\n\n---\n\nYours\n',
            'Mi\n\n---\n',
            'Miy\n\n---\n',
          ],
          [
            'text left before it',
            'Before\n\nMine\n\n---\n\nYours\n',
            'Before\n\n---\n',
            'Beforey\n\n---\n',
          ],
        ])(
          'leaves a place, not the rule, once another took out the text of a selection across it, with %s (#1223)',
          async (_how, body, theirs, now) => {
            const m = await mount(body);
            m.dom.focus();
            const view = viewOf(m.dom);
            const [from, to] = [at(m, 'Mine') + 2, at(m, 'Yours') + 2];
            act(() =>
              view.dispatch(
                view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)),
              ),
            );
            await take(m, theirs);
            expect(view.state.selection).not.toBeInstanceOf(NodeSelection);
            await type('y');
            expect(m.handle.read()).toBe(now);
          },
        );

        describe('over the whole page (#1222)', () => {
          const all = async (body: string) => {
            const m = await mount(body);
            m.dom.focus();
            const view = viewOf(m.dom);
            act(() => view.dispatch(view.state.tr.setSelection(new AllSelection(view.state.doc))));
            return { m, view };
          };
          const long = 'x'.repeat(1_100);

          it.each([
            // All of it replaced: before what they put in.
            ['put in place of it', 'Mine\n', '---\n', `${long}\n\n---\n`],
            // Put in after it: in place of what was selected, theirs kept.
            ['put in after it', 'Mine\n', 'Mine\n\nTheirs\n', `${long}\n\nTheirs\n`],
            ['put in before it', 'Mine\n', 'Theirs\n\nMine\n', `Theirs\n\n${long}\n`],
            // Changed inside: which part is whose can't be told, so at its start.
            [
              'changed inside',
              'Mine\n\nAnd more\n',
              'Mine\n\nAnd so more\n',
              `${long}Mine\n\nAnd so more\n`,
            ],
          ])('keeps what another %s while a long paste waits', async (_how, body, theirs, now) => {
            const { m } = await all(body);
            paste(m, { 'text/plain': long });
            await take(m, theirs);
            await expect.poll(() => m.handle.read()).toBe(now);
          });

          it('keeps what another put in after it from what the person types next', async () => {
            const { m, view } = await all('Mine\n');
            await take(m, 'Mine\n\nTheirs\n');
            expect(view.state.selection).not.toBeInstanceOf(AllSelection);
            await type('y');
            expect(m.handle.read()).toBe('y\n\nTheirs\n');
          });

          it('keeps what another put in after its text all went, a long paste waiting', async () => {
            const { m } = await all('```\nMine\n```\n\nMore\n\n---\n');
            paste(m, { 'text/plain': long });
            await take(m, '```\n```\n\n---\n\nTheirs\n');
            await expect.poll(() => m.handle.read()).toContain(long);
            expect(m.handle.read()).toMatch(/---\n\nTheirs\n$/);
          });

          it('keeps a quote another put inside another, typed over', async () => {
            const { m, view } = await all('> A\n\n> B\n\nC\n');
            await take(m, '> A\n>\n> > B\n');
            expect(view.state.selection).not.toBeInstanceOf(AllSelection);
            await type('y');
            expect(m.handle.read()).toContain('> > ');
          });

          it('leaves a cursor at its start once another put in a character made of halves of two', async () => {
            const { m, view } = await all('😀🤔\n');
            await take(m, '🔔\n');
            expect(view.state.selection).not.toBeInstanceOf(AllSelection);
            await type('y');
            expect(m.handle.read()).toBe('y🔔\n');
          });

          it('leaves a cursor at its start once another split a link of it in two (#1066)', async () => {
            const m = await mount('[ABC](https://a.test/)\n');
            m.dom.focus();
            const view = viewOf(m.dom);
            act(() =>
              view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 2))),
            );
            await type('BCA');
            expect(m.handle.read()).toBe('[ABCABC](https://a.test/)\n');
            act(() => view.dispatch(view.state.tr.setSelection(new AllSelection(view.state.doc))));
            await take(m, '[ABC](https://a.test/)[ABC](https://a.test/)\n');
            expect(view.state.selection).not.toBeInstanceOf(AllSelection);
            await type('y');
            expect(m.handle.read()).toContain('[ABC](https://a.test/)[ABC](https://a.test/)');
          });

          it('leaves a cursor at its start once another put in another copy of its text', async () => {
            const { m, view } = await all('Mine\n');
            await take(m, 'Mine and Mine\n');
            expect(view.state.selection.empty).toBe(true);
            await type('y');
            expect(m.handle.read()).toBe('yMine and Mine\n');
          });

          it.each([
            ['a paragraph', 'Mine\n\nMore\n', 'Mine\n'],
            // Two joined, after a block left as it was.
            ['all after a word', '---\n\nMine\n\nMore\n', '---\n\nMin\n'],
            ['the space between two links', '---\n\n[A](a) [B](b)\n', '---\n\n[A](a)[B](b)\n'],
          ])(
            'still selects the whole page once another only took out %s',
            async (_what, body, theirs) => {
              const { m, view } = await all(body);
              await take(m, theirs);
              expect(view.state.selection).toBeInstanceOf(AllSelection);
              await type('y');
              expect(m.handle.read()).toBe('y\n');
            },
          );
        });

        describe('undone, once another put a paragraph in beside it (#1168)', () => {
          it.each([
            // Files put in between blocks, as a paragraph of their own.
            [
              'between blocks',
              'Mine\n\n---\n',
              '---\n',
              (link: string) => `After\n\n${link}\n\n---\n`,
              'After\n\n---\n',
            ],
            // Files put in after code, as a paragraph of their own (#1055).
            [
              'after code',
              '```\ncode\n```\n',
              null,
              (link: string) => `\`\`\`\ncode\n\`\`\`\n\nAfter\n\n${link}\n`,
              '```\ncode\n```\n\nAfter\n',
            ],
          ])('keeps it, with files put in %s', async (_where, body, first, theirs, now) => {
            const m = await mount(body);
            m.dom.focus();
            const view = viewOf(m.dom);
            const end = body.startsWith('```') ? at(m, 'code') + 4 : at(m, 'Mine') + 4;
            act(() =>
              view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end))),
            );
            if (first) await take(m, first);
            paste(m, {}, [bed()]);
            act(() => void m.uploads[0]?.place(LINK));
            await take(m, theirs(LINK));
            act(() => void undo(view.state, view.dispatch));
            expect(m.handle.read()).toBe(now);
          });

          it('keeps one put in before a paragraph the person typed, that starts alike', async () => {
            const { m, view } = await noText();
            await take(m, '---\n');
            await type('Mine');
            expect(m.handle.read()).toBe('Mine\n\n---\n');
            await take(m, 'Meeting\n\nMine\n\n---\n');
            act(() => void undo(view.state, view.dispatch));
            expect(m.handle.read()).toBe('Meeting\n\n---\n');
          });

          it.each([
            ['a paragraph', 'foobar\n', 'foo\n\nnew\n\nbar\n', 'foonew\n\nbar\n'],
            ['a list item', '- foobar\n', '- foo\n- new\n- bar\n', '- foonew\n- bar\n'],
          ])(
            'keeps one put in between the halves of %s split by Enter',
            async (_what, body, theirs, now) => {
              const m = await mount(body);
              m.dom.focus();
              const view = viewOf(m.dom);
              const split = at(m, 'bar');
              act(() =>
                view.dispatch(
                  view.state.tr.setSelection(TextSelection.create(view.state.doc, split)),
                ),
              );
              await userEvent.keyboard('{Enter}');
              await take(m, theirs);
              act(() => void undo(view.state, view.dispatch));
              expect(m.handle.read()).toBe(now);
            },
          );

          it('keeps one put in where the person took out a rule they pasted', async () => {
            const m = await mount('abc\n\nMine\n');
            m.dom.focus();
            const view = viewOf(m.dom);
            const place = (at: number) =>
              act(() =>
                view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at))),
              );
            // `Mi` taken out and put back by undo, a step undo can redo.
            const mine = at(m, 'Mine');
            act(() =>
              view.dispatch(
                view.state.tr.setSelection(TextSelection.create(view.state.doc, mine, mine + 2)),
              ),
            );
            act(() => view.dispatch(view.state.tr.deleteSelection()));
            act(() => void undo(view.state, view.dispatch));
            place(at(m, 'abc') + 3);
            paste(m, { 'text/plain': '***' });
            act(() => view.dispatch(closeHistory(view.state.tr)));
            place(at(m, 'Mine'));
            // The first selects the rule, the second takes it out.
            await userEvent.keyboard('{Backspace}{Backspace}');
            expect(m.handle.read()).toBe('abc\n\nMine\n');
            await take(m, 'abc\n\nMeeting\n\nMine\n');
            // The rule back, then gone with the paste: theirs stays.
            act(() => void undo(view.state, view.dispatch));
            act(() => void undo(view.state, view.dispatch));
            expect(m.handle.read()).toBe('abc\n\nMeeting\n\nMine\n');
          });

          it('keeps one put in between a rule pasted and the text after it', async () => {
            const m = await mount('foobar\n');
            m.dom.focus();
            const view = viewOf(m.dom);
            const split = at(m, 'bar');
            act(() =>
              view.dispatch(
                view.state.tr.setSelection(TextSelection.create(view.state.doc, split)),
              ),
            );
            paste(m, { 'text/plain': '***' });
            expect(m.handle.read()).toBe('foo\n\n***\n\nbar\n');
            await take(m, 'foo\n\n***\n\nnew\n\nbar\n');
            act(() => void undo(view.state, view.dispatch));
            expect(m.handle.read()).toBe('foonew\n\nbar\n');
          });
        });

        describe('undone, once the page was given text over what they changed (#1822)', () => {
          const LONG = `Long ${'words '.repeat(300)}end.`;
          const selected = (m: Mounted, from: number, to = from) =>
            act(() => {
              const view = viewOf(m.dom);
              view.dispatch(
                view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)),
              );
            });
          const back = (m: Mounted, command = undo) =>
            act(() => void command(viewOf(m.dom).state, viewOf(m.dom).dispatch));
          const open = async (body: string) => {
            const m = await mount(body);
            m.dom.focus();
            return m;
          };

          it.each([
            ['typed over', 'other'],
            ['took out', '{Backspace}'],
          ])('keeps a paragraph whose words they %s', async (_what, keys) => {
            const m = await open('Start one\n\nEnd\n');
            const from = at(m, 'Start one') + (keys === 'other' ? 0 : 6);
            selected(m, from, at(m, 'Start one') + 9);
            await userEvent.keyboard(keys);
            const given = `Start one given\n\n${LONG}\n\nEnd\n`;
            act(() => m.handle.replace(given));
            await expect.poll(() => m.handle.read()).toBe(given);
            back(m);
            expect(m.handle.read()).toBe(given);
            back(m, redo);
            expect(m.handle.read()).toBe(given);
          });

          it.each([
            ['a heading', '## Given'],
            ['a list', '- given\n- more'],
          ])('keeps %s given right after a paragraph they ended', async (_what, block) => {
            const m = await open('Start\n\nEnd\n');
            selected(m, at(m, 'Start') + 5);
            await userEvent.keyboard('{Enter}');
            const given = `Start\n\n${block}\n\n${LONG}\n\nEnd\n`;
            act(() => m.handle.replace(given));
            await expect.poll(() => m.handle.read()).toBe(given);
            back(m);
            expect(m.handle.read()).toBe(given);
          });

          it('gives back what they took out beside what was given, where that lacks it', async () => {
            const m = await open('One mine\n\nTwo mine\n\nEnd\n');
            selected(m, at(m, 'One mine'), at(m, 'Two mine') + 8);
            await type('typed words');
            await take(m, 'typed given words\n\nEnd\n');
            back(m);
            const now = m.handle.read()!;
            expect(now).toContain('given');
            expect(now).toContain('One mine\n\nTwo mine\n');
          });

          it('keeps what was given once they took it out and put it back', async () => {
            const m = await open('Start\n\nEnd\n');
            selected(m, at(m, 'Start') + 5);
            await type(' typed words');
            await take(m, 'Start typed given words\n\nEnd\n');
            act(() => viewOf(m.dom).dispatch(closeHistory(viewOf(m.dom).state.tr)));
            const from = at(m, 'typed given words') + 6;
            selected(m, from, from + 6);
            await userEvent.keyboard('{Backspace}');
            expect(m.handle.read()).toBe('Start typed words\n\nEnd\n');
            back(m);
            expect(m.handle.read()).toBe('Start typed given words\n\nEnd\n');
            back(m);
            expect(m.handle.read()).toContain('given');
          });

          it('undoes what they wrote and took out in a paragraph given before', async () => {
            const m = await open('End\n');
            await take(m, 'Given words\n\nEnd\n');
            selected(m, at(m, 'Given words') + 11);
            await type(' typed');
            expect(m.handle.read()).toBe('Given words typed\n\nEnd\n');
            back(m);
            expect(m.handle.read()).toBe('Given words\n\nEnd\n');
            selected(m, at(m, 'Given words') + 5, at(m, 'Given words') + 11);
            await userEvent.keyboard('{Backspace}');
            expect(m.handle.read()).toBe('Given\n\nEnd\n');
            back(m);
            expect(m.handle.read()).toBe('Given words\n\nEnd\n');
          });
        });

        it('keeps files over a selection and the cursor together at the end of the page', async () => {
          const m = await mount('Before\n\nSelected\n');
          m.dom.focus();
          select(m, 'Selected');
          paste(m, {}, [bed()]);
          await take(m, 'Before\n');
          act(() => void m.uploads[0]?.place(LINK));
          await type('x');
          expect(m.handle.read()).toBe(`Before${LINK}x\n`);
        });
      });
    });

    it('says files had nowhere to go once the editor has gone', async () => {
      const m = await mount('Before\n');
      await typeAtEnd(m, '');
      const file = new File([PNG], 'bed.png', { type: 'image/png' });
      paste(m, {}, [file]);
      paste(m, {}, [file]);
      let placed: boolean | undefined;
      act(() => void (placed = m.uploads[0]?.place('![bed.png](attachment:a1)')));
      expect(placed).toBe(true);
      m.unmount();
      expect(m.uploads[1]?.place('![bed.png](attachment:a1)')).toBe(false);
    });
  });
});

describe('link completion', () => {
  const options = () => [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent);
  const shown = () => {
    const box = document.querySelector('[role="listbox"]');
    return box !== null && !box.classList.contains('invisible');
  };
  // Another page's headings as `offer` gives them, each ask counted, and
  // cheap to look up, as the phone's are in its index (#1355), or not.
  const asking = (offer: () => Promise<string[]> | string[], cheap: boolean) => {
    const asked = { count: 0 };
    headingsOf = async () => (asked.count++, offer());
    if (cheap) links.headingsNow = () => null;
    return asked;
  };
  afterEach(() => {
    headingsOf = async () => [];
    delete links.headingsNow;
  });

  // As on the phone, where they wait for the app's index (#1355).
  it('takes the pages listed away once a heading is typed, while its headings are found', async () => {
    let found: (headings: string[]) => void = () => {};
    asking(() => new Promise((resolve) => (found = resolve)), true);
    try {
      const m = await mount('Go');
      await typeAtEnd(m, ' [[Pla');
      await expect.poll(options).toContain('Plan');
      await type('n#');
      await expect.poll(options).toEqual([]);
      // Enter writes no page in place of the heading being typed.
      await userEvent.keyboard('{Enter}');
      await expect.poll(() => m.handle.read()).toContain('Plan#');
      expect(m.handle.read()).not.toContain('[[Plan]]');
    } finally {
      found([]);
    }
  });

  it('keeps a link’s headings, asked once, while its heading is typed, when they take a read', async () => {
    const asked = asking(() => ['Dates', 'Days'], false);
    const m = await mount('Go');
    await typeAtEnd(m, ' [[Plan#');
    await expect.poll(options).toEqual(['Dates', 'Days']);
    await type('Dat');
    await expect.poll(options).toEqual(['Dates']);
    expect(asked.count).toBe(1);
  });

  describe('with headings cheap to look up', () => {
    // Each answer the next of `offers`, then the last again.
    const offering = (...offers: string[][]) =>
      asking(() => (offers.length > 1 ? offers.shift() : offers[0]) ?? [], true);

    it('asks for a link’s headings again as each character is typed', async () => {
      const asked = offering(['Dates', 'Days'], ['Dates', 'Days'], ['Days']);
      const m = await mount('Go');
      await typeAtEnd(m, ' [[Plan#');
      await expect.poll(options).toEqual(['Dates', 'Days']);
      await type('D');
      await expect.poll(() => asked.count).toBe(2);
      // Dates was taken away while the list was open: the next character
      // typed offers only what the page has now.
      await type('a');
      await expect.poll(options).toEqual(['Days']);
      expect(asked.count).toBe(3);
    });

    it('offers none of a link’s old headings after its list closed as the editor lost focus', async () => {
      offering(['Dates'], ['Times']);
      const m = await mount('Go');
      await typeAtEnd(m, ' [[Plan#');
      await expect.poll(options).toEqual(['Dates']);
      m.dom.blur();
      await expect.poll(options).toEqual([]);
      m.dom.focus();
      await type('T');
      await expect.poll(options).toEqual(['Times']);
    });

    it('offers none of a link’s old headings after its list closed as nothing matched', async () => {
      offering(['Dates'], ['Dates'], ['Times']);
      const m = await mount('Go');
      await typeAtEnd(m, ' [[Plan#');
      await expect.poll(options).toEqual(['Dates']);
      await type('x');
      await expect.poll(options).toEqual([]);
      await userEvent.keyboard('{Backspace}');
      await expect.poll(options).toEqual(['Times']);
    });

    it('offers none of a link’s old headings after its list hid as the editor scrolled', async () => {
      offering(['Dates', 'Times'], ['Times']);
      const m = await mount('Go');
      await typeAtEnd(m, ' [[Plan#');
      await expect.poll(options).toEqual(['Dates', 'Times']);
      await expect.poll(shown).toBe(true);
      // Hidden, as on main, until typing brings it back.
      act(() => void m.dom.dispatchEvent(new Event('scroll')));
      await expect.poll(shown).toBe(false);
      await type('T');
      await expect.poll(options).toEqual(['Times']);
      await expect.poll(shown).toBe(true);
    });

    it('offers none of a link’s old headings once its `#` is typed again', async () => {
      offering(['Dates'], ['Times']);
      const m = await mount('Go');
      await typeAtEnd(m, ' [[Plan#');
      await expect.poll(options).toEqual(['Dates']);
      await userEvent.keyboard('{Backspace}');
      await type('#');
      await expect.poll(options).toEqual(['Times']);
    });
  });

  it('takes no old heading while a link’s headings are looked up again', async () => {
    let found: (headings: string[]) => void = () => {};
    let asks = 0;
    asking(() => (asks++ === 0 ? ['Dates'] : new Promise((resolve) => (found = resolve))), true);
    try {
      const m = await mount('Go');
      await typeAtEnd(m, ' [[Plan#');
      await expect.poll(options).toEqual(['Dates']);
      // The page's headings changed, and are still being read.
      await type('T');
      await expect.poll(options).toEqual([]);
      found(['Times']);
      await expect.poll(options).toEqual(['Times']);
      await type('i');
      // Enter, while they're looked up again, takes none of them.
      await userEvent.keyboard('{Enter}');
      expect(m.handle.read()).not.toContain('Times]]');
    } finally {
      found([]);
    }
  });

  it('works out nothing as the editor changes while it hasn’t focus', async () => {
    const asked = asking(() => ['Dates'], true);
    const m = await mount('Go');
    await typeAtEnd(m, ' [[Plan#');
    await expect.poll(options).toEqual(['Dates']);
    m.dom.blur();
    await expect.poll(options).toEqual([]);
    const before = asked.count;
    // As the index changing redraws what the editor shows.
    const view = viewOf(m.dom);
    act(() => view.dispatch(view.state.tr.setMeta('redraw', true)));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(options()).toEqual([]);
    expect(asked.count).toBe(before);
  });

  it('gives the next link its list after the person closed one, the editor changed while it hadn’t focus', async () => {
    asking(() => ['Dates'], true);
    const m = await mount('Go');
    await typeAtEnd(m, ' [[Plan#');
    await expect.poll(options).toEqual(['Dates']);
    await userEvent.keyboard('{Escape}');
    await expect.poll(options).toEqual([]);
    m.dom.blur();
    // As Find selects a match, then replaces it.
    const view = viewOf(m.dom);
    act(() => view.dispatch(view.state.tr.setSelection(new AllSelection(view.state.doc))));
    await typeAtEnd(m, 'D');
    await expect.poll(options).toEqual(['Dates']);
  });

  it('offers a link’s headings again after Escape once nothing matched', async () => {
    asking(() => ['Dates'], false);
    const m = await mount('Go');
    await typeAtEnd(m, ' [[Plan#z');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(options()).toEqual([]);
    await userEvent.keyboard('{Escape}');
    await userEvent.keyboard('{Backspace}');
    await expect.poll(options).toEqual(['Dates']);
  });

  it('opens no list as the links change while the editor hasn’t focus', async () => {
    const asked = asking(() => ['Dates'], true);
    const m = await mount('Go');
    await typeAtEnd(m, ' [[Plan#');
    await expect.poll(options).toEqual(['Dates']);
    m.dom.blur();
    await expect.poll(options).toEqual([]);
    const before = asked.count;
    await m.relink();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(options()).toEqual([]);
    expect(asked.count).toBe(before);
  });

  it('closes another link’s list at once as the cursor moves to a link still finding its own', async () => {
    let found: (headings: string[]) => void = () => {};
    let asks = 0;
    // The link typed has them at once; the other link's are still found.
    asking(() => (asks++ === 0 ? ['Dates'] : new Promise((resolve) => (found = resolve))), true);
    try {
      const m = await mount('[[Plan#\n\nGo');
      await typeAtEnd(m, ' [[Plan#');
      await expect.poll(options).toEqual(['Dates']);
      const view = viewOf(m.dom);
      const end = view.state.doc.firstChild!.nodeSize - 1;
      act(() =>
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end))),
      );
      await expect.poll(options).toEqual([]);
      expect(asks).toBe(2);
      await userEvent.keyboard('{Escape}');
      // Escaped: not shown once its headings are found.
      found(['Late']);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(options()).toEqual([]);
      expect(m.handle.read()).not.toContain('Dates]]');
    } finally {
      found([]);
    }
  });
});

describe('Shift+Enter', () => {
  const shiftEnter = () => userEvent.keyboard('{Shift>}{Enter}{/Shift}');

  /** Put the cursor just after the first `text` in `m`'s document. */
  const cursorAfter = (m: Mounted, text: string) => {
    const view = viewOf(m.dom);
    let at = -1;
    view.state.doc.descendants((node, pos) => {
      const found = node.isText ? (node.text ?? '').indexOf(text) : -1;
      if (at < 0 && found >= 0) at = pos + found + text.length;
    });
    if (at < 0) throw new Error(`No text ${text}`);
    act(() => view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at))));
  };

  it.each([
    ['a paragraph', 'One\n', 'One\\\ntwo\n'],
    ['a list item', '- One\n', '- One\\\n  two\n'],
    ['a numbered item', '1. One\n', '1. One\\\n   two\n'],
    ['a task', '- [ ] One\n', '- [ ] One\\\n  two\n'],
    ['a quote', '> One\n', '> One\\\n> two\n'],
    ['an alert', '> [!NOTE]\n> One\n', '> [!NOTE]\n> One\\\n> two\n'],
    ['a list in a quote', '> - One\n', '> - One\\\n>   two\n'],
    // Formatting stops at the line's end, as Milkdown's own Shift+Enter leaves it.
    ['bold', '**One**\n', '**One**\\\ntwo\n'],
    ['a link', '[One](https://example.com)\n', '[One](https://example.com)\\\ntwo\n'],
  ])('puts a line break in %s, written as a backslash', async (_, body, written) => {
    const m = await mount(body);
    await typeAtEnd(m, '');
    await shiftEnter();
    await type('two');
    await expect.poll(() => m.handle.read()).toBe(written);
    expect(m.unfaithful).toEqual([]);
    // The next line is in the same block, right under the last.
    expect(m.dom.querySelectorAll('br:not(.ProseMirror-trailingBreak)')).toHaveLength(1);
    // Written a block at a time, as whole, and read as it shows.
    const doc = viewOf(m.dom).state.doc;
    expect(new Writer(await transformer()).write(doc)).toEqual({
      markdown: written,
      faithful: true,
    });
  });

  it('puts a line break at the start of an alert’s body, which the reader shows too', async () => {
    // The reader took it out with the marker's own line break (#892).
    const m = await mount('> [!NOTE]\n> One\n');
    await typeAtEnd(m, '');
    cursorAfter(m, 'One');
    act(() => {
      const view = viewOf(m.dom);
      const at = view.state.selection.from - 3;
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at)));
    });
    await shiftEnter();
    await expect.poll(() => m.handle.read()).toBe('> [!NOTE]\n> \\\n> One\n');
    expect(m.unfaithful).toEqual([]);
    // The editor shows the line between the marker and `One`, as a break of its own.
    const breaks = m.dom.querySelectorAll(
      '.markdown-alert br:not(.ProseMirror-trailingBreak):not(.markdown-alert-break)',
    );
    expect(breaks).toHaveLength(1);
    expect(breaks[0]?.nextSibling?.textContent).toBe('One');
    // And so does the reader, the marker gone.
    const [alert] = readBody(m.handle.read()).children;
    expect(alert?.type === 'blockquote' && alert.children[0]).toMatchObject({
      type: 'paragraph',
      children: [{ type: 'break' }, { type: 'text', value: 'One' }],
    });
  });

  it('leaves Enter starting a new paragraph', async () => {
    const m = await mount('One\n');
    await typeAtEnd(m, '');
    await userEvent.keyboard('{Enter}');
    await type('two');
    await expect.poll(() => m.handle.read()).toBe('One\n\ntwo\n');
  });

  it('starts a new line in code, and does nothing in a heading or a table cell', async () => {
    for (const [body, written] of [
      ['```\nOne\n```\n', '```\nOne\ntwo\n```\n'],
      ['# One\n', '# Onetwo\n'],
      ['### One\n', '### Onetwo\n'],
      ['| a |\n| - |\n| One |\n', '| a      |\n| ------ |\n| Onetwo |\n'],
    ] as const) {
      const m = await mount(body);
      await typeAtEnd(m, '');
      await shiftEnter();
      await type('two');
      await expect.poll(() => m.handle.read(), { message: body }).toBe(written);
      expect(m.unfaithful, body).toEqual([]);
      m.unmount();
    }
  });

  it('puts in one line break each time, wherever the block’s last one is', async () => {
    const m = await mount('One\n');
    await typeAtEnd(m, '');
    // Two at the end leave an empty line before what's typed next.
    await shiftEnter();
    await shiftEnter();
    await type('two');
    await expect.poll(() => m.handle.read()).toBe('One\\\n\\\ntwo\n');
    // With the block ending in one, a break elsewhere is just a break.
    await shiftEnter();
    cursorAfter(m, 'O');
    await shiftEnter();
    await type('X');
    await expect.poll(() => m.handle.read()).toBe('O\\\nXne\\\n\\\ntwo\n');
    expect(m.unfaithful).toEqual([]);
  });

  it('writes the line breaks a block ends with as nothing, as they show', async () => {
    const t = await transformer();
    const { schema } = t.parse('x').type;
    const lineBreak = () => schema.node('hardbreak');
    const strong = schema.marks['strong']?.create();
    for (const ending of [1, 2, 3]) {
      const doc = schema.topNodeType.create(null, [
        schema.node('paragraph', null, [
          schema.text('One', strong ? [strong] : []),
          ...Array.from({ length: ending }, lineBreak),
        ]),
        schema.node('paragraph', null, schema.text('Next')),
      ]);
      expect(t.serialize(doc), String(ending)).toBe('**One**\n\nNext\n');
      expect(new Writer(t).write(doc), String(ending)).toEqual({
        markdown: '**One**\n\nNext\n',
        faithful: true,
      });
    }
    const m = await mount('One\n\nNext\n');
    cursorAfter(m, 'One');
    await typeAtEnd(m, '');
    cursorAfter(m, 'One');
    await shiftEnter();
    await shiftEnter();
    await expect.poll(() => m.changes.length).toBeGreaterThan(0);
    expect(m.handle.read()).toBe('One\n\nNext\n');
    expect(m.unfaithful).toEqual([]);
  });

  it('is named in the text style menu, which has no control for it', async () => {
    const m = await mount('One\n');
    const trigger = document.querySelector<HTMLElement>('[aria-label^="Text style"]');
    if (!trigger) throw new Error('No text style menu');
    await userEvent.click(trigger);
    await expect.poll(() => document.querySelector('[role="menu"]')).not.toBeNull();
    const note = [...document.querySelectorAll<HTMLElement>('[role="menu"] div')].find(
      // ⇧↩ on a Mac.
      (each) => /^Line break(Shift\+Enter|⇧↩)$/.test(each.textContent ?? ''),
    );
    expect(note).toBeDefined();
    expect(note?.closest('[role^="menuitem"]')).toBeNull();
    await userEvent.keyboard('{Escape}');
    expect(m.changes).toEqual([]);
  });

  it('keeps two spaces as a page’s line breaks where it isn’t edited', async () => {
    const m = await mount('a  \nb\n\nOne  \nc\n');
    await typeAtEnd(m, '');
    await shiftEnter();
    await type('d');
    // The edited block is written anew, its breaks as backslashes.
    await expect.poll(() => m.handle.read()).toBe('a  \nb\n\nOne\\\nc\\\nd\n');
    expect(m.unfaithful).toEqual([]);
  });
});

describe('math and an input method (#875)', () => {
  // The Enter that ends an IME's composition is the IME's: Safari sends it
  // with `isComposing` false, and key code 229.
  const COMPOSED = [{ isComposing: true }, { keyCode: 229 }];
  const enter = (target: Element, init: KeyboardEventInit) =>
    act(() => {
      target.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init }),
      );
    });
  const field = () => document.querySelector<HTMLTextAreaElement>('textarea.math-source');

  it('keeps its TeX open on the Enter that ends a composition, and puts it in on the next', async () => {
    for (const [body, done, written] of [
      ['A $x$ b\n', {}, 'A $x\\text{日本}$ b\n'],
      ['$$\nx\n$$\n', { ctrlKey: true }, '$$\nx\\text{日本}\n$$\n'],
    ] as const) {
      const m = await mount(body);
      const math = m.dom.querySelector('.math-editable');
      if (!math) throw new Error('No math');
      act(() => void math.dispatchEvent(new MouseEvent('click', { bubbles: true })));
      await expect.poll(field).not.toBeNull();
      const tex = field();
      if (!tex) throw new Error('No TeX field');
      act(() => {
        tex.value += '\\text{日本}';
        tex.dispatchEvent(new Event('input', { bubbles: true }));
      });
      for (const composed of COMPOSED) {
        enter(tex, { ...done, ...composed });
        expect(tex.isConnected, body).toBe(true);
      }
      expect(m.changes, body).toEqual([]);
      enter(tex, done);
      expect(tex.isConnected, body).toBe(false);
      await expect.poll(() => m.handle.read(), { message: body }).toBe(written);
      m.unmount();
    }
  });
});

describe('Find on page in the visual surface', () => {
  const finding = (m: Mounted) => {
    const found: Found[] = [];
    const findable = m.handle.findable;
    if (!findable) throw new Error('The visual surface finds nothing');
    const session = findable.open((f) => found.push(f));
    return { session, last: () => found.at(-1) };
  };
  const selected = (m: Mounted) => {
    const { state } = viewOf(m.dom);
    return state.doc.textBetween(state.selection.from, state.selection.to);
  };
  const marked = (m: Mounted) =>
    [...m.dom.querySelectorAll('.find-match')].map((span) => span.textContent);

  it('marks every match in the text shown, across formatting but not from block to block', async () => {
    const m = await mount('Plant **tom**atoes.\n\n- Tomatoes\n- in [[Plan]] tomato\n\n`tomato`\n');
    const { session, last } = finding(m);
    act(() => session.search({ text: 'tomato', matchCase: false }));
    expect(last()).toEqual({ count: 4, current: 0 });
    expect(selected(m)).toBe('tomato');
    expect(marked(m).join('|')).toBe('tom|ato|Tomato|tomato|tomato');
    act(() => session.search({ text: 'atoes. Tomatoes', matchCase: false }));
    expect(last()?.count).toBe(0);
    act(() => session.search({ text: 'Tomato', matchCase: true }));
    expect(last()).toEqual({ count: 1, current: 0 });
    act(() => session.step(-1));
    expect(last()).toEqual({ count: 1, current: 0 });
    act(() => session.end());
    expect(marked(m)).toEqual([]);
    // Finding is no edit.
    expect(m.handle.read()).toBe(
      'Plant **tom**atoes.\n\n- Tomatoes\n- in [[Plan]] tomato\n\n`tomato`\n',
    );
  });

  it('replaces the current match and goes on to the next, and every match as one edit', async () => {
    const text = 'A cat, a **cat**.\n\nThe cat.\n';
    const m = await mount(text);
    const { session, last } = finding(m);
    act(() => session.search({ text: 'cat', matchCase: false }));
    act(() => session.replace('dog'));
    expect(m.handle.read()).toBe('A dog, a **cat**.\n\nThe cat.\n');
    expect(last()).toEqual({ count: 2, current: 0 });
    expect(selected(m)).toBe('cat');
    let count = 0;
    act(() => void (count = session.replaceAll('hen')));
    expect(count).toBe(2);
    expect(m.handle.read()).toBe('A dog, a **hen**.\n\nThe hen.\n');
    const view = viewOf(m.dom);
    act(() => void undo(view.state, view.dispatch));
    expect(m.handle.read()).toBe('A dog, a **cat**.\n\nThe cat.\n');
    act(() => void undo(view.state, view.dispatch));
    expect(m.handle.read()).toBe(text);
    // The edits went out as edits.
    await expect.poll(() => m.changes.length).toBeGreaterThan(0);
  });
});
