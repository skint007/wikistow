import {
  keptOperations,
  type ClientContext,
  type pageOperations,
  type SpaceId,
  type spaceOperations,
} from '@wikistow/client';
import { useSyncExternalStore } from 'react';
import { desktop } from '../desktop';
import { deviceSwitch, type DeviceSwitch } from '../shell/device-switch';
import { keptStore } from './kept-store';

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

/** Reads the app handed over for the keeper's next run, each the newest of its kind. */
type Handed = {
  spaces?: NonNullable<keptOperations.HandedReads['spaces']>;
  order?: NonNullable<keptOperations.HandedReads['order']>;
  trees: Map<SpaceId, Promise<spaceOperations.ListedTree>>;
  keptAs?: string;
  listTaken?: boolean;
};

/** For each session: what changed since the keeper last ran, and whether it runs. */
type Following = {
  spaces: Set<SpaceId> | 'all' | null;
  opened: pageOperations.PageRef[];
  timer: ReturnType<typeof setTimeout> | null;
  running: boolean;
  /** What the next run takes rather than read again (`handToKeeper`). */
  handed: Handed;
  /** What the run under way took, which a change still reaches until it uses them. */
  inUse: Handed | null;
};
const following = new WeakMap<ClientContext, Following>();

/** For each session, the app's reads of what the keeper keeps that are on their way. */
const onTheirWay = new WeakMap<ClientContext, Handed>();

/**
 * What was kept as each handed read started (`KeptContent.listed`), in the
 * order they started, which the run checks against what's kept then.
 */
const keptAsRead = new WeakMap<Promise<unknown>, { order: number; keptAs: string }>();
let reads = 0;

/** How long changes gather before the keeper follows them together. */
const GATHER_MS = 300;

/**
 * Keep pages current after a change (ADR 0009, decision 3): every space,
 * as after unlocking, coming back into view or a change of access, or only
 * `spaces` the server says changed. Changes in the next `GATHER_MS`, and
 * those while it runs, go in one run after. Does nothing for a session
 * that keeps nothing (`keptContent`).
 */
export function keepChanged(
  ctx: ClientContext,
  {
    spaces,
    joining = false,
  }: {
    spaces?: readonly SpaceId[];
    /**
     * Whether the run may take reads the app has on their way already,
     * as when it starts listening for changes (`useTreeChanges`) as the
     * vault opens: no change prompts it, so those are as new as it needs.
     * Otherwise only reads the app starts from now on, after the change.
     */
    joining?: boolean;
  } = {},
) {
  note(ctx, spaces ?? 'all', [], joining);
}

/**
 * The app's read of the space list, their order, or a space's tree as
 * listed, as it starts: the keeper's next run takes it rather than read the
 * same again (#943), if it was asked for before the read started, or
 * `joining` while it was on its way. Each read serves one run at most, and
 * nothing is kept once that run has it.
 */
export function handToKeeper(
  ctx: ClientContext,
  read:
    | { spaces: NonNullable<Handed['spaces']> }
    | { order: NonNullable<Handed['order']> }
    | { tree: SpaceId; listed: Promise<spaceOperations.ListedTree> },
) {
  if (!ctx.keptContent) return;
  const promise = 'spaces' in read ? read.spaces : 'order' in read ? read.order : read.listed;
  keptAsRead.set(promise, { order: reads++, keptAs: ctx.keptContent.listed() });
  let way = onTheirWay.get(ctx);
  if (!way) onTheirWay.set(ctx, (way = { trees: new Map() }));
  const state = following.get(ctx);
  // Asked for and not yet started: the run takes it.
  const waiting = state && state.spaces !== null ? state.handed : null;
  for (const handed of waiting ? [way, waiting] : [way]) put(handed, read);
  // Settled, it is no longer on its way; the run that took it still has it.
  const settled = () => {
    if (!way) return;
    if ('spaces' in read && way.spaces === promise) delete way.spaces;
    else if ('order' in read && way.order === promise) delete way.order;
    else if ('tree' in read && way.trees.get(read.tree) === promise) way.trees.delete(read.tree);
  };
  promise.then(settled, settled);
}

/** What a run took is no longer on its way for another to join: each read serves one run. */
function taken(ctx: ClientContext, handed: Handed) {
  const way = onTheirWay.get(ctx);
  if (!way) return;
  if (handed.spaces && way.spaces === handed.spaces) delete way.spaces;
  if (handed.order && way.order === handed.order) delete way.order;
  for (const [spaceId, listed] of handed.trees) {
    if (way.trees.get(spaceId) === listed) way.trees.delete(spaceId);
  }
}

/**
 * After a change to `spaces` (every one for 'all'), what `handed` holds of
 * them, and of the lists, may predate it: none of it serves a run.
 */
function forget(handed: Handed, spaces: readonly SpaceId[] | 'all') {
  delete handed.spaces;
  delete handed.order;
  if (spaces === 'all') handed.trees.clear();
  else for (const spaceId of spaces) handed.trees.delete(spaceId);
}

/** What was kept as the first of `handed` started, for the run to check against what's kept then. */
function keptAs(handed: Handed): string | undefined {
  let first: { order: number; keptAs: string } | undefined;
  for (const read of [handed.spaces, handed.order, ...handed.trees.values()]) {
    const as = read && keptAsRead.get(read);
    if (as && (!first || as.order < first.order)) first = as;
  }
  return first?.keptAs;
}

function put(handed: Handed, read: Parameters<typeof handToKeeper>[1]) {
  if ('spaces' in read) handed.spaces = read.spaces;
  else if ('order' in read) handed.order = read.order;
  else handed.trees.set(read.tree, read.listed);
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
  // A page kept already only needs marking; a page not kept is listed.
  void (before ? kept.markOpened(ref) : Promise.resolve(false))
    .then((marked) => {
      if (!marked) note(ctx, [], [ref], false);
    })
    .catch(() => {});
}

function note(
  ctx: ClientContext,
  named: readonly SpaceId[] | 'all',
  opened: pageOperations.PageRef[],
  joining: boolean,
) {
  if (!ctx.keptContent || ctx.keptContent.closed) return;
  // The run under way listed the spaces from a handed read already: a
  // change may have renamed one, so the next run lists them again too.
  const relist =
    !joining && named !== 'all' && named.length > 0 && following.get(ctx)?.inUse?.listTaken;
  const spaces = relist ? 'all' : named;
  let state = following.get(ctx);
  if (!state) {
    state = {
      spaces: null,
      opened: [],
      timer: null,
      running: false,
      handed: { trees: new Map() },
      inUse: null,
    };
    following.set(ctx, state);
  }
  // A change: what was handed before it, or is on its way, may not show
  // it, so only reads started from now on serve a run, for the lists and
  // the spaces named. Joining is no change: what was handed stays.
  if (!joining && (spaces === 'all' || spaces.length > 0)) {
    forget(state.handed, spaces);
    if (state.inUse) forget(state.inUse, spaces);
    const way = onTheirWay.get(ctx);
    if (way) forget(way, spaces);
  }
  // Reads on their way, for a run that may join them; one handed since it
  // was asked for is as new.
  const way = joining ? onTheirWay.get(ctx) : undefined;
  if (way) {
    if (way.spaces && !state.handed.spaces) state.handed.spaces = way.spaces;
    if (way.order && !state.handed.order) state.handed.order = way.order;
    for (const [spaceId, listed] of way.trees) {
      if (!state.handed.trees.has(spaceId)) state.handed.trees.set(spaceId, listed);
    }
  }
  if (spaces === 'all' || state.spaces === 'all') state.spaces = 'all';
  else if (spaces.length > 0 || opened.length > 0) {
    state.spaces = new Set([...(state.spaces ?? []), ...spaces]);
  }
  state.opened.push(...opened);
  if (state.running) return;
  const waiting = state;
  waiting.timer ??= setTimeout(() => {
    waiting.timer = null;
    void run(ctx, waiting);
  }, GATHER_MS);
}

async function run(ctx: ClientContext, state: Following) {
  const { onDisk } = await keptStore();
  state.running = true;
  try {
    while (state.spaces !== null) {
      const spaces = state.spaces === 'all' ? 'all' : [...state.spaces];
      const opened = state.opened;
      const handed = state.handed;
      state.spaces = null;
      state.opened = [];
      state.handed = { trees: new Map() };
      taken(ctx, handed);
      const as = keptAs(handed);
      if (as !== undefined) handed.keptAs = as;
      state.inUse = handed;
      // Without a keyring, only what this launch opens is kept.
      const scope = onDisk && keepEveryPage().get() ? 'every' : 'opened';
      try {
        await keptOperations.keep(ctx, {
          scope,
          spaces,
          opened,
          source: keptOperations.serverSource(ctx, handed),
          onProgress: (progress) => report({ progress }),
        });
      } catch {
        // Locked: nothing more to keep for this session. Access changed:
        // `refreshAccess` noted every space, which the next turn keeps.
        // Anything else, as no answer, waits for the next change, which
        // keeps the pages just opened too.
        if (ctx.keptContent?.closed) return;
        state.opened.push(...opened);
      }
    }
  } finally {
    state.running = false;
    state.inUse = null;
    report({ progress: null, runs: keeping.runs + 1 });
  }
}
