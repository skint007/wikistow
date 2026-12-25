// What the app shows while the queue of changes made offline can't be listed
// for a moment (#1552): a browser keeps its last answer, and the desktop app
// takes the queue for empty. Only the keeper asks strictly.
import {
  generateIdentity,
  IdentityId,
  InstallationId,
  keptOperations,
  listOrFail,
  memoryKeptStore,
  newPayload,
  PageId,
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
import { afterEach, expect, it } from 'vite-plus/test';
import { desktopKeptStore } from '../src/data/kept-store.ts';
import { followQueue, queueQuery } from '../src/data/offline-changes.ts';
import { deleteNote, DeletePageDialog } from '../src/page/delete-dialog.tsx';
import { useAvailability } from '../src/shell/availability.ts';
import { vaultStore } from '../src/vault/store.ts';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const SPACE = SpaceId.parse('garden-space');
const DRAFTED = PageId.parse('drafted-page');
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
  const ctx = { keptContent } as unknown as ClientContext;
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
  vaultStore.unlock(ctx, {} as UnlockedVault);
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

it('the desktop’s store lists nothing where it can’t list, but tells the keeper it failed', async () => {
  const held = memoryKeptStore();
  let fails = false;
  const folders = { queue: held.queue, kept: held.items, unlock: held.items };
  const bridge = {
    keptItems: async (folder: keyof typeof folders) => {
      if (fails) throw new Error('EBUSY');
      return folders[folder].list();
    },
    keptItem: (folder: keyof typeof folders, name: string) => folders[folder].read(name),
    keepItem: (folder: keyof typeof folders, name: string, sealed: Uint8Array) =>
      folders[folder].write(name, sealed),
    dropKeptItems: (folder: keyof typeof folders, names: string[]) => folders[folder].remove(names),
  } as unknown as DesktopBridge;
  const store = desktopKeptStore(bridge, true);
  const { ctx } = await session(store);
  const queue = ctx.keptContent!.queue;
  expect(await queue.entries()).toHaveLength(2);
  fails = true;
  expect(await queue.entries()).toEqual([]);
  await expect(listOrFail(store.queue)).rejects.toThrow('EBUSY');
  await expect(listOrFail(store.items)).rejects.toThrow('EBUSY');
  expect(await queue.bases([DRAFTED])).toEqual(new Map([[DRAFTED, 'drafted-r1']]));
});
