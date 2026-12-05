import { act, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it } from 'vite-plus/test';
import { i18n } from '../src/i18n';
import { LinkChooser } from '../src/page/editor/link-chooser.tsx';
import type { EditorSurfaceHandle } from '../src/page/editor/surface.ts';
import { loadSyntaxNodes } from '../src/page/editor/visual/config.ts';
import VisualSurface from '../src/page/editor/visual/visual-surface.tsx';
import '@milkdown/kit/prose/view/style/prosemirror.css';
import { pollActing } from './acting.ts';

// The editors' own text in the language shown (#919): what they draw
// themselves, as it changes, and names kept apart from the sentences
// around them.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const unmounts: (() => void)[] = [];
afterEach(async () => {
  for (const unmount of unmounts.splice(0)) unmount();
  await act(() => i18n.changeLanguage('en'));
});

async function render(element: React.ReactNode) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(element));
  unmounts.push(() => {
    act(() => root.unmount());
    container.remove();
  });
  return container;
}

/** The visual editor, mounted on `initial`, and its element. */
async function mount(initial: string) {
  const ref = createRef<EditorSurfaceHandle>();
  await loadSyntaxNodes();
  const container = await render(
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
  );
  await pollActing(() => container.querySelectorAll('#page-visual').length, {
    timeout: 10_000,
  }).toBe(1);
  return container;
}

/** The style the text style button shows: the one of its labels not hidden. */
const shownStyle = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>('[data-control="heading"] span span')]
    .filter((span) => span.checkVisibility({ visibilityProperty: true }))
    .map((span) => span.textContent);

it('names every heading level in the text style button, past those its menu offers', async () => {
  const container = await mount('#### Four');
  await pollActing(() => shownStyle(container)).toEqual(['Heading 4']);
});

it('draws what the visual editor made itself again as the language changes', async () => {
  const container = await mount('> [!note]\n> Water the beans.\n\n- [ ] Weed');
  const label = (selector: string) => container.querySelector(selector)?.getAttribute('aria-label');
  await pollActing(() => label('.quote-type button')).toBe('Type of quote: Note');
  expect(label('#page-visual')).toBe('Page');
  expect(label('input[type=checkbox]')).toBe('Done');

  await act(() => i18n.changeLanguage('de'));

  await pollActing(() => label('.quote-type button')).toBe('Zitatart: Hinweis');
  expect(label('#page-visual')).toBe('Seite');
  expect(label('input[type=checkbox]')).toBe('Erledigt');
  // The page is as it was.
  expect(container.querySelector('#page-visual')?.textContent).toContain('Water the beans.');
});

it('shows a title in the link chooser as written, never read as part of the sentence', async () => {
  const title = 'Plan {{target}}';
  await render(
    <LinkChooser
      link={{ key: 'k', target: title }}
      candidates={[]}
      chosen={null}
      allowed={null}
      onPick={() => {}}
      onOpenChange={() => {}}
    />,
  );
  expect(document.querySelector('[data-slot="dialog-title"]')?.textContent).toBe(
    `Which “${title}”?`,
  );
});
