import {
  QueueReadFailed,
  RevisionId,
  type ClientContext,
  type PageId,
  type SpaceId,
  type UnlockedVault,
} from '@wikistow/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import { pollActing } from './acting.ts';
import { UnpublishDialog } from '../src/page/unpublish-dialog.tsx';
import { sendsFirst } from '../src/shell/availability.ts';
import { vaultStore } from '../src/vault/store.ts';

// Unpublish waits for a Publish of the page still to be sent from this
// device, which would publish it again after (#1313): read again as it is
// confirmed, as one may have been pressed since the dialog opened.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const fake = vi.hoisted(() => ({
  unpublished: [] as unknown[],
  waiting: async (): Promise<unknown[]> => [],
}));

vi.mock('@wikistow/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@wikistow/client')>();
  return {
    ...actual,
    pageOperations: {
      ...actual.pageOperations,
      unpublishPage: async (_ctx: unknown, _page: unknown, seen: unknown) =>
        void fake.unpublished.push(seen),
    },
    publicationOperations: { ...actual.publicationOperations, publishedCopies: async () => [] },
  };
});

const ctx = {
  keptContent: { queue: { waitingNow: () => fake.waiting() } },
} as unknown as ClientContext;
vaultStore.unlock(ctx, {} as UnlockedVault);

const page = { spaceId: 'garden-space' as SpaceId, pageId: 'seed-list-page' as PageId };
const publish = (failure: { kind: 'gone' } | null) => ({
  kind: 'publish',
  id: page.pageId,
  failure,
});

let cleanup = () => {};
beforeEach(() => {
  fake.unpublished = [];
});
afterEach(() => cleanup());

/** The dialog, open, once Unpublish was pressed with `waiting` in the queue then. */
async function pressWith(waiting: () => Promise<unknown[]>) {
  const onOpenChange = vi.fn();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <UnpublishDialog
          page={page}
          title="Seeds"
          publishedHead={RevisionId.parse('p2')}
          permissionVersion={3}
          copy={false}
          open
          onOpenChange={onOpenChange}
          onDone={() => {}}
        />
      </QueryClientProvider>,
    ),
  );
  cleanup = () => {
    act(() => root.unmount());
    container.remove();
  };
  fake.waiting = waiting;
  const dialog = document.querySelector('dialog')!;
  const button = [...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Unpublish');
  if (!button) throw new Error('No Unpublish button');
  await act(async () => button.click());
  return { dialog, onOpenChange };
}

it('sends nothing while a Publish pressed since it opened waits, and says so', async () => {
  const { dialog, onOpenChange } = await pressWith(async () => [publish(null)]);
  await pollActing(() => dialog.textContent).toContain(sendsFirst());
  expect(fake.unpublished).toEqual([]);
  expect(onOpenChange).not.toHaveBeenCalled();
});

it('sends nothing while it can’t read what waits', async () => {
  const { dialog, onOpenChange } = await pressWith(() => Promise.reject(new QueueReadFailed()));
  await pollActing(() => dialog.querySelector('[role="alert"]')).not.toBeNull();
  expect(fake.unpublished).toEqual([]);
  expect(onOpenChange).not.toHaveBeenCalled();
});

it('unpublishes with a draft waiting, or a Publish that stopped', async () => {
  const { onOpenChange } = await pressWith(async () => [
    { kind: 'page', id: page.pageId, newPage: null },
    publish({ kind: 'gone' }),
  ]);
  await pollActing(() => onOpenChange.mock.calls).toEqual([[false]]);
  expect(fake.unpublished).toEqual([{ publishedHead: 'p2', permissionVersion: 3 }]);
});
