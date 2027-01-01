// Sending in the page chat: while an included page is read, what the person
// types next stays theirs, even when that read fails (#1411); and a page
// referred to with `@` goes as which page it is, or not at all (#1982).
import type { ClientContext, IdentityId, UnlockedVault } from '@wikistow/client';
import type { Mention } from '@wikistow/client/assistant';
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
import { userEvent } from 'vite-plus/test/browser/context';
import { ChatPanel } from '../src/ai/chat-panel.tsx';
import { AgentChat, chatStore } from '../src/ai/chat.ts';
import { vaultStore } from '../src/vault/store.ts';
import { pollActing } from './acting.ts';
import { settle } from './settle.ts';
import '../src/styles/app.css';

// The included page's read, held until the test fails it.
const fake = vi.hoisted(() => {
  let fail = (_error: Error) => {};
  // The conversation: each message sent, and who hears of it.
  let state = { status: 'idle', messages: [] as { role: 'user'; text: string }[] };
  const listeners = new Set<() => void>();
  return {
    /** What the assistant can read now. */
    mentions: [] as unknown[],
    reset: () => {
      state = { status: 'idle', messages: [] };
    },
    fail: (error: Error) => fail(error),
    read: () =>
      new Promise<never>((_resolve, reject) => {
        fail = reject;
      }),
    session: {
      state: () => state,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
      stop: () => {},
      close: () => {},
      send: async (text: string) => {
        state = { ...state, messages: [...state.messages, { role: 'user', text }] };
        for (const listener of listeners) listener();
      },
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
      listScope: async () => [
        { spaceId: 'recipes', folderId: null, name: 'Recipes', access: 'reader' },
      ],
      agentTools: () => [],
      listMentions: async () => fake.mentions,
      readPage: () => fake.read(),
    },
  };
});
vi.mock('../src/ai/session.ts', () => ({
  aiStatusQuery: { queryKey: ['ai-status'] },
  openAiSession: () => fake.session,
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vaultStore.unlock({} as ClientContext, {} as UnlockedVault);

let cleanup = () => {};
afterEach(() => {
  cleanup();
  cleanup = () => {};
  chatStore.end();
  fake.reset();
});

async function mount() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  queryClient.setQueryData(['ai-status'], { enabled: true, host: 'ai.test', model: 'm' });
  const chat = new AgentChat(
    { contacts: { book: { payloads: [] } } } as unknown as ClientContext,
    { agentId: 'helper' as IdentityId, name: 'Helper' },
    { onChanged: () => {} },
  );
  chatStore.start(chat);
  chatStore.setPage({ spaceId: 'recipes', pageId: 'soup', title: 'Soup' } as never);
  await vi.waitFor(() => expect(chat.state().phase).toBe('ready'));
  const rootRoute = createRootRoute({ component: () => <ChatPanel onClose={() => {}} /> });
  const page = createRoute({ getParentRoute: () => rootRoute, path: '/s/$spaceId/p/$pageId' });
  const folder = createRoute({ getParentRoute: () => rootRoute, path: '/s/$spaceId/f/$folderId' });
  const router = createRouter({
    routeTree: rootRoute.addChildren([page, folder]),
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
  return { host, chat };
}

const type = (box: HTMLElement, text: string) => act(() => userEvent.fill(box, text));

/** The message box, once it has loaded. */
const boxOf = (host: HTMLElement) =>
  vi.waitFor(() => {
    const box = host.querySelector<HTMLElement>('[contenteditable="true"][aria-label="Message"]');
    if (!box) throw new Error('not drawn yet');
    return box;
  });

it('keeps what was typed while an included page was read, when that read fails', async () => {
  const { host, chat } = await mount();
  // Drawn once the panel's words and the chat have loaded.
  const box = await boxOf(host);
  const include = await vi.waitFor(() => {
    const include = [...host.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Soup'),
    );
    if (!include) throw new Error('not drawn yet');
    return include;
  });
  await act(async () => include.click());
  await type(box, 'Look at this');
  await act(async () => host.querySelector('form')!.requestSubmit());

  await vi.waitFor(() => expect(chat.state().sending).toBe(true));
  expect(box.textContent).toBe('');
  await type(box, 'And then this');
  await act(async () => fake.fail(new Error('unreadable')));
  await settle(0, { act: true });
  expect(box.textContent).toBe('And then this');
  expect(chat.state()).toMatchObject({ sending: false, turns: [] });
});

const look = { emoji: null, icon: null, symbol: null };
const stew = {
  kind: 'page',
  id: 'stew',
  spaceId: 'recipes',
  name: 'Stew',
  path: ['Recipes'],
  above: ['Home'],
  look,
} as unknown as Mention;
const winter = { ...stew, kind: 'folder', id: 'winter', name: 'Winter', look: null } as Mention;
const long = { ...stew, id: 'long', name: `Long ${'and on '.repeat(40)}` } as Mention;

it('sends which page and folder are meant, and shows them as badges that open them', async () => {
  fake.mentions = [stew, winter];
  const { host } = await mount();
  const box = await boxOf(host);
  box.focus();
  await act(() => userEvent.keyboard('Is @ste'));
  await pollActing(() => document.querySelectorAll('[role="option"]').length).toBe(1);
  await act(() => userEvent.keyboard('{Enter}in @wi{Enter}?{Enter}'));
  await pollActing(() => fake.session.state().messages.length).toBe(1);
  expect(fake.session.state().messages[0]!.text).toBe(
    'Is <ref>{"kind":"page","pageId":"stew","spaceId":"recipes","name":"Stew","path":["Recipes"]}</ref>' +
      ' in <ref>{"kind":"folder","folderId":"winter","spaceId":"recipes","name":"Winter","path":["Recipes"]}</ref> ?',
  );
  expect(box.textContent).toBe('');
  const badges = () => [...host.querySelectorAll('p a')];
  await pollActing(() => badges().map((badge) => badge.getAttribute('href'))).toEqual([
    '/s/recipes/p/stew',
    '/s/recipes/f/winter',
  ]);
  expect(badges().map((badge) => badge.getAttribute('data-hint'))).toEqual([
    'Home / Recipes / Stew',
    'Home / Recipes / Winter',
  ]);
});

it('keeps the message, badge included, when its page was renamed or is gone', async () => {
  fake.mentions = [stew];
  const { host, chat } = await mount();
  const box = await boxOf(host);
  const include = () =>
    [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Soup'))!;
  await act(async () => include().click());
  box.focus();
  await act(() => userEvent.keyboard('Shorten @ste'));
  await pollActing(() => document.querySelectorAll('[role="option"]').length).toBe(1);
  await act(() => userEvent.keyboard('{Enter}'));
  const said = () => host.querySelector('[role="alert"]')?.textContent ?? '';
  for (const [now, expected] of [
    [[{ ...stew, name: 'Broth' }], '“Stew” is now called “Broth”. Nothing was sent.'],
    [[], '“Stew” was deleted, or moved where this assistant can’t read it. Nothing was sent.'],
  ] as const) {
    fake.mentions = [...now];
    await act(async () => host.querySelector('form')!.requestSubmit());
    await pollActing(said).toContain(expected);
    expect(box.querySelector('[role="img"]')?.textContent).toBe('Stew');
    expect(box.textContent).toBe('Shorten Stew');
    expect(include().getAttribute('aria-pressed')).toBe('true');
  }
  expect(chat.state().turns).toEqual([]);
  // Back within its reach, it goes as it was written.
  fake.mentions = [stew];
  await act(async () => include().click());
  await act(async () => host.querySelector('form')!.requestSubmit());
  await pollActing(() => chat.state().turns.length).toBe(1);
  expect(said()).toBe('');
});

it('cuts a long name short in the message sent, rather than widen the conversation', async () => {
  fake.mentions = [long];
  const { host, chat } = await mount();
  const box = await boxOf(host);
  box.focus();
  await act(() => userEvent.keyboard('See @long'));
  await pollActing(() => document.querySelectorAll('[role="option"]').length).toBe(1);
  await act(() => userEvent.keyboard('{Enter}{Enter}'));
  await pollActing(() => chat.state().turns.length).toBe(1);
  const badge = () => host.querySelector('p a');
  await pollActing(badge).not.toBeNull();
  const right = host.getBoundingClientRect().right;
  expect(badge()!.getBoundingClientRect().right).toBeLessThan(right);
});
