import type { ClientContext, FolderId, SpaceId, UnlockedVault } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { page as screen } from 'vite-plus/test/browser/context';
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import { treeQuery } from '../src/data/queries.ts';
import { FolderRenameDialog } from '../src/shell/folder-rename.tsx';
import { vaultStore } from '../src/vault/store.ts';

// Rename… for a folder (#1303): it never goes over a name the person wasn't
// shown, and a refusal shows that name, keeps what was typed and lets the
// next Save through.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const SPACE = 's-home' as SpaceId;
const FOLDER = 'f-beds' as FolderId;

/** The server's part: the folder's name, and the version it is at. */
const server = vi.hoisted(() => ({ name: '', version: 1, tint: 'blue', deleted: false }));
const tree = () => ({
  space: null,
  shares: [],
  pages: [],
  folders: (server.deleted ? [] : [0]).map(() => ({
    id: 'f-beds',
    parentId: null,
    metadata: {
      head: `v${server.version}`,
      opened: { kind: 'current', metadata: { name: server.name, tint: server.tint } },
    },
  })),
});
vi.mock('@wikistow/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@wikistow/client')>();
  return {
    ...actual,
    spaceOperations: { ...actual.spaceOperations, loadTree: async () => tree() },
  };
});
vi.mock('../src/data/offline-changes', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  pageWriter: () => ({
    // As the server saves: only on top of the version it has.
    renameFolder: async (input: { current: { head: string }; changes: { name: string } }) => {
      if (input.current.head !== `v${server.version}`)
        throw new ApiError(409, 'stale-head', 'Stale');
      server.name = input.changes.name;
      server.version += 1;
      return 'saved';
    },
  }),
}));

const ctx = { api: { call: () => new Promise(() => {}) } } as unknown as ClientContext;
vaultStore.unlock(ctx, { accountId: 'account' } as unknown as UnlockedVault);
beforeEach(() => Object.assign(server, { name: 'Beds', version: 1, tint: 'blue', deleted: false }));

const unmounts: (() => void)[] = [];
afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
});

async function open() {
  const queries = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  const closed = vi.fn();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <QueryClientProvider client={queries}>
        <FolderRenameDialog spaceId={SPACE} folderId={FOLDER} onOpenChange={closed} />
      </QueryClientProvider>,
    ),
  );
  unmounts.push(() => {
    act(() => root.unmount());
    container.remove();
  });
  await expect.element(title('Beds')).toBeVisible();
  const loadsAgain = () =>
    act(() => queries.invalidateQueries({ queryKey: treeQuery(ctx, SPACE).queryKey }));
  return { closed, loadsAgain };
}

/** Someone else's change to the folder, on the server. */
const theirs = (change: { name?: string; tint?: string }) => {
  Object.assign(server, change);
  server.version += 1;
};
const title = (name: string) => screen.getByRole('heading', { name: `Rename “${name}”` });
const name = () => screen.getByLabelText('Name');
const save = () => screen.getByRole('button', { name: 'Save' }).click();
const refused = () => screen.getByText(/^Someone changed this folder meanwhile/);

for (const seen of ['loaded behind the form', 'not loaded yet'] as const) {
  it(`shows someone’s rename (${seen}) before going over it`, async () => {
    const { closed, loadsAgain } = await open();
    await name().fill('Flower beds');
    theirs({ name: 'Raised beds' });
    if (seen === 'loaded behind the form') await loadsAgain();
    await save();
    await expect.element(refused()).toBeVisible();
    await expect.element(title('Raised beds')).toBeVisible();
    await expect.element(name()).toHaveValue('Flower beds');
    expect(server.name).toBe('Raised beds');
    expect(closed).not.toHaveBeenCalled();
    // Having seen it, the person saves again.
    await save();
    await expect.poll(() => closed.mock.calls).toEqual([[false]]);
    expect(server.name).toBe('Flower beds');
  });
}

it('shows a second rename made before the next Save too', async () => {
  const { loadsAgain } = await open();
  await name().fill('Flower beds');
  theirs({ name: 'Raised beds' });
  await loadsAgain();
  await save();
  await expect.element(title('Raised beds')).toBeVisible();
  theirs({ name: 'Cold frames' });
  await save();
  await expect.element(title('Cold frames')).toBeVisible();
  expect(server.name).toBe('Cold frames');
  await save();
  await expect.poll(() => server.name).toBe('Flower beds');
});

it('keeps what was typed while the folder is deleted and put back', async () => {
  const { closed, loadsAgain } = await open();
  await name().fill('Flower beds');
  theirs({ name: 'Raised beds' });
  await save();
  await expect.element(title('Raised beds')).toBeVisible();
  server.deleted = true;
  await loadsAgain();
  await expect.element(name()).not.toBeInTheDocument();
  server.deleted = false;
  await loadsAgain();
  await expect.element(name()).toHaveValue('Flower beds');
  await save();
  await expect.poll(() => closed.mock.calls).toEqual([[false]]);
  expect(server.name).toBe('Flower beds');
});

it('leaves someone’s rename alone when the name wasn’t edited', async () => {
  const { closed, loadsAgain } = await open();
  theirs({ name: 'Raised beds' });
  await loadsAgain();
  await expect.element(name()).toHaveValue('Beds');
  await save();
  await expect.poll(() => closed.mock.calls).toEqual([[false]]);
  expect(server.name).toBe('Raised beds');
});

it('saves over a new look the tree has loaded, which it doesn’t change', async () => {
  const { closed, loadsAgain } = await open();
  await name().fill('Flower beds');
  theirs({ tint: 'rose' });
  await loadsAgain();
  await save();
  await expect.poll(() => closed.mock.calls).toEqual([[false]]);
  expect(server).toMatchObject({ name: 'Flower beds', tint: 'rose' });
});
