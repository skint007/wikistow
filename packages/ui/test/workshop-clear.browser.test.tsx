// Clear conversation in the workshop's panel (#1450): it may land after its
// dialog went, as when the window's width moves the panel, and then opens the
// draft afresh only if its conversation is still the one here.
import type { ClientContext, UnlockedVault } from '@wikistow/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { chatStore } from '../src/ai/chat.ts';
import { vaultStore } from '../src/vault/store.ts';
import type { WorkshopChat } from '../src/workshop/workshop-chat.ts';
import { WorkshopConversation } from '../src/workshop/workshop-panel.tsx';
import { settle } from './settle.ts';

const opened = vi.hoisted(() => vi.fn());
vi.mock('../src/workshop/drafts.tsx', () => ({ openWorkshop: opened }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vaultStore.unlock({} as ClientContext, {} as UnlockedVault);

let cleanup = () => {};
afterEach(() => {
  cleanup();
  cleanup = () => {};
  chatStore.end();
  opened.mockClear();
});

/** A workshop's conversation with one message, whose Clear lands when the test says. */
function conversation(draftId: string) {
  let land!: () => void;
  const cleared = new Promise<void>((resolve) => (land = resolve));
  const ai = { status: 'idle', messages: [{ role: 'user', text: 'Hi' }], failure: null };
  const turns = [{ text: 'Hi', copied: null, kept: 'Hi' }];
  const keeping = { status: 'kept', problem: null };
  const workshop = { copy: null };
  const subscribe = () => () => {};
  const chat = {
    session: { subscribe, state: () => ai },
    subscribe,
    turns: () => turns,
    keeping: () => keeping,
    clear: () => cleared,
    close: () => {},
    workshop: { draftId, sharedBy: null, subscribe, state: () => workshop },
  } as unknown as WorkshopChat;
  return { chat, land };
}

/** Press Clear conversation on `chat`, and agree; answers how to take the panel away. */
async function clear(chat: WorkshopChat) {
  chatStore.start(chat);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(['ai-status'], { enabled: true, host: 'ai.test', model: 'm' });
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <WorkshopConversation chat={chat} provider={{ host: 'ai.test', model: 'm' }} />
      ),
    }),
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
  const press = (find: () => HTMLElement | undefined) =>
    vi.waitFor(() => {
      const button = find();
      if (!button) throw new Error('Not shown yet');
      act(() => button.click());
    });
  const named = (within: ParentNode) =>
    [...within.querySelectorAll('button')].filter((b) => b.textContent === 'Clear conversation');
  await press(() => named(host)[0]);
  await press(() => named(document.querySelector('[role="dialog"], dialog[open]') ?? host).at(-1));
  let gone = false;
  const leave = () => {
    if (gone) return;
    gone = true;
    act(() => root.unmount());
    host.remove();
  };
  cleanup = leave;
  return leave;
}

it('opens the draft afresh, though the panel moved while it cleared', async () => {
  const { chat, land } = conversation('d1');
  const leave = await clear(chat);
  leave();
  expect(opened).not.toHaveBeenCalled();
  land();
  await settle();
  expect(opened).toHaveBeenCalledExactlyOnceWith('d1', null);
});

it('leaves a conversation started while it cleared', async () => {
  const { chat, land } = conversation('d1');
  const leave = await clear(chat);
  leave();
  const newer = conversation('d2').chat;
  chatStore.start(newer);
  land();
  await settle();
  expect(opened).not.toHaveBeenCalled();
  expect(chatStore.get().chat).toBe(newer);
});

it('opens nothing once the workshop was ended while it cleared', async () => {
  const { chat, land } = conversation('d1');
  await clear(chat);
  act(() => chatStore.end());
  land();
  await settle();
  expect(opened).not.toHaveBeenCalled();
});
