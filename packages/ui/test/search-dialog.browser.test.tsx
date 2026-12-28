import {
  applyContactsChange,
  accountSettings,
  FolderId,
  PageId,
  quantizeVector,
  recentPages,
  RevisionId,
  searchOperations,
  SpaceId,
  generateIdentity,
  IdentityId,
  indexedContent,
  keyHash,
  newContactsPayloads,
  type PublicIdentity,
} from '@wikistow/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it } from 'vite-plus/test';
import { userEvent } from 'vite-plus/test/browser/context';
import type { PaletteEntry } from '../src/commands/palette.ts';
import { shortcutLabel } from '../src/lib/shortcuts.ts';
import { recentCommands } from '../src/commands/palette.ts';
import {
  PaletteOffers,
  PaletteOffersProvider,
  usePaletteEntries,
} from '../src/commands/palette-entries.tsx';
import { queueQuery } from '../src/data/offline-changes.ts';
import { searchIndexQuery, treeQuery } from '../src/data/queries.ts';
import { SearchDialog } from '../src/shell/search-dialog.tsx';
import {
  filterQuery,
  linkedSearch,
  searchHash,
  SearchLink,
  SearchOpener,
  takeHeldSearch,
  withoutSearchHash,
} from '../src/shell/search-link.tsx';
import { isApple, searchHelp } from '../src/shell/search-model.ts';
import { setReader } from '../src/meaning/running.ts';
import { MEANING_PAUSE_MS, MeaningReader } from '../src/meaning/search.ts';
import { PluginsContext } from '../src/plugins/runtime.ts';
import { vaultStore } from '../src/vault/store.ts';
import { noPages, testRuntime } from './plugin-runtime.ts';
import { testSession } from './session.ts';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// Nothing here reaches a server: the index is in the cache already.
const { ctx, vault } = await testSession();
vaultStore.unlock(ctx, vault);

const SPACE = SpaceId.parse('home');
const RECIPES = FolderId.parse('recipes');

/** An index of pages by title, each with its Markdown, and the key that signed it, if given. */
function indexOf(pages: Record<string, string>, signers: Record<string, PublicIdentity> = {}) {
  const index = new searchOperations.PageIndex();
  const folder = { id: RECIPES, parentId: null, permissionVersion: 1, position: null };
  index.addTree(SPACE, { space: null, shares: [], folders: [{ ...folder, metadata: null }] });
  for (const [title, markdown] of Object.entries(pages)) {
    const id = title.toLowerCase().replace(/\W+/g, '-');
    const by = signers[title];
    index.addText(
      {
        spaceId: SPACE,
        pageId: PageId.parse(id),
        revisionId: RevisionId.parse(`${id}-r1`),
        parentId: RECIPES,
        folderIds: [RECIPES],
        path: ['Recipes'],
        draft: false,
        unpublished: false,
      },
      {
        title,
        ...indexedContent(markdown),
        signed: by ? { authorId: by.id, keyVersion: by.keyVersion, signer: keyHash(by) } : null,
      },
    );
  }
  return index;
}

const PAGES = {
  'Bean soup': '---\ntags: [soup, winter]\nstatus: tried\n---\nBeans and stock.',
  'Pea soup': '---\ntags: soup\nstatus: in progress\n---\nPeas, mint and stock.',
  Bread: '---\ntags: [bread]\n---\nFlour, stock of yeast.',
  'Soup notes': 'Soup without tags.',
};

let queryClient: QueryClient;
let cleanup = () => {};
afterEach(() => {
  cleanup();
  setReader(null);
});

async function mount(
  query = '',
  ui = <SearchDialog ctx={ctx} open query={query} onOpenChange={() => {}} />,
) {
  queryClient = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });
  queryClient.setQueryData(searchIndexQuery(ctx, queryClient).queryKey, indexOf(PAGES));
  // On a page, as the app has it, so links relative to it keep its address.
  const rootRoute = createRootRoute({ component: Outlet });
  const pageRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/s/$spaceId/p/$pageId',
    component: () => ui,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([pageRoute]),
    history: createMemoryHistory({ initialEntries: ['/s/home/p/bean-soup?view=draft'] }),
  });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    ),
  );
  cleanup = () => {
    act(() => root.unmount());
    container.remove();
  };
  return router;
}

const input = () => {
  const found = document.querySelector<HTMLInputElement>('input[aria-label="Search pages"]');
  if (!found) throw new Error('No search box');
  return found;
};
const type = (text: string) => act(() => userEvent.fill(input(), text));
const press = (key: string) =>
  act(async () => {
    input().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  });
const titles = () =>
  [...document.querySelectorAll('[role="option"]')].map(
    (option) => option.querySelector('.font-extrabold')?.textContent,
  );
const status = () => document.querySelector('[role="status"]')?.textContent;
const active = () =>
  document.querySelector('[role="option"][aria-selected="true"] .font-extrabold')?.textContent;

it('says how to filter, and finds pages by tag and property, alone and with words', async () => {
  await mount();
  expect(status()).toBe(searchHelp());
  // A filter half typed has nothing to look for yet.
  await type('tag:');
  expect(status()).toBe(searchHelp());
  await type('tag:soup');
  await expect.poll(titles).toEqual(['Bean soup', 'Pea soup']);
  expect(status()).toBe('2 pages');
  await type('mint tag:soup');
  await expect.poll(titles).toEqual(['Pea soup']);
  await type('status:"in progress"');
  await expect.poll(titles).toEqual(['Pea soup']);
  await type('stock tag:bread');
  await expect.poll(titles).toEqual(['Bread']);
  await type('tag:nothing');
  await expect.poll(titles).toEqual([]);
  expect(status()).toBe('No pages match.');
});

it('finds no page deleted here and not sent yet, until the delete is discarded (#1312)', async () => {
  await mount('tag:soup');
  await expect.poll(titles).toEqual(['Bean soup', 'Pea soup']);
  const waiting = (entries: unknown[]) =>
    act(async () => void queryClient.setQueryData(queueQuery(ctx).queryKey, entries as never));
  await waiting([
    {
      kind: 'delete',
      id: 'pea-soup',
      node: 'page',
      spaceId: SPACE,
      name: '',
      failure: null,
      at: 1,
    },
  ]);
  await expect.poll(titles).toEqual(['Bean soup']);
  expect(status()).toBe('1 page');
  // With the folder both are in.
  await waiting([
    { kind: 'delete', id: RECIPES, node: 'folder', spaceId: SPACE, name: '', failure: null, at: 1 },
  ]);
  await expect.poll(titles).toEqual([]);
  await waiting([]);
  await expect.poll(titles).toEqual(['Bean soup', 'Pea soup']);
});

it('shows a filter’s matching value in a filtered hit’s snippet', async () => {
  await mount('tag:winter');
  await expect.poll(titles).toEqual(['Bean soup']);
  const marks = [...document.querySelectorAll('[role="option"] mark')].map((m) => m.textContent);
  expect(marks).toEqual(['winter']);
});

it('leaves the Enter that ends composing text to the text, and opens the hit on the next', async () => {
  const router = await mount();
  await type('tag:bread');
  await expect.poll(titles).toEqual(['Bread']);
  // As an input method sends it: Safari's with key code 229 and `isComposing` false.
  for (const composed of [{ isComposing: true }, { keyCode: 229 }]) {
    await act(async () => {
      input().dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          bubbles: true,
          cancelable: true,
          ...composed,
        }),
      );
    });
    // A wait, as a navigation that must not come has no signal.
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(router.state.location.pathname).toBe('/s/home/p/bean-soup');
  }
  await press('Enter');
  await expect.poll(() => router.state.location.pathname).toBe('/s/home/p/bread');
});

it('opens with a link’s query, and keeps the hit chosen while the index rebuilds', async () => {
  await mount('tag:soup');
  expect(input().value).toBe('tag:soup');
  await expect.poll(titles).toEqual(['Bean soup', 'Pea soup']);
  await press('ArrowDown');
  expect(active()).toBe('Pea soup');
  // A page others change rebuilds the index: a new one, with a page more.
  await act(async () =>
    queryClient.setQueryData(
      searchIndexQuery(ctx, queryClient).queryKey,
      indexOf({ ...PAGES, 'Ale soup': '---\ntags: soup\n---\n' }),
    ),
  );
  await expect.poll(titles).toEqual(['Ale soup', 'Bean soup', 'Pea soup']);
  expect(active()).toBe('Pea soup');
  // A new query starts at its first hit.
  await type('tag:soup stock');
  await expect.poll(titles).toEqual(['Bean soup', 'Pea soup']);
  expect(active()).toBe('Bean soup');
});

it('finds nothing a key signed once another device’s decline of it comes, whatever puts the index back (#1559)', async () => {
  const sam = generateIdentity({ kind: 'human', id: IdentityId.parse('sam') }).public;
  await mount('tag:soup');
  const key = searchIndexQuery(ctx, queryClient).queryKey;
  const built = indexOf(PAGES, { 'Pea soup': sam });
  await act(async () => queryClient.setQueryData(key, built));
  await expect.poll(titles).toEqual(['Bean soup', 'Pea soup']);
  // As a contacts write merges it (`TrustStore.load`): at once, with nothing built again.
  const declined = applyContactsChange(newContactsPayloads(), {
    kind: 'decline-key',
    id: sam.id,
    keyHash: keyHash(sam),
    removedAt: '2026-12-28T09:00:00.000Z',
  });
  act(() => ctx.trust.load(declined));
  expect(titles()).toEqual(['Bean soup']);
  // An update given up puts back the index it began with.
  await act(async () => {
    queryClient.setQueryData(key, indexOf({}));
    queryClient.setQueryData(key, built);
  });
  await expect.poll(titles).toEqual(['Bean soup']);
});

it('links to a search, opening it where the page is without leaving', async () => {
  const opened: string[] = [];
  const router = await mount(
    '',
    <SearchOpener value={(query) => opened.push(query)}>
      <SearchLink query={filterQuery('status', 'in progress')}>in progress</SearchLink>
    </SearchOpener>,
  );
  const link = document.querySelector('a');
  if (!link) throw new Error('No link');
  // Its address opens search too, in another tab, on the same page, with
  // the query in the fragment, which the browser never sends.
  const href = new URL(link.href);
  expect(href.pathname).toBe('/s/home/p/bean-soup');
  expect(href.search).toBe('?view=draft');
  expect(linkedSearch(href.hash)).toBe('status:"in progress"');
  await act(async () => link.click());
  expect(opened).toEqual(['status:"in progress"']);
  expect(router.state.location.href).toBe('/s/home/p/bean-soup?view=draft');
});

it('gets a link’s query back as written, as the router reads its address', async () => {
  const queries = ['tag:soup', 'status:"in progress"', '"10:30" #x%20&y=1', 'ünï 日本'];
  const router = await mount(
    '',
    <>
      {queries.map((query) => (
        <SearchLink key={query} query={query}>
          {query}
        </SearchLink>
      ))}
    </>,
  );
  const read: (string | null)[] = [];
  for (const link of document.querySelectorAll('a')) {
    const { pathname, search, hash } = new URL(link.href);
    await act(() => router.navigate({ href: pathname + search + hash }));
    read.push(linkedSearch(router.state.location.hash));
  }
  expect(read).toEqual(queries);
  expect(linkedSearch('#ingredients')).toBeNull();
  expect(linkedSearch('')).toBeNull();
  expect(linkedSearch('#search=%E0%A4%A')).toBe('');
  // A lone surrogate, as a property's escapes can make, is encoded as U+FFFD.
  expect(linkedSearch(searchHash('tag:\uD800soup'))).toBe('tag:\uFFFDsoup');
  // Nor does it stay in an address to return to.
  expect(withoutSearchHash('/s/home/p/x#search=discount:50%')).toBe('/s/home/p/x');
  takeHeldSearch();
});

it('holds a link’s search in memory while unlocking, not in the address', () => {
  const href = `/s/home/p/bean-soup?view=draft#search=${encodeURIComponent('tag:"in progress"')}`;
  expect(withoutSearchHash(href)).toBe('/s/home/p/bean-soup?view=draft');
  expect(takeHeldSearch()).toBe('tag:"in progress"');
  expect(takeHeldSearch()).toBeNull();
  // Any other address, a heading's too, goes back as it was.
  expect(withoutSearchHash('/s/home/p/bean-soup#method')).toBe('/s/home/p/bean-soup#method');
  expect(takeHeldSearch()).toBeNull();
  // Signing in may be someone else's: nothing is held for it, and what was goes.
  withoutSearchHash(href);
  expect(withoutSearchHash(href, { hold: false })).toBe('/s/home/p/bean-soup?view=draft');
  expect(takeHeldSearch()).toBeNull();
});

it('turns into the command palette with >, listing what can run here, recent first', async () => {
  const ran: string[] = [];
  const entry = (id: string, title: string, more: Partial<PaletteEntry> = {}): PaletteEntry => ({
    command: { id, requires: [] },
    satisfies: () => false,
    title,
    run: () => ran.push(id),
    ...more,
  });
  function Offers() {
    usePaletteEntries([
      entry('vault.lock', 'Lock vault'),
      entry('page.edit', 'Edit page'),
      entry('page.change-banner', 'Change banner'),
      // Its requirement doesn't hold here.
      entry('space.delete', 'Delete space…', {
        command: { id: 'space.delete', requires: ['space-owner'] },
      }),
      entry('plugin:clock:stamp', 'Insert the time', { plugin: 'Clock' }),
      entry('page.find', 'Find on page', { keys: 'Mod-f' }),
    ]);
    return null;
  }
  recentCommands.used('page.find');
  const box = () => {
    const found = document.querySelector<HTMLInputElement>('input[role="combobox"]');
    if (!found) throw new Error('No search box');
    return found;
  };
  const fill = (text: string) => act(() => userEvent.fill(box(), text));
  const listed = () =>
    [...document.querySelectorAll('[role="option"]')].map((option) => option.textContent);
  await mount(
    '>',
    <PaletteOffersProvider value={new PaletteOffers()}>
      <Offers />
      <SearchDialog ctx={ctx} open query=">" onOpenChange={() => {}} />
    </PaletteOffersProvider>,
  );
  expect(box().getAttribute('aria-label')).toBe('Run a command');
  // Typing goes on after the `>` it opened with.
  expect(box().selectionStart).toBe(1);
  // The one used last first, then by title; each with its plugin and keys.
  expect(listed()).toEqual([
    `Find on page${shortcutLabel('Mod-f')}`,
    'Change banner',
    'Edit page',
    'Insert the timeClock',
    'Lock vault',
  ]);
  expect(status()).toBe('5 commands');
  // Letters in order, best where they start words.
  await fill('>cb');
  expect(listed()).toEqual(['Change banner']);
  expect([...document.querySelectorAll('[role="option"] mark')].map((m) => m.textContent)).toEqual([
    'C',
    'b',
  ]);
  // A word starting with the letter first.
  await fill('>t');
  expect(listed()).toEqual(['Insert the timeClock', 'Edit page', 'Lock vault']);
  await fill('>zz');
  expect(status()).toBe('No commands match.');
  // Enter runs the row chosen, once the box has closed, and keeps it as recent.
  await fill('>lock');
  await act(async () => {
    box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  await expect.poll(() => ran).toEqual(['vault.lock']);
  expect(recentCommands.get().slice(0, 2)).toEqual(['vault.lock', 'page.find']);
  // Typed, a better match leads a recent one.
  await fill('>c');
  expect(listed()[0]).toBe('Change banner');
  // Without the `>` it searches pages again.
  await fill('tag:soup');
  expect(box().getAttribute('aria-label')).toBe('Search pages');
  await expect.poll(titles).toEqual(['Bean soup', 'Pea soup']);
  // The palette's key turns it to commands, and search's back to pages.
  const key = (init: KeyboardEventInit) =>
    act(async () => {
      box().dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...init }));
    });
  await key({ key: 'F1' });
  expect(box().value).toBe('>');
  await key(isApple() ? { key: 'k', metaKey: true } : { key: 'k', ctrlKey: true });
  expect(box().value).toBe('');
});

/** Each page's passages' vectors, as the queue kept them: by revision, with where each starts. */
const VECTORS: Record<string, [number, number[]][]> = {
  'bean-soup': [[0, [1, 0, 0]]],
  'pea-soup': [[0, [0.9, 0.3, 0]]],
  bread: [[0, [0, 1, 0]]],
  'soup-notes': [[5, [0.95, 0, 0.3]]],
};

/** Search by meaning on, from the vectors kept, with a model that knows these words. */
function meaningOn(vectors = VECTORS) {
  const kept = new Map(
    Object.entries(vectors).map(([id, passages]) => [
      RevisionId.parse(`${id}-r1`),
      passages.map(([start, vector]) => ({
        hash: `${id}-${start}`,
        start,
        vector: quantizeVector(Float32Array.from(vector)),
      })),
    ]),
  );
  const asked: string[] = [];
  const reader = new MeaningReader({
    embedder: {
      embed: async (_kind, texts) => {
        asked.push(...texts);
        return { vectors: texts.map(() => Float32Array.from([1, 0, 0])) };
      },
      load: async () => ({}),
      stop: () => {},
    },
    file: async () => ({ read: async () => new Uint8Array([1]), write: async () => {} }),
    open: () => kept,
    idle: async () => {},
  });
  setReader(reader);
  return asked;
}

const group = () => document.querySelector('[role="listbox"] [role="group"]');
const meaningTitles = () =>
  [...(group()?.querySelectorAll('[role="option"]') ?? [])].map(
    (option) => option.querySelector('.font-extrabold')?.textContent,
  );
const statusLine = () => document.querySelector('[role="status"]')?.parentElement?.textContent;

it('lists pages by meaning below the word matches, one list for the keys', async () => {
  const asked = meaningOn();
  await mount();
  await type('stock');
  // Word matches first, as they were; then the other page close in meaning.
  await expect.poll(titles).toEqual(['Bean soup', 'Bread', 'Pea soup', 'Soup notes']);
  expect(meaningTitles()).toEqual(['Soup notes']);
  expect(asked).toEqual(['stock']);
  // Its label names the group, and isn't a row of its own.
  expect(group()?.getAttribute('aria-label')).toBe('By meaning');
  expect(input().getAttribute('aria-controls')).toBe(
    document.querySelector('[role="listbox"]')?.id,
  );
  expect(status()).toBe('3 pages with these words · 1 more by meaning');
  // No word marked: its snippet is its passage's start.
  const row = group()?.querySelector('[role="option"]');
  expect(row?.querySelector('mark')).toBeNull();
  expect(row?.textContent).toContain('without tags.');
  for (let i = 0; i < 3; i++) await press('ArrowDown');
  expect(active()).toBe('Soup notes');
  expect(input().getAttribute('aria-activedescendant')).toBe(
    group()?.querySelector('[role="option"]')?.id,
  );
  await press('ArrowDown');
  expect(active()).toBe('Soup notes');
});

it('starts a snippet at the page’s top while its passages are another text’s', async () => {
  // Kept for the text before a save into this device's queue: its offset is mid-word now.
  meaningOn({ ...VECTORS, 'soup-notes': [[6, [0.95, 0, 0.3]]] });
  await mount();
  await type('stock');
  await expect.poll(meaningTitles).toEqual(['Soup notes']);
  const row = group()?.querySelector('[role="option"]');
  expect(row?.textContent).toContain('Soup without tags.');
});

it('lists by meaning alone where no words match, narrowed by filters', async () => {
  meaningOn();
  await mount();
  await type('warming');
  // Above the floor and near the best: not the bread.
  await expect.poll(meaningTitles).toEqual(['Bean soup', 'Soup notes', 'Pea soup']);
  expect(status()).toBe('No pages with these words · 3 by meaning');
  // The first is chosen, and Enter opens it.
  expect(active()).toBe('Bean soup');
  await type('tag:soup warming');
  await expect.poll(meaningTitles).toEqual(['Bean soup', 'Pea soup']);
  await type('tag:winter warming');
  await expect.poll(meaningTitles).toEqual(['Bean soup']);
  // Not for filters alone, nor words too short.
  await type('tag:soup');
  await expect.poll(titles).toEqual(['Bean soup', 'Pea soup']);
  expect(group()).toBeNull();
  await type('wa');
  await expect.poll(group).toBeNull();
});

it('embeds the query once typing pauses, and says how far the vectors have got', async () => {
  const { bread: _, ...most } = VECTORS;
  const asked = meaningOn(most);
  await mount();
  await type('warm');
  await type('warming');
  await expect.poll(meaningTitles).toEqual(['Bean soup', 'Soup notes', 'Pea soup']);
  // Past another typing pause, as no second embedding must follow: no signal for that.
  await new Promise((wait) => setTimeout(wait, MEANING_PAUSE_MS * 2));
  expect(asked).toEqual(['warming']);
  // Shown, but not announced: it changes with each page indexed.
  expect(statusLine()).toBe(
    'No pages with these words · 3 by meaning · By meaning: 3 of 4 pages so far',
  );
  expect(status()).toBe('No pages with these words · 3 by meaning');
});

it('leaves the command palette and word search alone', async () => {
  meaningOn();
  await mount('>');
  const box = () => document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
  await act(() => userEvent.fill(box(), '>warming'));
  // Past the typing pause, as no search by meaning must start: no signal for that.
  await new Promise((wait) => setTimeout(wait, MEANING_PAUSE_MS * 2));
  expect(group()).toBeNull();
  expect(statusLine()).not.toContain('By meaning');
  // Off, the status says what it did.
  act(() => setReader(null));
  await act(() => userEvent.fill(box(), 'stock'));
  await expect.poll(titles).toEqual(['Bean soup', 'Bread', 'Pea soup']);
  expect(status()).toBe('3 pages');
});

it('lists by meaning in a list of its own below a plugin’s results, for the keys alone', async () => {
  meaningOn();
  // A plugin that draws the word matches as its own list, not a listbox.
  const { runtime } = await testRuntime(
    [
      {
        id: 'results',
        replaces: ['search.results'],
        activate: (host) =>
          void host.ui.replace?.('search.results', {
            id: 'results',
            view: (element, { results }) => {
              const list = document.createElement('ol');
              list.dataset.plugin = 'results';
              list.append(
                ...results.map(({ title }) =>
                  Object.assign(document.createElement('li'), { textContent: title }),
                ),
              );
              element.replaceChildren(list);
            },
          }),
      },
    ],
    {
      spaces: async () => [{ spaceId: SPACE, name: 'Home', icon: null }],
      // It reads every page, so none of the results goes missing from its view.
      pages: () => ({
        ...noPages,
        tree: async () =>
          Object.keys(PAGES).map((title) => ({
            kind: 'page' as const,
            spaceId: SPACE,
            pageId: title.toLowerCase().replace(/\W+/g, '-'),
            title,
            parentId: null,
          })),
      }),
    },
  );
  await mount(
    '',
    <PluginsContext value={runtime}>
      <SearchDialog ctx={ctx} open onOpenChange={() => {}} />
    </PluginsContext>,
  );
  const drawn = () =>
    [...document.querySelectorAll('[data-plugin="results"] li')].map((li) => li.textContent);
  const listboxes = () => [...document.querySelectorAll('[role="listbox"]')];
  await type('mint');
  await expect.poll(drawn).toEqual(['Pea soup']);
  await expect.poll(meaningTitles).toEqual(['Bean soup', 'Soup notes']);
  // Only the app's list by meaning is a listbox, and the box names it alone.
  expect(listboxes().map((list) => list.getAttribute('aria-label'))).toEqual(['More results']);
  const [meaningList] = listboxes();
  expect(input().getAttribute('aria-controls')).toBe(meaningList?.id);
  expect(input().getAttribute('aria-expanded')).toBe('true');
  // Its rows are numbered from the first, as the app's own list isn't shown.
  const rowIds = () => [...document.querySelectorAll('[role="option"]')].map((option) => option.id);
  const first = meaningList!.id.replace(/-meaning$/, '');
  expect(rowIds()).toEqual([`${first}-0`, `${first}-1`]);
  expect(active()).toBe('Bean soup');
  expect(input().getAttribute('aria-activedescendant')).toBe(`${first}-0`);
  // Up and Down move within it, stopping at each end.
  await press('ArrowDown');
  expect(active()).toBe('Soup notes');
  expect(input().getAttribute('aria-activedescendant')).toBe(`${first}-1`);
  await press('ArrowDown');
  expect(active()).toBe('Soup notes');
  await press('ArrowUp');
  await press('ArrowUp');
  expect(active()).toBe('Bean soup');
  // Filters alone find nothing by meaning: no list of the app's, and none named.
  await type('tag:soup');
  await expect.poll(drawn).toEqual(['Bean soup', 'Pea soup']);
  await expect.poll(listboxes).toEqual([]);
  expect(input().hasAttribute('aria-controls')).toBe(false);
  expect(input().getAttribute('aria-expanded')).toBe('false');
});

it('lists favourites, then recent pages, before anything is typed, and opens one with the keys', async () => {
  const [bread, soup] = [PageId.parse('bread'), PageId.parse('bean-soup')];
  const router = await mount();
  expect(document.querySelector('[role="option"]')).toBeNull();
  const listed = { parentId: null, emoji: null, icon: null, symbol: null };
  const pages = [
    { ...listed, id: bread, title: 'Bread' },
    { ...listed, id: soup, title: 'Bean soup' },
  ];
  const tree = { space: null, shares: [], folders: [], pages };
  queryClient.setQueryData(treeQuery(ctx, SPACE).queryKey, tree as never);
  const favourite = { kind: 'page', id: bread, spaceId: SPACE } as const;
  await act(async () => {
    await accountSettings(ctx).change({ kind: 'favourite-add', favourite });
    for (const pageId of [bread, soup]) await recentPages(ctx).opened({ spaceId: SPACE, pageId });
  });
  const groups = () =>
    [...document.querySelectorAll('[role="group"]')].map((group) => [
      group.getAttribute('aria-label'),
      ...[...group.querySelectorAll('[role="option"] .font-bold')].map((row) => row.textContent),
    ]);
  await expect.poll(groups).toEqual([
    ['Favourites', 'Bread'],
    ['Recent', 'Bean soup', 'Bread'],
  ]);
  expect(status()).toBe(searchHelp());
  // Typing searches as before; clearing the box brings them back.
  await type('mint');
  await expect.poll(titles).toEqual(['Pea soup']);
  await type('');
  await expect.poll(() => groups().length).toBe(2);
  await press('ArrowDown');
  const chosen = () => document.querySelector('[role="option"][aria-selected="true"]');
  expect(chosen()?.textContent).toContain('Bean soup');
  expect(input().getAttribute('aria-activedescendant')).toBe(chosen()?.id);
  await press('Enter');
  await expect.poll(() => router.state.location.href).toBe('/s/home/p/bean-soup');
});
