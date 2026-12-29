import { splitFrontmatter } from '@wikistow/client';
import { undo } from '@milkdown/kit/prose/history';
import { Fragment, Slice, type Node, type Schema } from '@milkdown/kit/prose/model';
import { EditorState, TextSelection, type Transaction } from '@milkdown/kit/prose/state';
import { act, createRef, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import type { EditorSurfaceHandle, LinkAssist } from '../src/page/editor/surface.ts';
import { StepMap, Transform } from '@milkdown/kit/prose/transform';
import { compared, replaceIn, replacement, unnumbered } from '../src/page/editor/visual/blocks.ts';
import { transformer, withoutEndBreaks } from '../src/page/editor/visual/config.ts';
import { undoablePlugin } from '../src/page/editor/visual/plugins.ts';
import {
  BLOCK_READ_MS,
  checkFidelity,
  fidelityOf,
  withLf,
  writesAsShown,
} from '../src/page/editor/visual/fidelity.ts';
import { inText, spansOf } from '../src/page/editor/visual/sources.ts';
import { wordEndIn } from '../src/page/editor/visual/words.ts';
import VisualSurface from '../src/page/editor/visual/visual-surface.tsx';
import '@milkdown/kit/prose/view/style/prosemirror.css';
import { MarkdownTimeout } from '../src/page/markdown-worker.ts';
import { checkReader } from '../src/page/page-reader.ts';
import { viewOf } from './editor-view.ts';
import { pollActing } from './acting.ts';
import { proseWork } from './prose-work.ts';

// The visual editor by block (ADR 0015 decision 3, step 2): each top-level
// block keeps the source it was read from until it's edited, and text from
// outside goes in a block at a time, as reading the page whole shows it.

const corpus = import.meta.glob<string>('../../client/test/corpus/*.md', {
  eager: true,
  query: '?raw',
  import: 'default',
});
const SOURCE_ONLY = new Set([
  '15-references.md',
  '16-unused-definition.md',
  '26-obsidian.md',
  '32-math-comments.md',
]);
const samples = Object.entries(corpus)
  .map(([path, markdown]) => ({ name: path.split('/').at(-1) ?? path, markdown }))
  .filter(({ name }) => !SOURCE_ONLY.has(name))
  .sort((a, b) => a.name.localeCompare(b.name))
  .flatMap(({ name, markdown }) => {
    const { body } = splitFrontmatter(markdown);
    return [
      { name, body },
      { name: `${name} (CRLF)`, body: body.replace(/\r?\n/g, '\r\n') },
    ];
  });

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

type Mounted = {
  handle: EditorSurfaceHandle;
  /** Draw it again, with the page's line break now `lineBreak`. */
  breaks: (lineBreak: '\r\n' | '\n') => void;
  dom: HTMLElement;
  changes: string[];
  unfaithful: string[];
  unmount: () => void;
};

const mounted: Mounted[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const m of mounted.splice(0)) m.unmount();
});

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

async function mount(initial: string, lineBreak?: '\r\n' | '\n'): Promise<Mounted> {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const ref = createRef<EditorSurfaceHandle>();
  const changes: string[] = [];
  const unfaithful: string[] = [];
  const attachments = { list: [], url: async () => null };
  const draw = (lineBreak?: '\r\n' | '\n') =>
    root.render(
      <StrictMode>
        <VisualSurface
          ref={ref}
          initial={initial}
          onChange={(markdown) => changes.push(markdown)}
          links={links}
          attachments={attachments}
          onFiles={() => {}}
          {...(lineBreak ? { lineBreak } : {})}
          onUnfaithful={(markdown) => unfaithful.push(markdown)}
        />
      </StrictMode>,
    );
  await act(async () => draw(lineBreak));
  await pollActing(() => container.querySelectorAll('.ProseMirror').length).toBe(1);
  const dom = container.querySelector<HTMLElement>('#page-visual');
  if (!ref.current || !dom) throw new Error('The editor did not mount');
  // Made, and its first idle work done.
  await act(() => expect.poll(() => viewOf(dom).state.doc.childCount).toBeGreaterThan(0));
  let gone = false;
  const m: Mounted = {
    handle: ref.current,
    breaks: (lineBreak) => act(() => draw(lineBreak)),
    dom,
    changes,
    unfaithful,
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

/** mulberry32: small, fast and the same everywhere. */
function random(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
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

// Insert `text` at `at` as the person types it, and wait for it to be reported.
async function typeAt(m: Mounted, at: number, text: string) {
  const view = viewOf(m.dom);
  const count = m.changes.length;
  act(() => view.dispatch(view.state.tr.insertText(text, at)));
  await expect.poll(() => m.changes.length).toBeGreaterThan(count);
  return m.changes.at(-1);
}

// Take `next` in a block at a time, as split or the session does, once
// it's checked.
async function takeIn(m: Mounted, next: string): Promise<boolean> {
  let taking: ReturnType<NonNullable<typeof m.handle.take>> = false;
  act(() => void (taking = m.handle.take?.(next) ?? false));
  let taken = false;
  await act(async () => void (taken = (await taking) === true));
  return taken;
}

// Show `next` instead, however it goes in.
async function replaceWith(m: Mounted, next: string) {
  act(() => m.handle.replace(next));
  await act(() => expect.poll(() => m.handle.read()).toBe(next));
}

// Whether `m` shows what reading `markdown` whole shows. Its schema isn't
// the reader's here, so they're compared as JSON.
const showsAsRead = async (m: Mounted, markdown: string) => {
  const t = await transformer();
  const json = (doc: Node) => JSON.stringify(unnumbered(doc).toJSON());
  return json(viewOf(m.dom).state.doc) === json(t.parse(withLf(markdown)));
};

describe('where each block was read from', () => {
  it('reads each corpus page with where each top-level block is in its text, CRLF too', async () => {
    const t = await transformer();
    for (const { name, body } of samples) {
      const lf = withLf(body);
      const doc = t.parse(lf);
      const spans = spansOf(doc);
      expect(spans?.length, name).toBe(doc.childCount);
      const there = inText(body, spans ?? []);
      let last = 0;
      for (const [i, span] of (spans ?? []).entries()) {
        const raw = there[i];
        expect(span, `${name} block ${i}`).not.toBeNull();
        if (!span || !raw) continue;
        expect(span.from, name).toBeGreaterThanOrEqual(last);
        last = span.to;
        expect(withLf(body.slice(raw.from, raw.to)), name).toBe(lf.slice(span.from, span.to));
      }
    }
  });
});

describe('an edit in the visual editor', () => {
  // Written as no editor's style: a setext heading, `*` bullets, `_`, `__`
  // and a tilde fence, emoji, blank lines and CRLF.
  const PAGE = [
    'Title 🌱',
    '=======',
    '',
    '* one 🎉',
    '* two',
    '',
    '_emphasis_ and __strong__',
    '',
    '~~~',
    'code',
    '~~~',
    '',
    '',
    '',
    'Last',
  ].join('\r\n');

  it('writes only the block it changed, keeping the others byte for byte', async () => {
    const m = await mount(PAGE);
    const view = viewOf(m.dom);
    expect(await typeAt(m, view.state.doc.content.size - 1, ' more')).toBe(`${PAGE} more`);
    // The paragraph in the middle, written in the editor's style.
    const written = await typeAt(m, find(view.state.doc, 'emphasis') + 2, '!');
    expect(written).toBe(
      PAGE.replace('_emphasis_ and __strong__', '*em!phasis* and **strong**').concat(' more'),
    );
    // In a list, the list's.
    const listed = await typeAt(m, find(view.state.doc, 'one') + 3, '!');
    expect(listed).toBe(
      PAGE.replace('* one 🎉\r\n* two', '- one! 🎉\r\n- two')
        .replace('_emphasis_ and __strong__', '*em!phasis* and **strong**')
        .concat(' more'),
    );
    expect(m.unfaithful).toEqual([]);
  });

  it('keeps every corpus block it didn’t change as the page wrote it, LF and CRLF', async () => {
    const t = await transformer();
    for (const { name, body } of samples) {
      const m = await mount(body);
      const view = viewOf(m.dom);
      // Typed at the end of its first block's text.
      let at = -1;
      view.state.doc.firstChild?.descendants((node, pos) => {
        if (node.isTextblock && at < 0 && !node.type.spec.code)
          at = pos + 1 + node.content.size + 1;
      });
      if (at < 0) {
        m.unmount();
        continue;
      }
      const written = (await typeAt(m, at, 'x')) ?? '';
      // Each block after the first is where it was, as it was.
      const spans = inText(body, spansOf(t.parse(withLf(body))) ?? []);
      const rest = spans[1]?.from ?? body.length;
      expect(written.endsWith(body.slice(rest)), name).toBe(true);
      expect(m.unfaithful, name).toEqual([]);
      m.unmount();
    }
  });

  it('gives back the page as it was, byte for byte, once the edit is undone', async () => {
    const m = await mount(PAGE);
    const view = viewOf(m.dom);
    await typeAt(m, find(view.state.doc, 'two') + 3, '!');
    act(() => void undo(view.state, view.dispatch));
    expect(m.handle.read()).toBe(PAGE);
  });

  it('says where the cursor is in a block kept as written, past its atoms too', async () => {
    for (const lineBreak of ['\n', '\r\n']) {
      const page = ['Plan [[Plan]] P and *x*', '', 'Next', ''].join(lineBreak);
      const m = await mount(page);
      const view = viewOf(m.dom);
      await typeAt(m, find(view.state.doc, 'Next') + 4, '!');
      const end = (view.state.doc.firstChild?.nodeSize ?? 0) - 1;
      act(() =>
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end))),
      );
      expect(m.handle.place?.()?.selection?.head, JSON.stringify(lineBreak)).toBe(
        'Plan [[Plan]] P and *x'.length,
      );
      const p = find(view.state.doc, ' P');
      act(() =>
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, p + 2))),
      );
      expect(m.handle.place?.()?.selection?.head).toBe('Plan [[Plan]] P'.length);
      m.unmount();
    }
    // Not in a link's address.
    const m = await mount('[x](https://y.org/abc) abc\n\nNext\n');
    const view = viewOf(m.dom);
    await typeAt(m, find(view.state.doc, 'Next') + 4, '!');
    const end = (view.state.doc.firstChild?.nodeSize ?? 0) - 1;
    act(() => view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end))));
    expect(m.handle.place?.()?.selection?.head).toBe('[x](https://y.org/abc) abc'.length);
  });

  it('writes a page with no text yet in the frontmatter’s line breaks', async () => {
    for (const body of ['', '\r\n\r\n']) {
      const m = await mount(body, '\r\n');
      const view = viewOf(m.dom);
      const { schema } = view.state;
      const paragraph = (text: string) => schema.node('paragraph', null, schema.text(text));
      act(() =>
        view.dispatch(
          view.state.tr.replaceWith(0, view.state.doc.content.size, [
            paragraph('a'),
            paragraph('b'),
          ]),
        ),
      );
      await expect
        .poll(() => m.changes.at(-1), { message: JSON.stringify(body) })
        .toBe('a\r\n\r\nb\r\n');
      m.unmount();
    }
    // Given later, as frontmatter is added, too.
    const m = await mount('', '\n');
    m.breaks('\r\n');
    const view = viewOf(m.dom);
    const { schema } = view.state;
    const paragraph = (text: string) => schema.node('paragraph', null, schema.text(text));
    act(() =>
      view.dispatch(
        view.state.tr.replaceWith(0, view.state.doc.content.size, [paragraph('a'), paragraph('b')]),
      ),
    );
    await expect.poll(() => m.changes.at(-1)).toBe('a\r\n\r\nb\r\n');
  });

  it('keeps blank lines before the first block and after the last, either edited', async () => {
    const m = await mount('\n\nA\n\nB\n\n\n');
    const view = viewOf(m.dom);
    expect(await typeAt(m, find(view.state.doc, 'B') + 1, '!')).toBe('\n\nA\n\nB!\n\n\n');
    expect(await typeAt(m, find(view.state.doc, 'A') + 1, '!')).toBe('\n\nA!\n\nB!\n\n\n');
    expect(m.unfaithful).toEqual([]);
  });

  it('gives what’s selected without the page’s blank lines around it', async () => {
    const m = await mount('\nHello world\n\nSecond\n\n');
    const view = viewOf(m.dom);
    const at = find(view.state.doc, 'world');
    act(() =>
      view.dispatch(
        view.state.tr.setSelection(TextSelection.create(view.state.doc, at, at + 'world'.length)),
      ),
    );
    expect(m.handle.selection?.()).toBe('world');
    const end = view.state.doc.content.size;
    act(() =>
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, end - 1))),
    );
    expect(m.handle.selection?.()).toBe('Hello world\n\nSecond');
  });

  it('keeps a block’s indent, which is part of what it says, wherever it goes', async () => {
    for (const [page, kept] of [
      ['Para.\n\n  ```\n  code\n  ```\n', '  ```\n  code\n  ```\n'],
      ['Para.\n\n  - a\n\n        b\n', '  - a\n\n        b\n'],
    ] as const) {
      const m = await mount(page);
      const view = viewOf(m.dom);
      const first = view.state.doc.firstChild?.nodeSize ?? 0;
      act(() => view.dispatch(view.state.tr.delete(0, first)));
      await expect.poll(() => m.changes.at(-1), { message: page }).toBe(kept);
      expect(m.unfaithful, page).toEqual([]);
      m.unmount();
    }
  });
});

describe('text taken in by block', () => {
  const PAGES = ['One.\n\nTwo.\n\nThree.\n\nFour.\n', PAGE_OF('\r\n')];
  function PAGE_OF(lineBreak: string) {
    return [
      '# Head',
      '',
      'A *b* c.',
      '',
      '* x',
      '* y',
      '',
      'More.',
      '',
      '| a | b |',
      '| - | - |',
      '| 1 | 2 |',
      '',
    ].join(lineBreak);
  }

  it('shows a change to a block as reading the page whole does, reading only what changed', async () => {
    for (const page of PAGES) {
      const m = await mount(page);
      const view = viewOf(m.dom);
      const before = view.state.doc;
      const next = page.replace('Two.', 'Two, changed.').replace('A *b* c.', 'A *b* changed.');
      expect(await takeIn(m, next), page).toBe(true);
      expect(m.handle.read()).toBe(next);
      expect(await showsAsRead(m, next)).toBe(true);
      // The blocks it didn't change are the very ones it had.
      const after = view.state.doc;
      expect(after.lastChild).toBe(before.lastChild);
      expect(m.changes).toEqual([]);
    }
  });

  it('takes in random changes as reading each corpus page whole does, LF and CRLF', async () => {
    const t = await transformer();
    const rng = random(20_261_112);
    const tokens = [
      ' word',
      'x',
      '\n\n',
      '\n',
      '*',
      '**',
      '- ',
      '1. ',
      '# ',
      '`',
      '> ',
      '|',
      '[[Plan]]',
      '🌱',
      '\\',
      '',
    ];
    let taken = 0;
    let edits = 0;
    for (const { name, body } of samples) {
      const m = await mount(body);
      let text = body;
      for (let i = 0; i < 12; i++) {
        const at = Math.floor(rng() * (text.length + 1));
        const cut = rng() < 0.3 ? Math.floor(rng() * 12) : 0;
        const token = tokens[Math.floor(rng() * tokens.length)] ?? '';
        const next = text.slice(0, at) + token + text.slice(at + cut);
        const where = `${name}, edit ${i}: ${JSON.stringify(token)} at ${at}, ${cut} cut`;
        // As the page editor would, only text the visual editor keeps whole.
        const kept = fidelityOf(next, t).visual;
        if (!kept) continue;
        edits++;
        const by = await takeIn(m, next);
        if (by) taken++;
        else await replaceWith(m, next);
        expect(m.handle.read(), where).toBe(next);
        expect(await showsAsRead(m, next), where).toBe(true);
        text = next;
      }
      expect(m.changes, name).toEqual([]);
      m.unmount();
    }
    // Most go in a block at a time.
    expect(taken).toBeGreaterThan(edits * 0.5);
  });

  it('takes a line added at a block’s end in by block, as a new item, row or line', async () => {
    for (const lineBreak of ['\n', '\r\n']) {
      const lines = (...all: string[]) => all.join(lineBreak);
      const page = lines(
        'Intro.',
        '',
        '* one',
        '* two',
        '',
        'Para line',
        '',
        '| a | b |',
        '| - | - |',
        '| 1 | 2 |',
        '',
        '> quote',
        '',
        'End.',
        '',
      );
      for (const next of [
        page.replace(`* two`, lines('* two', '* t')),
        page.replace('Para line', lines('Para line', 'more')),
        page.replace('| 1 | 2 |', lines('| 1 | 2 |', '| 3 | 4 |')),
        page.replace('> quote', lines('> quote', '> more')),
        page.replace('Intro.', lines('Before', '', 'Intro.')),
      ]) {
        const m = await mount(page);
        expect(await takeIn(m, next), JSON.stringify(next)).toBe(true);
        expect(m.handle.read()).toBe(next);
        expect(await showsAsRead(m, next), JSON.stringify(next)).toBe(true);
        m.unmount();
      }
    }
  });

  it('joins a line to the table, list or quote before it as reading whole does, keeping it as written', async () => {
    // Beside a long paragraph, the page is read whole (`show`).
    const long = 'Long text. '.repeat(1_600);
    // Each with the blank line before `B` gone, as a row, an item's line or
    // the quote's, and with it.
    for (const [joined, apart] of [
      ['| a |\n| - |\n| x |\nB', '| a |\n| - |\n| x |\n\nB'],
      ['- x\n- y\nB', '- x\n- y\n\nB'],
      ['> x\n> y\nB', '> x\n> y\n\nB'],
      ['> | a |\n> | - |\n> | x |\n> B', '> | a |\n> | - |\n> | x |\n>\n> B'],
    ] as const)
      for (const [after, byBlock] of [
        ['', true],
        [`\n\n${long}`, false],
      ] as const) {
        const page = (block: string) => `A\n\n${block}${after}\n\nC\n`;
        const m = await mount(page(apart));
        const view = viewOf(m.dom);
        // The person's edit, in what reads the same, and the cursor there.
        await typeAt(m, find(view.state.doc, 'x') + 1, 'z');
        const at = find(view.state.doc, 'xz');
        act(() =>
          view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at))),
        );
        const next = page(joined.replace('x', 'xz'));
        expect(await takeIn(m, next), next).toBe(byBlock);
        if (!byBlock) await replaceWith(m, next);
        expect(m.handle.read()).toBe(next);
        expect(await showsAsRead(m, next), next).toBe(true);
        // The cursor stays where it was.
        const { head } = view.state.selection;
        expect(view.state.doc.textBetween(head, head + 2), next).toBe('xz');
        // An edit elsewhere leaves it as it was given.
        const written = await typeAt(m, find(view.state.doc, 'C') + 1, '!');
        expect(written, next).toBe(next.replace(/C\n$/, 'C!\n'));
        // And undo takes back the person's edits, there too.
        act(() => {
          while (undo(view.state, view.dispatch));
        });
        expect(await showsAsRead(m, page(joined)), next).toBe(true);
        m.unmount();
      }
  });

  it('reads the page whole where a change reaches past its block', async () => {
    const page = 'One[^a].\n\n- a\n\nTwo.\n\nThree.\n\n[^a]: Note.\n\nFour.\n';
    for (const next of [
      // A fence or HTML left open, which takes in what follows.
      page.replace('Two.', '```\nTwo.'),
      page.replace('Two.', '<!-- Two.'),
      // A footnote defined, or no longer.
      page.replace('Three.', '[^b]: Three.'),
      page.replace('[^a]: Note.\n\n', ''),
      // A block that joins the one before it.
      page.replace('Two.', '- Two.'),
      page.replace('Two.', '  Two.'),
      // Much text new at once.
      page.replace('Two.', `Two ${'long '.repeat(250)}.`),
      // A change in a block so long it's checked off the page's thread.
      page.replace('- a', Array.from({ length: 1_500 }, (_, i) => `- item ${i}`).join('\n')),
    ]) {
      const m = await mount(page);
      expect(await takeIn(m, next), next).toBe(false);
      expect(m.handle.read(), next).toBe(page);
      await replaceWith(m, next);
      expect(m.handle.read(), next).toBe(next);
      expect(await showsAsRead(m, next), next).toBe(true);
      m.unmount();
    }
  });

  it('reads the page whole where a change is beside a long block, which would be slow to read again', async () => {
    const list = Array.from({ length: 1_500 }, (_, i) => `- item ${i}`).join('\n');
    const page = `One.\n\n${list}\n\nTwo.\n\nThree.\n`;
    const m = await mount(page);
    const next = page.replace('Two.', 'Two, changed.');
    expect(await takeIn(m, next)).toBe(false);
    await replaceWith(m, next);
    expect(m.handle.read()).toBe(next);
    expect(await showsAsRead(m, next)).toBe(true);
    // Away from it, a block at a time.
    expect(await takeIn(m, next.replace('Three.', 'Three, changed.'))).toBe(true);
  });

  it('reads the page whole where a fence opened is closed by a block beside it', async () => {
    // The empty code block's first line closes the fence; its last opens one
    // that takes in the rest of the page, though the block reads the same.
    for (const fence of ['```', '~~~']) {
      const page = `One.\n\nTwo.\n\n${fence}\n${fence}\n\nThree.\n\nFour.\n`;
      const next = page.replace('Two.', `Twoz.\n\n${fence}`);
      const m = await mount(page);
      expect(await takeIn(m, next), fence).toBe(false);
      await replaceWith(m, next);
      expect(await showsAsRead(m, next), fence).toBe(true);
      m.unmount();
    }
  });

  it('checks what may be slow to read in the check’s worker, refusing what the whole check would', async () => {
    const long = '*a'.repeat(1_000);
    const page = `One.\n\n${long}\n\nThree.\n`;
    const edited = `${long}${'*a'.repeat(200)}`;
    const next = page.replace(long, edited);
    // How long the worker takes over the block is what each case says, not
    // this machine's speed (#1628): the clock moves only as the block is read.
    const read = checkReader.run.bind(checkReader);
    let clock = 0;
    let took = 0;
    const asked: string[] = [];
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    const reading: typeof checkReader.run = async (job, input, { budgetMs }) => {
      asked.push(input);
      if (input.includes(edited)) {
        if (took > budgetMs) throw new MarkdownTimeout();
        clock += took;
      }
      return read(job, input, { budgetMs: 40_000 });
    };
    vi.spyOn(checkReader, 'run').mockImplementation(reading as typeof checkReader.run);
    for (const [ms, whole] of [
      [BLOCK_READ_MS, { visual: true }],
      // Read whole in time, but its block not, as an edit there would be.
      [BLOCK_READ_MS + 1, { visual: false, reason: { why: 'slowPart' } }],
      [60_000, { visual: false, reason: { why: 'slow' } }],
    ] as const) {
      const m = await mount(page);
      took = ms;
      asked.length = 0;
      let taking: ReturnType<NonNullable<typeof m.handle.take>> = false;
      act(() => void (taking = m.handle.take?.(next) ?? false));
      expect(taking, `${ms} ms`).toBeInstanceOf(Promise);
      let taken = false;
      await act(async () => void (taken = (await taking) === true));
      expect(asked.some((text) => text.includes(edited))).toBe(true);
      expect(taken, `${ms} ms`).toBe(whole.visual);
      expect(m.handle.read()).toBe(taken ? next : page);
      expect(await checkFidelity(next), `${ms} ms`).toEqual(whole);
      m.unmount();
    }
  });

  it('shows text given to replace at once, checked already, however it goes in', async () => {
    const long = `Long ${'words and more '.repeat(100)}end.`;
    const page = `One.\n\n${long}\n\nThree.\n`;
    for (const next of [page.replace(long, `${long} more`), page.replace('One.', '```\nOne.')]) {
      const m = await mount(page);
      act(() => m.handle.replace(next));
      expect(m.handle.read()).toBe(next);
      expect(await showsAsRead(m, next)).toBe(true);
      m.unmount();
    }
  });

  it('takes nothing it wouldn’t keep whole, such as a reference link', async () => {
    const m = await mount('One.\n\nTwo.\n\nThree.\n');
    expect(await takeIn(m, 'One.\n\n[a][r]\n\n[r]: https://example.test/\n\nThree.\n')).toBe(false);
    expect(m.handle.read()).toBe('One.\n\nTwo.\n\nThree.\n');
  });

  it('keeps the cursor where it was, and the change out of undo history', async () => {
    const m = await mount('One.\n\nTwo.\n\nThree.\n');
    const view = viewOf(m.dom);
    await typeAt(m, find(view.state.doc, 'Three') + 5, ' more');
    act(() =>
      view.dispatch(
        view.state.tr.setSelection(
          TextSelection.create(view.state.doc, find(view.state.doc, 'hree')),
        ),
      ),
    );
    expect(await takeIn(m, 'One, from outside.\n\nTwo.\n\nThree more.\n')).toBe(true);
    const { selection, doc } = view.state;
    expect(doc.textBetween(selection.head, selection.head + 4)).toBe('hree');
    // Undo takes back the person's edit, not the change.
    act(() => void undo(view.state, view.dispatch));
    expect(view.state.doc.textContent).toBe('One, from outside.Two.Three.');
  });

  it('writes anew a block taken in that shows other than as read', async () => {
    const t = await transformer();
    const page = 'Intro\n\nMid\n\n| A | B |\n| --- | --- |\n| a | b |\n';
    const m = await mount(page);
    await takeIn(m, page.replace('| a | b |', '\t| a | b |'));
    const view = viewOf(m.dom);
    const written = (await typeAt(m, find(view.state.doc, 'Intro') + 5, '!')) ?? '';
    // What it writes reads as it shows, or it says it doesn't.
    if (m.unfaithful.length === 0)
      expect(writesAsShown(view.state.doc, withLf(written), t.parse)).toBe(true);
  });

  it('takes in two links side by side where it has one, as read (#1066)', async () => {
    const m = await mount('[ABC](https://a.test/) early Meeting tonight.\n');
    const view = viewOf(m.dom);
    // Typed on in the link, with its marks, so it stays one link.
    const marks = view.state.doc.nodeAt(1)?.marks ?? [];
    act(() => view.dispatch(view.state.tr.insert(4, view.state.schema.text('ABC', marks))));
    expect(m.handle.read()).toBe('[ABCABC](https://a.test/) early Meeting tonight.\n');
    const next = '[ABC](https://a.test/)[ABC](https://a.test/) urgent Meeting today.\n';
    expect(await takeIn(m, next)).toBe(true);
    // Two links, so typed in, the block is written as read, not as one link.
    const at = find(viewOf(m.dom).state.doc, 'today') + 5;
    expect(await typeAt(m, at, '!')).toBe(next.replace('today', 'today!'));
  });

  it('keeps blocks taken in as written there, as they were given', async () => {
    const m = await mount('One.\n\nTwo.\n');
    const next = 'One.\n\nTitle\n=====\n\n* a\n* b\n\nTwo.\n';
    expect(await takeIn(m, next)).toBe(true);
    const view = viewOf(m.dom);
    expect(await typeAt(m, find(view.state.doc, 'Two') + 3, '!')).toBe(
      next.replace('Two.', 'Two!.'),
    );
  });
});

describe('the edits that show other text (`replacement`)', () => {
  // `page` read, with a line break at the end of each block `ends` names.
  async function reading(page: string, ends: readonly number[] = []) {
    const t = await transformer();
    const doc = t.parse(page);
    const tr = new Transform(doc);
    for (const i of ends.toSorted((a, b) => b - a)) {
      let at = 0;
      for (let j = 0; j <= i; j++) at += doc.child(j).nodeSize;
      tr.insert(at - 1, doc.type.schema.node('hardbreak'));
    }
    return { doc: tr.doc, next: (text: string) => t.parse(text) };
  }

  function applied(doc: Node, next: Node) {
    const edits = replacement(doc, next) ?? [];
    const tr = new Transform(doc);
    for (const edit of edits.toReversed()) tr.replace(edit.from, edit.to, edit.slice);
    // And as places map through them, each in its parts (#1056), which make the same.
    const parts = edits.flatMap((edit) => edit.parts ?? [edit]);
    const apart = new Transform(doc);
    for (const part of parts.toReversed()) apart.replace(part.from, part.to, part.slice);
    expect(unnumbered(apart.doc).eq(unnumbered(tr.doc))).toBe(true);
    return { doc: tr.doc, edits, parts, mapping: apart.mapping, made: apart.doc };
  }

  // The pairs of places a replacement may compare: its budget (`PAIRS_MAX`).
  const BUDGET = 250_000;

  // What `run` did, counted, not timed, so a busy runner can't fail it
  // (#1187): what it compared (`compared`), and its calls into ProseMirror
  // and the steps among them (`proseWork`).
  function workOf<T>(schema: Schema, run: () => T) {
    const before = { ...compared };
    const { value, calls, steps } = proseWork(schema, run);
    const pairs = compared.pairs - before.pairs;
    const widened = compared.widened - before.widened;
    const blocks = compared.blocks - before.blocks;
    return { value, calls, steps, pairs, widened, blocks };
  }

  // How many times more work `run` does on `large` than on `small`, each
  // made beforehand: its calls and the blocks it compared (`workOf`). Work
  // that grows as the page does grows as many times as the page; work for
  // each pair of blocks or nodes, the square of that. Places compared are
  // left out: the budget holds them to the same whatever the size. Both
  // sizes past the limits that change how a change is taken in
  // (`EDITS_MAX`, `PAIRS_MAX`), so each does the same kind of work.
  function growth<T>(schema: Schema, run: (input: T) => unknown, small: T, large: T) {
    const all = (input: T) => {
      const { calls, blocks } = workOf(schema, () => run(input));
      return calls + blocks;
    };
    return all(large) / all(small);
  }

  // How many times longer `run` takes on `large` than on `small`, each at
  // its fastest of five, taking turns, so a busy machine slows both alike:
  // for work nothing counts, as a scan inside the comparing loop itself.
  function timeGrowth<T>(run: (input: T) => unknown, small: T, large: T) {
    run(small);
    const fastest = { small: Infinity, large: Infinity };
    const time = (input: T) => {
      const started = performance.now();
      run(input);
      return performance.now() - started;
    };
    for (let round = 0; round < 5; round++) {
      fastest.small = Math.min(fastest.small, time(small));
      fastest.large = Math.min(fastest.large, time(large));
    }
    return fastest.large / fastest.small;
  }

  const PADDING = Array.from({ length: 600 }, (_, i) => `Line ${i}.\n\n`).join('');

  it('leaves a block the same on both sides between the blocks it changes', async () => {
    for (const [page, text, kept] of [
      ['A\n\n| H |\n| - |\n\nB\n', 'A x\n\n| H |\n| - |\n\nB y\n', [1]],
      ['A\n\n---\n\nB\n\n---\n\nC\n', 'A x\n\n---\n\nB y\n\n---\n\nC z\n', [1, 3]],
      // Blocks put in and taken out around it.
      ['A\n\nB\n\nC\n', 'X\n\nA\n\nY\n\nB\n\nZ\n', [0, 1]],
      ['A\n\nB\n\nC\n\nD\n', 'B\n\nD x\n', [1]],
      // A table kept over a paragraph, of the two only one of which can be.
      ['One.\n\n| H |\n| - |\n\nTwo.\n', 'First.\n\n| H |\n| - |\n\nOne.\n', [1]],
      [
        'A long paragraph.\n\n| H |\n| - |\n\nTwo.\n',
        'X\n\n| H |\n| - |\n\nA long paragraph.\n',
        [1],
      ],
      // The same text in other formatting isn't the same block.
      [
        'A\n\n| **H** |\n| - |\n\n| H |\n| - |\n\nB\n',
        'A\n\n| *H* |\n| - |\n\n| **H** |\n| - |\n\nB\n',
        [1],
      ],
      // A table kept over a bigger quote moved past it.
      [
        '> A long quote, longer than the table.\n\nB\n\n| H |\n| - |\n\nC\n',
        'B x\n\n| H |\n| - |\n\nC y\n\n> A long quote, longer than the table.\n',
        [2],
      ],
      // A table past as many blocks as are compared one with another.
      [
        `One.\n\n| H |\n| - |\n\n${PADDING}Two.\n`,
        `First.\n\n| H |\n| - |\n\n${PADDING}One.\n`,
        [1],
      ],
    ] as const) {
      const { doc, next } = await reading(page);
      const read = next(text);
      const shown = applied(doc, read).doc;
      expect(unnumbered(shown).eq(unnumbered(read)), text).toBe(true);
      // The very blocks it had, where they're the same.
      const was = kept.map((i) => doc.child(i));
      for (const block of was) expect(shown.content.content, text).toContain(block);
    }
  });

  it('shows blocks moved, or changed every one, as reading whole does', async () => {
    for (const [page, text] of [
      ['A\n\nB\n\nC\n', 'C\n\nA\n\nB\n'],
      ['A\n\nB\n\nC\n', 'C\n\nB\n\nA\n'],
      ['A\n\n| H |\n| - |\n\nB\n', '| H |\n| - |\n\nA\n\n| H |\n| - |\n'],
      ['A\n\nB\n', '- A\n- B\n'],
    ] as const) {
      const { doc, next } = await reading(page);
      const read = next(text);
      expect(unnumbered(applied(doc, read).doc).eq(unnumbered(read)), text).toBe(true);
    }
  });

  it('leaves the line breaks a block ends with at its end, unless the block goes', async () => {
    for (const [page, text, shownAs] of [
      // Their change in the block, at its end, or in the next.
      ['Beans.\n\nPeas.\n', 'Big Beans.\n\nPeas.\n', 'Big Beans.\n|Peas.'],
      ['Beans.\n\nPeas.\n', 'Beans. Too\n\nPeas.\n', 'Beans. Too\n|Peas.'],
      ['Beans.\n\nPeas.\n', 'Beans\n\nPeas.\n', 'Beans\n|Peas.'],
      ['Beans.\n\nPeas.\n', 'Beans.\n\nPeas!\n', 'Beans.\n|Peas!'],
      // The next block joined to it: it holds them still, at its end.
      ['Beans.\n\nPeas.\n', 'Beans.Peas.\n', 'Beans.Peas.\n'],
      // The block taken out, or made a heading.
      ['Beans.\n\nPeas.\n', 'Peas.\n', 'Peas.'],
      ['Beans.\n\nPeas.\n', '# Beans.\n\nPeas.\n', 'Beans.|Peas.'],
      // Their change to both blocks, or one going on past the block's end.
      ['Beans.\n\nPeas.\n', 'Beans. Also.\n\nPeas. Too.\n', 'Beans. Also.\n|Peas. Too.'],
      ['Beans.\n\nPeas.\n', 'Beans. Too.\n\nNew.\n\nPeas.\n', 'Beans. Too.\n|New.|Peas.'],
      ['Beans.\n\nPeas.\n', 'Beans. Too.\n\nPeas.\n\nPeas.\n', 'Beans. Too.\n|Peas.|Peas.'],
    ] as const) {
      const { doc, next } = await reading(page, [0]);
      const shown = applied(doc, next(text)).doc;
      const blocks: string[] = [];
      shown.forEach((block) => blocks.push(block.textContent));
      expect(blocks.join('|'), text).toBe(shownAs);
      // Without them, it's what was read.
      expect(unnumbered(withoutEndBreaks(shown).doc).eq(unnumbered(next(text))), text).toBe(true);
    }
    // Nothing else differing, nothing to do.
    const { doc, next } = await reading('Beans.\n\nPeas.\n', [0, 1]);
    expect(replacement(doc, next('Beans.\n\nPeas.\n'))).toBeNull();
  });

  it('leaves text the same between changes on both sides of it where it was (#1056)', async () => {
    for (const [ends, text, kept] of [
      // In a paragraph, the text and its marks the same.
      [[], 'Intro.\n\nAn urgent **Meeting** today.\n', 'Meeting'],
      // Three changes, two runs kept.
      [[], 'Intro.\n\nOne early **Meeting** right tonight!\n', 'early'],
      [[], 'Intro.\n\nOne early **Meeting** right tonight!\n', 'tonight'],
      // Each block changed inside, the first's line break kept.
      [[0], 'Intro!\n\nAn urgent **Meeting** today.\n', 'Meeting'],
    ] as const) {
      const { doc, next } = await reading('Intro.\n\nAn early **Meeting** tonight.\n', ends);
      expectKept(doc, next(text), text, kept);
    }
    // A run as long as one in it twice, found once itself.
    const { doc, next } = await reading('A | red | B | red | C | May | D\n');
    expectKept(doc, next('E | red | F | red | G | May | H\n'), 'tie', ' | May | ');
    // A run only the text the same at the start of what they read has isn't one.
    const twice = await reading('John Smith was at home. John Smith saw Bob yesterday.\n');
    const lisa = 'John Smith was at home. Lisa saw Bob earlier.\n';
    expectKept(twice.doc, twice.next(lisa), 'edge run', 'Bob');
    // Text only put in a block before spends nothing of what the rest may use.
    const spent = await reading(`${'y'.repeat(50)}\n\nAn early Meeting tonight.\n`, [0]);
    const put = `${'y'.repeat(25)}${'z'.repeat(4_950)}${'y'.repeat(25)}\n\nAn urgent Meeting today.\n`;
    expectKept(spent.doc, spent.next(put), 'budget', 'Meeting');
    // A character of two code units the same in both only in its first half.
    const pairs = await reading('A: red\u{1F605} B: red\u{1F605} C: May!\n');
    const emoji = 'Q: red\u{1F60E} R: red\u{1F60E} S: May?\n';
    expectKept(pairs.doc, pairs.next(emoji), 'pairs', 'May');
    // Nor split between the halves of one: `xy` and a first half the same are two characters.
    const halves = await reading('Axy\u{1F605}B\n');
    expect(applied(halves.doc, halves.next('Qxy\u{1F60E}R\n')).parts).toHaveLength(1);
    // However often the other is in both.
    const many = await reading('A | red | B | red | C | red | D | red | E | May | F\n');
    const changed = 'G | red | H | red | I | red | J | red | K | May | L\n';
    expectKept(many.doc, many.next(changed), 'ties', ' | May | ');
    // Nor a longer one found twice in just one of them, either one.
    for (const [was, now] of [
      ['A | reddish | B | May | C | reddish | D', 'E | May | F | reddish | G'],
      ['E | May | F | reddish | G', 'A | reddish | B | May | C | reddish | D'],
    ] as const) {
      const one = await reading(`${was}\n`);
      expectKept(one.doc, one.next(`${now}\n`), was, ' | May | ');
    }
    // Two links side by side in both, unchanged, which read without ids as one.
    const pair = '[ABC](https://a.test/)[ABC](https://a.test/) ';
    const side = await reading(`${pair}An early Meeting tonight.\n`);
    expectKept(side.doc, side.next(`${pair}An urgent Meeting today.\n`), 'links', 'Meeting');
    // A longer run found twice doesn't hide a shorter one found once.
    const report = await reading('X the report to A call Eve B the report to C.\n');
    const eve = 'Y the report to D call Eve E the report to F.\n';
    expectKept(report.doc, report.next(eve), 'longer twice', ' call Eve ');
  });

  it('keeps text both have in whole words (#1067)', async () => {
    for (const [page, text, kept] of [
      // A run ending inside the word, as ` call Alic`, isn't one.
      ['Please call Alice now.', 'We should call Alicia and Alice today.', 'Alice'],
      ['Please call Ann now.', 'We should call Anna and Ann today.', 'Ann'],
      ['Ask Mark now.', 'Ask Markus and Mark later.', 'Mark'],
      ['Call Alice later.', 'Tell Alicia and Alice today.', 'Alice'],
      ['Meet Alice later.', 'Greet Alicia and Alice today.', 'Alice'],
      // Text only put in, slid inside the word: `ndy and A` after `A`.
      ['Ask Alice.', 'Ask Andy and Alice.', 'Alice'],
      ['Meeting.', 'Meetings and Meeting.', 'Meeting'],
      // The diff's greedy edges inside the word: `eet`, and `y M` put in `May` (#1065).
      ['Next: Meeting.', 'Next: My Meeting this evening.', 'Meeting'],
      ['Next: May.', 'Next: My May holiday.', 'May'],
      // A vowel sign is part of the word it's in.
      ['मिलो किरण से।', 'मिलो किशोर और किरण से।', 'किरण'],
      // However long the word: the diff starts 45 units into it.
      [
        'Set customer_account_notification_settings_read now.',
        'Set customer_account_notification_settings_reset and customer_account_notification_settings_read now.',
        'customer_account_notification_settings_read',
      ],
    ] as const) {
      const { doc, next } = await reading(`${page}\n`);
      const read = next(`${text}\n`);
      expectKept(doc, read, text, kept);
      // Onto the whole word, not part of a longer one, as `Ann` of `Anna`.
      const { doc: shown, mapping } = applied(doc, read);
      const at = doc.textContent.indexOf(kept) + 1;
      const [from, to] = [mapping.map(at, 1), mapping.map(at + kept.length, -1)];
      expect(wordEndIn(shown.resolve(from)) && wordEndIn(shown.resolve(to)), text).toBe(true);
    }
  });

  it('keeps no text a word found more than once, or part of one, would be (#1067)', async () => {
    for (const [page, text] of [
      // Only part of a longer word in what was read.
      ['Call Ann.', 'Call Anna.'],
      ['Next: May.', 'Next: Mayday.'],
      // Twice, at word ends.
      ['Next: May.', 'Next: My May and May.'],
    ] as const) {
      const { doc, next } = await reading(`${page}\n`);
      const { parts, edits } = applied(doc, next(`${text}\n`));
      expect(
        edits.some((edit) => edit.parts),
        text,
      ).toBe(false);
      expect(parts, text).toHaveLength(1);
    }
  });

  it('compares a long word changed inside it, or many short ones, within the budget (#1067)', async () => {
    const word = 'ab'.repeat(4_000);
    for (const now of [
      // Put in: one pass for the word.
      `${'ab'.repeat(2_000)}X${'ab'.repeat(2_000)}`,
      // Replaced: more pairs than the budget has, so none compared.
      `${'ab'.repeat(2_000)}XY${'ab'.repeat(1_999)}a`,
      // One-letter words, every place a word end in both, along long runs found more than once.
      `y ${'a '.repeat(230)}y`,
    ]) {
      const was = now.startsWith('y') ? `x ${'a '.repeat(230)}x` : word;
      // A line break kept at the first's end, so each paragraph is compared on its own.
      const { doc, next } = await reading(`Start ${was} end.\n\nAn early Meeting tonight.\n`, [0]);
      const read = next(`Start ${now} end.\n\nAn urgent Meeting today.\n`);
      const { value, pairs } = workOf(doc.type.schema, () => applied(doc, read));
      // No more pairs than the budget has, not the word's 8,000 by 8,000.
      expect(pairs, now.slice(0, 8)).toBeLessThanOrEqual(BUDGET);
      expect(unnumbered(withoutEndBreaks(value.doc).doc).eq(unnumbered(read))).toBe(true);
      // And what's left of the budget still splits the next paragraph.
      expectKept(doc, read, now.slice(0, 8), 'Meeting');
    }
    // A word far longer than could be compared is read only as far as could be.
    const t = await transformer();
    const long = 'ab'.repeat(500_000);
    const [doc, read] = [
      t.parse(`Start ${long}x${long} end.\n`),
      t.parse(`Start ${long}y${long} end.\n`),
    ];
    const { value, widened } = workOf(doc.type.schema, () => replacement(doc, read));
    expect(value).toHaveLength(1);
    // Out as far as 500 by 500 pairs fit the budget, not to its ends, a
    // million places each way.
    expect(widened).toBeLessThan(2_000);
  });

  it('keeps two links read apart from text kept in one (#1056)', async () => {
    const { doc: page, next } = await reading('Early [ABC](https://a.test/) now.\n');
    // Typed on in the link, which keeps it: a link read from what it has now would be two.
    const link = page.nodeAt(7)?.marks ?? [];
    // Bold, in both, so the text nodes are as many either way and only the link ids tell.
    const bold = page.type.schema.marks['strong']?.create();
    expect(bold).toBeDefined();
    const marks = bold ? bold.addToSet(link) : link;
    const doc = new Transform(page).insert(10, page.type.schema.text('ABC', marks)).doc;
    expect(doc.textContent).toBe('Early ABCABC now.');
    const read = next('Late [ABC](https://a.test/)[**ABC**](https://a.test/) then.\n');
    // As made by the parts places map through, which must keep them two too.
    const shown = applied(doc, read).made;
    expect(unnumbered(shown).eq(unnumbered(read))).toBe(true);
    const ids = new Set<unknown>();
    shown.descendants((node) => {
      for (const mark of node.marks) if (mark.type.name === 'link') ids.add(mark.attrs['id']);
    });
    expect(ids.size).toBe(2);
  });

  it('keeps two links read side by side apart from one, though only text after them changed (#1066)', async () => {
    const { doc: page, next } = await reading('[ABC](https://a.test/) early Meeting tonight.\n');
    const link = page.nodeAt(1)?.marks ?? [];
    const doc = new Transform(page).insert(4, page.type.schema.text('ABC', link)).doc;
    expect(doc.textContent).toBe('ABCABC early Meeting tonight.');
    const read = next('[ABC](https://a.test/)[ABC](https://a.test/) urgent Meeting today.\n');
    const linked = (node: Node) => {
      const ids: unknown[] = [];
      node.descendants((child) => {
        const id = child.marks.find((mark) => mark.type.name === 'link')?.attrs['id'];
        if (id !== undefined && ids.at(-1) !== id) ids.push(id);
      });
      return ids.length;
    };
    // Both as shown and as the parts places map through make them.
    const { doc: shown, made, edits } = applied(doc, read);
    // The links their own edit, apart from the change after them.
    expect(edits.map(({ from, to }) => [from, to])).toEqual([
      [1, 7],
      [8, 29],
    ]);
    for (const version of [shown, made]) expect(linked(version)).toBe(2);
    expect(unnumbered(shown).eq(unnumbered(read))).toBe(true);
    // And a link put in before others changes only those beside it.
    const four = await reading(
      '[A](https://a.test/) x [B](https://b.test/) y [C](https://c.test/)\n',
    );
    const more = four.next(
      '[A](https://a.test/)[Z](https://z.test/) x [B](https://b.test/) y [C](https://c.test/)\n',
    );
    expect(applied(four.doc, more).edits).toHaveLength(1);
    expect(applied(four.doc, more).edits[0]?.to).toBeLessThan(6);
    // Nor one of another address the one after it, though it now follows a link.
    const meet = await reading('x [Meeting](https://m.test/) y\n');
    const put = applied(
      meet.doc,
      meet.next('x [Z](https://z.test/)[Meeting](https://m.test/) y\n'),
    );
    expect(put.edits).toHaveLength(1);
    expect(put.edits[0]?.to).toBe(3);
    // Nor a space put between two the same, the second unchanged after it.
    const two = await reading('x [Meeting](https://m.test/)[Meeting](https://m.test/) y\n');
    const spaced = '[Meeting](https://m.test/)';
    const apartBy = applied(two.doc, two.next(`x ${spaced} ${spaced} y\n`));
    expect(apartBy.edits.map(({ from, to }) => [from, to])).toEqual([[10, 10]]);
    expect(apartBy.mapping.map(12)).toBe(13);
  });

  it('reads two links side by side as two words, a change after them too (#1108)', async () => {
    const two = await reading('x [Meeting](https://m.test/)[Meeting](https://m.test/) y\n');
    const link = '[Meeting](https://m.test/)';
    const { edits, mapping } = applied(two.doc, two.next(`x ${link} ${link} z\n`));
    // A space put in where they meet, and the change after: the second link kept between.
    expect(edits[0]?.parts?.map(({ from, to }) => [from, to])).toEqual([
      [10, 10],
      [18, 19],
    ]);
    // So a place in the second link follows it.
    expect(mapping.map(12)).toBe(13);
  });

  it('looks for links side by side in about the time a change without them takes (#1066)', async () => {
    const t = await transformer();
    const links = '[a](https://b.test/) '.repeat(1_600);
    const work = (pair: string) => {
      const [doc, read] = [t.parse(`${links}${pair}End.\n`), t.parse(`${links}${pair}End!\n`)];
      const { value, calls } = workOf(doc.type.schema, () => replacement(doc, read));
      expect(value).toHaveLength(1);
      return calls;
    };
    const plain = work('');
    // Numbered from before and after both, a step a link each time, it took twice as long.
    expect(work('[x](https://x.test/)[x](https://x.test/) ')).toBeLessThan(plain * 1.5);
  });

  it('takes in three links side by side where it has one, over just those links (#1066)', async () => {
    const { doc: page, next } = await reading('Start [ABC](https://a.test/) end.\n');
    const link = page.nodeAt(7)?.marks ?? [];
    const doc = new Transform(page).insert(10, page.type.schema.text('ABCABC', link)).doc;
    expect(doc.textContent).toBe('Start ABCABCABC end.');
    const three = '[ABC](https://a.test/)'.repeat(3);
    const read = next(`Start ${three} end.\n`);
    const { doc: shown, edits } = applied(doc, read);
    const ids = new Set<unknown>();
    shown.descendants((node) => {
      for (const mark of node.marks) if (mark.type.name === 'link') ids.add(mark.attrs['id']);
    });
    expect(ids.size).toBe(3);
    // Over the links, not the paragraph: a cursor in `Start` stays.
    expect(edits).toHaveLength(1);
    expect(edits[0]?.from).toBe(7);
    expect(edits[0]?.to).toBe(16);
    // Nor another link beside them, of another address.
    const beside = await reading('Start [Meeting](https://m.test/)[ABC](https://a.test/) end.\n');
    const its = beside.doc.nodeAt(14)?.marks ?? [];
    const typed = new Transform(beside.doc).insert(17, page.type.schema.text('ABCABC', its)).doc;
    expect(typed.textContent).toBe('Start MeetingABCABCABC end.');
    const after = applied(typed, beside.next(`Start [Meeting](https://m.test/)${three} end.\n`));
    expect(after.edits.map(({ from, to }) => [from, to])).toEqual([[14, 23]]);
    // Nor one in the same run whose ends both have, here bold, so a cursor in it stays.
    const bold = await reading('x [**Meeting**](https://m.test/)[Meeting](https://m.test/) y\n');
    const second = bold.doc.nodeAt(10)?.marks ?? [];
    const longer = new Transform(bold.doc).insert(17, page.type.schema.text('Meeting', second)).doc;
    const plain = '[Meeting](https://m.test/)';
    const read2 = bold.next(`x [**Meeting**](https://m.test/)${plain}${plain} y\n`);
    const kept = applied(longer, read2);
    expect(kept.edits.map(({ from, to }) => [from, to])).toEqual([[10, 24]]);
    expect(kept.mapping.map(5)).toBe(5);
    // And with a space put in where they meet.
    const spaced = bold.next(`x [**Meeting**](https://m.test/) ${plain}${plain} y\n`);
    expect(applied(longer, spaced).mapping.map(5)).toBe(5);
  });

  it('finds the links where each meeting differs without walking one long link again for each (#1066)', async () => {
    const { doc: page, next } = await reading('[AB](https://a.test/) end.\n');
    const link = page.nodeAt(1)?.marks ?? [];
    const { schema } = page.type;
    const bold = schema.marks['strong']?.create();
    const strong = bold ? bold.addToSet(link) : link;
    // One link typed on to `count` of bold `A` and plain `B`.
    const pair = (count: number) => {
      const tr = new Transform(page);
      for (let i = 0; i < count - 1; i++)
        tr.insert(3 + i * 2, [schema.text('A', strong), schema.text('B', link)]);
      return [tr.doc, next(`${'[**A**B](https://a.test/)'.repeat(count)} end.\n`)] as const;
    };
    const take = ([doc, read]: readonly [Node, Node]) => {
      const edits = replacement(doc, read) ?? [];
      expect(edits).toHaveLength(1);
    };
    // Four times the links, about four times the work. Walked from each,
    // it was the square: a thousand took about five seconds.
    expect(growth(schema, take, pair(250), pair(1_000))).toBeLessThan(8);
  });

  it('leaves the edits as they are where links side by side would make more than it maps through (#1066)', async () => {
    const { doc: page, next } = await reading(`${'[M](https://m.test/) '.repeat(2_000)}\n`);
    // Each link typed on, from `M` to `MM`, and read as two from outside.
    const tr = new Transform(page);
    page.descendants((node, pos) => {
      if (node.isText && node.text === 'M')
        tr.insert(tr.mapping.map(pos + 1), page.type.schema.text('M', node.marks));
    });
    const read = next(`${'[M](https://m.test/)[M](https://m.test/) '.repeat(2_000)}\n`);
    // Each its own, 2,000 of them, took a third of a second to put in.
    expect(replacement(tr.doc, read) ?? []).toHaveLength(0);
    // Nor, joined into one, does it lose the line break a block it reaches ends with.
    const paragraphs = Array.from({ length: 1_000 }, (_, i) => `Old ${i}`).join('\n\n');
    const held = await reading(`[M](https://m.test/)\n\nKeep\n\n${paragraphs}\n`, [1]);
    const typed = new Transform(held.doc).insert(
      2,
      page.type.schema.text('M', held.doc.nodeAt(1)?.marks ?? []),
    ).doc;
    const now = held.next(
      `[M](https://m.test/)[M](https://m.test/)\n\nKeep\n\n${paragraphs.replace(/Old/g, 'New')}\n`,
    );
    const shown = applied(typed, now).doc;
    expect(shown.child(1).lastChild?.type.name).toBe('hardbreak');
  });

  it("takes links' ids out as a step for each would, links side by side then one (#1101)", async () => {
    const t = await transformer();
    // As before #1101: a step taking each link's id out.
    const stepped = (doc: Node) => {
      const type = doc.type.schema.marks['link'];
      const tr = new Transform(doc);
      doc.descendants((node, pos) => {
        const link = type?.isInSet(node.marks);
        if (type && link && link.attrs['id'] !== null)
          tr.addMark(pos, pos + node.nodeSize, type.create({ ...link.attrs, id: null }));
      });
      return tr.doc;
    };
    const pages = [
      ...samples.map(({ name, body }) => [name, withLf(body)] as const),
      ['side by side', 'a [M](https://m.test/)[M](https://m.test/)[**M**](https://m.test/) b\n'],
      [
        'nested',
        '> - [x](https://x.test/) and ![i](https://i.test/i.png) [*y*](https://y.test/)\n',
      ],
    ];
    let numbered = 0;
    for (const [name, text] of pages) {
      const doc = t.parse(text);
      doc.descendants((node) => {
        if (node.marks.some((mark) => mark.type.name === 'link' && mark.attrs['id'] !== null))
          numbered++;
      });
      const bare = unnumbered(doc);
      expect(bare.eq(stepped(doc)), name).toBe(true);
      // The same JSON, so text nodes are joined just as the steps join them.
      expect(JSON.stringify(bare.toJSON()), name).toBe(JSON.stringify(stepped(doc).toJSON()));
    }
    // Links were read with ids, so this compared something.
    expect(numbered).toBeGreaterThan(10);
    const plain = t.parse('No links here.\n');
    expect(unnumbered(plain)).toBe(plain);
  });

  it('takes in a paragraph of thousands of links without a step for each (#1101)', async () => {
    const t = await transformer();
    const doc = t.parse(`${'[M](https://m.test/) '.repeat(2_000)}\n`);
    const read = t.parse(`${'[M](https://m.test/)[M](https://m.test/) '.repeat(2_000)}\n`);
    const { value, steps } = workOf(doc.type.schema, () => replacement(doc, read) ?? []);
    // A step a link, from before and after both, 6,000 of them, took about 1.2 s.
    expect(steps).toBeLessThan(100);
    expect(value.length).toBeGreaterThan(0);
  });

  it('splits changes in many paragraphs only as far as its budget goes (#1056)', async () => {
    const t = await transformer();
    // Each paragraph short enough to be compared, each number found once in it.
    const numbers = Array.from({ length: 60 }, (_, i) => String(100 + i));
    const page = (sep: string) =>
      Array.from({ length: 80 }, () => `${numbers.join(sep)}.`).join('\n\n') + '\n';
    const [doc, read] = [t.parse(page(', ')), t.parse(page('; '))];
    const { value, pairs } = workOf(doc.type.schema, () => applied(doc, read));
    const { doc: shown, parts } = value;
    // Split all the way, without a budget, it took about a second.
    expect(pairs).toBeLessThanOrEqual(BUDGET);
    expect(unnumbered(shown).eq(unnumbered(read))).toBe(true);
    // Some split, the rest one each.
    expect(parts.length).toBeGreaterThan(80);
    expect(parts.length).toBeLessThan(200);
  });

  it('maps places through one edit a paragraph where splitting would make too many (#1056)', async () => {
    const t = await transformer();
    const page = (a: string, b: string) =>
      Array.from({ length: 501 }, () => `${a} unchanged ${b}`).join('\n\n') + '\n';
    const [doc, read] = [t.parse(page('A', 'B')), t.parse(page('C', 'D'))];
    const { doc: shown, edits, parts } = applied(doc, read);
    expect(unnumbered(shown).eq(unnumbered(read))).toBe(true);
    // Two each would be 1,002: one each, not one over them all.
    expect(edits).toHaveLength(501);
    expect(parts).toHaveLength(501);
  });

  it('maps the selection only through what it puts in, after steps the change has already (#1056)', async () => {
    const { doc, next } = await reading('Intro.\n\nAn early Meeting tonight.\n');
    const at = doc.textContent.indexOf('Meeting') + 3;
    const state = EditorState.create({ doc, selection: TextSelection.create(doc, at, at + 7) });
    expect(state.doc.textBetween(at, at + 7)).toBe('Meeting');
    // A step already in it, before the change from outside.
    const tr = state.tr.insertText('Hello ', 1);
    const edits = replacement(tr.doc, next('Hello Intro.\n\nAn urgent Meeting today.\n')) ?? [];
    replaceIn(tr, edits);
    expect(tr.doc.textBetween(tr.selection.from, tr.selection.to)).toBe('Meeting');
  });

  it('moves blocks put in to an edge only where undo would take them out there and not at the edge (#1168)', async () => {
    const t = await transformer();
    const [doc, read] = [t.parse('Mine\n\n---\n'), t.parse('Meeting\n\nMine\n\n---\n')];
    const edits = replacement(doc, read) ?? [];
    // As `within` makes it: after the `M` both paragraphs start with.
    expect(edits).toMatchObject([{ from: 2, to: 2 }]);
    const starts = (undoes?: (at: number) => boolean) => {
      const tr = replaceIn(EditorState.create({ doc }).tr, edits, 0, undoes);
      expect(unnumbered(tr.doc).eq(unnumbered(read))).toBe(true);
      return tr.steps.map((step) => (step.toJSON() as { from: number }).from);
    };
    expect(starts()).toEqual([2]);
    expect(starts(() => false)).toEqual([2]);
    // Inside what undoing `Mine` typed takes out: before it, whole.
    expect(starts((at) => at > 0 && at < 6)).toEqual([0]);
    // Its edges inside something undo takes out too: where it was.
    expect(starts((at) => at < 7)).toEqual([2]);
  });

  it('keeps what undo would replace in work that grows as a change’s steps do (#1168)', async () => {
    const t = await transformer();
    /** `StepMap.map` calls `ownSteps` makes taking in one change of `count` steps. */
    const work = (count: number, step: (tr: Transaction, node: Node, pos: number) => void) => {
      const list = Array.from({ length: count }, (_, i) => `- item ${i}`).join('\n');
      const state = EditorState.create({ doc: t.parse(`${list}\n`), plugins: [undoablePlugin()] });
      const { tr } = state;
      const items: [Node, number][] = [];
      state.doc.descendants((node, pos) => {
        if (node.type.name === 'list_item') items.push([node, pos]);
        return node.type.name !== 'list_item';
      });
      for (const [node, pos] of items.toReversed()) step(tr, node, pos);
      expect(tr.steps).toHaveLength(count);
      const map = Object.getOwnPropertyDescriptor(StepMap.prototype, 'map');
      const mapped = map?.value as StepMap['map'];
      let calls = 0;
      Object.defineProperty(StepMap.prototype, 'map', {
        ...map,
        value(this: StepMap, ...args: Parameters<StepMap['map']>) {
          calls++;
          return mapped.apply(this, args);
        },
      });
      try {
        state.apply(tr);
      } finally {
        if (map) Object.defineProperty(StepMap.prototype, 'map', map);
      }
      return calls;
    };
    // Each item's markup set again, as making a list another kind does.
    const markup = (tr: Transaction, node: Node, pos: number) =>
      void tr.setNodeMarkup(pos, undefined, { ...node.attrs });
    // A word put in each item, every range moved by each step after it.
    const typed = (tr: Transaction, _node: Node, pos: number) => void tr.insertText('x', pos + 2);
    for (const [step, sizes] of [
      [markup, [2_000, 4_000]],
      [typed, [2_000, 4_000]],
    ] as const) {
      const [small, large] = [work(sizes[0], step), work(sizes[1], step)];
      // Each step's ranges mapped through every step after it, it was the square.
      expect(large / small).toBeLessThan(3);
    }
  });

  it('finds the run to keep in one pass, however many runs there are (#1056)', async () => {
    const t = await transformer();
    for (const [was, now] of [
      // Thousands of runs one short, each starting at a letter of a word.
      ['ab'.repeat(4_000), 'baa'],
      // About as many pairs as are compared, a long run found once.
      [`${'ab'.repeat(250)}`, `${'ba'.repeat(250)}`],
      // As many again, every run found more than once.
      [`x${'abc'.repeat(166)}`, `y${'abc'.repeat(166)}z`.replace(/b/g, 'B')],
    ] as const) {
      const [doc, read] = [t.parse(`Start ${was} end.\n`), t.parse(`Start ${now} end.\n`)];
      const { value, pairs } = workOf(doc.type.schema, () => applied(doc, read));
      // No pair of places compared twice. Looked for again for each, as
      // runs ending inside a word were, it took over a second.
      const [mine, theirs] = [doc.child(0).content.size, read.child(0).content.size];
      expect(pairs, was.slice(0, 8)).toBeLessThanOrEqual(mine * theirs);
      expect(unnumbered(value.doc).eq(unnumbered(read))).toBe(true);
    }
    // Four times the runs one short, about four times the time. Looked for
    // again for each, a word's places scanned at every pair, the square of it.
    const pages = (count: number) =>
      [t.parse(`Start ${'ab'.repeat(count)} end.\n`), t.parse('Start baa end.\n')] as const;
    const take = ([doc, read]: readonly [Node, Node]) => replacement(doc, read);
    expect(timeGrowth(take, pages(4_000), pages(16_000))).toBeLessThan(10);
  });

  it('checks the parts in about the time a change without them takes, however many links (#1056)', async () => {
    const t = await transformer();
    const links = '[a](https://b.test/) '.repeat(1_600);
    const doc = t.parse(`${links}An early Meeting tonight.\n`);
    const work = (text: string) => {
      const read = t.parse(text);
      const { value, steps } = workOf(doc.type.schema, () => {
        const edits = replacement(doc, read) ?? [];
        replaceIn(EditorState.create({ doc }).tr, edits);
        return edits;
      });
      return { steps, edits: value };
    };
    // One character changed: nothing to split, as on main.
    const plain = work(`${links}An early Meeting tonight!\n`);
    const split = work(`${links}An urgent Meeting today.\n`);
    expect(split.edits[0]?.parts).toHaveLength(2);
    // A step for each part, not for each link: each check made links' ids
    // null a step a link, 1,600 of them, and took twice as long and more.
    expect(split.steps).toBeLessThan(plain.steps + 20);
  });

  it('compares nothing for text only put in (#1056)', async () => {
    const t = await transformer();
    const images = (count: number) =>
      Array.from({ length: count }, (_, i) => `![](attachment:i${i})`).join('');
    const pages = (count: number) =>
      [t.parse('Start end.\n'), t.parse(`Start ${images(count)} end.\n`)] as const;
    const [doc, read] = pages(4_000);
    const { value, pairs } = workOf(doc.type.schema, () => applied(doc, read));
    // A pass over each, no pair of places compared.
    expect(pairs).toBeLessThanOrEqual(doc.content.size + read.content.size);
    expect(unnumbered(value.doc).eq(unnumbered(read))).toBe(true);
    expect(value.parts).toHaveLength(1);
    // Four times the images, about four times the work. Each image compared
    // with every other, the square: 4,000 took most of a second.
    const take = ([was, now]: readonly [Node, Node]) => applied(was, now);
    expect(growth(doc.type.schema, take, pages(1_000), pages(4_000))).toBeLessThan(8);
  });

  function expectKept(doc: Node, read: Node, text: string, kept: string) {
    {
      const { doc: shown, mapping } = applied(doc, read);
      expect(unnumbered(withoutEndBreaks(shown).doc).eq(unnumbered(read)), text).toBe(true);
      // Each character of the kept text maps to the same text.
      const tr = { mapping };
      let at = -1;
      doc.descendants((node, pos) => {
        const found = node.isText ? (node.text ?? '').indexOf(kept) : -1;
        if (at < 0 && found >= 0) at = pos + found;
      });
      const [from, to] = [tr.mapping.map(at, 1), tr.mapping.map(at + kept.length, -1)];
      expect(shown.textBetween(from, to), text).toBe(kept);
      // And each place in it to the same place, not to an edit's edge.
      for (let k = 1; k < kept.length; k++)
        for (const assoc of [-1, 1]) expect(tr.mapping.map(at + k, assoc), text).toBe(from + k);
    }
  }

  it('finds the blocks the same in a long page in one pass', async () => {
    const t = await transformer();
    const { schema } = t.parse('x').type;
    const page = (count: number, ends: string) =>
      schema.topNodeType.create(
        null,
        Array.from({ length: count }, (_, i) =>
          schema.node('paragraph', null, schema.text(i === 0 || i === count - 1 ? ends : 'a')),
        ),
      );
    const pages = (count: number) => [page(count, 'b'), page(count, 'c')] as const;
    const take = ([doc, next]: readonly [Node, Node]) =>
      expect(applied(doc, next).doc.eq(next)).toBe(true);
    // Four times the blocks, about four times the work. Compared each with
    // those before it again, the square: 80,000 took seconds.
    expect(growth(schema, take, pages(20_000), pages(80_000))).toBeLessThan(8);
  });

  it('leaves a block the same in both inside a quote or list, and the line breaks its blocks end with', async () => {
    const t = await transformer();
    // A header-only table in a quote, between paragraphs their change reached.
    const quote = t.parse('> A\n>\n> | H |\n> | - |\n>\n> B\n');
    const quoted = t.parse('> A x\n>\n> | H |\n> | - |\n>\n> B y\n');
    const inQuote = applied(quote, quoted).doc;
    expect(unnumbered(inQuote).eq(unnumbered(quoted))).toBe(true);
    expect(inQuote.child(0).child(1)).toBe(quote.child(0).child(1));
    // A line break the middle item ends with, when the items each side change.
    const list = t.parse('- one\n- two\n- three\n');
    let end = -1;
    list.descendants((node, pos) => {
      if (node.isText && node.text === 'two') end = pos + 3;
    });
    const lineBreak = Fragment.from(list.type.schema.node('hardbreak'));
    const broken = list.replace(end, end, new Slice(lineBreak, 0, 0));
    const shown = applied(broken, t.parse('- one x\n- two\n- three y\n')).doc;
    expect(shown.child(0).child(1).textContent).toBe('two\n');
    expect(shown.child(0).textContent).toBe('one xtwo\nthree y');
  });

  it('finds the blocks the same in a long page of others alike but formatted otherwise', async () => {
    const t = await transformer();
    const { schema } = t.parse('x').type;
    const strong = schema.marks['strong']?.create();
    const page = (count: number, marks: boolean) =>
      schema.topNodeType.create(
        null,
        Array.from({ length: count }, () =>
          schema.node('paragraph', null, schema.text('a', marks && strong ? [strong] : [])),
        ),
      );
    const pages = (count: number) => [page(count, false), page(count, true)] as const;
    const take = ([doc, next]: readonly [Node, Node]) =>
      expect(applied(doc, next).doc.eq(next)).toBe(true);
    // Four times the blocks, about four times the work, not the square.
    expect(growth(schema, take, pages(2_500), pages(10_000))).toBeLessThan(8);
  });

  it('changes each of the blocks a change reaches in a row inside, keeping what they hold', async () => {
    const t = await transformer();
    // Three paragraphs in a row, the middle one ending in a line break.
    const { doc, next } = await reading('A\n\nB\n\nC\n', [1]);
    const blocks: string[] = [];
    applied(doc, next('A x\n\nB y\n\nC z\n')).doc.forEach((block) =>
      blocks.push(block.textContent),
    );
    expect(blocks.join('|')).toBe('A x|B y\n|C z');
    // A quote between two paragraphs, all changed, and a header-only table in it.
    const page = t.parse('A\n\n> Q\n>\n> | H |\n> | - |\n\nC\n');
    const read = t.parse('A x\n\n> Q y\n>\n> | H |\n> | - |\n\nC z\n');
    const shown = applied(page, read).doc;
    expect(unnumbered(shown).eq(unnumbered(read))).toBe(true);
    expect(shown.child(1).child(1)).toBe(page.child(1).child(1));
  });

  it('takes in a change to every other block of a long page, or around many the same, at once', async () => {
    const t = await transformer();
    const { schema } = t.parse('x').type;
    const paragraph = (text: string) => schema.node('paragraph', null, schema.text(text));
    const page = (count: number, changed: boolean) =>
      schema.topNodeType.create(
        null,
        Array.from({ length: count }, (_, i) =>
          paragraph(`Paragraph number ${i}${changed && i % 2 === 0 ? ' changed' : ''}.`),
        ),
      );
    const take = ([doc, next]: readonly [Node, Node]) =>
      expect(applied(doc, next).doc.eq(next)).toBe(true);
    // Four times the blocks, about four times the work, not the square.
    const changed = (count: number) => [page(count, false), page(count, true)] as const;
    expect(growth(schema, take, changed(2_500), changed(10_000))).toBeLessThan(8);
    // Empty headings, as many as a page can hold, between two changed paragraphs.
    const headings = (count: number, ends: string) =>
      schema.topNodeType.create(null, [
        paragraph(`First${ends}`),
        ...Array.from({ length: count }, () => schema.node('heading', { level: 1 })),
        paragraph(`Last${ends}`),
      ]);
    const around = (count: number) => [headings(count, ''), headings(count, ' x')] as const;
    expect(growth(schema, take, around(32_500), around(130_000))).toBeLessThan(8);
  });

  it('keeps what a block holds between blocks of other kinds, and links someone joined as one', async () => {
    const t = await transformer();
    // A paragraph ending in a line break, its neighbours made headings.
    const { doc, next } = await reading('A\n\nB\n\nC\n', [1]);
    const blocks: string[] = [];
    applied(doc, next('# A\n\nB x\n\n# C\n')).doc.forEach((block) =>
      blocks.push(block.textContent),
    );
    expect(blocks.join('|')).toBe('A|B x\n|C');
    // A header-only table in a quote, the paragraphs beside it made headings.
    const page = t.parse('A\n\n> Q\n>\n> | H |\n> | - |\n>\n> R\n\nC\n');
    const read = t.parse('# A\n\n> Q x\n>\n> | H |\n> | - |\n>\n> R y\n\n# C\n');
    const shown = applied(page, read).doc;
    expect(unnumbered(shown).eq(unnumbered(read))).toBe(true);
    expect(shown.child(1).child(1)).toBe(page.child(1).child(1));
    // Links someone joined into one, or split in two, with the blocks beside
    // changed: as many as theirs, whatever the editor's were.
    const links = (doc: Node) => {
      const ids = new Set<unknown>();
      doc.child(1).forEach((text) => {
        for (const mark of text.marks) if (mark.type.name === 'link') ids.add(mark.attrs['id']);
      });
      return ids.size;
    };
    // Two links shortened here to `A` and `C`, still written as `[ABC]`.
    const two = t.parse('X\n\n[ABC](https://a.test)B[ABC](https://a.test)\n\nY\n');
    let at = two.child(0).nodeSize + 1;
    const shortened = two.replace(at + 1, at + 3, Slice.empty).replace(at + 2, at + 4, Slice.empty);
    expect(shortened.child(1).textContent).toBe('ABC');
    const joined = t.parse('X x\n\n[ABC](https://a.test)\n\nY y\n');
    expect(links(applied(shortened, joined).doc)).toBe(1);
    // One link with `X` put in it, split in two by someone else.
    const one = t.parse('X\n\n[ABC](https://a.test)\n\nY\n');
    at = one.child(0).nodeSize + 1;
    const marks = one.child(1).child(0).marks;
    const x = Fragment.from(one.type.schema.text('X', marks));
    const typed = one.replace(at + 2, at + 2, new Slice(x, 0, 0));
    const split = t.parse('X x\n\n[ABC](https://a.test)[ABC](https://a.test)\n\nY y\n');
    expect(links(applied(typed, split).doc)).toBe(2);
  });

  it('makes one edit, not thousands, for a change to every other block of a long page', async () => {
    const t = await transformer();
    const { schema } = t.parse('x').type;
    const page = (changed: boolean) =>
      schema.topNodeType.create(
        null,
        Array.from({ length: 16_000 }, (_, i) =>
          schema.node(
            'paragraph',
            null,
            schema.text(`Paragraph ${i}${changed && i % 2 === 0 ? ' more' : ''}.`),
          ),
        ),
      );
    const [doc, next] = [page(false), page(true)];
    const { doc: shown, edits } = applied(doc, next);
    expect(shown.eq(next)).toBe(true);
    expect(edits).toHaveLength(1);
    // A table before them losing a column, which one edit can't make.
    const table = (columns: string) => t.parse(`${columns}\n${columns.replace(/[^|]+/g, ' - ')}\n`);
    const withTable = (head: Node, rest: Node) =>
      schema.topNodeType.create(null, [head.child(0), ...rest.content.content]);
    const tables = (count: number) => {
      const [was, now] = [page(false), page(true)].map((whole) =>
        schema.topNodeType.create(null, whole.content.content.slice(0, count)),
      );
      if (!was || !now) throw new Error('the pages');
      return [withTable(table('| a | b |'), was), withTable(table('| a |'), now)] as const;
    };
    const [before, after] = tables(16_000);
    const taken = applied(before, after);
    expect(unnumbered(taken.doc).eq(unnumbered(after))).toBe(true);
    expect(taken.edits).toHaveLength(1);
    // Four times the blocks, about four times the work, not the square.
    const take = ([was, now]: readonly [Node, Node]) => applied(was, now);
    expect(growth(schema, take, tables(4_000), tables(16_000))).toBeLessThan(8);
  });
});
