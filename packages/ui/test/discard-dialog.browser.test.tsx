import type { ClientContext, PageId, SpaceId, UnlockedVault } from '@wikistow/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { userEvent } from 'vite-plus/test/browser/context';
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import { pollActing } from './acting.ts';
import { DiscardDialog } from '../src/page/discard-dialog.tsx';
import { vaultStore } from '../src/vault/store.ts';

// Discard changes (#945): the confirmation says what goes and whose, and
// puts the published version back as the draft only as it described it.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

type Step = { authorId: string; basedOn: string | null };

const fake = vi.hoisted(() => ({
  heads: [] as {
    draftHead: string | null;
    publishedHead: string | null;
    publishedCount: number;
    draftChanges: boolean;
  }[],
  drafts: {} as Record<string, { authorId: string; basedOn: string | null }>,
  calls: [] as string[],
  restored: [] as string[],
}));

vi.mock('@wikistow/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@wikistow/client')>();
  return {
    ...actual,
    pageOperations: {
      ...actual.pageOperations,
      // Each load answers the next heads given, the last one from then on.
      loadPage: async () => {
        fake.calls.push('load');
        const heads = fake.heads.length > 1 ? fake.heads.shift()! : fake.heads[0]!;
        return { heads };
      },
      openRevisionOf: async (_ctx: unknown, _page: unknown, audience: string, id: string) => {
        if (audience === 'published') return { record: { authorId: 'me', basedOn: 'd1' } };
        const draft = fake.drafts[id];
        if (!draft) throw new Error(`no draft ${id}`);
        return { record: draft, opened: { kind: 'current', payload: { extensions: {} } } };
      },
      restorePublished: async (_ctx: unknown, _page: unknown, id: string) => {
        fake.calls.push('restore');
        fake.restored.push(id);
      },
    },
  };
});
vi.mock('../src/sharing/people.ts', () => ({
  peopleQuery: (_ctx: unknown, ids: readonly string[]) => ({
    queryKey: ['people', ...ids],
    queryFn: async () => new Map(ids.map((id) => [id, { name: id === 'sam' ? 'Sam Doe' : id }])),
  }),
}));

const ctx = {
  identity: { public: { id: 'me' } },
  api: {
    call: async () => {
      throw new Error('No answer');
    },
  },
} as unknown as ClientContext;
vaultStore.unlock(ctx, {} as UnlockedVault);

const page = { spaceId: 'garden-space' as SpaceId, pageId: 'seed-list-page' as PageId };
const HEADS = { draftHead: 'd3', publishedHead: 'p2', publishedCount: 2, draftChanges: true };
const drafts = (d3: Step, d2: Step) => ({ d3, d2 });

let cleanup = () => {};
beforeEach(() => {
  fake.heads = [HEADS];
  fake.drafts = drafts({ authorId: 'me', basedOn: 'd2' }, { authorId: 'sam', basedOn: 'd1' });
  fake.calls = [];
  fake.restored = [];
});
afterEach(() => cleanup());

async function show(node: ReactNode) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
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

const discardButton = (dialog: HTMLElement) =>
  [...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Discard changes')!;

function dialogFor({
  editingToo = null,
  onOpenChange = () => {},
  onRestored = async () => {},
}: {
  editingToo?: string | null;
  onOpenChange?: (open: boolean) => void;
  onRestored?: () => Promise<void>;
} = {}) {
  return (
    <DiscardDialog
      ctx={ctx}
      page={page}
      open
      onOpenChange={onOpenChange}
      editingToo={editingToo}
      flush={async () => void fake.calls.push('flush')}
      beforeRestore={async () => void fake.calls.push('before')}
      restoreLive={async () => false}
      onRestored={onRestored}
    />
  );
}

it('says which version comes back, whose changes go, and puts it back as the draft', async () => {
  const onOpenChange = vi.fn();
  const onRestored = vi.fn(async () => {});
  const dialog = await show(dialogFor({ onOpenChange, onRestored }));
  await pollActing(() => dialog.textContent).toContain('This includes changes by Sam Doe.');
  expect(dialog.textContent).toContain('The draft goes back to version 2, as readers see it');
  expect(dialog.querySelector('[role=note]')?.textContent).toBe(
    'History lists published versions only, so discarded changes can’t be brought back.',
  );
  // What the person typed is saved before the draft is described.
  expect(fake.calls).toEqual(['flush', 'load']);

  await pollActing(() => discardButton(dialog).disabled).toBe(false);
  await act(() => userEvent.click(discardButton(dialog)));
  await pollActing(() => fake.restored).toEqual(['p2']);
  expect(fake.calls).toEqual(['flush', 'load', 'load', 'before', 'restore']);
  expect(onRestored).toHaveBeenCalledOnce();
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

it('names nobody when every change since the publication is the person’s', async () => {
  fake.drafts = drafts({ authorId: 'me', basedOn: 'd2' }, { authorId: 'me', basedOn: 'd1' });
  const dialog = await show(dialogFor());
  await pollActing(() => discardButton(dialog).disabled).toBe(false);
  expect(dialog.textContent).not.toContain('includes changes by');
  expect(dialog.textContent).not.toContain('may include changes by others');
});

it('says when it couldn’t check whose the changes are', async () => {
  fake.drafts = { d3: { authorId: 'me', basedOn: 'd2' } };
  const dialog = await show(dialogFor());
  await pollActing(() => dialog.textContent).toContain(
    'This app couldn’t check who made all of them, so they may include changes by others.',
  );
});

it('refuses while others edit the page live', async () => {
  const dialog = await show(dialogFor({ editingToo: 'Sam Doe is editing too' }));
  await pollActing(() => dialog.textContent).toContain('This includes changes by Sam Doe.');
  expect(dialog.textContent).toContain(
    'Others are editing this page with you, so their changes would go too.',
  );
  expect(discardButton(dialog).disabled).toBe(true);
});

it('discards nothing when the draft moved on after it was described', async () => {
  fake.heads = [HEADS, { ...HEADS, draftHead: 'd4' }];
  const onOpenChange = vi.fn();
  const dialog = await show(dialogFor({ onOpenChange }));
  await pollActing(() => discardButton(dialog).disabled).toBe(false);
  await act(() => userEvent.click(discardButton(dialog)));
  await pollActing(() => dialog.querySelector('[role=alert]')?.textContent).toBe(
    'This page changed while you were deciding, so nothing was discarded. Look again.',
  );
  expect(fake.restored).toEqual([]);
  expect(onOpenChange).not.toHaveBeenCalled();
});

it('says there is nothing to discard once the draft is the publication again', async () => {
  fake.heads = [{ ...HEADS, draftChanges: false }];
  const dialog = await show(dialogFor());
  await pollActing(() => dialog.textContent).toContain('The draft has no changes to discard.');
  expect(discardButton(dialog).disabled).toBe(true);
});
