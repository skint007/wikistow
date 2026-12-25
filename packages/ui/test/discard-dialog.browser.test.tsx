import {
  RevisionId,
  type ClientContext,
  type PageId,
  type SpaceId,
  type UnlockedVault,
} from '@wikistow/client';
import { liveRoutes, pageRoutes } from '@wikistow/contracts';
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
    draftRestored?: boolean;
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
  // Who else has the draft open as the restore is written; null while the session's stream is down.
  others: false as boolean | null,
  // What waits on this device for the page as the restore is written.
  queued: [] as { kind: string }[],
  // Runs as the device's queue is read, while the check waits on it.
  onQueueRead: null as (() => void) | null,
  // Revisions the server lists as saved, or 'unanswered' when it can't be asked.
  saved: [] as string[] | 'unanswered',
  // The page's open live session as the server lists it, if any.
  session: null as { joins: { senderId: string; present: boolean }[] } | null,
  // Signers whose pinned key is an agent's.
  agents: new Set<string>(),
  // The IDs restores from outside the session were written under.
  outsideIds: [] as unknown[],
  // How a restore from outside the session ends: its answer lost, and saved or not,
  // or lost before its save was sent.
  outsideLost: null as 'saved' | 'unsaved' | 'unsent' | null,
  // How each save sent again ends, in turn, the last from then on: saved
  // (the first answer, or saved now), its answer lost, busy as the first is
  // still being saved, or refused.
  resends: [] as ('ok' | 'lost' | 'busy' | 'refused' | 'signed-out' | 'origin')[],
  // The server lists every revision asked for as deferred, sending none.
  deferAll: false,
  // Which lookups, counted from 1, get no answer.
  failLookups: [] as number[],
  // Runs after each save sent again.
  afterResend: null as (() => void) | null,
  // How a save through the session ends, as `outsideLost` does for one from outside.
  liveLost: null as 'saved' | 'unsaved' | 'unsent' | null,
  // Runs while a save through the session is on its way.
  duringLive: null as (() => void) | null,
  // How many restores' saves were sent, those sent again apart.
  sent: 0,
  // Runs while a restore works out its links and seals its files again, before it is sent.
  whileSealing: null as (() => void) | null,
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
        options: {
          basedOn?: unknown;
          revisionId?: unknown;
          shape?: unknown;
          beforeSend?: () => Promise<void>;
          onSend?: (sent: { restore: unknown; sendAgain: () => Promise<unknown> }) => void;
        },
      ) => {
        // A live session's restorer shapes what it saves; one from outside doesn't.
        const live = options.shape !== undefined;
        const lost = live ? fake.liveLost : fake.outsideLost;
        fake.calls.push(live ? 'live-save' : 'restore');
        if (!live) {
          fake.restored.push({ id, basedOn: options.basedOn });
          fake.outsideIds.push(options.revisionId);
        }
        const revisionId = String(options.revisionId);
        const restore = { revisionId, payload: { title: 'Seeds' } };
        const { ApiError } = await import('@wikistow/client/api');
        fake.whileSealing?.();
        if (lost === 'unsent') throw new ApiError(0, 'network', 'No answer from /blobs');
        await options.beforeSend?.();
        fake.sent += 1;
        options.onSend?.({
          restore,
          sendAgain: async () => (await sendAgain(revisionId), restore),
        });
        if (live) fake.duringLive?.();
        if (lost === 'saved' && Array.isArray(fake.saved)) fake.saved.push(revisionId);
        if (lost) throw new ApiError(0, 'network', 'No answer from the server');
        return restore;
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
  keptContent: {
    queue: {
      waiting: async () => {
        fake.onQueueRead?.();
        return fake.queued;
      },
    },
  },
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
    call: async (route: unknown, input: { body?: { ids?: string[] } }) => {
      if (route === liveRoutes.getLive) return { open: fake.session, ended: null, draftHead: null };
      if (route === pageRoutes.fetchRevisions) {
        fake.calls.push('lookup');
        const nth = fake.calls.filter((call) => call === 'lookup').length;
        if (fake.failLookups.includes(nth)) throw new Error('No answer');
        if (fake.saved === 'unanswered') throw new Error('No answer');
        if (fake.deferAll) return { deferred: input.body?.ids ?? [], revisions: [] };
        const saved = fake.saved;
        const ids = (input.body?.ids ?? []).filter((id) => saved.includes(id));
        return {
          deferred: [],
          revisions: ids.map((revisionId) => ({ revision: { record: { revisionId } } })),
        };
      }
      throw new Error('No answer');
    },
  },
} as unknown as ClientContext;
vaultStore.unlock(ctx, {} as UnlockedVault);

/** A save sent again under `id`, exactly, ending as `fake.resends` says. */
async function sendAgain(id: string) {
  fake.calls.push('resend');
  const outcome = (fake.resends.length > 1 ? fake.resends.shift() : fake.resends[0]) ?? 'ok';
  const { ApiError } = await import('@wikistow/client/api');
  try {
    if (outcome === 'lost') throw new ApiError(504, 'unreadable-response', 'Gateway timeout');
    if (outcome === 'busy')
      throw new ApiError(429, 'rate-limited', 'The first request with this key is still running');
    if (outcome === 'refused')
      throw new ApiError(409, 'stale-head', 'The page changed since you loaded it');
    if (outcome === 'signed-out') throw new ApiError(401, 'unauthenticated', 'Sign in again');
    if (outcome === 'origin') throw new ApiError(403, 'forbidden', 'Cross-origin request refused');
  } finally {
    fake.afterResend?.();
  }
  if (Array.isArray(fake.saved)) fake.saved.push(id);
}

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
  fake.onQueueRead = null;
  fake.saved = [];
  fake.session = null;
  fake.agents = new Set();
  fake.outsideIds = [];
  fake.outsideLost = null;
  fake.resends = [];
  fake.afterResend = null;
  fake.deferAll = false;
  fake.failLookups = [];
  fake.liveLost = null;
  fake.duringLive = null;
  fake.whileSealing = null;
  fake.sent = 0;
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

const UNKNOWN =
  'This app couldn’t tell whether the changes were discarded, so they may already be gone. Look at the draft before you discard again.';
const CHANGED = 'This page changed while you were deciding, so nothing was discarded. Look again.';

const discardButton = (dialog: HTMLElement) =>
  [...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Discard changes')!;

type RestoreLive = NonNullable<RestoreSteps['restoreLive']>;
/** The ID a write through the session goes under. */
const TRIED = RevisionId.parse('d-restore');

/**
 * A live session this app is in, which restores through `write` on top of
 * its head, `basedOn`, as `restoreThrough` does, after `before`: false when
 * `write` throws, and once it is saved, the restore put in its document.
 */
const session =
  (basedOn = 'd3', before: () => void = () => {}): RestoreLive =>
  async (write) => {
    before();
    try {
      await write({
        basedOn: RevisionId.parse(basedOn),
        revisionId: TRIED,
        shape: (p) => p,
        stillJoined: () => true,
      });
    } catch {
      return false;
    }
    fake.calls.push('put-in');
    return true;
  };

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
      editor={() => ({ othersLive: () => fake.others })}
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
  // The draft view opens again once it is restored.
  await pollActing(() => onRestored.mock.calls.length).toBe(1);
  // On top of the draft described, never whatever the head is by then.
  expect(fake.restored).toEqual([{ id: 'p2', basedOn: 'd3' }]);
  // Checked as pressed, before and after leaving the session, and just before it is sent, each time on the server.
  expect(fake.calls).toEqual([
    'flush',
    'load',
    'load',
    'load',
    'before',
    'load',
    'restore',
    'load',
  ]);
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
  const restoreLive = session('d3', () => (fake.others = true));
  const dialog = await show(dialogFor({ restoreLive }));
  await pollActing(() => discardButton(dialog).disabled).toBe(false);
  await act(() => userEvent.click(discardButton(dialog)));
  await pollActing(() => dialog.querySelector('[role=alert]')?.textContent).toBe(
    'Others are editing this page with you, so their changes would go too. Discard once they’ve left.',
  );
  expect(fake.calls).not.toContain('live-save');
  // Nor is it tried again from outside the session.
  expect(fake.calls).not.toContain('before');
  expect(fake.restored).toEqual([]);
});

it('discards nothing when someone joins while it is sealed, before it is sent (#1311)', async () => {
  fake.whileSealing = () => (fake.session = { joins: [{ senderId: 'sam', present: true }] });
  for (const restoreLive of [undefined, session()]) {
    fake.session = null;
    fake.calls = [];
    const dialog = await show(dialogFor(restoreLive ? { restoreLive } : {}));
    await pollActing(() => discardButton(dialog).disabled).toBe(false);
    await act(() => userEvent.click(discardButton(dialog)));
    await pollActing(() => dialog.querySelector('[role=alert]')?.textContent).toBe(
      'Others are editing this page with you, so their changes would go too. Discard once they’ve left.',
    );
    expect(fake.calls).toContain(restoreLive ? 'live-save' : 'restore');
    // Refused through the session, it isn't tried from outside it either.
    if (restoreLive) expect(fake.calls).not.toContain('restore');
    expect(fake.sent).toBe(0);
    cleanup();
  }
});

it('discards nothing when the live session’s draft moved on from the one described', async () => {
  const dialog = await show(dialogFor({ restoreLive: session('d4') }));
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
  const dialog = await show(dialogFor({ restoreLive: session(), onRestored }));
  await pollActing(() => discardButton(dialog).disabled).toBe(false);
  await act(() => userEvent.click(discardButton(dialog)));
  await pollActing(() => onRestored.mock.calls.length).toBe(1);
  expect(fake.calls).toContain('put-in');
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

// A write through the session whose save's answer is lost, after `during` runs while it is on its way.
function lostLive(during: () => void = () => {}): RestoreLive {
  fake.liveLost = 'unsaved';
  fake.duringLive = during;
  return session();
}

it('says it can’t tell when it can’t learn whether a failed write through the session was saved', async () => {
  // No lookup is answered, and the save sent again loses its answer too.
  fake.saved = 'unanswered';
  fake.resends = ['lost'];
  const restoreLive = lostLive();
  const dialog = await show(dialogFor({ restoreLive }));
  await pollActing(() => discardButton(dialog).disabled).toBe(false);
  await act(() => userEvent.click(discardButton(dialog)));
  await pollActing(() => dialog.querySelector('[role=alert]')?.textContent).toBe(
    'This app couldn’t tell whether the changes were discarded, so they may already be gone. Look at the draft before you discard again.',
  );
  expect(fake.calls).not.toContain('before');
  expect(fake.restored).toEqual([]);
});

it('takes a write through the session whose answer was lost as done, once it is found saved', async () => {
  const onOpenChange = vi.fn();
  const onRestored = vi.fn(async () => {});
  const restoreLive = lostLive(() => {
    fake.saved = [TRIED];
    fake.heads = [{ ...HEADS, draftHead: TRIED, draftRestored: true }];
  });
  const dialog = await show(dialogFor({ restoreLive, onOpenChange, onRestored }));
  await pollActing(() => discardButton(dialog).disabled).toBe(false);
  await act(() => userEvent.click(discardButton(dialog)));
  await pollActing(() => onOpenChange.mock.calls).toEqual([[false]]);
  expect(onRestored).toHaveBeenCalledOnce();
  expect(dialog.querySelector('[role=alert]')?.textContent ?? '').toBe('');
  // The session puts it in its document, as it does a save answered at once.
  expect(fake.calls).toContain('put-in');
  // Never sent again, nor written again from outside.
  expect(fake.calls).not.toContain('resend');
  expect(fake.calls).not.toContain('before');
  expect(fake.restored).toEqual([]);
});

it('says nothing was discarded when a write through the session wasn’t saved and the draft moved on', async () => {
  // Someone's ordinary save moved the draft on; the restore itself never
  // landed, and sent again, the server refuses it as it did the first.
  fake.resends = ['refused'];
  const restoreLive = lostLive(() => (fake.heads = [{ ...HEADS, draftHead: 'd5' }]));
  const dialog = await show(dialogFor({ restoreLive }));
  await pollActing(() => discardButton(dialog).disabled).toBe(false);
  await act(() => userEvent.click(discardButton(dialog)));
  await pollActing(() => dialog.querySelector('[role=alert]')?.textContent).toBe(
    'This page changed while you were deciding, so nothing was discarded. Look again.',
  );
  expect(fake.restored).toEqual([]);
});

it('takes a write through the session that lands after it was looked for as done, once its resend is answered (#971)', async () => {
  const onOpenChange = vi.fn();
  const onRestored = vi.fn(async () => {});
  // Not saved when looked for (a proxy gave up while the server saved it):
  // sent again exactly, the server gives the first answer.
  const restoreLive = lostLive();
  const dialog = await show(dialogFor({ restoreLive, onOpenChange, onRestored }));
  await pollActing(() => discardButton(dialog).disabled).toBe(false);
  await act(() => userEvent.click(discardButton(dialog)));
  await pollActing(() => onOpenChange.mock.calls).toEqual([[false]]);
  expect(onRestored).toHaveBeenCalledOnce();
  expect(dialog.querySelector('[role=alert]')?.textContent ?? '').toBe('');
  expect(fake.calls.filter((call) => call === 'resend')).toHaveLength(1);
  // Settled while the session waits on it, so it puts the restore in its document.
  expect(fake.calls).toContain('put-in');
  // Never also restored from outside the session.
  expect(fake.calls).not.toContain('before');
  expect(fake.restored).toEqual([]);
});

it('says it can’t tell when a write through the session loses its answer again as it is sent again', async () => {
  fake.resends = ['lost'];
  const onOpenChange = vi.fn();
  const dialog = await show(dialogFor({ restoreLive: lostLive(), onOpenChange }));
  await pollActing(() => discardButton(dialog).disabled).toBe(false);
  await act(() => userEvent.click(discardButton(dialog)));
  await pollActing(() => dialog.querySelector('[role=alert]')?.textContent).toBe(UNKNOWN);
  expect(onOpenChange).not.toHaveBeenCalled();
  expect(fake.restored).toEqual([]);
});

it('sends a write through the session again only once the check lets it', async () => {
  // Someone joins after the write's answer was lost: it isn't sent again,
  // and as it may still land, this can't tell.
  const restoreLive = lostLive(() => (fake.others = true));
  const dialog = await show(dialogFor({ restoreLive }));
  await pollActing(() => discardButton(dialog).disabled).toBe(false);
  await act(() => userEvent.click(discardButton(dialog)));
  await pollActing(() => dialog.querySelector('[role=alert]')?.textContent).toBe(UNKNOWN);
  expect(fake.calls).not.toContain('resend');
  expect(fake.restored).toEqual([]);
});

it('goes on from outside the session when the server refuses a write through it sent again', async () => {
  fake.resends = ['refused'];
  const dialog = await show(dialogFor({ restoreLive: lostLive() }));
  await pollActing(() => discardButton(dialog).disabled).toBe(false);
  await act(() => userEvent.click(discardButton(dialog)));
  await pollActing(() => fake.restored).toEqual([{ id: 'p2', basedOn: 'd3' }]);
});

it('discards nothing when someone joins the live session while the check waits', async () => {
  // Their join arrives while the check reads this device's queue.
  const restoreLive = session('d3', () => (fake.onQueueRead = () => void (fake.others = true)));
  const dialog = await show(dialogFor({ restoreLive }));
  await pollActing(() => discardButton(dialog).disabled).toBe(false);
  await act(() => userEvent.click(discardButton(dialog)));
  await pollActing(() => dialog.querySelector('[role=alert]')?.textContent).toBe(
    'Others are editing this page with you, so their changes would go too. Discard once they’ve left.',
  );
  expect(fake.calls).not.toContain('live-save');
  expect(fake.restored).toEqual([]);
});

it('discards nothing through a live session whose stream is down', async () => {
  // Who is in the session is as it was when the stream dropped.
  const restoreLive = session('d3', () => (fake.others = null));
  const dialog = await show(dialogFor({ restoreLive }));
  await pollActing(() => discardButton(dialog).disabled).toBe(false);
  await act(() => userEvent.click(discardButton(dialog)));
  await pollActing(() => dialog.querySelector('[role=alert]')?.textContent).toBe(
    'This app couldn’t check who else is editing this page, as its connection dropped, so nothing was discarded. Try again in a moment.',
  );
  expect(fake.calls).not.toContain('live-save');
  expect(fake.calls).not.toContain('before');
  expect(fake.restored).toEqual([]);
});

it('says there is nothing to discard once a discard left the draft as the publication', async () => {
  // The server still counts the draft as changed: only the page's display goes by `draftRestored`.
  fake.heads = [{ ...HEADS, draftChanges: true, draftRestored: true }];
  const dialog = await show(dialogFor());
  await pollActing(() => dialog.textContent).toContain('The draft has no changes to discard.');
  expect(discardButton(dialog).disabled).toBe(true);
});

it('goes on from outside the session when a write through it failed before its save was sent', async () => {
  fake.liveLost = 'unsent';
  const dialog = await show(dialogFor({ restoreLive: session() }));
  await pollActing(() => discardButton(dialog).disabled).toBe(false);
  await act(() => userEvent.click(discardButton(dialog)));
  await pollActing(() => fake.restored).toEqual([{ id: 'p2', basedOn: 'd3' }]);
  // Never sent, so never looked for.
  expect(fake.calls).not.toContain('lookup');
});

it('discards nothing through a live session while the server lists someone else whose join isn’t verified yet', async () => {
  // The session's own list hasn't counted them: no message from them is verified yet.
  fake.session = {
    joins: [
      { senderId: 'me', present: true },
      { senderId: 'sam', present: true },
    ],
  };
  const dialog = await show(dialogFor({ restoreLive: session() }));
  await pollActing(() => discardButton(dialog).disabled).toBe(false);
  await act(() => userEvent.click(discardButton(dialog)));
  await pollActing(() => dialog.querySelector('[role=alert]')?.textContent).toBe(
    'Others are editing this page with you, so their changes would go too. Discard once they’ve left.',
  );
  expect(fake.calls).not.toContain('live-save');
  // Nor is it tried again from outside the session.
  expect(fake.calls).not.toContain('before');
  expect(fake.restored).toEqual([]);
});

it('takes a restore from outside the session whose answer was lost as done, once it is found saved', async () => {
  fake.outsideLost = 'saved';
  const onOpenChange = vi.fn();
  const onRestored = vi.fn(async () => {});
  const dialog = await show(dialogFor({ onOpenChange, onRestored }));
  await pollActing(() => discardButton(dialog).disabled).toBe(false);
  await act(() => userEvent.click(discardButton(dialog)));
  await pollActing(() => onOpenChange.mock.calls).toEqual([[false]]);
  expect(onRestored).toHaveBeenCalledOnce();
  expect(dialog.querySelector('[role=alert]')?.textContent ?? '').toBe('');
  // Written once, under an ID of its own, which is what was looked for.
  expect(fake.restored).toEqual([{ id: 'p2', basedOn: 'd3' }]);
  expect(fake.outsideIds).toEqual([expect.any(String)]);
  expect(fake.saved).toEqual(fake.outsideIds);
  expect(fake.calls).not.toContain('resend');
});

it('takes a restore from outside the session that lands after it was looked for as done, once its resend is answered (#971)', async () => {
  // Not saved when looked for (a proxy gave up while the server saved it):
  // sent again exactly, the server gives the first answer.
  fake.outsideLost = 'unsaved';
  const onOpenChange = vi.fn();
  const onRestored = vi.fn(async () => {});
  const dialog = await show(dialogFor({ onOpenChange, onRestored }));
  await pollActing(() => discardButton(dialog).disabled).toBe(false);
  await act(() => userEvent.click(discardButton(dialog)));
  await pollActing(() => onOpenChange.mock.calls).toEqual([[false]]);
  expect(onRestored).toHaveBeenCalledOnce();
  expect(dialog.querySelector('[role=alert]')?.textContent ?? '').toBe('');
  // Written once, and sent again under its own ID, checked just before each.
  expect(fake.restored).toEqual([{ id: 'p2', basedOn: 'd3' }]);
  expect(fake.saved).toEqual(fake.outsideIds);
  expect(fake.calls.slice(fake.calls.indexOf('restore'))).toEqual([
    'restore',
    'load',
    'lookup',
    'load',
    'resend',
  ]);
});

it('says why when a restore from outside the session whose answer was lost is refused as it is sent again', async () => {
  fake.outsideLost = 'unsaved';
  fake.resends = ['refused'];
  const onOpenChange = vi.fn();
  const dialog = await show(dialogFor({ onOpenChange }));
  await pollActing(() => discardButton(dialog).disabled).toBe(false);
  await act(() => userEvent.click(discardButton(dialog)));
  await pollActing(() => dialog.querySelector('[role=alert]')?.textContent).toBe(CHANGED);
  expect(onOpenChange).not.toHaveBeenCalled();
  expect(fake.calls.filter((call) => call === 'resend')).toHaveLength(1);
});

it('says it can’t tell when a restore from outside the session loses its answer again as it is sent again', async () => {
  fake.outsideLost = 'unsaved';
  fake.resends = ['lost'];
  const onOpenChange = vi.fn();
  const dialog = await show(dialogFor({ onOpenChange }));
  await pollActing(() => discardButton(dialog).disabled).toBe(false);
  await act(() => userEvent.click(discardButton(dialog)));
  await pollActing(() => dialog.querySelector('[role=alert]')?.textContent).toBe(UNKNOWN);
  expect(onOpenChange).not.toHaveBeenCalled();
});

it('waits while the first save is still being saved, then takes the answer to its resend', async () => {
  fake.outsideLost = 'unsaved';
  fake.resends = ['busy', 'ok'];
  const onOpenChange = vi.fn();
  const dialog = await show(dialogFor({ onOpenChange }));
  await pollActing(() => discardButton(dialog).disabled).toBe(false);
  await act(() => userEvent.click(discardButton(dialog)));
  await pollActing(() => onOpenChange.mock.calls).toEqual([[false]]);
  expect(fake.calls.filter((call) => call === 'resend')).toHaveLength(2);
});

it('says it can’t tell when the check refuses a resend and the first save isn’t found', async () => {
  // Described, pressed, checked before and after leaving the session and as
  // it is sent; the draft has moved on by the check before the resend.
  fake.heads = [HEADS, HEADS, HEADS, HEADS, HEADS, { ...HEADS, draftHead: 'd5' }];
  fake.outsideLost = 'unsaved';
  const dialog = await show(dialogFor());
  await pollActing(() => discardButton(dialog).disabled).toBe(false);
  await act(() => userEvent.click(discardButton(dialog)));
  await pollActing(() => dialog.querySelector('[role=alert]')?.textContent).toBe(UNKNOWN);
  expect(fake.calls).not.toContain('resend');
  // Looked for again each time the check refused it, over a few seconds: the first save, then 5 tries.
  expect(fake.calls.filter((call) => call === 'lookup')).toHaveLength(6);
});

it('sends a write through the session again once its stream is back, after the lost answer took it down', async () => {
  const onOpenChange = vi.fn();
  // The lost answer drops the session's stream too; it comes back a moment later.
  const restoreLive = lostLive(() => {
    fake.others = null;
    setTimeout(() => void (fake.others = false), 200);
  });
  const dialog = await show(dialogFor({ restoreLive, onOpenChange }));
  await pollActing(() => discardButton(dialog).disabled).toBe(false);
  await act(() => userEvent.click(discardButton(dialog)));
  await pollActing(() => onOpenChange.mock.calls).toEqual([[false]]);
  expect(fake.calls.filter((call) => call === 'resend')).toHaveLength(1);
  expect(fake.calls).toContain('put-in');
  expect(fake.restored).toEqual([]);
});

it('says what failed, without looking for it, when a restore from outside failed before its save was sent', async () => {
  fake.outsideLost = 'unsent';
  const dialog = await show(dialogFor());
  await pollActing(() => discardButton(dialog).disabled).toBe(false);
  await act(() => userEvent.click(discardButton(dialog)));
  const { ApiError } = await import('@wikistow/client/api');
  const { errorMessage } = await import('../src/errors.ts');
  await pollActing(() => dialog.querySelector('[role=alert]')?.textContent).toBe(
    errorMessage(new ApiError(0, 'network', 'No answer from /blobs')),
  );
  expect(fake.calls).not.toContain('lookup');
});

it('says it can’t tell when a restore from outside the session lost its answer and the server can’t be asked', async () => {
  fake.outsideLost = 'unsaved';
  // No lookup is answered, and the save sent again loses its answer too.
  fake.saved = 'unanswered';
  fake.resends = ['lost'];
  const onOpenChange = vi.fn();
  const dialog = await show(dialogFor({ onOpenChange }));
  await pollActing(() => discardButton(dialog).disabled).toBe(false);
  await act(() => userEvent.click(discardButton(dialog)));
  await pollActing(() => dialog.querySelector('[role=alert]')?.textContent).toBe(
    'This app couldn’t tell whether the changes were discarded, so they may already be gone. Look at the draft before you discard again.',
  );
  expect(onOpenChange).not.toHaveBeenCalled();
});

it('checks again before each resend while the first save is busy, and sends nothing once someone joins', async () => {
  fake.outsideLost = 'unsaved';
  fake.resends = ['busy', 'ok'];
  // Someone joins while it waits for the first save.
  fake.afterResend = () => void (fake.others = true);
  const onOpenChange = vi.fn();
  const dialog = await show(dialogFor({ onOpenChange }));
  await pollActing(() => discardButton(dialog).disabled).toBe(false);
  await act(() => userEvent.click(discardButton(dialog)));
  await pollActing(() => dialog.querySelector('[role=alert]')?.textContent).toBe(UNKNOWN);
  expect(fake.calls.filter((call) => call === 'resend')).toHaveLength(1);
  expect(onOpenChange).not.toHaveBeenCalled();
});

it.each(['signed-out', 'origin'] as const)(
  'says it can’t tell when a resend is refused before the server may look at its key (%s)',
  async (refusal) => {
    // Signed out in another tab, or refused by the origin check: the first save may still be on its way.
    fake.outsideLost = 'unsaved';
    fake.resends = [refusal];
    const dialog = await show(dialogFor());
    await pollActing(() => discardButton(dialog).disabled).toBe(false);
    await act(() => userEvent.click(discardButton(dialog)));
    await pollActing(() => dialog.querySelector('[role=alert]')?.textContent).toBe(UNKNOWN);
    // Looked for again after the refusal.
    expect(fake.calls.filter((call) => call === 'lookup')).toHaveLength(2);
  },
);

it('counts a save as found only when the server sends it, not when it lists it as deferred', async () => {
  // Asked for alone, a saved revision is always sent: deferred, it wasn't found.
  fake.deferAll = true;
  fake.liveLost = 'unsaved';
  fake.resends = ['lost'];
  const dialog = await show(dialogFor({ restoreLive: session() }));
  await pollActing(() => discardButton(dialog).disabled).toBe(false);
  await act(() => userEvent.click(discardButton(dialog)));
  await pollActing(() => dialog.querySelector('[role=alert]')?.textContent).toBe(UNKNOWN);
  // Never put in the session's document on that word.
  expect(fake.calls).not.toContain('put-in');
  expect(fake.calls).toContain('resend');
});

it('goes on trying when a lookup within the tries gets no answer', async () => {
  const onOpenChange = vi.fn();
  // The stream is down a moment, and the lookup made while the check refuses gets no answer.
  fake.failLookups = [2];
  const restoreLive = lostLive(() => {
    fake.others = null;
    setTimeout(() => void (fake.others = false), 200);
  });
  const dialog = await show(dialogFor({ restoreLive, onOpenChange }));
  await pollActing(() => discardButton(dialog).disabled).toBe(false);
  await act(() => userEvent.click(discardButton(dialog)));
  await pollActing(() => onOpenChange.mock.calls).toEqual([[false]]);
  expect(fake.calls.filter((call) => call === 'resend')).toHaveLength(1);
  expect(fake.calls).toContain('put-in');
});
