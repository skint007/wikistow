import { closeHistory, undo } from '@milkdown/kit/prose/history';
import type { Node } from '@milkdown/kit/prose/model';
import { EditorState, TextSelection, type Command } from '@milkdown/kit/prose/state';
import { CellSelection } from '@milkdown/kit/prose/tables';
import { act, createRef, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import { userEvent } from 'vite-plus/test/browser/context';
import type { EditorSurfaceHandle, LinkAssist } from '../src/page/editor/surface.ts';
import { loadSyntaxNodes, transformer } from '../src/page/editor/visual/config.ts';
import { fidelityOf, withLf, writesAsShown } from '../src/page/editor/visual/fidelity.ts';
import {
  alignColumns,
  changeTable,
  insertTable,
  tableInsertable,
  type TableChange,
} from '../src/page/editor/visual/tables.ts';
import VisualSurface from '../src/page/editor/visual/visual-surface.tsx';
import '@milkdown/kit/prose/view/style/prosemirror.css';
import '../src/styles/app.css';
import { viewOf } from './editor-view.ts';
import { pollActing } from './acting.ts';

// Tables in the visual editor (#818): Insert table, the bar over the table
// the cursor is in, Tab between cells, each change written as a GFM pipe
// table the write-time guard takes, and a table left alone written as it was.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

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
  dom: HTMLElement;
  container: HTMLElement;
  changes: string[];
  /** What it wrote that doesn't read as it shows. */
  unfaithful: string[];
  unmount: () => void;
};

const mounted: Mounted[] = [];
afterEach(() => {
  for (const m of mounted.splice(0)) m.unmount();
});

async function mount(initial: string): Promise<Mounted> {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const ref = createRef<EditorSurfaceHandle>();
  const changes: string[] = [];
  const unfaithful: string[] = [];
  await loadSyntaxNodes();
  await act(async () =>
    root.render(
      <StrictMode>
        <VisualSurface
          ref={ref}
          initial={initial}
          onChange={(markdown) => changes.push(markdown)}
          links={links}
          attachments={{ list: [], url: async () => null }}
          onFiles={() => {}}
          onUnfaithful={(markdown) => unfaithful.push(markdown)}
        />
      </StrictMode>,
    ),
  );
  await pollActing(() => container.querySelectorAll('.ProseMirror').length, {
    timeout: 10_000,
  }).toBe(1);
  const dom = container.querySelector<HTMLElement>('#page-visual');
  if (!ref.current || !dom) throw new Error('The editor did not mount');
  let gone = false;
  const m: Mounted = {
    dom,
    container,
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

/** Focus the editor with the cursor just before `text`. */
function caretAt(m: Mounted, text: string, offset = 0) {
  const view = viewOf(m.dom);
  act(() => {
    view.focus();
    const at = find(view.state.doc, text) + offset;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at)));
  });
}

const run = (m: Mounted, command: Command) => {
  const view = viewOf(m.dom);
  let ran = false;
  act(() => void (ran = command(view.state, view.dispatch, view)));
  return ran;
};

const TABLE = '| A | B |\n| - | :-: |\n| 1 | 2 |\n| 3 | 4 |\n';

describe('changes to a table', () => {
  it('are each written as a GFM pipe table the write-time guard takes', async () => {
    const t = await transformer();
    const { plugins } = viewOf((await mount('')).dom).state;
    const pages = [
      TABLE,
      'Before.\n\n| Left | Center | Right |\n| :--- | :---: | ---: |\n| a | b | c |\n\nAfter.\n',
      '| A | B |\n| --- | --- |\n| a | b |\n',
      '| Link | `code` |\n| --- | --- |\n| [[Page\\|Alias]] | **bold** |\n| x | y |\n',
      '* item\n\n  | A |\n  | - |\n  | 1 |\n',
    ];
    const changes: [string, Command][] = [
      ...(
        [
          'rowAbove',
          'rowBelow',
          'columnLeft',
          'columnRight',
          'deleteRow',
          'deleteColumn',
          'rowUp',
          'rowDown',
          'columnLeftward',
          'columnRightward',
          'deleteTable',
        ] as TableChange[]
      ).map((change): [string, Command] => [change, changeTable(change)]),
      ...(['left', 'center', 'right', null] as const).map((a): [string, Command] => [
        `align ${a}`,
        alignColumns(a),
      ]),
    ];
    const refused: string[] = [];
    let applied = 0;
    for (const page of pages) {
      expect(fidelityOf(page, t).visual).toBe(true);
      const doc = t.parse(withLf(page));
      // A cursor in each cell.
      const cells: number[] = [];
      doc.descendants((node, pos) => {
        if (node.type.name === 'table_cell' || node.type.name === 'table_header')
          cells.push(pos + 2);
        return !node.isTextblock;
      });
      for (const at of cells)
        for (const [name, command] of changes) {
          const state = EditorState.create({
            doc,
            plugins,
            selection: TextSelection.create(doc, at),
          });
          command(state, (tr) => {
            applied++;
            const next = state.apply(tr).doc;
            const written = t.serialize(next);
            if (!writesAsShown(next, written, t.parse) || !fidelityOf(written, t).visual)
              refused.push(`${name} at ${at} in ${JSON.stringify(page)}: ${written}`);
          });
        }
    }
    expect(refused).toEqual([]);
    expect(applied).toBeGreaterThan(200);
  });

  it('add, move and delete rows, the header and a row under it always kept', async () => {
    const m = await mount(TABLE);
    caretAt(m, '1');
    expect(run(m, changeTable('rowAbove'))).toBe(true);
    expect(run(m, changeTable('rowDown'))).toBe(true);
    await expect
      .poll(() => m.changes.at(-1))
      .toBe('| A |  B  |\n| - | :-: |\n|   |     |\n| 3 |  4  |\n| 1 |  2  |\n');
    // The new row's cells take their columns' alignment.
    const view = viewOf(m.dom);
    expect(view.state.doc.firstChild?.child(1).child(1).attrs['alignment']).toBe('center');
    // The cursor stayed in its cell, which moved down.
    expect(view.state.selection.$head.parent.textContent).toBe('1');
    caretAt(m, 'A');
    // Not above, nor away, nor in place of the header.
    expect(run(m, changeTable('rowAbove'))).toBe(false);
    expect(run(m, changeTable('rowUp'))).toBe(false);
    expect(run(m, changeTable('rowDown'))).toBe(false);
    expect(run(m, changeTable('deleteRow'))).toBe(false);
    caretAt(m, '3');
    expect(run(m, changeTable('rowUp'))).toBe(true);
    expect(run(m, changeTable('rowUp'))).toBe(false);
    expect(run(m, changeTable('deleteRow'))).toBe(true);
    expect(run(m, changeTable('deleteRow'))).toBe(true);
    // The last row under the header stays.
    expect(run(m, changeTable('deleteRow'))).toBe(false);
    await expect.poll(() => m.changes.at(-1)).toBe('| A |  B  |\n| - | :-: |\n| 1 |  2  |\n');
  });

  it('add, move, align and delete columns', async () => {
    const m = await mount(TABLE);
    caretAt(m, '2');
    expect(run(m, changeTable('columnRight'))).toBe(true);
    expect(run(m, changeTable('columnLeftward'))).toBe(true);
    expect(run(m, changeTable('columnLeftward'))).toBe(false);
    expect(run(m, alignColumns('right'))).toBe(true);
    // The column moved keeps its own alignment, the header's.
    await expect
      .poll(() => m.changes.at(-1))
      .toBe('|  B | A |   |\n| -: | - | - |\n|  2 | 1 |   |\n|  4 | 3 |   |\n');
    expect(run(m, changeTable('deleteColumn'))).toBe(true);
    expect(run(m, changeTable('deleteColumn'))).toBe(true);
    // The last column stays.
    expect(run(m, changeTable('deleteColumn'))).toBe(false);
    await expect.poll(() => m.changes.at(-1)).toBe('|   |\n| - |\n|   |\n|   |\n');
  });

  it('undo without cutting a word, once a row added was given text (#1822)', async () => {
    const m = await mount(
      '| a1 | b1 | c1 |\n| - | - | - |\n| alpha | bravo | charlie |\n| delta | echo | foxtrot |\n',
    );
    const view = viewOf(m.dom);
    const rows = () => {
      const all: string[][] = [];
      view.state.doc.child(0).forEach((row) => {
        all.push(row.children.map((cell) => cell.textContent));
      });
      return all;
    };
    const first = rows();
    caretAt(m, 'foxtrot', 7);
    act(() => view.dispatch(closeHistory(view.state.tr.insertText(' mine'))));
    caretAt(m, 'a1');
    expect(run(m, changeTable('columnLeft'))).toBe(true);
    caretAt(m, 'a1');
    expect(run(m, changeTable('rowBelow'))).toBe(true);
    // Someone else fills the last cell of the row added, just before the next row.
    act(() => {
      const next = view.state.doc.resolve(find(view.state.doc, 'alpha'));
      const at = next.before(2) - 3;
      view.dispatch(view.state.tr.insertText('given', at).setMeta('addToHistory', false));
    });
    expect(rows()[1]).toEqual(['', '', '', 'given']);
    for (let i = 0; i < 3; i++) expect(run(m, undo)).toBe(true);
    expect(rows()).toEqual(first);
  });

  it('delete the table, and none goes where it can’t', async () => {
    const m = await mount(`Before.\n\n${TABLE}\nAfter.\n`);
    caretAt(m, 'Before.');
    expect(run(m, changeTable('deleteTable'))).toBe(false);
    caretAt(m, '4');
    expect(run(m, changeTable('deleteTable'))).toBe(true);
    await expect.poll(() => m.changes.at(-1)).toBe('Before.\n\nAfter.\n');
    expect(viewOf(m.dom).state.selection.$head.parent.textContent).toBe('After.');
  });
});

describe('Insert table', () => {
  it('puts a table with a header row in place of an empty paragraph, the cursor in it', async () => {
    const m = await mount('Before.\n\n');
    const view = viewOf(m.dom);
    act(() => {
      view.focus();
      const tr = view.state.tr.insert(
        view.state.doc.content.size,
        view.state.schema.nodes['paragraph']!.create(),
      );
      view.dispatch(tr.setSelection(TextSelection.atEnd(tr.doc)));
    });
    expect(run(m, insertTable(3, 2))).toBe(true);
    await userEvent.keyboard('Name');
    await expect
      .poll(() => m.changes.at(-1))
      .toBe('Before.\n\n| Name |   |   |\n| ---- | - | - |\n|      |   |   |\n|      |   |   |\n');
    // Not in a table.
    expect(tableInsertable(viewOf(m.dom).state)).toBe(false);
  });

  it('puts the cursor in the new table, not one just like it under it', async () => {
    const m = await mount('Before.\n\n|   |\n| - |\n|   |\n');
    caretAt(m, 'Before.', 7);
    expect(run(m, insertTable(1, 1))).toBe(true);
    await userEvent.keyboard('Name');
    await expect
      .poll(() => m.changes.at(-1))
      .toBe('Before.\n\n| Name |\n| ---- |\n|      |\n\n|   |\n| - |\n|   |\n');
  });

  it('splits the paragraph the cursor is in, and goes nowhere in code', async () => {
    const m = await mount('Some text.\n\n```\ncode\n```\n');
    caretAt(m, ' text');
    expect(run(m, insertTable(1, 1))).toBe(true);
    await expect
      .poll(() => m.changes.at(-1))
      .toBe(
        // The space it split at kept, as a character reference.
        'Some\n\n|   |\n| - |\n|   |\n\n&#x20;text.\n\n```\ncode\n```\n',
      );
    caretAt(m, 'code');
    expect(run(m, insertTable(2, 2))).toBe(false);
  });

  it('goes nowhere over a selection with either end in a table', async () => {
    const m = await mount('Before\n\n| A | B |\n| - | - |\n| 1 | 2 |\n');
    const view = viewOf(m.dom);
    const inside = find(view.state.doc, '1') + 1;
    for (const [anchor, head] of [
      [inside, 1],
      [1, inside],
    ] as const) {
      act(() => {
        view.dispatch(
          view.state.tr.setSelection(TextSelection.create(view.state.doc, anchor, head)),
        );
      });
      expect(tableInsertable(view.state)).toBe(false);
    }
  });

  it('asks for the size with a grid, by pointer or keys', async () => {
    const m = await mount('Text.\n');
    caretAt(m, 'Text.', 5);
    const button = m.container.querySelector<HTMLElement>('[aria-label="Insert table"]')!;
    await userEvent.click(button);
    await pollActing(() =>
      document.querySelector<HTMLElement>('[role="grid"][aria-label="Table size"]'),
    ).not.toBeNull();
    // It opens on 3 by 2; the keys move it.
    expect(document.activeElement?.getAttribute('aria-label')).toBe('3 by 2');
    await userEvent.keyboard('{ArrowRight}{ArrowDown}{ArrowDown}');
    expect(document.activeElement?.getAttribute('aria-label')).toBe('4 by 4');
    expect(document.activeElement?.getAttribute('aria-selected')).toBe('true');
    // Pointing at a size, Enter puts that size in, not the cell focused.
    await userEvent.hover(document.querySelector<HTMLElement>('[data-size="5x5"]')!);
    expect(document.activeElement?.getAttribute('aria-label')).toBe('4 by 4');
    await userEvent.keyboard('{Enter}');
    await expect.poll(() => m.changes.at(-1)).toMatch(/^Text\.\n\n(\| +){5}\|\n/);
    expect(
      m.changes
        .at(-1)
        ?.split('\n')
        .filter((line) => line.startsWith('|')),
    ).toHaveLength(7);
    // The cursor is in the new table's first cell.
    expect(document.activeElement).toBe(m.dom);
    expect(viewOf(m.dom).state.selection.$head.parent.type.name).toBe('paragraph');
    expect(viewOf(m.dom).state.selection.$head.node(-1).type.name).toBe('table_header');
  });
});

describe('Insert table, anywhere it goes', () => {
  it('leaves a page the write-time guard takes, in lists, tasks, quotes and headings', async () => {
    const t = await transformer();
    const { plugins } = viewOf((await mount('')).dom).state;
    const pages = [
      '- one\n- two\n- three\n',
      '- [ ] task one\n- [ ] task two\n',
      'Text before.\n\n- one\n- two\n',
      '- one\n\n- two\n',
      '> - a\n>   b\n',
      '1. first\n2. second\n',
      '# A heading\n\nText.\n',
      '> Quoted text.\n',
      '- x\n  | A |\n  | - |\n  | 1 |\n- y\n',
    ];
    const refused: string[] = [];
    let inserted = 0;
    for (const page of pages) {
      const doc = t.parse(withLf(page));
      // The start, middle and end of each text block.
      const places: number[] = [];
      doc.descendants((node, pos) => {
        if (!node.isTextblock) return true;
        const size = node.content.size;
        places.push(pos + 1, pos + 1 + Math.floor(size / 2), pos + 1 + size);
        return false;
      });
      for (const at of places) {
        const state = EditorState.create({
          doc,
          plugins,
          selection: TextSelection.create(doc, at),
        });
        insertTable(2, 1)(state, (tr) => {
          inserted++;
          const next = state.apply(tr).doc;
          const written = t.serialize(next);
          if (!writesAsShown(next, written, t.parse) || !fidelityOf(written, t).visual)
            refused.push(`at ${at} in ${JSON.stringify(page)}: ${JSON.stringify(written)}`);
        });
      }
    }
    expect(refused).toEqual([]);
    expect(inserted).toBeGreaterThan(40);
  });
});

describe('a table with no rows under its header', () => {
  it('takes rows from Tab and the bar, and is deleted', async () => {
    const m = await mount('| A | B |\n| - | - |\n\nAfter.\n');
    caretAt(m, 'B', 1);
    await userEvent.keyboard('{Tab}');
    await userEvent.keyboard('x');
    await expect.poll(() => m.changes.at(-1)).toBe('| A | B |\n| - | - |\n| x |   |\n\nAfter.\n');
    const other = await mount('| A | B |\n| - | - |\n\nAfter.\n');
    caretAt(other, 'A', 1);
    await pollActing(() =>
      other.container.querySelector('[role="toolbar"][aria-label="Table"]'),
    ).not.toBeNull();
    await userEvent.click(
      other.container.querySelector<HTMLElement>('[aria-label="Row actions"]')!,
    );
    await pollActing(() =>
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (element) => element.textContent === 'Insert row below',
      ),
    ).toBeDefined();
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (element) => element.textContent === 'Insert row below',
    );
    expect(item?.dataset['disabled']).toBeUndefined();
    await userEvent.click(item!);
    await expect
      .poll(() => other.changes.at(-1))
      // One row: the one making it whole gave it.
      .toBe('| A | B |\n| - | - |\n|   |   |\n\nAfter.\n');
    await userEvent.click(
      other.container.querySelector<HTMLElement>('[aria-label="Delete table"]')!,
    );
    await expect.poll(() => other.changes.at(-1)).toBe('After.\n');
  });
});

describe('a table with a short row', () => {
  it('takes a row from Insert row below, the short row filled too', async () => {
    const m = await mount('| A | B |\n| - | - |\n| c |\n\nAfter.\n');
    caretAt(m, 'c', 1);
    await pollActing(() =>
      m.container.querySelector('[role="toolbar"][aria-label="Table"]'),
    ).not.toBeNull();
    await userEvent.click(m.container.querySelector<HTMLElement>('[aria-label="Row actions"]')!);
    await pollActing(() =>
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (element) => element.textContent === 'Insert row below',
      ),
    ).toBeDefined();
    await userEvent.click(
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (element) => element.textContent === 'Insert row below',
      )!,
    );
    await expect
      .poll(() => m.changes.at(-1))
      .toBe('| A | B |\n| - | - |\n| c |   |\n|   |   |\n\nAfter.\n');
  });
});

describe('one table’s bar and keys', () => {
  it('never act on another table the selection moved to', async () => {
    const m = await mount('| H |\n| - |\n| Keep |\n| Gone |\n\n| S |\n| - |\n| Safe |\n');
    caretAt(m, 'Gone', 1);
    await pollActing(() =>
      m.container.querySelector('[role="toolbar"][aria-label="Table"]'),
    ).not.toBeNull();
    await userEvent.keyboard('{Control>}{F9}{/Control}{End}');
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Delete table');
    // Someone else deletes Gone's row, and the selection lands in the other table.
    const view = viewOf(m.dom);
    act(() => {
      const $text = view.state.doc.resolve(find(view.state.doc, 'Gone'));
      const depth = $text.depth - 2;
      const from = $text.before(depth);
      const tr = view.state.tr.delete(from, from + $text.node(depth).nodeSize);
      view.dispatch(tr.setSelection(TextSelection.create(tr.doc, find(tr.doc, 'S') + 1)));
    });
    await userEvent.keyboard('{Enter}');
    expect(view.state.doc.textContent).toBe('HKeepSSafe');
  });

  it('leave a header-only table far below an edit as it was written (#825)', async () => {
    // Four blocks made one: prosemirror-tables looked only three ahead for
    // each block it had, so the table looked changed and got a row.
    for (const table of ['|H|\n|-|\n', '> |H|\n> |-|\n']) {
      const m = await mount(`One.\n\nTwo.\n\nThree.\n\nFour.\n\n${table}`);
      const view = viewOf(m.dom);
      m.dom.focus();
      act(() =>
        view.dispatch(
          view.state.tr.setSelection(
            TextSelection.create(view.state.doc, 1, find(view.state.doc, 'Four.') + 5),
          ),
        ),
      );
      await userEvent.keyboard('x');
      await expect.poll(() => m.changes.at(-1)).toBe(`x\n\n${table}`);
      m.unmount();
    }
  });

  it('mend the tables a change reaches as prosemirror-tables does, and only those', async () => {
    // Someone else takes a cell out of a row: the row gets an empty one back.
    const m = await mount('|H|\n|-|\n\n| A | B |\n| - | - |\n| a | b |\n');
    const view = viewOf(m.dom);
    act(() => {
      const $text = view.state.doc.resolve(find(view.state.doc, 'b'));
      const cell = $text.before($text.depth - 1);
      view.dispatch(view.state.tr.delete(cell, cell + $text.node($text.depth - 1).nodeSize));
    });
    await expect.poll(() => m.changes.at(-1)).toBe('|H|\n|-|\n\n| A | B |\n| - | - |\n| a |   |\n');
    // A selection from text into a table, when someone else's change
    // there makes the table mended, is mended with it.
    const n = await mount('Before\n\n| Alpha | Beta |\n| - | - |\n');
    const other = viewOf(n.dom);
    n.dom.focus();
    act(() => {
      const { doc } = other.state;
      const at = find(doc, 'Before') + 4;
      other.dispatch(
        other.state.tr.setSelection(TextSelection.create(doc, at, find(doc, 'Beta') + 2)),
      );
    });
    act(() => {
      const at = find(other.state.doc, 'Beta');
      other.dispatch(other.state.tr.delete(at, at + 2));
    });
    await userEvent.keyboard('x');
    await expect
      .poll(() => n.changes.at(-1))
      .toBe('x\n\n| Alpha | ta |\n| ----- | -- |\n|       |    |\n');
  });

  it('leave a header-only table beside a table deleted, and its undo, as it was', async () => {
    const page = '| A |\n| - |\n| a |\n\n|H|\n|-|\n';
    const m = await mount(page);
    const view = viewOf(m.dom);
    act(() => view.dispatch(view.state.tr.delete(0, view.state.doc.child(0).nodeSize)));
    await expect.poll(() => m.changes.at(-1)).toBe('|H|\n|-|\n');
    expect(run(m, undo)).toBe(true);
    await expect.poll(() => m.changes.at(-1)).toBe(page);
  });

  it('mend a header-only table a mark is put on in it, as prosemirror-tables does', async () => {
    const m = await mount('|H|\n|-|\n');
    const view = viewOf(m.dom);
    const at = find(view.state.doc, 'H');
    const strong = view.state.schema.marks['strong'];
    if (!strong) throw new Error('No bold');
    act(() => view.dispatch(view.state.tr.addMark(at, at + 1, strong.create())));
    await expect.poll(() => m.changes.at(-1)).toBe('| **H** |\n| ----- |\n|       |\n');
  });

  it('mend tables pasted, as prosemirror-tables does', async () => {
    for (const [html, written] of [
      // A span past the table's end, shortened.
      [
        '<table><tr><th>A</th><th>B</th></tr><tr><td rowspan="2">a</td><td>b</td></tr></table>',
        'Para\n\n| A | B |\n| - | - |\n| a | b |\n',
      ],
      // A row of no cells, given one.
      [
        '<table><tr><th>A</th></tr><tr></tr><tr><td>B</td></tr></table>',
        'Para\n\n| A |\n| - |\n|   |\n| B |\n',
      ],
    ] as const) {
      const m = await mount('Para\n');
      caretAt(m, 'Para', 4);
      const transfer = new DataTransfer();
      transfer.setData('text/html', html);
      transfer.setData('text/plain', 'x');
      act(() => {
        m.dom.dispatchEvent(
          new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }),
        );
      });
      await expect.poll(() => m.changes.at(-1), { message: html }).toBe(written);
      expect(m.unfaithful, html).toEqual([]);
      m.unmount();
    }
  });

  it('leave a header-only table nobody touched as it was written', async () => {
    const m = await mount('| A | B |\n| - | - |\n| a | b |\n\n|X| Y|\n|-|-|\n');
    caretAt(m, 'A', 1);
    await userEvent.keyboard('{Tab}z');
    await expect.poll(() => m.changes.at(-1)).toMatch(/\n\n\|X\| Y\|\n\|-\|-\|\n$/);
    // Tab selected B's text, which z took the place of.
    expect(m.changes.at(-1)).toMatch(/^\| A \| z \|\n/);
  });
});

describe('a menu of the bar', () => {
  it('closes as the table changes under it, doing nothing to the row the cursor moved to', async () => {
    const m = await mount(
      '| H | I |\n| - | - |\n| Alpha | a |\n| Beta | b |\n| Gamma | c |\n\nAfter.\n',
    );
    caretAt(m, 'Alpha', 1);
    await pollActing(() =>
      m.container.querySelector('[role="toolbar"][aria-label="Table"]'),
    ).not.toBeNull();
    await userEvent.click(m.container.querySelector<HTMLElement>('[aria-label="Row actions"]')!);
    const item = (name: string) =>
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (element) => element.textContent === name,
      );
    await pollActing(() => item('Delete row')).toBeDefined();
    const view = viewOf(m.dom);
    // Someone else typing anywhere in the table closes it: it acts only on the table as it opened.
    act(() => {
      view.dispatch(view.state.tr.insertText('!', find(view.state.doc, 'c') + 1));
    });
    await pollActing(() => item('Delete row')).toBeUndefined();
    await userEvent.click(m.container.querySelector<HTMLElement>('[aria-label="Row actions"]')!);
    await pollActing(() => item('Delete row')).toBeDefined();
    // While someone else's change to another block leaves it open.
    act(() => {
      view.dispatch(view.state.tr.insertText('?', find(view.state.doc, 'After.') + 6));
    });
    await act(async () => {});
    expect(item('Delete row')).toBeDefined();
    // Someone else moves Alpha's row under Beta's, the cursor going to Beta's.
    act(() => {
      const $text = view.state.doc.resolve(find(view.state.doc, 'Alpha'));
      const depth = $text.depth - 2;
      const from = $text.before(depth);
      const row = $text.node(depth);
      const tr = view.state.tr.delete(from, from + row.nodeSize);
      view.dispatch(tr.insert(from + tr.doc.resolve(from).nodeAfter!.nodeSize, row));
    });
    await pollActing(() => item('Delete row')).toBeUndefined();
    expect(view.state.doc.textContent).toBe('HIBetabAlphaaGammac!After.?');
    await userEvent.click(m.container.querySelector<HTMLElement>('[aria-label="Row actions"]')!);
    await pollActing(() => item('Delete row')).toBeDefined();
    // Someone else deletes the cursor's row, the cursor going to the next.
    expect(view.state.selection.$head.parent.textContent).toBe('Beta');
    act(() => {
      const $text = view.state.selection.$head;
      const depth = $text.depth - 2;
      const from = $text.before(depth);
      view.dispatch(view.state.tr.delete(from, from + $text.node(depth).nodeSize));
    });
    await pollActing(() => item('Delete row')).toBeUndefined();
    expect(view.state.doc.textContent).toBe('HIAlphaaGammac!After.?');
  });
});

describe('a menu of the bar, on rows alike', () => {
  it('closes as the row it would act on changes, though the cell selected reads the same', async () => {
    const m = await mount('| H | Name |\n| - | - |\n| Same | Alpha |\n| Same | Beta |\n');
    caretAt(m, 'Same', 1);
    await pollActing(() =>
      m.container.querySelector('[role="toolbar"][aria-label="Table"]'),
    ).not.toBeNull();
    await userEvent.click(m.container.querySelector<HTMLElement>('[aria-label="Row actions"]')!);
    const item = () =>
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (element) => element.textContent === 'Delete row',
      );
    await pollActing(item).toBeDefined();
    // Someone else moves Beta's row above Alpha's: the cursor's row index stays.
    const view = viewOf(m.dom);
    act(() => {
      const $text = view.state.doc.resolve(find(view.state.doc, 'Beta'));
      const depth = $text.depth - 2;
      const from = $text.before(depth);
      const row = $text.node(depth);
      const above = from - (view.state.doc.resolve(from).nodeBefore?.nodeSize ?? 0);
      const tr = view.state.tr.delete(from, from + row.nodeSize);
      view.dispatch(tr.insert(above, row));
    });
    await pollActing(item).toBeUndefined();
    expect(view.state.doc.textContent).toBe('HNameSameBetaSameAlpha');
  });
});

describe('the bar, as another table takes its table’s place', () => {
  it('deletes nothing by keys, and a menu on rows marked apart closes as they swap', async () => {
    const m = await mount(
      '| A | B |\n| - | - |\n| first | row |\n\n| C | D |\n| - | - |\n| second | data |\n',
    );
    caretAt(m, 'A', 1);
    await pollActing(() =>
      m.container.querySelector('[role="toolbar"][aria-label="Table"]'),
    ).not.toBeNull();
    await userEvent.keyboard('{Control>}{F9}{/Control}{End}');
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Delete table');
    // Someone else deletes the first table and changes the second, in one change.
    const view = viewOf(m.dom);
    act(() => {
      const first = view.state.doc.firstChild!;
      const tr = view.state.tr.delete(0, first.nodeSize);
      const at = find(tr.doc, 'data');
      tr.insertText('corrected', at, at + 4);
      view.dispatch(tr.setSelection(TextSelection.create(tr.doc, find(tr.doc, 'C') + 1)));
    });
    await userEvent.keyboard('{Enter}');
    expect(view.state.doc.textContent).toBe('CDsecondcorrected');
  });

  it('closes a menu as columns alike but for a link’s address swap', async () => {
    const m = await mount('| [Guide](/a) | [Guide](/b) |\n| --- | --- |\n| Start | Start |\n');
    const view = viewOf(m.dom);
    act(() => {
      view.focus();
      const at = find(view.state.doc, 'Start');
      const second = view.state.doc.resolve(at).end() + 3;
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, second + 1)));
    });
    expect(view.state.selection.$head.index(-2)).toBe(1);
    await pollActing(() =>
      m.container.querySelector('[role="toolbar"][aria-label="Table"]'),
    ).not.toBeNull();
    await userEvent.click(m.container.querySelector<HTMLElement>('[aria-label="Column actions"]')!);
    const item = () =>
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (element) => element.textContent === 'Delete column',
      );
    await pollActing(item).toBeDefined();
    // Someone else swaps the two columns' cells, row by row.
    act(() => {
      const tr = view.state.tr;
      view.state.doc.firstChild!.forEach((row, offset) => {
        const from = tr.mapping.map(1 + offset + 1);
        tr.replaceWith(from, from + row.content.size, [row.child(1), row.child(0)]);
      });
      view.dispatch(tr);
    });
    await pollActing(item).toBeUndefined();
  });

  it('acts on nothing as a table alike takes the place of its table', async () => {
    const twins =
      '| Item | Qty |\n| - | - |\n| Lunch | 1 |\n\n| Item | Qty |\n| - | - |\n| Lunch | 2 |\n';
    const deleteFirst = (view: ReturnType<typeof viewOf>) =>
      act(() => {
        const first = view.state.doc.firstChild!;
        const tr = view.state.tr.delete(0, first.nodeSize);
        view.dispatch(tr.setSelection(TextSelection.create(tr.doc, 3)));
      });
    // Delete table, by keys.
    const m = await mount(twins);
    caretAt(m, 'Item', 1);
    await pollActing(() =>
      m.container.querySelector('[role="toolbar"][aria-label="Table"]'),
    ).not.toBeNull();
    await userEvent.keyboard('{Control>}{F9}{/Control}{End}');
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Delete table');
    deleteFirst(viewOf(m.dom));
    await userEvent.keyboard('{Enter}');
    expect(viewOf(m.dom).state.doc.textContent).toBe('ItemQtyLunch2');
    // A menu's item.
    const other = await mount(twins);
    caretAt(other, 'Item', 1);
    await pollActing(() =>
      other.container.querySelector('[role="toolbar"][aria-label="Table"]'),
    ).not.toBeNull();
    await userEvent.click(
      other.container.querySelector<HTMLElement>('[aria-label="Row actions"]')!,
    );
    const item = () =>
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (element) => element.textContent === 'Insert row below',
      );
    await pollActing(item).toBeDefined();
    deleteFirst(viewOf(other.dom));
    await pollActing(item).toBeUndefined();
    expect(viewOf(other.dom).state.doc.firstChild?.childCount).toBe(2);
  });

  it('closes a menu as rows alike in text but not in marks swap', async () => {
    const m = await mount(
      '| Label | Value |\n| - | - |\n| Same | **Write** |\n| Same | *Write* |\n',
    );
    caretAt(m, 'Same', 1);
    await pollActing(() =>
      m.container.querySelector('[role="toolbar"][aria-label="Table"]'),
    ).not.toBeNull();
    await userEvent.click(m.container.querySelector<HTMLElement>('[aria-label="Row actions"]')!);
    const item = () =>
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (element) => element.textContent === 'Delete row',
      );
    await pollActing(item).toBeDefined();
    const view = viewOf(m.dom);
    act(() => {
      const table = view.state.doc.firstChild!;
      const [first, second] = [table.child(1), table.child(2)];
      const from = 1 + table.child(0).nodeSize;
      const tr = view.state.tr.replaceWith(from, from + first.nodeSize + second.nodeSize, [
        second,
        first,
      ]);
      view.dispatch(tr);
    });
    await pollActing(item).toBeUndefined();
  });
});

describe('keys', () => {
  it('Tab and Shift+Tab move between cells, Tab in the last adds a row', async () => {
    const m = await mount('| A | B |\n| - | - |\n| 1 | 2 |\n');
    caretAt(m, 'A', 1);
    await userEvent.keyboard('{Tab}');
    expect(viewOf(m.dom).state.selection.$head.parent.textContent).toBe('B');
    await userEvent.keyboard('{Shift>}{Tab}{/Shift}');
    expect(viewOf(m.dom).state.selection.$head.parent.textContent).toBe('A');
    // The last cell selected whole, as a triple click selects it, counts too.
    const view = viewOf(m.dom);
    act(() => {
      view.focus();
      const at = view.state.doc.resolve(find(view.state.doc, '2'));
      const cell = view.state.doc.resolve(at.before(at.depth - 1));
      view.dispatch(view.state.tr.setSelection(new CellSelection(cell)));
    });
    await userEvent.keyboard('{Tab}');
    await userEvent.keyboard('new');
    await expect
      .poll(() => m.changes.at(-1))
      .toBe('| A   | B |\n| --- | - |\n| 1   | 2 |\n| new |   |\n');
  });
});

describe('the bar', () => {
  it('shows over the table the cursor is in, while the editor has the focus', async () => {
    const m = await mount(`Before.\n\n${TABLE}\nAfter.\n`);
    const bar = () =>
      m.container.querySelector<HTMLElement>('[role="toolbar"][aria-label="Table"]');
    caretAt(m, 'Before.');
    expect(bar()).toBeNull();
    caretAt(m, '3');
    await pollActing(() => bar()).not.toBeNull();
    expect(getComputedStyle(bar()!.parentElement!).display).not.toBe('none');
    caretAt(m, 'After.');
    expect(getComputedStyle(bar()!.parentElement!).display).toBe('none');
  });

  it('is reached by keys, its menus say what applies, and changes go back to the text', async () => {
    const m = await mount(TABLE);
    caretAt(m, 'A');
    await pollActing(() =>
      m.container.querySelector('[role="toolbar"][aria-label="Table"]'),
    ).not.toBeNull();
    await userEvent.keyboard('{Control>}{F9}{/Control}');
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Row actions');
    await userEvent.keyboard('{Enter}');
    const item = (name: string) =>
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (element) => element.textContent === name,
      );
    await pollActing(() => item('Insert row below')).toBeDefined();
    // In the header row.
    expect(item('Insert row above')?.dataset['disabled']).toBe('');
    expect(item('Delete row')?.dataset['disabled']).toBe('');
    expect(item('Insert row below')?.dataset['disabled']).toBeUndefined();
    await userEvent.click(item('Insert row below')!);
    await expect
      .poll(() => m.changes.at(-1))
      .toBe('| A |  B  |\n| - | :-: |\n|   |     |\n| 1 |  2  |\n| 3 |  4  |\n');
    await pollActing(() => document.activeElement).toBe(m.dom);
    // Escape from the bar goes back to the text too.
    await userEvent.keyboard('{Control>}{F9}{/Control}');
    await userEvent.keyboard('{ArrowRight}{ArrowRight}');
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Align column');
    await userEvent.keyboard('{Escape}');
    expect(document.activeElement).toBe(m.dom);
    // By pointer, the bar stays while its menu is open.
    await userEvent.click(m.container.querySelector<HTMLElement>('[aria-label="Column actions"]')!);
    await pollActing(() => item('Insert column right')).toBeDefined();
    await userEvent.click(item('Insert column right')!);
    await expect
      .poll(() => m.changes.at(-1))
      .toBe(
        '| A |   |  B  |\n| - | - | :-: |\n|   |   |     |\n| 1 |   |  2  |\n| 3 |   |  4  |\n',
      );
    await pollActing(() => document.activeElement).toBe(m.dom);
  });
});

describe('a table the editor didn’t change', () => {
  it('is written back as it was', async () => {
    const page = 'Notes.\n\n|Left|  Right |\n|:--|--:|\n|a|   b|\n';
    const m = await mount(page);
    caretAt(m, 'Notes.', 5);
    await userEvent.keyboard('!');
    await expect.poll(() => m.changes.at(-1)).toBe(page.replace('Notes.', 'Notes!.'));
  });

  it('keeps a tight list item tight, a list under its table', async () => {
    const page = '- x\n  | a |\n  | - |\n  | b |\n  - nested\n- y\n\nEnd.\n';
    const m = await mount(page);
    caretAt(m, 'nested', 6);
    await userEvent.keyboard('Z');
    await expect.poll(() => m.changes.at(-1)).toBe(page.replace('nested', 'nestedZ'));
  });
});
