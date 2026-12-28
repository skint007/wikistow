import { findQuote, PageId, quoteAt, SpaceId } from '@wikistow/client';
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
import { bareSession } from './page-view.ts';

// A passage over a hard break in a paragraph (#908) reads the same in the
// reader whether or not the page holds raw HTML, which the reader parses
// again (`rehype-raw`). That would join the `\n` after each `<br>` to the
// text after it, where it reads as a space, so `pageHtml` keeps it apart
// from it. The visual editor reads the passage the same.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const spaceId = SpaceId.parse('s-home');
const ctx = bareSession();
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

describe('a passage over a table’s cells', () => {
  const TABLE = 'Before\n\n| A | B |\n| - | - |\n| One | Two |\n| Three | Four |\n\nAfter\n';

  it('reads the same with raw HTML on the page as without', async () => {
    const plain = await read(TABLE);
    const raw = await read(`${TABLE}\n${DETAILS}`);
    const [plainQuote, rawQuote] = [plain, raw].map((body) => {
      const own = readOwnText(body);
      const offsets = offsetsOf(own, across(body, 'Two', 'Three'));
      return offsets && quoteAt(own.text, offsets.from, offsets.to);
    });
    if (plainQuote?.kind !== 'quote' || rawQuote?.kind !== 'quote') throw new Error('No quote');
    expect(rawQuote.quote.exact).toBe(plainQuote.quote.exact);
    expect(rawQuote.quote.prefix).toBe(plainQuote.quote.prefix);
    expect(findQuote(readOwnText(raw).text, plainQuote.quote)).not.toBeNull();
  });
});

describe('a passage over a line break', () => {
  it('reads the same with raw HTML on the page as without', async () => {
    const plain = await read(BREAK);
    const raw = await read(DETAILS + BREAK);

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
    // The `\n` after the `<br>` is a text node of its own again, which the text leaves out.
    expect(range.toString()).toBe('One\nTwo');
    expect(offsetsOf(after, range)).toEqual(match);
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
    ['emphasis', 'One\\\n*Two* three'],
    ['inline code', 'One\\\n` Two` three'],
    ['an image, then a space', 'One\\\n![x](attachment:a1) Two three'],
    ['a space written as a reference', 'One\\\n&#32;Two three'],
    ['two breaks', 'One\\\n\\\nTwo three'],
  ])('reads a break before %s the same with raw HTML', async (_, line) => {
    const plain = readOwnText(await read(`${line}\n\nAfter\n`)).text;
    const raw = readOwnText(await read(`${DETAILS}${line}\n\nAfter\n`)).text;
    expect(raw).toBe(`More\n${plain}`);
  });
});
