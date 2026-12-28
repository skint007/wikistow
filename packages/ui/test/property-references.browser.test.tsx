import { readProperties, splitFrontmatter, type PageId, type SpaceId } from '@wikistow/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import type { LinkAssist } from '../src/page/editor/surface.ts';
import VisualSurface from '../src/page/editor/visual/visual-surface.tsx';
import { Markdown } from '../src/page/markdown.tsx';
import { bareSession, openVault } from './page-view.ts';

const session = bareSession();

// References to the page's values in its body, as the reader draws them:
// the value as text or a link chip, never HTML made from it.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
// Its properties keep their open state in the vault's account.
openVault();

const PAGE = `---
servings: 4
tags: [soup, bread]
created: 2026-10-12
goes_with: "[[Tomato soup]]"
empty:
evil: "<img src=x onerror=alert(1)> [x](javascript:alert(1)) *a* | \`b\`"
---
Serves \`=servings\`, tagged \`= this.tags\`, made \`=created\`, with \`=Goes With\`.

Then \`=evil\`, \`=nothing\`, \`=SUM(A1:A3)\` and [see \`=goes_with\`](https://example.com).

Empty: \`=empty\`.
`;

const unmounts: (() => void)[] = [];
afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
});

async function render(source: string, editing: boolean): Promise<HTMLElement> {
  const node: ReactNode = (
    <Markdown
      source={source}
      attachments={{
        ctx: session,
        page: { spaceId: 's-home' as SpaceId, pageId: 'p-self' as PageId },
        audience: 'published',
        attachments: [],
      }}
      pages={[{ id: 'p-soup', title: 'Tomato soup', folders: [] }]}
      links={new Map()}
      editing={editing ? { parentId: null, create: false } : null}
    />
  );
  const rootRoute = createRootRoute({ component: () => node });
  const page = createRoute({ getParentRoute: () => rootRoute, path: '/s/$spaceId/p/$pageId' });
  const router = createRouter({
    routeTree: rootRoute.addChildren([page]),
    history: createMemoryHistory(),
  });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    ),
  );
  unmounts.push(() => {
    act(() => root.unmount());
    container.remove();
  });
  await expect.poll(() => container.querySelector('.page-body p')).not.toBeNull();
  return container;
}

const paragraphs = (container: HTMLElement) =>
  [...container.querySelectorAll('.page-body p')].map((p) => p.textContent);

describe('a reference to one of the page’s values', () => {
  it('shows the value, a list comma-separated and a date in the reader’s locale, with a hint', async () => {
    const container = await render(PAGE, false);
    expect(paragraphs(container)[0]).toBe(
      'Serves 4, tagged soup, bread, made Oct 12, 2026, with Tomato soup.',
    );
    const servings = [...container.querySelectorAll('[data-hint]')].find(
      (element) => element.textContent === '4',
    );
    expect(servings?.getAttribute('data-hint')).toBe('servings · property');
    expect(servings?.className).toContain('decoration-dotted');
    // A page link as a chip, but as text inside a link's own text.
    const chips = container.querySelectorAll<HTMLAnchorElement>(
      '.page-body a[href="/s/s-home/p/p-soup"]',
    );
    expect(chips).toHaveLength(1);
    expect(chips[0]?.textContent).toBe('Tomato soup');
    expect(container.querySelector('a[href="https://example.com"]')?.textContent).toBe(
      'see Tomato soup',
    );
    expect(paragraphs(container)[2]).toBe('Empty: –.');
  });

  it('makes no HTML from a value, only its text', async () => {
    const container = await render(PAGE, false);
    expect(container.querySelector('.page-body img')).toBeNull();
    expect(container.querySelector('a[href^="javascript"]')).toBeNull();
    expect(container.querySelector('.page-body em')).toBeNull();
    expect(paragraphs(container)[1]).toContain(
      'Then <img src=x onerror=alert(1)> [x](javascript:alert(1)) *a* | `b`,',
    );
  });

  it('shows a name no property has as written: inert code for readers, dashed for editors', async () => {
    const reader = await render(PAGE, false);
    const codes = [...reader.querySelectorAll('.page-body code')];
    expect(codes.map((code) => code.textContent)).toEqual(['=nothing', '=SUM(A1:A3)']);
    expect(codes[0]?.hasAttribute('data-hint')).toBe(false);
    expect(codes[0]?.className).toContain('text-muted-foreground');
    expect(codes[1]?.className).toBe('');

    const editor = await render(PAGE, true);
    const unknown = [...editor.querySelectorAll('.page-body code')][0];
    expect(unknown?.getAttribute('data-hint')).toBe('No property has this name');
    expect(unknown?.className).toContain('decoration-dashed');
  });

  it('shows every reference as written on a page with no properties to show', async () => {
    const container = await render('---\n- a list\n---\nServes `=servings`.\n', false);
    expect(paragraphs(container)).toEqual(['Serves =servings.']);
    expect(container.querySelector('.page-body code')?.textContent).toBe('=servings');
  });
});

describe('a reference beside a link’s edge, or another mark’s', () => {
  // The visual editor drawing `body` of a page whose frontmatter is `frontmatter`.
  async function visual(frontmatter: string, body: string) {
    const read = readProperties(splitFrontmatter(frontmatter).frontmatter);
    const links: LinkAssist = {
      pages: [],
      targets: () => null,
      selfId: 'p-self',
      table: new Map(),
      headings: async () => [],
      ownHeadings: async () => [],
      create: () => {},
      pick: () => {},
      choose: () => {},
    };
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () =>
      root.render(
        <VisualSurface
          initial={body}
          onChange={() => {}}
          links={links}
          attachments={{ list: [], url: async () => '' }}
          onFiles={() => {}}
          properties={read.ok ? read.properties : null}
        />,
      ),
    );
    unmounts.push(() => {
      act(() => root.unmount());
      container.remove();
    });
    await expect.poll(() => container.querySelector('#page-visual p')).not.toBeNull();
    return container;
  }
  // The references shown, each its hint and its text: a value, or a name no property has.
  const shown = (within: Element | null) =>
    [...(within?.querySelectorAll<HTMLElement>('[data-hint]') ?? [])].map((element) => [
      element.dataset['hint'],
      element.textContent,
    ]);

  // Code that ends a link's text and code just after it are two code spans,
  // as are code before italic and code in it. So are two links to one
  // address, or italic written two ways, one after the other.
  it.each([
    [
      '[`=serv`](https://example.com)[`ings`](https://example.com)',
      [['No property has this name', '=serv']],
    ],
    ['*`=serv`*_`ings`_', [['No property has this name', '=serv']]],
    [
      '`=nope`*`=servings`*',
      [
        ['No property has this name', '=nope'],
        ['servings · property', '4'],
      ],
    ],
    ['[`=nope`](https://example.com)`_x`', [['No property has this name', '=nope']]],
    [
      '[`=a `](https://example.com)`=servings`',
      [
        ['No property has this name', '=a '],
        ['servings · property', '4'],
      ],
    ],
  ])('reads %s in the visual editor as the reader does', async (body, references) => {
    const frontmatter = '---\nservings: 4\n---\n';
    const reader = await render(`${frontmatter}${body}\n`, true);
    expect(shown(reader.querySelector('.page-body'))).toEqual(references);
    const editor = await visual(frontmatter, `${body}\n`);
    await expect.poll(() => shown(editor.querySelector('#page-visual'))).toEqual(references);
  });

  // Between two code spans, the value's chip is out of both, and never
  // alone in a mark's element, where the cursor could land beside it.
  it.each([
    '`=servings`[`x` more](https://example.com)',
    '[`=servings`*`x`*](https://example.com)',
    '[~~`=servings`~~`x`](https://example.com)',
    '~~`=servings`*`x`*~~',
    '*`=servings`~~`x`~~*',
  ])('draws the chip of %s out of the code after it', async (body) => {
    const editor = await visual('---\nservings: 4\n---\n', `${body}\n`);
    await expect
      .poll(() => editor.querySelector('#page-visual [data-hint="servings · property"]'))
      .not.toBeNull();
    const chip = editor.querySelector('#page-visual [data-hint="servings · property"]')!;
    expect(chip.closest('code')).toBeNull();
    expect(chip.parentElement?.textContent).not.toBe(chip.textContent);
  });
});
