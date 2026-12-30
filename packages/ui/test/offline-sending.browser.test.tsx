import {
  DraftOrder,
  PageId,
  pageOperations,
  RevisionId,
  type ClientContext,
  type queueOperations,
} from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import { turnApi } from '../src/api.ts';
import { connection } from '../src/data/connection.ts';
import { useOfflineChanges } from '../src/data/offline-changes.ts';

// When the app sends the queue again, with the browser's own Web Locks.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const pageId = PageId.parse('held-page');

let unmount: (() => Promise<void>) | null = null;
beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
afterEach(async () => {
  await unmount?.();
  unmount = null;
  connection.heard();
  vi.useRealTimers();
  document.body.replaceChildren();
});

type Listener = (event: queueOperations.QueueEvent) => void;

/** The app sending a queue whose one change is to `pageId`, each send ending as `outcome`, or failing with it; `sends` says of each whether it was held back. */
async function sending(
  outcome: queueOperations.SendOutcome | Error = 'sent',
  session: Partial<ClientContext> = {},
) {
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
      if (outcome instanceof Error) throw outcome;
      return outcome;
    }),
  };
  const ctx = { ...session, keptContent: { queue } } as unknown as ClientContext;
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
    ending: (next: queueOperations.SendOutcome) => (outcome = next),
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

// As at a proxy's error in JSON: no answer to the queue, but one to the app.
it('sends again after a while once a send got no answer and the app stayed online (#1614)', async () => {
  const { send, sends, ending } = await sending('offline');
  await vi.waitFor(() => expect(sends).toHaveLength(1));
  await act(() => vi.advanceTimersByTimeAsync(20_000));
  expect(send).toHaveBeenCalledTimes(1);
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  await vi.waitFor(() => expect(sends).toHaveLength(2));
  ending('sent');
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  await vi.waitFor(() => expect(sends).toHaveLength(3));
  // It went: nothing more to send.
  await act(() => vi.advanceTimersByTimeAsync(120_000));
  expect(send).toHaveBeenCalledTimes(3);
});

// As a write to the device's storage that failed for a moment.
it('sends again after a while once a send failed on this device (#1706)', async () => {
  const { send, sends, during, tell } = await sending(new Error('Not written'));
  await vi.waitFor(() => expect(sends).toHaveLength(1));
  await act(() => vi.advanceTimersByTimeAsync(20_000));
  expect(send).toHaveBeenCalledTimes(1);
  // Saved during the next, which fails too: sent as soon as any other.
  during(() => tell({ kind: 'saved' } as queueOperations.QueueEvent));
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  await vi.waitFor(() => expect(sends).toHaveLength(2));
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  await vi.waitFor(() => expect(sends).toHaveLength(3));
});

it('sends nothing more for a session that ended as its send failed (#1706)', async () => {
  const { send, tell } = await sending();
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  // Sent for a change saved since, and still under way as the vault locks.
  const under = Promise.withResolvers<queueOperations.SendOutcome>();
  send.mockImplementationOnce(() => under.promise);
  tell({ kind: 'saved' } as queueOperations.QueueEvent);
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  await unmount?.();
  unmount = null;
  under.reject(new Error('Not written'));
  await vi.advanceTimersByTimeAsync(120_000);
  expect(send).toHaveBeenCalledTimes(2);
});

it('stops looking again once the app goes offline, and sends at once when it is back (#1614)', async () => {
  const { send, sends } = await sending('offline');
  await vi.waitFor(() => expect(sends).toHaveLength(1));
  // Online still: looked at again, which leaves another look waiting.
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  await vi.waitFor(() => expect(sends).toHaveLength(2));
  await act(async () => connection.lost());
  await act(() => vi.advanceTimersByTimeAsync(120_000));
  expect(send).toHaveBeenCalledTimes(2);
  await act(async () => connection.heard());
  await vi.waitFor(() => expect(sends).toHaveLength(3));
});

it('waits as long after a send that put a publish back, unanswered (#1644)', async () => {
  const { send, sends, tell, during } = await sending('offline');
  await vi.waitFor(() => expect(sends).toHaveLength(1));
  const changed = { kind: 'changed', spaceId: 'space', id: pageId } as queueOperations.QueueEvent;
  during(() => tell({ ...changed, putBack: true } as queueOperations.QueueEvent));
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  // Counted once the locks are read, right before the put-back is told.
  await vi.waitFor(() => expect(sends).toHaveLength(2));
  await act(() => vi.advanceTimersByTimeAsync(20_000));
  // Asked for, not counted: a send that began isn't in `sends` until it has read the locks.
  expect(send).toHaveBeenCalledTimes(2);
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  await vi.waitFor(() => expect(sends).toHaveLength(3));
  // A change the person makes meanwhile goes as soon as any other.
  tell(changed);
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  await vi.waitFor(() => expect(sends).toHaveLength(4));
});

it('sends with the requests that give a stalled file up (#1700)', async () => {
  const { send } = await sending();
  await vi.waitFor(() => expect(send).toHaveBeenCalled());
  expect(send.mock.calls[0]![0]).toMatchObject({ api: turnApi });
});

it('has the session hear of the drafts its queue’s requests name (#1844)', async () => {
  const [mine, base] = [RevisionId.parse('r-mine'), RevisionId.parse('r-base')];
  const draftOrder = new DraftOrder();
  draftOrder.sending(pageId, { revisionId: mine, basedOn: base })(true);
  expect(draftOrder.isOlder(pageId, base, mine)).toBe(true);
  const { send } = await sending('sent', { draftOrder });
  await vi.waitFor(() => expect(send).toHaveBeenCalled());
  const call = vi
    .spyOn(turnApi, 'call')
    .mockRejectedValue(new ApiError(409, 'stale-head', 'Saved since', { draftHead: 'r-theirs' }));
  await expect(
    pageOperations.loadPage(send.mock.calls[0]![0] as ClientContext, pageId),
  ).rejects.toThrow('Saved since');
  call.mockRestore();
  expect(draftOrder.isOlder(pageId, base, mine)).toBe(false);
});
