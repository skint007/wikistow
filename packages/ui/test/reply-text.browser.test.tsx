// The Assistant's replies as Markdown (#879): read as a comment is, with
// wikilinks to the pages the person can open in the assistant's spaces,
// stable while a reply streams in, and inside the narrow column.
import type { AiMessage, ClientContext, IdentityId, UnlockedVault } from '@wikistow/client';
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
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { ChatPanel } from '../src/ai/chat-panel.tsx';
import { AgentChat, chatStore } from '../src/ai/chat.ts';
import { PLAIN, vaultStore } from '../src/vault/store.ts';
import '../src/styles/app.css';
import { settle } from './settle.ts';

// The assistant's session, in place of a provider: the test sets what it has said.
const fake = vi.hoisted(() => {
  let state = { status: 'idle', messages: [] as unknown[] };
  const listeners = new Set<() => void>();
  return {
    set(next: { status: 'idle' | 'running'; messages: unknown[] }) {
      state = next;
      for (const listener of listeners) listener();
    },
    session: {
      state: () => state,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      stop: () => {},
      close: () => {},
      send: async () => {},
    },
  };
});
vi.mock('@wikistow/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@wikistow/client')>();
  return {
    ...actual,
    listAppAgents: () => [{ agentId: 'helper', name: 'Helper' }],
    closeSession: () => {},
    appAgentOperations: { ...actual.appAgentOperations, openAppAgent: async () => ({}) },
    agentTools: {
      ...actual.agentTools,
      // Two folders of Recipes, and Work.
      listScope: async () => [
        { spaceId: 'recipes', folderId: 'a', name: 'Soups', access: 'reader' },
        { spaceId: 'recipes', folderId: 'b', name: 'Bread', access: 'reader' },
        { spaceId: 'work', folderId: null, name: 'Work', access: 'reader' },
      ],
      agentTools: () => [],
    },
  };
});
vi.mock('../src/ai/session.ts', () => ({
  aiStatusQuery: { queryKey: ['ai-status'] },
  useProviderChanged: () => false,
  openAiSession: () => fake.session,
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vaultStore.unlock({} as ClientContext, {} as UnlockedVault);

const workTree = () => tree([{ id: 'plan-w', title: 'Plan' }]);

const tree = (pages: { id: string; title: string }[]) => ({
  folders: [],
  pages: pages.map((page) => ({ ...page, parentId: null })),
});

let cleanup = () => {};
afterEach(() => {
  cleanup();
  cleanup = () => {};
  chatStore.end();
  fake.set({ status: 'idle', messages: [] });
});

/**
 * The panel in a column 320 pixels wide, a chat with Helper open in it;
 * with `work: false`, Work's tree not yet read.
 */
async function mount({ work = true } = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  queryClient.setQueryData(['ai-status'], { enabled: true, host: 'ai.test', model: 'm' });
  queryClient.setQueryData(
    [PLAIN, 'tree', 'recipes'],
    tree([
      { id: 'soup', title: 'Soup' },
      { id: 'plan-r', title: 'Plan' },
    ]),
  );
  if (work) queryClient.setQueryData([PLAIN, 'tree', 'work'], workTree());
  const chat = new AgentChat(
    { contacts: { book: { payloads: [] } } } as unknown as ClientContext,
    { agentId: 'helper' as IdentityId, name: 'Helper' },
    { onChanged: () => {} },
  );
  chatStore.start(chat);
  await vi.waitFor(() => expect(chat.state().phase).toBe('ready'));

  const rootRoute = createRootRoute({ component: () => <ChatPanel onClose={() => {}} /> });
  const page = createRoute({ getParentRoute: () => rootRoute, path: '/s/$spaceId/p/$pageId' });
  const router = createRouter({
    routeTree: rootRoute.addChildren([page]),
    history: createMemoryHistory(),
  });
  const host = document.createElement('div');
  host.style.cssText = 'width: 320px; height: 600px; display: flex; flex-direction: column;';
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    ),
  );
  await settle(20, { act: true });
  cleanup = () => {
    act(() => root.unmount());
    host.remove();
  };
  return Object.assign(host, { queryClient });
}

const user = (text: string): AiMessage => ({ role: 'user', text });
const reply = (text: string): AiMessage => ({ role: 'assistant', text, toolCalls: [] });

async function say(status: 'idle' | 'running', messages: AiMessage[]) {
  await act(async () => fake.set({ status, messages }));
  await settle(0, { act: true });
}

const replies = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>('.reply-text')];

it('reads a reply as Markdown, and the person’s own message as typed', async () => {
  const host = await mount();
  await say('idle', [
    user('**Keep** - this\n- as typed'),
    reply('## Plan\n\nYou could:\n\n- make **soup**\n- bake `bread`\n\n1. first\n2. second'),
  ]);
  const [shown] = replies(host);
  if (!shown) throw new Error('no reply');
  expect(shown.querySelector('h2')?.textContent).toBe('Plan');
  expect([...shown.querySelectorAll('ul > li')].map((li) => li.textContent)).toEqual([
    'make soup',
    'bake bread',
  ]);
  expect(shown.querySelector('strong')?.textContent).toBe('soup');
  expect(shown.querySelector('code')?.textContent).toBe('bread');
  expect(shown.querySelectorAll('ol > li')).toHaveLength(2);

  const own = [...host.querySelectorAll('p')].find((p) => p.textContent?.startsWith('**Keep**'));
  expect(own?.textContent).toBe('**Keep** - this\n- as typed');
  expect(own?.querySelector('strong')).toBeNull();
});

it('links a wikilink to the one page with its title in the assistant’s spaces, else leaves its text', async () => {
  const host = await mount();
  await say('idle', [reply('See [[Soup]], [[Soup|the soup]], [[Plan]] and [[Nothing]].')]);
  const [shown] = replies(host);
  if (!shown) throw new Error('no reply');
  await vi.waitFor(() => expect(shown.querySelectorAll('a')).toHaveLength(2));
  expect(
    [...shown.querySelectorAll('a')].map((a) => [a.textContent, a.getAttribute('href')]),
  ).toEqual([
    ['Soup', '/s/recipes/p/soup'],
    ['the soup', '/s/recipes/p/soup'],
  ]);
  // Plan is in both spaces, and nothing has Nothing's title.
  expect(shown.textContent).toBe('See Soup, the soup, Plan and Nothing.');
});

it('links nothing while a space’s tree can’t be read, since a title may be in it too', async () => {
  const host = await mount({ work: false });
  await say('idle', [reply('See [[Soup]] and [[Plan]].')]);
  const [shown] = replies(host);
  if (!shown) throw new Error('no reply');
  // Work's tree fails to load here (no server), and Plan is in Work too.
  await vi.waitFor(() =>
    expect(host.queryClient.getQueryState([PLAIN, 'tree', 'work'])?.status).toBe('error'),
  );
  await settle(0, { act: true });
  expect(shown.querySelectorAll('a')).toHaveLength(0);
  await act(async () => host.queryClient.setQueryData([PLAIN, 'tree', 'work'], workTree()));
  await vi.waitFor(() =>
    expect([...shown.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual([
      '/s/recipes/p/soup',
    ]),
  );
});

it('links nothing once a space’s tree fails to load again, as what it had may be out of date', async () => {
  const host = await mount();
  // Work's tree as first read, before its own Plan.
  await act(async () => host.queryClient.setQueryData([PLAIN, 'tree', 'work'], tree([])));
  await say('idle', [reply('See [[Plan]].')]);
  const [shown] = replies(host);
  if (!shown) throw new Error('no reply');
  await vi.waitFor(() =>
    expect(shown.querySelector('a')?.getAttribute('href')).toBe('/s/recipes/p/plan-r'),
  );
  // Reading it again fails here (no server); the query keeps what it had.
  await act(() => host.queryClient.refetchQueries({ queryKey: [PLAIN, 'tree', 'work'] }));
  expect(host.queryClient.getQueryState([PLAIN, 'tree', 'work'])).toMatchObject({
    status: 'error',
    data: tree([]),
  });
  await vi.waitFor(() => expect(shown.querySelector('a')).toBeNull());
  expect(shown.textContent).toBe('See Plan.');
});

it('takes each reply’s footnote to its own note and back, in the panel', async () => {
  const host = await mount();
  await say('idle', [reply('One.[^1]\n\n[^1]: First.'), reply('Two.[^1]\n\n[^1]: Second.')]);
  const scrolled: Element[] = [];
  const spy = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (
    this: Element,
  ) {
    scrolled.push(this);
  });
  try {
    const second = replies(host)[1];
    const ref = second?.querySelector<HTMLAnchorElement>('sup a');
    if (!second || !ref) throw new Error('no footnote');
    const click = (link: HTMLAnchorElement) => {
      const event = new MouseEvent('click', { bubbles: true, cancelable: true });
      act(() => {
        link.dispatchEvent(event);
      });
      // Followed in place, never in a new tab or by changing the address.
      expect(event.defaultPrevented).toBe(true);
    };
    click(ref);
    expect(scrolled.at(-1)?.textContent).toContain('Second.');
    expect(second.contains(scrolled.at(-1)!)).toBe(true);
    const back = scrolled.at(-1)?.querySelector<HTMLAnchorElement>('a[href^="#"]');
    if (!back) throw new Error('no way back');
    click(back);
    expect(scrolled.at(-1)).toBe(ref);
    // Each reply's references are described by its own notes' heading.
    for (const shown of replies(host)) {
      const described = shown.querySelector('sup a')?.getAttribute('aria-describedby') ?? '';
      expect(document.querySelectorAll(`[id="${described}"]`)).toHaveLength(1);
      expect(shown.querySelector(`[id="${described}"]`)?.textContent).toBe('Footnotes');
    }
    // Any other `#` link goes where it says, as a comment's always has (a search, say).
    await say('idle', [reply('[Find soup](#search=soup)')]);
    const search = replies(host)[0]?.querySelector('a');
    expect(search?.getAttribute('href')).toBe('#search=soup');
    expect(search?.getAttribute('target')).toBe('_blank');
  } finally {
    spy.mockRestore();
  }
});

it('loads and runs nothing from a reply, and checks its links as a comment’s', async () => {
  const host = await mount();
  await say('idle', [
    reply(
      'A <b>tag</b> and <img src="x" onerror="alert(1)">.\n\n![a picture](https://example.com/x.png)\n\n[bad](javascript:alert(1)) and [good](https://example.com/)',
    ),
  ]);
  const [shown] = replies(host);
  if (!shown) throw new Error('no reply');
  expect(shown.querySelector('b, img')).toBeNull();
  expect(shown.textContent).toContain('<b>tag</b>');
  expect(shown.textContent).toContain('[a picture]');
  const links = [...shown.querySelectorAll('a')];
  expect(links.map((a) => a.getAttribute('href'))).toEqual(['https://example.com/']);
  expect(shown.textContent).toContain('bad');
});

it('scrolls long code and wide tables in the message, not the panel', async () => {
  const host = await mount();
  const long = 'const x = "' + 'a'.repeat(300) + '";';
  const columns = Array.from({ length: 12 }, (_, i) => `Column ${i}`);
  await say('idle', [
    reply(
      [
        `\`\`\`ts\n${long}\n\`\`\``,
        `| ${columns.join(' | ')} |\n|${columns.map(() => '---').join('|')}|\n| ${columns.map(() => 'value').join(' | ')} |`,
        `- in a list:\n\n  \`\`\`\n  ${long}\n  \`\`\``,
      ].join('\n\n'),
    ),
  ]);
  const [shown] = replies(host);
  if (!shown) throw new Error('no reply');
  const scroller = shown.closest<HTMLElement>('.overflow-y-auto');
  if (!scroller) throw new Error('no message list');
  expect(scroller.scrollWidth).toBe(scroller.clientWidth);
  expect(shown.getBoundingClientRect().right).toBeLessThanOrEqual(
    scroller.getBoundingClientRect().right,
  );
  const pres = [...shown.querySelectorAll('pre')];
  expect(pres).toHaveLength(2);
  for (const pre of pres) expect(pre.scrollWidth).toBeGreaterThan(pre.clientWidth);
  const table = shown.querySelector('table')?.parentElement;
  if (!table) throw new Error('no table');
  expect(table.scrollWidth).toBeGreaterThan(table.clientWidth);
  expect(table.clientWidth).toBeLessThanOrEqual(shown.clientWidth);
});

it('reads half-finished Markdown in a reply still arriving as it will end up, and a finished one as written', async () => {
  const host = await mount();
  const strong = () => replies(host)[0]?.querySelector('strong')?.textContent;
  await say('running', [user('Hi'), reply('This is **impor')]);
  expect(strong()).toBe('impor');
  expect(replies(host)[0]?.textContent).toBe('This is impor');
  // An opener with nothing after it yet isn't shown.
  await say('running', [user('Hi'), reply('This is **important** and `')]);
  expect(replies(host)[0]?.textContent).toBe('This is important and');
  await say('running', [user('Hi'), reply('This is **important** and `code')]);
  expect(replies(host)[0]?.querySelector('code')?.textContent).toBe('code');
  // Closers go before a heading's underline and a cell's closing pipe.
  await say('running', [user('Hi'), reply('Notes **and shortcuts\n---')]);
  expect(replies(host)[0]?.querySelector('h2 strong')?.textContent).toBe('and shortcuts');
  for (const row of ['| c | **d', '| c | **d |']) {
    await say('running', [user('Hi'), reply(`| a | b |\n|---|---|\n${row}`)]);
    expect(replies(host)[0]?.querySelector('td strong')?.textContent, row).toBe('d');
  }
  // A link whose address is still arriving shows its text, plainly, until it's whole.
  await say('running', [user('Hi'), reply('**See [docs](https://example.com/a*')]);
  expect(replies(host)[0]?.querySelector('strong')?.textContent).toBe('See docs');
  expect(replies(host)[0]?.querySelector('a')).toBeNull();
  await say('running', [
    user('Hi'),
    reply('[https://docs.example.com](https://docs.example.com/set'),
  ]);
  expect(replies(host)[0]?.textContent).toBe('https://docs.example.com');
  expect(replies(host)[0]?.querySelector('a')).toBeNull();
  await say('running', [user('Hi'), reply('**See [docs](https://example.com/a*)')]);
  expect(replies(host)[0]?.querySelector('strong a')?.textContent).toBe('docs');
  // A fence left open is code to the end.
  await say('running', [user('Hi'), reply('Try:\n\n```ts\nconst a = "**";')]);
  expect(replies(host)[0]?.querySelector('pre')?.textContent).toBe('const a = "**";\n');
  // Its closing fence arriving a backtick at a time adds no line to it.
  for (const tail of ['\n`', '\n``']) {
    await say('running', [user('Hi'), reply(`Try:\n\n\`\`\`ts\nconst a = "**";${tail}`)]);
    expect(replies(host)[0]?.querySelector('pre')?.textContent, tail).toBe('const a = "**";\n');
  }
  await say('idle', [user('Hi'), reply('Stars ** and **open')]);
  expect(strong()).toBeUndefined();
  expect(replies(host)[0]?.textContent).toBe('Stars ** and **open');
});
