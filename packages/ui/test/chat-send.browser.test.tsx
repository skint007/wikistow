// Sending in the page chat (#1411): while an included page is read, what
// the person types next stays theirs, even when that read fails.
import type { ClientContext, IdentityId, UnlockedVault } from '@wikistow/client';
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
import { vaultStore } from '../src/vault/store.ts';
import { settle } from './settle.ts';

// The included page's read, held until the test fails it.
const fake = vi.hoisted(() => {
  let fail = (_error: Error) => {};
  const idle = { status: 'idle', messages: [] };
  return {
    fail: (error: Error) => fail(error),
    read: () =>
      new Promise<never>((_resolve, reject) => {
        fail = reject;
      }),
    session: {
      state: () => idle,
      subscribe: () => () => {},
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
      listScope: async () => [
        { spaceId: 'recipes', folderId: null, name: 'Recipes', access: 'reader' },
      ],
      agentTools: () => [],
      readPage: () => fake.read(),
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

let cleanup = () => {};
afterEach(() => {
  cleanup();
  cleanup = () => {};
  chatStore.end();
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
  return { host, chat };
}

async function type(box: HTMLTextAreaElement, text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, text);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

it('keeps what was typed while an included page was read, when that read fails', async () => {
  const { host, chat } = await mount();
  // Drawn once the panel's words and the chat have loaded.
  const { box, include } = await vi.waitFor(() => {
    const box = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]');
    const include = [...host.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Soup'),
    );
    if (!box || !include) throw new Error('not drawn yet');
    return { box, include };
  });
  await act(async () => include.click());
  await type(box, 'Look at this');
  await act(async () => host.querySelector('form')!.requestSubmit());

  await vi.waitFor(() => expect(chat.state().sending).toBe(true));
  expect(box.value).toBe('');
  await type(box, 'And then this');
  await act(async () => fake.fail(new Error('unreadable')));
  await settle(0, { act: true });
  expect(box.value).toBe('And then this');
  expect(chat.state()).toMatchObject({ sending: false, turns: [] });
});
