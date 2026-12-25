import { PageId, type ClientContext, type queueOperations } from '@wikistow/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import { useOfflineChanges } from '../src/data/offline-changes.ts';

// When the app sends the queue again, with the browser's own Web Locks.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const pageId = PageId.parse('held-page');

let unmount: (() => Promise<void>) | null = null;
beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
afterEach(async () => {
  await unmount?.();
  unmount = null;
  vi.useRealTimers();
  document.body.replaceChildren();
});

type Listener = (event: queueOperations.QueueEvent) => void;

/** The app sending a queue whose one change is to `pageId`; `sends` says of each send whether it was held back. */
async function sending() {
  const sends: ('held' | 'went')[] = [];
  const listeners = new Set<Listener>();
  // What happens during the next send.
  let meanwhile = () => {};
  const queue = {
    subscribe: (listener: Listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    entries: async () => [],
    send: vi.fn(async (_ctx: unknown, { held }: { held: (id: PageId) => Promise<boolean> }) => {
      sends.push((await held(pageId)) ? 'held' : 'went');
      meanwhile();
      meanwhile = () => {};
      return 'sent';
    }),
  };
  const ctx = { keptContent: { queue } } as unknown as ClientContext;
  function App() {
    useOfflineChanges(ctx, true);
    return null;
  }
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <App />
      </QueryClientProvider>,
    ),
  );
  unmount = () => act(async () => root.unmount());
  return {
    sends,
    send: queue.send,
    during: (run: () => void) => (meanwhile = run),
    tell: (event: queueOperations.QueueEvent) => {
      for (const listener of listeners) listener(event);
    },
  };
}

/** Another tab in the page's live session: its lock, let go with nothing told here, as when it closes. */
async function otherTab() {
  const closed = Promise.withResolvers<void>();
  const given = Promise.withResolvers<void>();
  const lock = navigator.locks.request(`wikistow live ${pageId}`, { mode: 'shared' }, () => {
    given.resolve();
    return closed.promise;
  });
  await given.promise;
  return async () => {
    closed.resolve();
    await lock;
  };
}

it('sends a change held for another tab’s live session once that tab is closed (#1573)', async () => {
  const close = await otherTab();
  const { sends, send } = await sending();
  await vi.waitFor(() => expect(sends).toEqual(['held']));
  // Still open: looked at again after a while, and held back again.
  await vi.advanceTimersByTimeAsync(30_000);
  await vi.waitFor(() => expect(sends).toEqual(['held', 'held']));
  await close();
  await vi.advanceTimersByTimeAsync(30_000);
  await vi.waitFor(() => expect(sends).toEqual(['held', 'held', 'went']));
  // Nothing held back any more: nothing more to look at.
  await vi.advanceTimersByTimeAsync(120_000);
  expect(send).toHaveBeenCalledTimes(3);
});

it('sends a change saved while another is held back as soon as any other (#1573)', async () => {
  const close = await otherTab();
  const { sends, tell, during } = await sending();
  await vi.waitFor(() => expect(sends).toEqual(['held']));
  // Saved while a send runs, whose end then finds a change held back.
  during(() => tell({ kind: 'saved' } as queueOperations.QueueEvent));
  await vi.advanceTimersByTimeAsync(30_000);
  await vi.waitFor(() => expect(sends).toEqual(['held', 'held']));
  await vi.advanceTimersByTimeAsync(1_000);
  await vi.waitFor(() => expect(sends).toEqual(['held', 'held', 'held']));
  await close();
});
