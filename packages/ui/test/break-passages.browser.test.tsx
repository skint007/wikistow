import { findQuote, PageId, quoteAt, SpaceId, type ClientContext } from '@wikistow/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import { offsetsOf, rangeOf, readOwnText } from '../src/comments/passages.ts';
import { transformer } from '../src/page/editor/visual/config.ts';
import { ownTextOf } from '../src/page/editor/visual/passages.ts';
import { Markdown } from '../src/page/markdown.tsx';

// A passage over a line break in a paragraph (#908) reads the same in the
// reader whether or not the page holds raw HTML, which the reader parses
// again (`rehype-raw`), joining the `\n` after each `<br>` to the text
// after it. Space at a line's start after a `<br>` reads as nothing, as it
// shows, and the visual editor reads it the same.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const spaceId = SpaceId.parse('s-home');
const ctx = {} as ClientContext;
const BREAK = 'Before\n\nOne\\\nTwo\n\nAfter\n';
const DETAILS = '<details>\n<summary>More</summary>\n\nHidden\n\n</details>\n\n';

const unmounts: (() => void)[] = [];
afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
});

async function read(source: string) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const rootRoute = createRootRoute({
    component: () => (
      <Markdown
        source={source}
        passages
        attachments={{
          ctx,
          page: { spaceId, pageId: PageId.parse('p-self') },
          audience: 'published',
          attachments: [],
        }}
        pages={[]}
        links={new Map()}
        editing={null}
      />
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path: '/s/$spaceId/p/$pageId' }),
    ]),
    history: createMemoryHistory(),
  });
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
  await expect.poll(() => container.textContent).toContain('After');
  const body = container.querySelector('.page-body');
  if (!body) throw new Error('No page body');
  return body;
}

/** The text node in `root` that holds `text`. */
function textNode(root: Element, text: string): Text {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode())
    if ((node as Text).data.includes(text)) return node as Text;
  throw new Error(`No text ${text}`);
}

/** A DOM range from the start of `first` to the end of `last`. */
function across(root: Element, first: string, last: string) {
  const range = document.createRange();
  const start = textNode(root, first);
  const end = textNode(root, last);
  range.setStart(start, start.data.indexOf(first));
  range.setEnd(end, end.data.indexOf(last) + last.length);
  return range;
}

describe('a passage over a line break', () => {
  it('reads the same with raw HTML on the page as without', async () => {
    const plain = await read(BREAK);
    const raw = await read(DETAILS + BREAK);
    // The raw HTML pass joins the `\n` after the `<br>` to `Two`.
    expect(textNode(raw, 'Two').data).toBe('\nTwo');

    for (const body of [plain, raw]) {
      const own = readOwnText(body);
      expect(own.text).toContain('One\nTwo\n');
      const offsets = offsetsOf(own, across(body, 'One', 'Two'));
      const quote = offsets && quoteAt(own.text, offsets.from, offsets.to);
      expect(quote?.kind === 'quote' && quote.quote.exact).toBe('One\nTwo');
    }
  });

  it('is found, and drawn, after raw HTML is added to the page', async () => {
    const plain = await read(BREAK);
    const own = readOwnText(plain);
    const offsets = offsetsOf(own, across(plain, 'One', 'Two'))!;
    const made = quoteAt(own.text, offsets.from, offsets.to);
    if (made.kind !== 'quote') throw new Error('No quote');

    const raw = await read(DETAILS + BREAK);
    const after = readOwnText(raw);
    const match = findQuote(after.text, made.quote);
    expect(match).not.toBeNull();
    const range = rangeOf(after, match!.from, match!.to)!;
    expect(range.toString()).toBe('One\nTwo');
    // Only `Two` from the node `\nTwo`, as the text reads it.
    const two = findQuote(after.text, { exact: 'Two', prefix: '', suffix: '' })!;
    const twoRange = rangeOf(after, two.from, two.to)!;
    expect(twoRange.toString()).toBe('Two');
    expect(offsetsOf(after, twoRange)).toEqual(two);
  });

  it('reads as the visual editor reads it', async () => {
    const t = await transformer();
    for (const source of [BREAK, DETAILS + BREAK]) {
      const body = await read(source);
      const reader = readOwnText(body).text;
      const editor = ownTextOf(t.parse(source)).text;
      expect(reader).toContain('One\nTwo');
      expect(editor).toContain('One\nTwo');
    }
  });

  it.each([
    ['plain text', 'One<br>Two three<br>  four', 'One\nTwo three\nfour'],
    ['emphasis', 'One<br>  *four* five', 'One\nfour five'],
    ['inline code', 'One<br>  ` x` five', 'One\nx five'],
    ['a no-break space, which shows', 'One<br>&nbsp;four', 'One\n four'],
    ['a soft line break, which shows as a space', 'One\n  four', 'One four'],
  ])('reads space after a break written as HTML before %s as it shows', async (_, line, read_) => {
    const source = `${line}\n\nAfter\n`;
    const body = await read(source);
    const own = readOwnText(body);
    expect(own.text).toBe(`${read_}\nAfter\n`);
    const t = await transformer();
    expect(ownTextOf(t.parse(source)).text).toBe(`${read_}\nAfter`);
    // Each word maps back to its place on the page, past the space left out.
    const last = read_.split(/\s/).at(-1)!;
    const match = findQuote(own.text, { exact: last, prefix: '', suffix: '' })!;
    const range = rangeOf(own, match.from, match.to)!;
    expect(range.toString()).toBe(last);
    expect(offsetsOf(own, range)).toEqual(match);
  });

  it('reads a selection from inside the space it leaves out from where the text goes on', async () => {
    const body = await read('One<br>  four\n\nAfter\n');
    const own = readOwnText(body);
    const node = textNode(body, 'four');
    const range = document.createRange();
    range.setStart(node, 0);
    range.setEnd(node, node.data.length);
    const offsets = offsetsOf(own, range)!;
    expect(own.text.slice(offsets.from, offsets.to)).toBe('four');
  });
});
