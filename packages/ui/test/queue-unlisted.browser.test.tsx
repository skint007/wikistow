// What the app shows while the queue of changes made offline can't be listed
// for a moment (#1552): the last list, on the desktop too, and Delete goes by
// what waits as it is pressed (#1600).
import {
  generateIdentity,
  IdentityId,
  InstallationId,
  keptOperations,
  listOrFail,
  memoryKeptStore,
  newPayload,
  PageId,
  RevisionCache,
  RevisionId,
  SpaceId,
  type ClientContext,
  type KeptStore,
  type UnlockedVault,
} from '@wikistow/client';
import type { DesktopBridge } from '@wikistow/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { desktopKeptStore } from '../src/data/kept-store.ts';
import { followQueue, queueQuery } from '../src/data/offline-changes.ts';
import { deleteNote, DeletePageDialog } from '../src/page/delete-dialog.tsx';
import { useAvailability } from '../src/shell/availability.ts';
import { vaultStore } from '../src/vault/store.ts';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const SPACE = SpaceId.parse('garden-space');
const DRAFTED = PageId.parse('drafted-page');
// The same for each session, so a new one doesn't overwrite its keys.
const VAULT = {} as UnlockedVault;
const identity = generateIdentity({ id: IdentityId.parse('self'), kind: 'human' });
const installationId = InstallationId.parse('test-installation');

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/** A session over `store`, its queue holding a page made offline and a draft of another. */
async function session(store: KeptStore) {
  const keptContent = await keptOperations.KeptContent.open(store, { identity, installationId });
  const { queue } = keptContent;
  const made = PageId.parse('made-page');
  await queue.newPage({
    spaceId: SPACE,
    parentId: null,
    pageId: made,
    payload: newPayload({ title: 'Made here', markdown: '' }),
  });
  await queue.saveDraft({
    page: { spaceId: SPACE, pageId: DRAFTED },
    basedOn: RevisionId.parse('drafted-r1'),
    region: { kind: 'owner' },
    payload: newPayload({ title: 'Drafted', markdown: 'Typed here' }),
    seen: null,
  });
  const ctx = {
    keptContent,
    // What closing the session, as the next test's opens, lets go of.
    revisions: new RevisionCache(),
    keyring: { wipe() {} },
    spaces: new Map(),
    trust: { clear() {} },
  } as unknown as ClientContext;
  return { ctx, made };
}

/** What Publish goes by: with nothing waiting, it goes straight to the server. */
function Waits() {
  return <output>{useAvailability().waiting(DRAFTED)}</output>;
}

it('a browser’s Delete and Publish still see what waits when the queue can’t be listed again', async () => {
  const memory = memoryKeptStore();
  let fails = false;
  const { ctx, made } = await session({
    ...memory,
    queue: {
      ...memory.queue,
      // As IndexedDB's, whose failure is a failure.
      list: async () => {
        if (fails) throw new Error('The database is busy');
        return memory.queue.list();
      },
    },
  });
  vaultStore.unlock(ctx, VAULT);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <Waits />
        <DeletePageDialog
          page={{ spaceId: SPACE, pageId: made }}
          title="Made here"
          open
          onOpenChange={() => {}}
          onDone={() => {}}
        />
      </QueryClientProvider>,
    ),
  );
  cleanups.push(() => {
    act(() => root.unmount());
    container.remove();
  });
  const note = deleteNote({ made: true, offline: false });
  const shown = () => document.querySelector('dialog')?.textContent;
  await expect.poll(shown).toContain(note);
  expect(container.querySelector('output')?.textContent).toBe('changed');

  // Another save has the app read the queue again, which fails.
  fails = true;
  const { queryKey } = queueQuery(ctx);
  await act(async () =>
    followQueue(queryClient, ctx, { kind: 'changed', spaceId: SPACE, id: made }),
  );
  await expect.poll(() => queryClient.getQueryState(queryKey)?.status).toBe('error');
  expect(shown()).toContain(note);
  expect(container.querySelector('output')?.textContent).toBe('changed');
});

/** The desktop's store over folders in memory, which can't be listed, or an item read, while told so. */
function desktopStore() {
  const held = memoryKeptStore();
  const fails = { list: false, read: false };
  const folders = { queue: held.queue, kept: held.items, unlock: held.items };
  const bridge = {
    keptItems: async (folder: keyof typeof folders) => {
      if (fails.list) throw new Error('EBUSY');
      return folders[folder].list();
    },
    keptItem: async (folder: keyof typeof folders, name: string) => {
      if (fails.read) throw new Error('EBUSY');
      return folders[folder].read(name);
    },
    keepItem: (folder: keyof typeof folders, name: string, sealed: Uint8Array) =>
      folders[folder].write(name, sealed),
    dropKeptItems: (folder: keyof typeof folders, names: string[]) => folders[folder].remove(names),
  } as unknown as DesktopBridge;
  return { store: desktopKeptStore(bridge, true), fails };
}

/** Delete, open on `made`, for the vault `ctx`; what it says, and its button. */
async function openDelete(ctx: ClientContext, made: PageId) {
  vaultStore.unlock(ctx, VAULT);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const done = vi.fn();
  const show = (pageId: PageId, open = true) =>
    act(async () =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <Waits />
          <DeletePageDialog
            page={{ spaceId: SPACE, pageId }}
            title="Made here"
            open={open}
            onOpenChange={() => {}}
            onDone={done}
          />
        </QueryClientProvider>,
      ),
    );
  await show(made);
  cleanups.push(() => {
    act(() => root.unmount());
    container.remove();
  });
  const dialog = () => document.querySelector('dialog')!;
  const press = (label: string) =>
    act(async () =>
      [...dialog().querySelectorAll('button')]
        .find((button) => button.textContent === label)!
        .click(),
    );
  return { queryClient, done, show, press, said: () => dialog().textContent, container };
}

it('the desktop’s Delete and Publish still see what waits when the queue can’t be listed again', async () => {
  const { store, fails } = desktopStore();
  const { ctx, made } = await session(store);
  const { queryClient, said, container } = await openDelete(ctx, made);
  await expect.poll(said).toContain(deleteNote({ made: true, offline: false }));
  fails.list = true;
  await act(async () =>
    followQueue(queryClient, ctx, { kind: 'changed', spaceId: SPACE, id: made }),
  );
  await expect
    .poll(() => queryClient.getQueryState(queueQuery(ctx).queryKey)?.status)
    .toBe('error');
  expect(said()).toContain(deleteNote({ made: true, offline: false }));
  expect(container.querySelector('output')?.textContent).toBe('changed');
});

it('says a page goes for good before Delete drops it, though the queue was never listed', async () => {
  const { store, fails } = desktopStore();
  const { ctx, made } = await session(store);
  const { queue } = ctx.keptContent!;
  fails.list = true;
  const { said, press, done } = await openDelete(ctx, made);
  await expect.poll(said).toContain(deleteNote({ made: false, offline: false }));
  // Its own entry can't be read either: nothing goes, and it says why.
  fails.read = true;
  await press('Move to trash');
  await expect.poll(said).toContain('couldn’t be read just now');
  fails.read = false;
  // Nor now, before the person was told.
  fails.list = false;
  await press('Move to trash');
  await expect.poll(said).toContain(deleteNote({ made: true, offline: false }));
  expect(said()).toContain('Press the button again');
  expect(await queue.entry(made)).not.toBeNull();
  expect(done).not.toHaveBeenCalled();
  // The button no longer says the trash either (#1635).
  await press('Delete for good');
  await expect.poll(() => done.mock.calls.length).toBe(1);
  expect(await queue.entry(made)).toBeNull();
});

it('the desktop’s store lists nothing where it can’t list, but tells who asks strictly', async () => {
  const { store, fails } = desktopStore();
  const { ctx } = await session(store);
  const queue = ctx.keptContent!.queue;
  expect(await queue.entries()).toHaveLength(2);
  fails.list = true;
  expect(await queue.entries()).toEqual([]);
  await expect(listOrFail(store.queue)).rejects.toThrow('EBUSY');
  await expect(listOrFail(store.items)).rejects.toThrow('EBUSY');
  expect(await queue.bases([DRAFTED])).toEqual(new Map([[DRAFTED, 'drafted-r1']]));
});

it('takes a tick to drop changes only for the page and opening it was made on (#1600)', async () => {
  const { store } = desktopStore();
  const { ctx } = await session(store);
  const { queue } = ctx.keptContent!;
  const second = PageId.parse('second-page');
  await queue.saveDraft({
    page: { spaceId: SPACE, pageId: second },
    basedOn: RevisionId.parse('second-r1'),
    region: { kind: 'owner' },
    payload: newPayload({ title: 'Second', markdown: 'Typed here too' }),
    seen: null,
  });
  const { show } = await openDelete(ctx, DRAFTED);
  const box = () => document.querySelector<HTMLInputElement>('dialog input[type="checkbox"]');
  await expect.poll(() => box()?.checked).toBe(false);
  await act(async () => box()!.click());
  expect(box()!.checked).toBe(true);
  // The sidebar's one dialog, opened for another page.
  await show(second);
  await expect.poll(() => box()?.checked).toBe(false);
  // Nor once the dialog was closed, as more may have been typed since.
  await act(async () => box()!.click());
  await show(second, false);
  await show(second);
  await expect.poll(() => box()?.checked).toBe(false);
});

it('reads the queue again by itself after a read that failed (#1600)', async () => {
  const { store, fails } = desktopStore();
  const { ctx, made } = await session(store);
  const { queryClient, container } = await openDelete(ctx, made);
  const waits = () => container.querySelector('output')?.textContent;
  await expect.poll(waits).toBe('changed');
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    fails.list = true;
    // Sent meanwhile, as this list doesn't hear: it still shows it.
    await act(async () => ctx.keptContent!.queue.discard({ kind: 'page', id: DRAFTED }));
    await act(async () => queryClient.refetchQueries({ queryKey: queueQuery(ctx).queryKey }));
    expect(waits()).toBe('changed');
    fails.list = false;
    await act(async () => void (await vi.advanceTimersByTimeAsync(5_000)));
  } finally {
    vi.useRealTimers();
  }
  await expect.poll(waits).toBe('none');
});
