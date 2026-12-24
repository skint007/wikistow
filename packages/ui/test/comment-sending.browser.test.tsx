import type {
  ClientContext,
  commentOperations,
  PageId,
  Region,
  RevisionId,
  SpaceId,
  UnlockedVault,
} from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { userEvent } from 'vite-plus/test/browser/context';
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import { CommentsColumn } from '../src/comments/panel.tsx';
import { commentsStore } from '../src/comments/store.ts';
import { vaultStore } from '../src/vault/store.ts';
import { pollActing } from './acting.ts';

// A reply or an edit on its way (#1346): its box stays until the server
// answers, so it can't be opened again with its text, unsent, and sent twice.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const fake = vi.hoisted(() => ({
  threads: [] as unknown[],
  // Each comment sent, answered when the test says.
  sent: [] as { text: string; land: () => void; fail: (error: unknown) => void }[],
}));
vi.mock('@wikistow/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@wikistow/client')>();
  const send = (text: string) =>
    new Promise<void>((land, fail) => void fake.sent.push({ text, land, fail }));
  return {
    ...actual,
    commentOperations: {
      ...actual.commentOperations,
      pageComments: async (_ctx: unknown, page: { region: unknown }) => ({
        threads: fake.threads,
        seenAt: null,
        region: page.region,
      }),
      markSeen: async () => {},
      addComment: (_ctx: unknown, _page: unknown, { text }: { text: string }) => send(text),
      editComment: (_ctx: unknown, _page: unknown, _comment: unknown, text: string) => send(text),
    },
  };
});
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  Link: () => null,
}));

const ctx = {
  identity: { public: { id: 'me' } },
  contacts: { book: { payloads: { shared: { agents: [], contacts: [] } } } },
  api: {
    call: async () => {
      throw new ApiError(0, 'network', 'No answer');
    },
  },
} as unknown as ClientContext;

vaultStore.unlock(ctx, {} as UnlockedVault);

const REGION = { kind: 'owner' } as unknown as Region;
const thread = {
  thread: 'c1',
  audience: 'draft',
  resolved: null,
  beforeUnpublish: false,
  replies: [],
  first: {
    commentId: 'c1',
    createdAt: '2026-12-24T09:00:00.000Z',
    editedAt: null,
    state: {
      kind: 'opened',
      authorId: 'me',
      edited: false,
      versionId: 'v1',
      region: REGION,
      payload: { text: 'When do we sow?', audience: 'draft' },
    },
  },
} as unknown as commentOperations.ShownThread;

let cleanup = () => {};
beforeEach(async () => {
  fake.threads = [thread];
  fake.sent = [];
  commentsStore.setPage({
    spaceId: 'garden' as SpaceId,
    pageId: 'seeds' as PageId,
    view: 'draft',
    region: REGION,
    version: { revisionId: 'r1' as RevisionId, audience: 'draft' },
    editor: true,
    published: true,
  });
  commentsStore.open();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <CommentsColumn />
      </QueryClientProvider>,
    ),
  );
  cleanup = () => {
    act(() => root.unmount());
    container.remove();
    queryClient.clear();
  };
  await pollActing(() => !!button('Reply…')).toBe(true);
});
afterEach(() => cleanup());

const button = (name: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === name);
const press = async (name: string) => {
  const found = button(name);
  if (!found) throw new Error(`No ${name} button`);
  await act(async () => found.click());
};

it('keeps a reply’s box while it is sending, so it can’t be sent again', async () => {
  await press('Reply…');
  await act(async () => userEvent.keyboard('In March.'));
  await press('Reply');
  expect(fake.sent.map((s) => s.text)).toEqual(['In March.']);

  expect(button('Cancel')?.disabled).toBe(true);
  await press('Cancel');
  expect(button('Reply…')).toBeUndefined();

  await act(async () => fake.sent[0]?.land());
  await pollActing(() => !!button('Reply…')).toBe(true);
  expect(fake.sent).toHaveLength(1);
});

it('lets a reply that failed be cancelled', async () => {
  await press('Reply…');
  await act(async () => userEvent.keyboard('In April.'));
  await press('Reply');
  expect(fake.sent).toHaveLength(1);
  expect(button('Cancel')?.disabled).toBe(true);
  await act(async () => fake.sent[0]?.fail(new ApiError(0, 'network', 'No answer')));

  await pollActing(() => button('Cancel')?.disabled).toBe(false);
  await press('Cancel');
  expect(button('Reply…')).toBeDefined();
});
