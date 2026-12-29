// A folder made offline that is inside itself, as an older app's tabs left it
// (#1547): the note says so, and moves it out to where the person can edit.
import {
  FolderId,
  generateIdentity,
  IdentityId,
  InstallationId,
  keptOperations,
  memoryKeptStore,
  newFolderMetadata,
  RevisionCache,
  SpaceId,
  type ClientContext,
  type UnlockedVault,
} from '@wikistow/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { userEvent } from 'vite-plus/test/browser/context';
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { followQueue, queueQuery } from '../src/data/offline-changes.ts';
import { treeQuery } from '../src/data/queries.ts';
import { OfflineChangesNote } from '../src/shell/offline-changes-note.tsx';
import { vaultStore } from '../src/vault/store.ts';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const SPACE = SpaceId.parse('garden-space');
const [TRIPS, DAYS, LIBRARY] = ['trips', 'days', 'library'].map((id) => FolderId.parse(id));

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  document.body.replaceChildren();
});

it('moves a folder made here that is inside itself out, into a folder shared with the person (#1547)', async () => {
  const keptContent = await keptOperations.KeptContent.open(memoryKeptStore(), {
    identity: generateIdentity({ id: IdentityId.parse('self'), kind: 'human' }),
    installationId: InstallationId.parse('test-installation'),
  });
  const { queue } = keptContent;
  const make = (name: string, folderId: FolderId, parentId: FolderId) =>
    queue.newFolder({ spaceId: SPACE, parentId, folderId, metadata: newFolderMetadata(name) });
  await make('Trips', TRIPS!, DAYS!);
  await make('Days', DAYS!, TRIPS!);
  const ctx = {
    keptContent,
    revisions: new RevisionCache(),
    keyring: { wipe() {} },
    spaces: new Map(),
    trust: { clear() {} },
    // Nothing else waits, so the send only finds the loop.
    api: { call: () => Promise.reject(new Error('Not asked')) },
  } as unknown as ClientContext;
  expect(await queue.send(ctx)).toBe('sent');

  vaultStore.unlock(ctx, {} as UnlockedVault);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  // They hold only the shared folder: the top of the space isn't theirs to write in.
  queryClient.setQueryData(treeQuery(ctx, SPACE).queryKey, {
    space: null,
    shares: [{ shareId: 'share-1', rootId: LIBRARY, role: 'editor' }],
    folders: [
      {
        id: LIBRARY,
        parentId: null,
        permissionVersion: 1,
        position: null,
        metadata: {
          head: 'library-name',
          opened: { kind: 'current', metadata: newFolderMetadata('Library') },
          region: { kind: 'owner' },
        },
      },
    ],
    pages: [],
  } as never);
  await queryClient.fetchQuery(queueQuery(ctx));
  cleanups.push(queue.subscribe((event) => followQueue(queryClient, ctx, event)));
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
  cleanups.push(() => act(() => root.unmount()));
  const button = (label: string) =>
    [...document.querySelectorAll('button')].find((each) => each.textContent === label);

  expect(container.textContent).toContain('were moved into each other on this device');
  expect(container.textContent).not.toContain('Couldn’t be saved');
  expect(button('Try again')).toBeUndefined();
  await userEvent.click(button('Move to…')!);
  // The one place they can put it, picked already.
  await vi.waitFor(() => expect(document.querySelector('dialog[open]')).not.toBeNull());
  expect(document.querySelector('dialog[open]')?.textContent).toContain('Library');
  await userEvent.click(button('Move')!);
  await vi.waitFor(async () =>
    expect(await queue.entry(TRIPS!)).toMatchObject({ parentId: LIBRARY, failure: null }),
  );
  await vi.waitFor(() => expect(document.querySelector('dialog[open]')).toBeNull());
  expect(container.textContent).toBe('');
});
