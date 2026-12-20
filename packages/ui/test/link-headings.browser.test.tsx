import { currentCompletions } from '@codemirror/autocomplete';
import { EditorSelection } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import CodeMirrorSurface from '../src/page/editor/source/codemirror.tsx';
import type { LinkAssist } from '../src/page/editor/surface.ts';

// Another page's headings after `[[Page#` follow what the editor is told a
// page has, as the phone's index changes (#1355): a link being typed asks
// again, whether its list showed or none fitted before.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const assist = (headings: readonly string[]): LinkAssist => ({
  pages: [{ id: 'p-plan', title: 'Plan', folders: [] }],
  targets: () => null,
  selfId: 'p-self',
  table: new Map(),
  headings: async () => headings,
  ownHeadings: async () => [],
  create: null,
  pick: () => {},
  choose: () => {},
});

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const clean of cleanups.splice(0)) clean();
});

function mount(text: string, links: LinkAssist) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const render = (next: LinkAssist) =>
    act(() =>
      root.render(
        <CodeMirrorSurface
          initial={text}
          onChange={() => {}}
          links={next}
          attachments={{ list: [], url: async () => null }}
          onFiles={async () => {}}
        />,
      ),
    );
  render(links);
  const host = [...container.querySelectorAll('div')].find((div) => div.shadowRoot);
  const editor = host?.shadowRoot?.querySelector('.cm-editor');
  const view = editor instanceof HTMLElement ? EditorView.findFromDOM(editor) : null;
  if (!view) throw new Error('The editor did not mount');
  cleanups.push(() => {
    act(() => root.unmount());
    container.remove();
  });
  return { view, render };
}

/** Types `text` at the end, as the person would. */
function typeAtEnd(view: EditorView, text: string) {
  view.focus();
  const end = view.state.doc.length;
  view.dispatch({
    changes: { from: end, insert: text },
    selection: EditorSelection.cursor(end + text.length),
    userEvent: 'input.type',
  });
}

const shown = (view: EditorView) => currentCompletions(view.state).map((option) => option.label);

describe('another page’s headings while a link is typed', () => {
  it('are asked for again once the page’s headings change, as its list shows', async () => {
    const { view, render } = mount('See ', assist(['Sowing']));
    typeAtEnd(view, '[[Plan#');
    await expect.poll(() => shown(view)).toEqual(['Sowing']);
    render(assist(['Harvest']));
    await expect.poll(() => shown(view)).toEqual(['Harvest']);
  });

  it('show once they come, when none were there as the link was typed', async () => {
    let asked = 0;
    const none = assist([]);
    const { view, render } = mount('See ', { ...none, headings: async () => (asked++, []) });
    typeAtEnd(view, '[[Plan#');
    await expect.poll(() => asked).toBe(1);
    expect(shown(view)).toEqual([]);
    render(assist(['Sowing']));
    await expect.poll(() => shown(view)).toEqual(['Sowing']);
  });
});
