import {
  ChangesHeld,
  RevisionId,
  type ClientContext,
  type PageId,
  type SpaceId,
} from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { pageRoutes } from '@wikistow/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import {
  RestoreUnknown,
  useRestoreAsDraft,
  type RestoreOn,
  type RestoreSteps,
} from '../src/page/restore-draft.ts';
import { connection } from '../src/data/connection.ts';
import { vaultStore } from '../src/vault/store.ts';

// History's Restore as draft (#971): a restore whose answer is lost is
// sent again exactly, through a live session and from outside one, with
// no check of its own, as History has none.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

type Outcome = 'ok' | 'lost' | 'refused' | 'busy' | 'full' | 'stall';

const fake = vi.hoisted(() => ({
  calls: [] as string[],
  // Revisions the server lists as saved.
  saved: [] as string[],
  // How a restore ends, from outside a session and through one: answered, or its answer lost.
  outside: 'ok' as 'ok' | 'lost',
  live: 'ok' as 'ok' | 'lost',
  // How each save sent again ends, in turn.
  resends: [] as ('ok' | 'lost' | 'refused' | 'busy' | 'full' | 'stall')[],
  // Runs after each save sent again.
  afterResend: null as (() => void) | null,
  // Whether this app is still in the live session.
  joined: true,
  // Runs while a save is on its way, given its revision ID.
  during: null as ((id: string) => void) | null,
  // How each lookup ends, in turn, once the rest are answered: `fail` gets no answer.
  lookups: [] as 'fail'[],
}));

async function sendAgain(id: string, signal?: AbortSignal) {
  fake.calls.push('resend');
  const outcome: Outcome = fake.resends.shift() ?? 'ok';
  try {
    if (outcome === 'lost') throw new ApiError(0, 'network', 'No answer');
    if (outcome === 'refused') throw new ApiError(409, 'stale-head', 'The page changed');
    if (outcome === 'busy') throw new ApiError(429, 'rate-limited', 'Still running');
    if (outcome === 'full') throw new ApiError(413, 'storage-full', 'Storage is full');
    // No answer, until the request is given up, as the API client gives one up.
    if (outcome === 'stall')
      await new Promise((_, reject) =>
        signal?.addEventListener('abort', () =>
          reject(new ApiError(0, 'network', 'The request was given up')),
        ),
      );
  } finally {
    fake.afterResend?.();
  }
  fake.saved.push(id);
}

vi.mock('@wikistow/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@wikistow/client')>();
  return {
    ...actual,
    pageOperations: {
      ...actual.pageOperations,
      restorePublished: async (
        _ctx: unknown,
        _page: unknown,
        _id: string,
        options: {
          revisionId?: unknown;
          shape?: unknown;
          beforeSend?: () => Promise<void>;
          onSend?: (sent: { restore: unknown; sendAgain: () => Promise<unknown> }) => void;
        },
      ) => {
        // A live session's restorer shapes what it saves; one from outside doesn't.
        const live = options.shape !== undefined;
        fake.calls.push(live ? 'live-save' : 'restore');
        const id = String(options.revisionId);
        const restore = { revisionId: id, payload: { title: 'Pears' } };
        await options.beforeSend?.();
        options.onSend?.({
          restore,
          sendAgain: async (signal?: AbortSignal) => (await sendAgain(id, signal), restore),
        });
        fake.during?.(id);
        if ((live ? fake.live : fake.outside) === 'lost') {
          const { ApiError } = await import('@wikistow/client/api');
          throw new ApiError(504, 'unreadable-response', 'Gateway timeout');
        }
        fake.saved.push(id);
        return restore;
      },
    },
  };
});

const ctx = {
  identity: { public: { id: 'me' } },
  api: {
    call: async (route: unknown, input: { body?: { ids?: string[] } }) => {
      if (route === pageRoutes.fetchRevisions) {
        // As the app's API client does: no read is sent while offline.
        if (!connection.get().online) throw new ApiError(0, 'network', 'Offline');
        if (fake.lookups.shift() === 'fail') {
          fake.calls.push('lookup-failed');
          throw new ApiError(502, 'unreadable-response', 'Bad gateway');
        }
        fake.calls.push('lookup');
        const ids = (input.body?.ids ?? []).filter((id) => fake.saved.includes(id));
        return {
          deferred: [],
          revisions: ids.map((revisionId) => ({ revision: { record: { revisionId } } })),
        };
      }
      throw new Error('No answer');
    },
  },
} as unknown as ClientContext;

const page = { spaceId: 'orchard-space' as SpaceId, pageId: 'pear-trees-page' as PageId };
const PUBLISHED = RevisionId.parse('p2');
const TRIED = RevisionId.parse('d-live-restore');

let cleanup = () => {};
beforeEach(() => {
  fake.calls = [];
  fake.saved = [];
  fake.outside = 'ok';
  fake.live = 'lost';
  fake.resends = [];
  fake.afterResend = null;
  fake.joined = true;
  fake.during = null;
  fake.lookups = [];
});
afterEach(() => cleanup());

/** History's restore with `steps`, as its sheet makes it. */
async function historyRestore(steps: RestoreSteps, session = ctx) {
  let restore: ReturnType<typeof useRestoreAsDraft> | null = null;
  function Restorer() {
    restore = useRestoreAsDraft(session, page, steps);
    return null;
  }
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <Restorer />
      </QueryClientProvider>,
    ),
  );
  cleanup = () => {
    act(() => root.unmount());
    container.remove();
  };
  return (on?: RestoreOn) => restore!(PUBLISHED, on);
}

// A live session this app is in, which restores through `write` as `restoreThrough` does,
// and once it is saved, puts it in its document; here its save's answer is lost (`fake.live`).
const lostLive: RestoreSteps['restoreLive'] = async (write) => {
  try {
    await write({
      basedOn: RevisionId.parse('d3'),
      revisionId: TRIED,
      shape: (p) => p,
      stillJoined: () => fake.joined,
    });
  } catch {
    return false;
  }
  fake.calls.push('put-in');
  return true;
};

it('takes a restore through the session that lands after it was looked for as done', async () => {
  const restore = await historyRestore({ restoreLive: lostLive });
  await expect(restore()).resolves.toBe('live');
  expect(fake.calls).toEqual(['live-save', 'lookup', 'resend', 'put-in']);
  expect(fake.saved).toEqual([TRIED]);
});

it('goes on from outside when the server refuses a restore through the session sent again', async () => {
  fake.resends = ['refused'];
  const onRestored = vi.fn(async () => {});
  const restore = await historyRestore({ restoreLive: lostLive, onRestored });
  await expect(restore()).resolves.toBe('outside');
  expect(fake.calls).toEqual(['live-save', 'lookup', 'resend', 'restore']);
  expect(onRestored).toHaveBeenCalledOnce();
});

it('can’t tell when a restore through the session loses its answer twice', async () => {
  fake.resends = ['lost'];
  const restore = await historyRestore({ restoreLive: lostLive });
  await expect(restore()).rejects.toBeInstanceOf(RestoreUnknown);
  expect(fake.calls).not.toContain('restore');
});

it('takes a restore from outside that lands after it was looked for as done', async () => {
  fake.outside = 'lost';
  const onRestored = vi.fn(async () => {});
  const restore = await historyRestore({ onRestored });
  await expect(restore()).resolves.toBe('outside');
  expect(fake.calls).toEqual(['restore', 'lookup', 'resend']);
  expect(onRestored).toHaveBeenCalledOnce();
});

it('keeps a restore from outside refused when it is refused as it is sent again', async () => {
  fake.outside = 'lost';
  fake.resends = ['refused'];
  const onRestored = vi.fn(async () => {});
  const restore = await historyRestore({ onRestored });
  await expect(restore()).rejects.toMatchObject({ code: 'stale-head' });
  expect(onRestored).not.toHaveBeenCalled();
});

it('can’t tell when a restore from outside loses its answer twice', async () => {
  fake.outside = 'lost';
  fake.resends = ['lost'];
  const restore = await historyRestore({});
  await expect(restore()).rejects.toBeInstanceOf(RestoreUnknown);
});

it('sends nothing again once the vault locks while it waits for the first save', async () => {
  fake.outside = 'lost';
  fake.resends = ['busy', 'ok'];
  fake.afterResend = () => vaultStore.lock({ forget: false });
  const restore = await historyRestore({});
  await expect(restore()).rejects.toBeInstanceOf(RestoreUnknown);
  expect(fake.calls.filter((call) => call === 'resend')).toHaveLength(1);
});

it('asks the server whether it answers before looking for a save whose answer took the app offline', async () => {
  // A proxy's 504 takes the app offline, where reads aren't sent.
  fake.outside = 'lost';
  fake.during = () => connection.lost();
  connection.setProbe(async () => true);
  try {
    const restore = await historyRestore({});
    await expect(restore()).resolves.toBe('outside');
    expect(fake.calls).toEqual(['restore', 'lookup', 'resend']);
  } finally {
    connection.heard();
  }
});

it('can’t tell when a resend is refused for a reason that may not hold for the first save', async () => {
  // Storage freed a moment later lets the first save land.
  fake.outside = 'lost';
  fake.resends = ['full'];
  const restore = await historyRestore({});
  await expect(restore()).rejects.toBeInstanceOf(RestoreUnknown);
  expect(fake.calls).toEqual(['restore', 'lookup', 'resend', 'lookup']);
});

it('sends nothing again when the vault locks while the check before a resend runs', async () => {
  fake.outside = 'lost';
  let checks = 0;
  const on: RestoreOn = {
    basedOn: RevisionId.parse('d3'),
    // Checked three times before the first save, then before its resend, which the lock overtakes.
    guard: async () => {
      if (++checks === 4) vaultStore.lock({ forget: false });
    },
  };
  const restore = await historyRestore({});
  await expect(restore(on)).rejects.toBeInstanceOf(RestoreUnknown);
  expect(fake.calls).not.toContain('resend');
});

it('sends a write through the session nothing again once this app has left the session', async () => {
  // The session ends while the save is on its way.
  fake.during = () => void (fake.joined = false);
  const restore = await historyRestore({ restoreLive: lostLive });
  await expect(restore()).rejects.toBeInstanceOf(RestoreUnknown);
  expect(fake.calls).toEqual(['live-save', 'lookup', 'lookup']);
});

it('gives up a resend whose answer doesn’t come, and can’t tell', async () => {
  fake.outside = 'lost';
  fake.resends = ['stall'];
  const restore = await historyRestore({});
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  let outcome: unknown = null;
  try {
    void restore().then(
      () => (outcome = 'done'),
      (error: unknown) => (outcome = error),
    );
    // The clock moves a second at a time, with a real frame between, as the
    // restore reaches its resend through real awaits (a module loaded).
    for (let second = 0; second < 120 && outcome === null; second++) {
      await new Promise((frame) => requestAnimationFrame(frame));
      await vi.advanceTimersByTimeAsync(1_000);
    }
  } finally {
    vi.useRealTimers();
  }
  expect(outcome).toBeInstanceOf(RestoreUnknown);
  expect(fake.calls).toEqual(['restore', 'lookup', 'resend']);
});

/** Runs `restore` to its end on a clock moved a second at a time, as it waits between tries. */
async function onFakeClock(restore: () => Promise<unknown>) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  let outcome: unknown = null;
  try {
    void restore().then(
      (done) => (outcome = { done }),
      (error: unknown) => (outcome = error),
    );
    for (let second = 0; second < 120 && outcome === null; second++) {
      await new Promise((frame) => requestAnimationFrame(frame));
      await vi.advanceTimersByTimeAsync(1_000);
    }
  } finally {
    vi.useRealTimers();
  }
  return outcome;
}

/** A guard that lets the first `passes` checks by, then refuses, as once the restore is the draft. */
function refusingAfter(passes: number): RestoreOn {
  let checks = 0;
  return {
    basedOn: RevisionId.parse('d3'),
    guard: async () => {
      if (++checks > passes) throw new ApiError(409, 'stale-head', 'The page changed');
    },
  };
}

it('looks again for a restore from outside whose first lookup gets no answer', async () => {
  // It landed, and the draft moved on to it, though its answer was lost.
  fake.outside = 'lost';
  fake.during = (id) => void fake.saved.push(id);
  fake.lookups = ['fail'];
  const onRestored = vi.fn(async () => {});
  const restore = await historyRestore({ onRestored });
  // Checked three times before the first save.
  await expect(restore(refusingAfter(3))).resolves.toBe('outside');
  expect(fake.calls).toEqual(['restore', 'lookup-failed', 'lookup']);
  expect(onRestored).toHaveBeenCalledOnce();
});

it('sends a restore through the session again when its first lookup gets no answer', async () => {
  fake.lookups = ['fail'];
  const restore = await historyRestore({ restoreLive: lostLive });
  await expect(restore()).resolves.toBe('live');
  expect(fake.calls).toEqual(['live-save', 'lookup-failed', 'resend', 'put-in']);
  expect(fake.saved).toEqual([TRIED]);
});

it('can’t tell, within the tries, when no lookup gets an answer', async () => {
  fake.outside = 'lost';
  fake.lookups = Array.from({ length: 20 }, () => 'fail' as const);
  const restore = await historyRestore({});
  const outcome = await onFakeClock(() => restore(refusingAfter(3)));
  expect(outcome).toBeInstanceOf(RestoreUnknown);
  // The first lookup, one each try, and the last.
  expect(fake.calls).toEqual(['restore', ...Array.from({ length: 6 }, () => 'lookup-failed')]);
});

it('stays in the live session when a change waiting on this device refuses the restore (#1549)', async () => {
  const refuse = vi.fn(async () => {
    throw new ChangesHeld();
  });
  const beforeRestore = vi.fn(async () => {});
  const restore = await historyRestore({ restoreLive: lostLive, beforeRestore }, {
    ...ctx,
    heldChanges: { refuse },
  } as unknown as ClientContext);
  await expect(restore()).rejects.toBeInstanceOf(ChangesHeld);
  expect(refuse).toHaveBeenCalledWith([page.pageId]);
  expect(beforeRestore).not.toHaveBeenCalled();
  expect(fake.calls).toEqual([]);
});
