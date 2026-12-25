// A provider changed since the chat showed it (#1415): the message goes to
// neither, and the chat reads the server's AI status again and says where
// messages go now before the person sends more.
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
import { pollActing } from './acting.ts';

vi.mock('@wikistow/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@wikistow/client')>();
  return {
    ...actual,
    listAppAgents: () => [{ agentId: 'helper', name: 'Helper' }],
    closeSession: () => {},
    appAgentOperations: { ...actual.appAgentOperations, openAppAgent: async () => ({}) },
    agentTools: { ...actual.agentTools, listScope: async () => [], agentTools: () => [] },
  };
});

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vaultStore.unlock({} as ClientContext, {} as UnlockedVault);

let cleanup = () => {};
afterEach(() => {
  cleanup();
  chatStore.end();
  vi.unstubAllGlobals();
});

const status = (host: string) => ({
  enabled: true,
  style: 'openai',
  host,
  model: 'm',
  maxOutputTokens: 100,
});

/**
 * A server whose provider is at `host` now, refusing a message for any
 * other: how many messages it was asked to forward, the hosts of those it
 * did, and its AI status, held or failing as the test says.
 */
function server(host: string) {
  const reached: string[] = [];
  let asked = 0;
  let answer = async () => Response.json(status(host));
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const path = new URL(url, 'https://wiki.test').pathname;
    if (path === '/api/ai') return answer();
    if (path !== '/api/ai/stream') throw new TypeError(`unexpected ${path}`);
    asked++;
    if ((JSON.parse(init!.body as string) as { host?: string }).host !== host)
      return Response.json({ error: { code: 'ai-changed', message: '' } }, { status: 409 });
    reached.push(host);
    return new Response('{"type":"text","text":"Hi"}\n{"type":"finish","reason":"stop"}\n');
  });
  const works = answer;
  return {
    reached,
    asked: () => asked,
    failStatus: () => {
      answer = async () =>
        Response.json({ error: { code: 'internal', message: '' } }, { status: 500 });
    },
    /** Hold the status; the answer lets it go. */
    holdStatus: () => {
      let release = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      answer = () => held.then(works);
      return () => release();
    },
    fixStatus: () => {
      answer = works;
    },
  };
}

/** The chat, opened when the server's provider was at old.test. */
async function mount() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  queryClient.setQueryData(['ai-status'], status('old.test'));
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
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    ),
  );
  cleanup = () => {
    act(() => root.unmount());
    host.remove();
  };
  const box = () => host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]');
  await pollActing(() => box() !== null).toBe(true);
  const send = async (text: string) => {
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      set.call(box(), text);
      box()!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => host.querySelector('form')!.requestSubmit());
  };
  const button = (name: string) =>
    [...host.querySelectorAll('button')].find(
      (b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === name,
    );
  return { said: () => host.textContent ?? '', send, button };
}

const DISCLOSED = 'go through your WikiStow server to the AI provider at new.test';
const CHANGED = 'This server’s AI provider changed';

it('sends nothing to a provider it hasn’t shown, then says where messages go now', async () => {
  const { reached, asked, holdStatus } = server('new.test');
  const release = holdStatus();
  const { said, send, button } = await mount();
  // What the conversation scrolled to, and which edge of it.
  const scrolled: [string, unknown][] = [];
  const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (
    this: Element,
    how,
  ) {
    scrolled.push([this.textContent ?? '', how]);
  });
  expect(said()).toContain('m at old.test');
  await send('Find soup');
  await pollActing(said).toContain(CHANGED);
  // Nothing more goes before the new provider is shown.
  await send('Too soon');
  expect(button('Send')?.disabled).toBe(true);
  expect(asked()).toBe(1);

  await act(async () => release());
  await pollActing(said).toContain('m at new.test');
  expect(said()).toContain(DISCLOSED);
  // To the start of the disclosure, which names the provider, not past it.
  expect(scrolled.at(-1)).toEqual([
    expect.stringMatching(/^When you use the assistant/),
    { block: 'start' },
  ]);
  expect(reached).toEqual([]);
  scroll.mockRestore();

  await pollActing(() => button('Send')?.disabled).toBe(false);
  await send('Go on');
  await pollActing(said).toContain('Hi');
  expect(reached).toEqual(['new.test']);
  expect(said()).not.toContain(CHANGED);
});

it('keeps the conversation, and sends nothing, until the status can be read again', async () => {
  const { reached, asked, failStatus, fixStatus } = server('new.test');
  failStatus();
  const { said, send, button } = await mount();
  await send('Find soup');
  await pollActing(said).toContain('Couldn’t check whether AI is set up.');
  await send('Go on');
  expect(asked()).toBe(1);
  expect(said()).toContain('Find soup');

  fixStatus();
  await act(async () => button('Try again')?.click());
  await pollActing(said).toContain('m at new.test');
  await pollActing(() => button('Send')?.disabled).toBe(false);
  expect(said()).toContain(DISCLOSED);
  await send('Go on');
  await pollActing(() => reached).toEqual(['new.test']);
});
