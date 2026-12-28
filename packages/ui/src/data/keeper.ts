import {
  keptOperations,
  type ClientContext,
  type pageOperations,
  type SpaceId,
} from '@wikistow/client';
import { noAnswer } from '@wikistow/client/api';
import { useSyncExternalStore } from 'react';
import { turnApi } from '../api';
import { desktop } from '../desktop';
import { deviceSwitch, type DeviceSwitch } from '../shell/device-switch';
import { keptStore, TurnLost } from './kept-store';

/**
 * **Keep for offline** (ADR 0009, decision 1): on for **Every page**, off
 * for **Pages I open**. The desktop app starts on Every page, a browser on
 * Pages I open. A desktop app without a trusted keyring keeps only the
 * pages it opens, in memory, whatever this says. Made when first asked
 * for, as it reads the page's storage.
 */
export const keepEveryPage = (): DeviceSwitch =>
  (setting ??= deviceSwitch('wikistow.keepEveryPage', desktop !== null));
let setting: DeviceSwitch | null = null;

/** How the keeper is getting on, for Settings: its progress while it runs, and how many runs ended. */
type Keeping = { progress: keptOperations.KeepProgress | null; runs: number };

let keeping: Keeping = { progress: null, runs: 0 };
const listeners = new Set<() => void>();
function report(next: Partial<Keeping>) {
  keeping = { ...keeping, ...next };
  for (const listener of listeners) listener();
}

/** The keeper's progress while it runs, and a count of runs ended, to read usage again. */
export const useKeeping = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => keeping,
  );

/**
 * For each session: what changed since the keeper last ran, what a run
 * couldn't keep as what's kept couldn't be read for now (#1552), or another
 * tab took its turn (#1588), which goes with the next change, and whether it
 * runs.
 */
type Following = {
  spaces: Set<SpaceId> | 'all' | null;
  missed: Set<SpaceId> | 'all' | null;
  opened: pageOperations.PageRef[];
  timer: ReturnType<typeof setTimeout> | null;
  running: boolean;
};
const following = new WeakMap<ClientContext, Following>();

/** How long changes gather before the keeper follows them together. */
const GATHER_MS = 300;

/**
 * Keep pages current after a change (ADR 0009, decision 3): every space,
 * as after unlocking, coming back into view or a change of access, or only
 * `spaces` the server says changed. Changes in the next `GATHER_MS`, and
 * those while it runs, go in one run after. Does nothing for a session
 * that keeps nothing (`keptContent`).
 */
export function keepChanged(ctx: ClientContext, change?: { spaces: readonly SpaceId[] }) {
  note(ctx, change ? change.spaces : 'all', []);
}

/**
 * The page `page` opened in the reader or the draft view: kept from now on
 * with **Pages I open**, and marked as opened on the device with Every page.
 */
export function pageOpened(ctx: ClientContext, page: pageOperations.PageRef) {
  const kept = ctx.keptContent;
  const before = kept?.page(page.spaceId, page.pageId);
  if (!kept || before?.opened) return;
  const ref = { spaceId: page.spaceId, pageId: page.pageId };
  // A page kept already only needs marking; a page not kept, or that couldn't
  // be marked for now, is listed.
  void (before ? kept.markOpened(ref).catch(() => false) : Promise.resolve(false)).then(
    (marked) => {
      if (!marked) note(ctx, [], [ref]);
    },
  );
}

function note(
  ctx: ClientContext,
  spaces: readonly SpaceId[] | 'all',
  opened: pageOperations.PageRef[],
) {
  if (!ctx.keptContent || ctx.keptContent.closed) return;
  let state = following.get(ctx);
  if (!state) {
    state = { spaces: null, missed: null, opened: [], timer: null, running: false };
    following.set(ctx, state);
  }
  if (spaces === 'all' || spaces.length > 0 || opened.length > 0) {
    state.spaces = together(state.spaces, spaces);
  }
  state.opened.push(...opened);
  if (state.running) return;
  const waiting = state;
  waiting.timer ??= setTimeout(() => {
    waiting.timer = null;
    void run(ctx, waiting);
  }, GATHER_MS);
}

/** Both, as spaces to keep. */
const together = (
  a: Iterable<SpaceId> | 'all' | null,
  b: Iterable<SpaceId> | 'all' | null,
): Set<SpaceId> | 'all' =>
  a === 'all' || b === 'all' ? 'all' : new Set([...(a ?? []), ...(b ?? [])]);

/** How many files one run asks for in vain. */
const UNANSWERED = 3;

/**
 * What a run keeps, from the server. A page is kept without an image that
 * gets no answer, and the next run tries it again; but each such wait may
 * take a minute, with the keeper's turn held from the browser's other tabs.
 * So after `UNANSWERED` of them the run asks for no more (#1700). Not after
 * the first, or one file that never comes would keep out those after it.
 */
function sourceOf(ctx: ClientContext): keptOperations.KeeperSource {
  const source = keptOperations.serverSource(ctx);
  // Each given up once it stops moving, or as the vault locks.
  const files = keptOperations.serverSource({ ...ctx, api: turnApi });
  let unanswered = 0;
  return {
    ...source,
    blob: async (blobHash) => {
      if (unanswered >= UNANSWERED) throw new Error('The server sends no files for now');
      try {
        return await files.blob(blobHash);
      } catch (error) {
        if (noAnswer(error)) unanswered += 1;
        throw error;
      }
    },
  };
}

async function run(ctx: ClientContext, state: Following) {
  const { onDisk } = await keptStore();
  state.running = true;
  try {
    while (state.spaces !== null) {
      const due = together(state.spaces, state.missed);
      const spaces = due === 'all' ? due : [...due];
      const opened = state.opened;
      state.spaces = null;
      state.missed = null;
      state.opened = [];
      // Without a keyring, only what this launch opens is kept.
      const scope = onDisk && keepEveryPage().get() ? 'every' : 'opened';
      try {
        await keptOperations.keep(ctx, {
          scope,
          spaces,
          opened,
          source: sourceOf(ctx),
          onProgress: (progress) => report({ progress }),
        });
      } catch (error) {
        // Locked: nothing more to keep for this session. Access changed:
        // `refreshAccess` noted every space, which the next turn keeps.
        // Anything else, as no answer, waits for the next change, which
        // keeps the pages just opened too.
        if (ctx.keptContent?.closed) return;
        state.opened.push(...opened);
        if (error instanceof keptOperations.KeptReadFailed || error instanceof TurnLost) {
          state.missed = due;
        }
      }
    }
  } finally {
    state.running = false;
    report({ progress: null, runs: keeping.runs + 1 });
  }
}
