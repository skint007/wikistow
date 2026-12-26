import type {
  ClientContext,
  CommentQuote,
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
import { chatStore } from '../src/ai/chat.ts';
import { CommentsColumn } from '../src/comments/panel.tsx';
import { commentsStore, unsentKey, type CommentsPage } from '../src/comments/store.ts';
import { vaultStore } from '../src/vault/store.ts';
import { pollActing } from './acting.ts';

// A comment on its way: Cancel waits for the server's answer (#1346), and a
// box that goes meanwhile comes back still sending (#1536), so its text can't
// be sent twice.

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
      // Landed, it is what the page's comments say next.
      editComment: async (_ctx: unknown, _page: unknown, _comment: unknown, text: string) => {
        await send(text);
        fake.threads = [saidNow(text)];
      },
    },
  };
});
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  Link: () => null,
}));

const ctx = {
  // What a lock closes and wipes (`closeSession`).
  revisions: { close: () => {} },
  keyring: { wipe: () => {} },
  spaces: new Map(),
  identity: { public: { id: 'me' } },
  contacts: { book: { payloads: { shared: { agents: [], contacts: [] } } } },
  api: {
    call: async () => {
      throw new ApiError(0, 'network', 'No answer');
    },
  },
} as unknown as ClientContext;

const zeroed = new Uint8Array();
const vault = {
  vaultKey: zeroed,
  identity: { boxSecretKey: zeroed, signSecretKey: zeroed },
  retired: [],
} as unknown as UnlockedVault;
vaultStore.unlock(ctx, vault);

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

const page: CommentsPage = {
  spaceId: 'garden' as SpaceId,
  pageId: 'seeds' as PageId,
  view: 'draft',
  region: REGION,
  version: { revisionId: 'r1' as RevisionId, audience: 'draft' },
  editor: true,
  published: true,
};

const saidNow = (text: string) => ({
  ...thread,
  first: {
    ...thread.first,
    state: { ...thread.first.state, payload: { text, audience: 'draft' } },
  },
});

let cleanup = () => {};
beforeEach(async () => {
  fake.threads = [thread];
  fake.sent = [];
  await mount();
  await pollActing(() => !!button('Reply…')).toBe(true);
});
async function mount() {
  commentsStore.setPage(page);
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
}
afterEach(() => {
  cleanup();
  for (const box of ['new', 'reply c1', 'edit c1'])
    commentsStore.setUnsent(unsentKey(page, box), '');
});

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

const labels = () =>
  [...document.querySelectorAll('textarea')].map((b) => b.getAttribute('aria-label'));
const pressLabelled = async (name: string) => {
  const found = document.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
  if (!found) throw new Error(`No ${name} button`);
  await act(async () => userEvent.click(found));
};
const typeIn = async (at: HTMLTextAreaElement | null | undefined, text: string) => {
  if (!at) throw new Error(`No such box, only ${labels().join(', ')}`);
  await act(async () => userEvent.fill(at, text));
};
/** The open box holding `text`, or none. */
const holding = (text: string) =>
  [...document.querySelectorAll('textarea')].find((b) => b.value === text);

const NEW = 'Comment for editors';
const REPLY = 'Reply for editors';

const menuItem = (name: string) =>
  [...document.querySelectorAll('[role=menuitem]')].find((i) => i.textContent === name);

// Each kind of box: opening it, its label, and the button that sends it.
type Box = { kind: string; key: string; open: () => Promise<void>; label: string; send: string };
const comment: Box = {
  kind: 'a new comment',
  key: 'new',
  open: async () => {},
  label: NEW,
  send: 'Comment',
};
const reply: Box = {
  kind: 'a reply',
  key: 'reply c1',
  open: () => press('Reply…'),
  label: REPLY,
  send: 'Reply',
};
const edit: Box = {
  kind: 'an edit',
  key: 'edit c1',
  open: async () => {
    await pressLabelled('Comment actions');
    await pollActing(() => !!menuItem('Edit')).toBe(true);
    await act(async () => userEvent.click(menuItem('Edit')!));
    await pollActing(() => !!button('Save')).toBe(true);
  },
  label: NEW,
  send: 'Save',
};

// Each way the panel goes and comes back.
const ways = [
  {
    way: 'closing the panel',
    leave: () => pressLabelled('Close comments'),
    back: () => commentsStore.open(),
  },
  {
    way: 'opening the Assistant',
    leave: () => act(async () => chatStore.setOpen(true)),
    back: () => commentsStore.open(),
  },
  {
    way: 'going to another page',
    leave: () => act(async () => commentsStore.setPage({ ...page, pageId: 'compost' as PageId })),
    back: () => commentsStore.setPage(page),
  },
];

const shownAgain = async (back: () => void) => {
  await act(async () => back());
  await pollActing(() => !!button('Reply…')).toBe(true);
};
const TEXT = 'Before the frost.';
/** Open a box of `kind`, type `TEXT` in it and send it. */
const sendFrom = async (kind: Box) => {
  await kind.open();
  await typeIn(button(kind.send)?.form?.querySelector('textarea'), TEXT);
  await press(kind.send);
  expect(fake.sent.map((s) => s.text)).toEqual([TEXT]);
};

for (const kind of [comment, reply, edit]) {
  for (const { way, leave, back } of ways) {
    it(`shows ${kind.kind} still sending after ${way}`, async () => {
      await sendFrom(kind);
      await leave();
      expect(holding(TEXT)).toBeUndefined();
      await shownAgain(back);
      await kind.open();

      await pollActing(() => holding(TEXT)?.disabled).toBe(true);
      expect(button(kind.send)?.disabled).toBe(true);
      await press(kind.send);
      expect(fake.sent).toHaveLength(1);

      await act(async () => fake.sent[0]?.land());
      await pollActing(() => !!holding(TEXT)).toBe(false);
    });
  }

  it(`has let go of ${kind.kind} that landed while the panel was closed`, async () => {
    await sendFrom(kind);
    await pressLabelled('Close comments');
    await act(async () => fake.sent[0]?.land());
    expect(commentsStore.unsent(unsentKey(page, kind.key))).toBe('');
    await shownAgain(() => commentsStore.open());
    await kind.open();

    // An edit's box starts from the comment, which says it now.
    const now = kind === edit ? TEXT : '';
    await pollActing(() => button(kind.send)?.form?.querySelector('textarea')?.value).toBe(now);
  });

  it(`keeps ${kind.kind} that failed while the panel was closed, and says why`, async () => {
    await sendFrom(kind);
    await pressLabelled('Close comments');
    await act(async () => fake.sent[0]?.fail(new ApiError(403, 'forbidden', 'No')));
    await shownAgain(() => commentsStore.open());
    await kind.open();

    await pollActing(() => holding(TEXT)?.disabled).toBe(false);
    expect(document.querySelector('[role=alert]')?.textContent).toContain('You can’t do that');
    await press(kind.send);
    expect(fake.sent.map((s) => s.text)).toEqual([TEXT, TEXT]);
    await act(async () => fake.sent[1]?.land());
    await pollActing(() => !!holding(TEXT)).toBe(false);
  });
}

it('shows an edit still sending after folding Resolved', async () => {
  cleanup();
  fake.threads = [{ ...thread, resolved: { by: 'me', at: '2026-12-24T10:00:00.000Z' } }];
  await mount();
  const folded = () =>
    [...document.querySelectorAll('button')].find((b) => b.textContent === '1 resolved');
  await pollActing(() => !!folded()).toBe(true);
  await act(async () => folded()?.click());
  await sendFrom(edit);

  await act(async () => folded()?.click());
  expect(holding(TEXT)).toBeUndefined();
  await act(async () => folded()?.click());
  await edit.open();
  await pollActing(() => holding(TEXT)?.disabled).toBe(true);
  await press('Save');
  expect(fake.sent).toHaveLength(1);
  await act(async () => fake.sent[0]?.land());
  await pollActing(() => !!holding(TEXT)).toBe(false);
});

it('keeps a passage chosen while a comment on another is sending', async () => {
  const key = unsentKey(page, 'new');
  const quote = (exact: string) => ({ exact }) as unknown as CommentQuote;
  const first = quote('sow the beans');
  const second = quote('water them');
  await act(async () => commentsStore.comment(key, first));
  await sendFrom(comment);
  await act(async () => commentsStore.comment(key, second));
  await act(async () => fake.sent[0]?.land());
  await pollActing(() => !!holding(TEXT)).toBe(false);
  expect(commentsStore.get().quotes.get(key)).toBe(second);
});

it('never shows a comment just sent as one to send', async () => {
  await sendFrom(comment);
  // As the browser runs it: `act` would do all of React's work before anyone looks.
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });
  const seen: string[] = [];
  const look = new MutationObserver(() => {
    const send = button('Comment');
    if (send && !send.disabled) seen.push(send.form?.querySelector('textarea')?.value ?? '');
  });
  look.observe(document.body, { subtree: true, childList: true, attributes: true });
  try {
    fake.sent[0]?.land();
    await expect.poll(() => !!holding(TEXT)).toBe(false);
    expect(seen).toEqual([]);
  } finally {
    look.disconnect();
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  }
});

it('leaves what was typed after a lock alone when a comment sent before it lands', async () => {
  const key = unsentKey(page, 'new');
  await sendFrom(comment);
  await act(async () => vaultStore.lock({ forget: false }));
  expect(commentsStore.unsent(key)).toBe('');
  await act(async () => vaultStore.unlock(ctx, vault));
  commentsStore.setUnsent(key, 'Typed since.');
  await act(async () => fake.sent[0]?.land());
  expect(commentsStore.unsent(key)).toBe('Typed since.');
});
