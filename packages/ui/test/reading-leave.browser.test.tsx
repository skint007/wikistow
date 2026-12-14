import type { ClientContext, PageId, SpaceId } from '@wikistow/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { useReadingQueue } from '../src/page/reading-changes.tsx';
import { ReadingQueue, type ReadingChange } from '../src/page/reading-changes-model.ts';
import { openVault } from './page-view.ts';

// Leaving a page saves the ticks waiting on it at once, not after the
// pause they wait for otherwise (#212): its queue is flushed as another
// page opens in its place, as it goes, and as the browser hides it. Here,
// not in the e2e test, which could only tell "at once" by timing it (#1187).

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
openVault();

afterEach(() => {
  vi.restoreAllMocks();
});

it('flushes the page’s queue at once as another page takes its place, as it goes, and as it hides', async () => {
  const flushed = vi.spyOn(ReadingQueue.prototype, 'flush').mockResolvedValue();
  const ctx = {} as ClientContext;
  const queues: ReadingQueue[] = [];
  let open = (_pageId: string) => {};
  function Page({ pageId }: { pageId: string }) {
    const queue = useReadingQueue(
      ctx,
      { spaceId: 's-home' as SpaceId, pageId: pageId as PageId },
      'Chores',
    );
    if (queues.at(-1) !== queue) queues.push(queue);
    return null;
  }
  function Shown() {
    const [pageId, setPageId] = useState('p-chores');
    open = setPageId;
    return <Page pageId={pageId} />;
  }
  const rootRoute = createRootRoute({ component: Shown });
  const page = createRoute({ getParentRoute: () => rootRoute, path: '/' });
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
  await expect.poll(() => queues.length).toBe(1);
  // A tick waiting on each page as it's left, its pause not yet over.
  const tick: ReadingChange = { kind: 'task', offset: 0, line: '- [ ] dishes', checked: true };
  const ticked = (queue: ReadingQueue | undefined) => {
    queue?.add(tick);
    expect(queue?.busy()).toBe(true);
  };
  try {
    ticked(queues[0]);
    expect(flushed).not.toHaveBeenCalled();
    // Another page opened in its place: the first page's queue, at once.
    act(() => open('p-shopping'));
    expect(queues).toHaveLength(2);
    expect(flushed.mock.contexts).toEqual([queues[0]]);
    // The browser hiding the page, as for another app or a closed tab.
    ticked(queues[1]);
    window.dispatchEvent(new Event('pagehide'));
    expect(flushed.mock.contexts).toEqual([queues[0], queues[1]]);
    // And the page going.
    act(() => root.unmount());
    container.remove();
    expect(flushed.mock.contexts).toEqual([queues[0], queues[1], queues[1]]);
  } finally {
    // Each tick's pause stopped, so none flushes after the test.
    for (const queue of queues) queue.discard();
  }
});
