import {
  QueueReadFailed,
  type ClientContext,
  type Lost,
  type queueOperations,
} from '@wikistow/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { page, userEvent } from 'vite-plus/test/browser/context';
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { lostQuery, queueQuery } from '../src/data/offline-changes.ts';
import { spaceOrderQuery } from '../src/data/queries.ts';
import { OfflineChangesNote } from '../src/shell/offline-changes-note.tsx';

const navigate = vi.hoisted(() => vi.fn(async () => {}));
// A page's link, drawn with no router: these tests press only the note's buttons.
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  Link: ({ children }: { children: React.ReactNode }) => <a href="#page">{children}</a>,
  useNavigate: () => navigate,
}));

// A publish made offline that stopped: OK only, as sent again it would stop
// again, unless its draft as it stood waits still, with what was typed after
// behind it: then Try again sends both in order (#1117).

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let unmount: (() => void) | null = null;
// The person's home space, where Save as a new page in my space puts a page, if the order is loaded.
let homeId: string | null = null;
afterEach(() => {
  unmount?.();
  unmount = null;
  homeId = null;
  document.body.replaceChildren();
});

const stoppedPublish = (draft: boolean): queueOperations.QueuedPublish =>
  ({
    kind: 'publish',
    id: 'page-1',
    spaceId: 'space-1',
    title: 'Plan',
    draftHead: draft ? null : 'rev-1',
    draft: draft
      ? {
          version: 1,
          payload: {
            title: 'Plan',
            markdown: 'ready',
            extensions: {},
            attachments: [],
            format: { major: 1, minor: 1 },
          },
        }
      : null,
    sending: null,
    failure: { kind: 'refused', message: 'Too many requests' },
    at: 1,
  }) as unknown as queueOperations.QueuedPublish;

async function show(entry: queueOperations.QueuedPublish, ...others: queueOperations.QueueEntry[]) {
  const queue = {
    retry: vi.fn(async () => {}),
    retryPublish: vi.fn(async () => true),
    discard: vi.fn(async () => {}),
    filesHere: vi.fn(async () => ({ here: new Map(), missing: [] })),
    saveAsNewPage: vi.fn(async () => 'page-2'),
  };
  const ctx = { keptContent: { queue } } as unknown as ClientContext;
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(queueQuery(ctx).queryKey, [...others, entry]);
  queryClient.setQueryData(
    spaceOrderQuery(ctx).queryKey,
    (homeId ? { homeId, spaceIds: [homeId] } : null) as never,
  );
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <OfflineChangesNote ctx={ctx} />
      </QueryClientProvider>,
    ),
  );
  unmount = () => act(() => root.unmount());
  const buttons = () => [...container.querySelectorAll('button')].map((b) => b.textContent);
  const press = async (label: string) => {
    const button = [...container.querySelectorAll('button')].find((b) => b.textContent === label);
    if (!button) throw new Error(`No ${label}`);
    await userEvent.click(button);
  };
  return { queue, queryClient, buttons, press };
}

// The page's change typed after, waiting behind the publish, or stopped.
const change = (failure: unknown = null) =>
  ({
    kind: 'page',
    id: 'page-1',
    spaceId: 'space-1',
    newPage: null,
    basedOn: 'rev-0',
    region: null,
    payload: stoppedPublish(true).draft!.payload,
    version: 2,
    sending: null,
    picks: {},
    failure,
    at: 0,
    live: null,
  }) as unknown as queueOperations.QueueEntry;

it('offers Try again for a stopped publish whose draft as it stood waits still', async () => {
  const { queue, buttons, press } = await show(stoppedPublish(true), change());
  expect(buttons()).toEqual(['Try again', 'OK']);
  await press('Try again');
  // Only the publish as shown, of the draft it showed.
  expect(queue.retryPublish).toHaveBeenCalledWith('page-1', 1);
  expect(queue.retry).not.toHaveBeenCalled();
  expect(queue.discard).not.toHaveBeenCalled();
});

it('offers only OK for a stopped publish with no draft of its own to send', async () => {
  const { queue, buttons, press } = await show(stoppedPublish(false));
  expect(buttons()).toEqual(['OK']);
  await press('OK');
  expect(queue.discard).toHaveBeenCalledTimes(1);
});

it('offers only OK for such a publish while its page’s change waits for the person too', async () => {
  const { buttons } = await show(stoppedPublish(true), change({ kind: 'refused', message: 'No' }));
  // The change's own choices, then the publish's OK alone.
  expect(buttons().slice(-1)).toEqual(['OK']);
  expect(buttons().filter((label) => label === 'Try again')).toHaveLength(1);
});

it('offers only OK for such a publish with no change of its page left, as an older app leaves it', async () => {
  const { buttons } = await show(stoppedPublish(true));
  expect(buttons()).toEqual(['OK']);
});

it('offers only OK for a publish stopped as its page changed after Publish was pressed', async () => {
  const changed = {
    ...stoppedPublish(true),
    failure: {
      kind: 'refused',
      message: 'The page changed after you pressed Publish. Look it over, then publish it again.',
    },
  } as queueOperations.QueuedPublish;
  const { buttons } = await show(changed, change());
  expect(buttons()).toEqual(['OK']);
});

it('offers only OK for such a publish whose change is on its way already, as an older app may leave it', async () => {
  const sending = {
    ...(change() as queueOperations.QueuedPage),
    sending: {
      revisionId: 'rev-2',
      version: 2,
      payload: stoppedPublish(true).draft!.payload,
      partial: false,
    },
  } as queueOperations.QueueEntry;
  const { buttons } = await show(stoppedPublish(true), sending);
  expect(buttons()).toEqual(['OK']);
});

it('says that a folder’s delete stopped for what is still in it, with Try again (#1535)', async () => {
  const message =
    'This folder wasn’t deleted: something you moved out of it is still inside, as that move didn’t go. Move it out again, then try again, or delete the folder again to delete it with what is inside.';
  const deleted = {
    kind: 'delete',
    id: 'folder-1',
    spaceId: 'space-1',
    node: 'folder',
    name: 'Old',
    failure: { kind: 'refused', message },
    at: 1,
  };
  const { queue, buttons, press } = await show(deleted as never);
  expect(document.body.textContent).toContain(
    'Old This folder wasn’t deleted: something you moved',
  );
  expect(document.body.textContent).not.toContain('Couldn’t be saved');
  expect(buttons()).toEqual(['Try again', 'Discard']);
  await press('Try again');
  expect(queue.retry).toHaveBeenCalledTimes(1);
});

it('reads the queue afresh when Try again finds the publish changed meanwhile', async () => {
  const { queue, press } = await show(stoppedPublish(true), change());
  queue.retryPublish.mockResolvedValueOnce(false);
  const read = vi.fn(async () => []);
  // What the queue holds now, as another window left it.
  (queue as unknown as { entriesOrFail: typeof read }).entriesOrFail = read;
  await press('Try again');
  await expect.poll(() => read.mock.calls.length).toBeGreaterThan(0);
});

it('offers nothing on a list from before a read that failed, until one works (#1600)', async () => {
  const { queue, queryClient, buttons } = await show(stoppedPublish(false));
  const { queryKey } = queueQuery({ keptContent: { queue } } as unknown as ClientContext);
  expect(buttons()).toEqual(['OK']);
  const reading = queue as unknown as { entriesOrFail: () => Promise<unknown[]> };
  reading.entriesOrFail = () => Promise.reject(new Error('EBUSY'));
  await act(async () => queryClient.refetchQueries({ queryKey }));
  await expect.poll(buttons).toEqual([]);
  reading.entriesOrFail = () => Promise.resolve([stoppedPublish(false)]);
  await act(async () => queryClient.refetchQueries({ queryKey }));
  await expect.poll(buttons).toEqual(['OK']);
});

// A page's change stopped as a conflict: Try again only for one made with
// no live session. Typing from a session, its base kept beside it, waits
// for Merge…, which the page's link opens, or goes into a page of its own,
// as the page may be gone or out of reach since (#1200).
for (const fromSession of [false, true]) {
  it(`offers ${fromSession ? 'no Try again for typing from a live session' : 'Try again'} where a page’s change stopped as a conflict`, async () => {
    const stopped = change({ kind: 'conflict' }) as queueOperations.QueuedPage;
    const entry = fromSession
      ? {
          ...stopped,
          live: {
            base: stopped.payload,
            typed: stopped.payload,
            sessionId: 'session-1',
            joinId: 'join-1',
            baseSeq: 0,
            seq: 1,
            putIn: null,
          },
        }
      : stopped;
    homeId = 'space-home';
    const { queue, buttons } = await show(entry as unknown as queueOperations.QueuedPublish);
    expect(buttons()).toEqual(
      fromSession
        ? ['Save as a new page in my space', 'Copy text', 'Discard']
        : ['Try again', 'Copy text', 'Discard'],
    );
    expect(queue.retry).not.toHaveBeenCalled();
  });
}

it('says nothing was saved where a file of the change can’t be read, and saves it when tried again (#1884)', async () => {
  homeId = 'space-home';
  const { queue, press } = await show(
    change({ kind: 'gone' }) as unknown as queueOperations.QueuedPublish,
  );
  queue.saveAsNewPage.mockRejectedValueOnce(new QueueReadFailed());
  await press('Save as a new page in my space');
  const dialog = page.getByRole('dialog');
  const save = dialog.getByRole('button', { name: 'Save as a new page' });
  await save.click();
  await expect
    .element(dialog.getByRole('alert'))
    .toHaveTextContent(
      'Nothing was saved: part of this change couldn’t be read on this device just now. The change is still here. Try again in a moment.',
    );
  expect(navigate).not.toHaveBeenCalled();
  await save.click();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(queue.saveAsNewPage).toHaveBeenCalledTimes(2);
  expect(navigate).toHaveBeenCalledTimes(1);
});

// Changes this session couldn't take up, as after the person's keys were replaced (#1549).
async function showHeld(count: () => Promise<number>) {
  const ctx = { heldChanges: { count } } as unknown as ClientContext;
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(spaceOrderQuery(ctx).queryKey, null as never);
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <OfflineChangesNote ctx={ctx} />
      </QueryClientProvider>,
    ),
  );
  unmount = () => act(() => root.unmount());
  return container;
}

it('says that changes wait here and can’t be read, until hidden', async () => {
  const container = await showHeld(async () => 2);
  await expect.poll(() => container.textContent).toContain('can’t be read right now');
  await userEvent.click(container.querySelector('button')!);
  expect(container.textContent).toBe('');
});

it('says so too where the queue can’t be listed, and nothing where none waits', async () => {
  const failing = await showHeld(() => Promise.reject(new Error('The folder is held')));
  await expect.poll(() => failing.textContent).toContain('can’t be read right now');
  unmount?.();
  const count = vi.fn(async () => 0);
  const none = await showHeld(count);
  await expect.poll(() => count.mock.settledResults.length).toBe(1);
  expect(none.textContent).toBe('');
});

it('says what the device went on without, until OK is pressed (#1613)', async () => {
  const lost: Lost[] = [
    { item: 'e1', at: 1, what: { kind: 'change', change: { kind: 'move', name: 'Lisbon' } } },
    { item: 'e2', at: 1, what: { kind: 'change', change: null } },
    { item: 'b1', at: 1, what: { kind: 'file', name: 'map.png', page: '' } },
    { item: 'i1', at: 1, what: { kind: 'pages' } },
  ];
  let kept = lost;
  const queue = {
    lostItems: vi.fn(async () => kept),
    dismissLost: vi.fn(async (seen: readonly Lost[]) => {
      kept = kept.filter((each) => !seen.includes(each));
    }),
  };
  const ctx = { keptContent: { queue } } as unknown as ClientContext;
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(queueQuery(ctx).queryKey, []);
  queryClient.setQueryData(spaceOrderQuery(ctx).queryKey, null as never);
  queryClient.setQueryData(lostQuery(ctx).queryKey, lost);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <OfflineChangesNote ctx={ctx} />
      </QueryClientProvider>,
    ),
  );
  unmount = () => act(() => root.unmount());
  expect([...container.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
    'Moving “Lisbon”. If it isn’t where you want it, move it again.',
    'A change you made offline. This device can’t tell which page or folder it was for.',
    'The file “map.png”, which you added offline to “Untitled”.',
    'The pages kept for offline use. They’re kept again while you’re online.',
  ]);
  const ok = [...container.querySelectorAll('button')].find((b) => b.textContent === 'OK');
  await userEvent.click(ok!);
  expect(queue.dismissLost).toHaveBeenCalledWith(lost);
  await vi.waitFor(() => expect(container.querySelector('section')).toBeNull());
});
