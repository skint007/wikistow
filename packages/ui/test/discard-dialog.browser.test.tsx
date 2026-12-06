import {
  RevisionId,
  type ClientContext,
  type PageId,
  type SpaceId,
  type UnlockedVault,
} from '@wikistow/client';
import { liveRoutes } from '@wikistow/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { userEvent } from 'vite-plus/test/browser/context';
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import { pollActing } from './acting.ts';
import { DiscardDialog } from '../src/page/discard-dialog.tsx';
import type { RestoreSteps } from '../src/page/restore-draft.ts';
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
  drafts: {} as Record<
    string,
    {
      authorId: string;
      basedOn: string | null;
      markdown?: string;
      extensions?: Record<string, unknown>;
      newer?: boolean;
    }
  >,
  calls: [] as string[],
  restored: [] as { id: string; basedOn: unknown }[],
  // Who else has the draft open as the restore is written.
  others: false,
  // What waits on this device for the page as the restore is written.
  queued: [] as { kind: string }[],
  // The page's open live session as the server lists it, if any.
  session: null as { joins: { senderId: string; present: boolean }[] } | null,
  // Signers whose pinned key is an agent's.
  agents: new Set<string>(),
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
        const published = {
          title: 'Seeds',
          markdown: 'As published.',
          attachments: [],
          extensions: { 'wikistow.cover': { banner: 'theme' } },
        };
        if (audience === 'published')
          return {
            record: { authorId: 'me', basedOn: 'd1' },
            opened: { kind: 'current', payload: published },
          };
        const draft = fake.drafts[id];
        if (!draft) throw new Error(`no draft ${id}`);
        if (draft.newer)
          return {
            record: draft,
            opened: { kind: 'newer-format', format: { major: 2, minor: 0 } },
          };
        const payload = {
          ...published,
          markdown: draft.markdown ?? `Draft ${id}.`,
          extensions: draft.extensions ?? published.extensions,
        };
        return { record: draft, opened: { kind: 'current', payload } };
      },
      restorePublished: async (
        _ctx: unknown,
        _page: unknown,
        id: string,
        options: { basedOn?: unknown },
      ) => {
        fake.calls.push('restore');
        fake.restored.push({ id, basedOn: options.basedOn });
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
  keptContent: { queue: { waiting: async () => fake.queued } },
  trust: {
    requireForOpening: (id: string) => ({
      identity: { id, kind: fake.agents.has(id) ? 'agent' : 'human' },
      earlier: false,
    }),
  },
  contacts: {
    book: { payloads: { shared: { agents: [], contacts: [] }, private: { labels: [] } } },
  },
  api: {
    call: async (route: unknown) => {
      if (route === liveRoutes.getLive) return { open: fake.session, ended: null, draftHead: null };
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
  fake.others = false;
  fake.queued = [];
  fake.session = null;
  fake.agents = new Set();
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

type RestoreLive = NonNullable<RestoreSteps['restoreLive']>;

function dialogFor({
  editingToo = null,
  waits = null,
  onOpenChange = () => {},
  onRestored = async () => {},
  restoreLive = async () => false,
}: {
  editingToo?: string | null;
  waits?: string | null;
  onOpenChange?: (open: boolean) => void;
  onRestored?: () => Promise<void>;
  restoreLive?: RestoreLive;
} = {}) {
  return (
    <DiscardDialog
      ctx={ctx}
      page={page}
      open
      onOpenChange={onOpenChange}
      editingToo={editingToo}
      othersNow={() => fake.others}
      waits={waits}
      flush={async () => void fake.calls.push('flush')}
      beforeRestore={async () => void fake.calls.push('before')}
      restoreLive={restoreLive}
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
  // On top of the draft described, never whatever the head is by then.
  await pollActing(() => fake.restored).toEqual([{ id: 'p2', basedOn: 'd3' }]);
  // Checked as pressed, then before and after leaving the session, each time on the server.
  expect(fake.calls).toEqual(['flush', 'load', 'load', 'load', 'before', 'load', 'restore']);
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

it('names nobody whose changes an earlier discard already took out', async () => {
  // d2 was the publication restored as the draft; Sam's d1 change went with it.
  fake.drafts = {
    d3: { authorId: 'me', basedOn: 'd2' },
    d2: { authorId: 'me', basedOn: 'dSam', markdown: 'As published.' },
    dSam: { authorId: 'sam', basedOn: 'd1' },
  };
  const dialog = await show(dialogFor());
  await pollActing(() => discardButton(dialog).disabled).toBe(false);
  expect(dialog.textContent).not.toContain('includes changes by');
  expect(dialog.textContent).not.toContain('may include changes by others');
});

it('discards nothing when someone joins the live session as it is written', async () => {
  let wrote = false;
  const restoreLive: RestoreLive = async (_id, guard) => {
    // As the session's restore does: the guard throwing means it didn't go.
    fake.others = true;
    try {
      await guard?.(RevisionId.parse('d3'));
    } catch {
      return false;
    }
    wrote = true;
    return true;
  };
  const dialog = await show(dialogFor({ restoreLive }));
  await pollActing(() => discardButton(dialog).disabled).toBe(false);
  await act(() => userEvent.click(discardButton(dialog)));
  await pollActing(() => dialog.querySelector('[role=alert]')?.textContent).toBe(
    'Others are editing this page with you, so their changes would go too. Discard once they’ve left.',
  );
  expect(wrote).toBe(false);
  // Nor is it tried again from outside the session.
  expect(fake.calls).not.toContain('before');
  expect(fake.restored).toEqual([]);
});

it('discards nothing when the live session’s draft moved on from the one described', async () => {
  const restoreLive: RestoreLive = async (_id, guard) => {
    try {
      await guard?.(RevisionId.parse('d4'));
    } catch {
      return false;
    }
    return true;
  };
  const dialog = await show(dialogFor({ restoreLive }));
  await pollActing(() => discardButton(dialog).disabled).toBe(false);
  await act(() => userEvent.click(discardButton(dialog)));
  await pollActing(() => dialog.querySelector('[role=alert]')?.textContent).toBe(
    'This page changed while you were deciding, so nothing was discarded. Look again.',
  );
  expect(fake.restored).toEqual([]);
});

it('waits, saying why, while it can’t go now', async () => {
  const dialog = await show(dialogFor({ waits: 'Available when you’re back online' }));
  await pollActing(() => dialog.textContent).toContain('This includes changes by Sam Doe.');
  expect(dialog.textContent).toContain('Available when you’re back online');
  expect(discardButton(dialog).disabled).toBe(true);
});

it('names someone whose only change was the banner', async () => {
  fake.drafts = drafts({ authorId: 'me', basedOn: 'd2' }, { authorId: 'sam', basedOn: 'd1' });
  // Sam's draft holds the published text, with a banner of its own.
  Object.assign(fake.drafts['d2']!, {
    markdown: 'As published.',
    extensions: { 'wikistow.cover': { banner: 'image' } },
  });
  // And the later draft keeps it.
  Object.assign(fake.drafts['d3']!, { extensions: { 'wikistow.cover': { banner: 'image' } } });
  const dialog = await show(dialogFor());
  await pollActing(() => dialog.textContent).toContain('This includes changes by Sam Doe.');
});

it('discards nothing when a change for the page comes to wait on this device', async () => {
  const dialog = await show(dialogFor());
  await pollActing(() => discardButton(dialog).disabled).toBe(false);
  fake.queued = [{ kind: 'page' }];
  await act(() => userEvent.click(discardButton(dialog)));
  await pollActing(() => dialog.querySelector('[role=alert]')?.textContent).toMatch(/\S/);
  expect(fake.restored).toEqual([]);
});

it('opens the draft again after a discard through the live session', async () => {
  const onRestored = vi.fn(async () => {});
  const restoreLive: RestoreLive = async (_id, guard) => {
    await guard?.(RevisionId.parse('d3'));
    return true;
  };
  const dialog = await show(dialogFor({ restoreLive, onRestored }));
  await pollActing(() => discardButton(dialog).disabled).toBe(false);
  await act(() => userEvent.click(discardButton(dialog)));
  await pollActing(() => onRestored.mock.calls.length).toBe(1);
  // Never also from outside the session.
  expect(fake.restored).toEqual([]);
});

it('refuses a draft a newer version of the app saved', async () => {
  fake.drafts = { d3: { authorId: 'sam', basedOn: 'd2', newer: true } };
  const dialog = await show(dialogFor());
  await pollActing(() => dialog.textContent).toContain(
    'This draft was saved by a newer version of WikiStow. Update the app to discard its changes.',
  );
  expect(discardButton(dialog).disabled).toBe(true);
});

it('names an agent as an agent, never by a name the server gives', async () => {
  fake.drafts = drafts({ authorId: 'me', basedOn: 'd2' }, { authorId: 'helper', basedOn: 'd1' });
  fake.agents = new Set(['helper']);
  const dialog = await show(dialogFor());
  await pollActing(() => dialog.textContent).toMatch(/This includes changes by an agent/);
});

it('discards nothing from outside a session while the server lists someone else in it', async () => {
  fake.session = {
    joins: [
      { senderId: 'me', present: false },
      { senderId: 'sam', present: true },
    ],
  };
  const dialog = await show(dialogFor());
  await pollActing(() => discardButton(dialog).disabled).toBe(false);
  await act(() => userEvent.click(discardButton(dialog)));
  await pollActing(() => dialog.querySelector('[role=alert]')?.textContent).toBe(
    'Others are editing this page with you, so their changes would go too. Discard once they’ve left.',
  );
  expect(fake.restored).toEqual([]);
});

it('discards nothing when the page is unpublished as it is written', async () => {
  // Described, then checked as pressed; unpublished by the time it is written.
  fake.heads = [HEADS, HEADS, { ...HEADS, publishedHead: null, draftChanges: true }];
  const dialog = await show(dialogFor());
  await pollActing(() => discardButton(dialog).disabled).toBe(false);
  await act(() => userEvent.click(discardButton(dialog)));
  await pollActing(() => dialog.querySelector('[role=alert]')?.textContent).toBe(
    'This page changed while you were deciding, so nothing was discarded. Look again.',
  );
  expect(fake.restored).toEqual([]);
});

it('says it can’t tell when a write through the session failed and the draft moved on', async () => {
  const restoreLive: RestoreLive = async (_id, guard) => {
    await guard?.(RevisionId.parse('d3'));
    // Its answer lost, though it landed: the draft is the restore now.
    fake.heads = [{ ...HEADS, draftHead: 'd5', draftChanges: false }];
    return false;
  };
  const dialog = await show(dialogFor({ restoreLive }));
  await pollActing(() => discardButton(dialog).disabled).toBe(false);
  await act(() => userEvent.click(discardButton(dialog)));
  await pollActing(() => dialog.querySelector('[role=alert]')?.textContent).toBe(
    'This app couldn’t tell whether the changes were discarded, so they may already be gone. Look at the draft before you discard again.',
  );
  expect(fake.calls).not.toContain('before');
  expect(fake.restored).toEqual([]);
});

it('goes on from outside the session when a write through it failed and nothing moved', async () => {
  const restoreLive: RestoreLive = async (_id, guard) => {
    await guard?.(RevisionId.parse('d3'));
    return false;
  };
  const dialog = await show(dialogFor({ restoreLive }));
  await pollActing(() => discardButton(dialog).disabled).toBe(false);
  await act(() => userEvent.click(discardButton(dialog)));
  await pollActing(() => fake.restored).toEqual([{ id: 'p2', basedOn: 'd3' }]);
});
