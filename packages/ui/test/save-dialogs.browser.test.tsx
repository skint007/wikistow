import type { ClientContext, FolderId, PageId, SpaceId, UnlockedVault } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { userEvent } from 'vite-plus/test/browser/context';
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { pollActing } from './acting.ts';
import { queueQuery } from '../src/data/offline-changes.ts';
import { treeQuery } from '../src/data/queries.ts';
import { DeletePageDialog } from '../src/page/delete-dialog.tsx';
import type { Tree } from '../src/sharing/names.ts';
import { FolderRenameDialog } from '../src/shell/folder-rename.tsx';
import { vaultStore } from '../src/vault/store.ts';

// A dialog that saves stays open while it saves (#836): Escape, the
// backdrop and its close button wait, so a refusal is always seen.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// The save each dialog makes, settled by the test.
const fake = vi.hoisted(() => ({
  settle: null as ((error?: unknown) => void) | null,
}));
const saving = () =>
  new Promise<never>((_resolve, reject) => {
    fake.settle = reject;
  });

vi.mock('../src/data/offline-changes.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/data/offline-changes.ts')>()),
  pageWriter: () => ({ deleteNode: saving, renameFolder: saving }),
}));

// Nothing else here reaches a server: a query not answered from the cache
// fails as a dropped connection would.
const ctx = {
  api: {
    call: async () => {
      throw new ApiError(0, 'network', 'No answer');
    },
  },
} as unknown as ClientContext;
vaultStore.unlock(ctx, {} as UnlockedVault);

const SPACE = 'kitchen-space' as SpaceId;
const PAGE = 'bean-plan-page' as PageId;
const FOLDER = 'recipes-folder' as FolderId;
const tree = {
  space: { role: 'owner', canPublish: true, metadata: null },
  shares: [],
  folders: [
    {
      id: FOLDER,
      parentId: null,
      metadata: { opened: { kind: 'current', metadata: { name: 'Recipes' } } },
    },
  ],
  pages: [{ id: PAGE, parentId: null }],
} as unknown as Tree;

let cleanup = () => {};
afterEach(() => {
  cleanup();
  fake.settle = null;
});

async function show(node: ReactNode) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(queueQuery(ctx).queryKey, []);
  queryClient.setQueryData(treeQuery(ctx, SPACE).queryKey, tree);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(<QueryClientProvider client={queryClient}>{node}</QueryClientProvider>),
  );
  cleanup = () => {
    act(() => root.unmount());
    container.remove();
  };
  return document.querySelector('dialog')!;
}

// Escape twice, as a browser may close a dialog past a refused first one,
// and a click on the backdrop, which lands on the <dialog> itself.
async function tryToClose(dialog: HTMLDialogElement) {
  await act(() => userEvent.keyboard('{Escape}'));
  await act(() => userEvent.keyboard('{Escape}'));
  await act(() => userEvent.click(dialog, { position: { x: 1, y: 1 } }));
  // A wait, as a close that must not come has no signal.
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
}

const refused = () => new ApiError(500, 'internal', 'The server ran into a problem');

it('keeps Delete page open while it deletes, and shows its refusal', async () => {
  const onOpenChange = vi.fn();
  const dialog = await show(
    <DeletePageDialog
      page={{ spaceId: SPACE, pageId: PAGE }}
      title="Bean plan"
      open
      onOpenChange={onOpenChange}
      onDone={() => onOpenChange(false)}
    />,
  );
  const button = [...dialog.querySelectorAll('button')].find(
    (b) => b.textContent === 'Move to trash',
  )!;
  await act(() => userEvent.click(button));
  expect(fake.settle).not.toBeNull();
  // Nor does its close button show.
  expect([...dialog.querySelectorAll('button')].some((b) => b.textContent === 'Close')).toBe(false);

  await tryToClose(dialog);
  expect(dialog.open).toBe(true);
  expect(onOpenChange).not.toHaveBeenCalled();

  await act(async () => fake.settle?.(refused()));
  expect(dialog.querySelector('[role=alert]')?.textContent).toMatch(/\S/);
  expect(dialog.open).toBe(true);
  // Once it's done, it closes as before.
  await act(() => userEvent.keyboard('{Escape}'));
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

it('keeps Rename folder open while it saves, and shows its refusal', async () => {
  const onOpenChange = vi.fn();
  const dialog = await show(
    <FolderRenameDialog spaceId={SPACE} folderId={FOLDER} onOpenChange={onOpenChange} />,
  );
  const name = dialog.querySelector<HTMLInputElement>('input[name=name]')!;
  await act(() => userEvent.fill(name, 'Dinners'));
  await act(() => userEvent.keyboard('{Enter}'));
  expect(fake.settle).not.toBeNull();

  await tryToClose(dialog);
  expect(dialog.open).toBe(true);
  expect(onOpenChange).not.toHaveBeenCalled();

  await act(async () => fake.settle?.(refused()));
  expect(dialog.querySelector('[role=alert]')?.textContent).toMatch(/\S/);
  expect(dialog.open).toBe(true);
  expect(name.value).toBe('Dinners');
});

it('says when someone renamed the folder meanwhile, and reloads it', async () => {
  const dialog = await show(
    <FolderRenameDialog spaceId={SPACE} folderId={FOLDER} onOpenChange={() => {}} />,
  );
  const name = dialog.querySelector<HTMLInputElement>('input[name=name]')!;
  await act(() => userEvent.fill(name, 'Dinners'));
  await act(() => userEvent.keyboard('{Enter}'));
  await act(async () => fake.settle?.(new ApiError(409, 'stale-head', 'Moved on')));
  await pollActing(() => dialog.querySelector('[role=alert]')?.textContent).toBe(
    'Someone changed this folder meanwhile, so nothing changed. Save again to rename it.',
  );
});
