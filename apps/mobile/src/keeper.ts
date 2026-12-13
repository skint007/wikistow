// Keeping what the phone keeps current (ADR 0009, decision 3), as the
// browser's keeper does (`packages/ui/src/data/keeper.ts`): every page by
// default, as the desktop app keeps them, since a phone is carried where
// there is no connection, or the pages opened on it, as Keep for offline
// chooses. It runs after each unlock while online, once back online, and
// for the spaces the server says changed (`tree-changes`).
import type { ClientContext, SpaceId } from '@wikistow/client';

/** How long changes gather before the keeper follows them together. */
export const GATHER_MS = 300;

/** Keep `spaces` current, or every space: `keptOperations.keep` with Every page. */
export type Keep = (ctx: ClientContext, spaces: 'all' | readonly SpaceId[]) => Promise<void>;

type Following = {
  spaces: Set<SpaceId> | 'all' | null;
  timer: ReturnType<typeof setTimeout> | null;
  running: boolean;
};

/**
 * The phone's keeper. `changed` notes what to keep: every space, or only
 * those the server says changed. Changes in the next `GATHER_MS`, and those
 * while it runs, go in one run after. A run that fails waits for the next
 * change; one for a session that keeps nothing, or is closed, does nothing.
 * `ran` is told each time a run ends, as the Pages tab loads what's shown
 * again; `kept` after each pass of it, done or not, as Search checks its
 * results against what was kept at once.
 */
export function keeper(
  keep: Keep,
  ran: (ctx: ClientContext) => void = () => {},
  kept: (ctx: ClientContext) => void = () => {},
) {
  const following = new WeakMap<ClientContext, Following>();

  async function run(ctx: ClientContext, state: Following) {
    state.running = true;
    try {
      while (state.spaces !== null) {
        const spaces = state.spaces === 'all' ? 'all' : [...state.spaces];
        state.spaces = null;
        try {
          await keep(ctx, spaces);
        } catch {
          // Locked: nothing more to keep for this session. No answer, or
          // access changed: the next change, or coming back online, keeps it.
          if (ctx.keptContent?.closed) return;
        } finally {
          // What it wrote, whole or in part.
          if (!ctx.keptContent?.closed) kept(ctx);
        }
      }
    } finally {
      state.running = false;
      if (!ctx.keptContent?.closed) ran(ctx);
    }
  }

  return {
    changed(ctx: ClientContext, spaces: 'all' | readonly SpaceId[] = 'all') {
      if (!ctx.keptContent || ctx.keptContent.closed || ctx.unconfirmed) return;
      let state = following.get(ctx);
      if (!state) {
        state = { spaces: null, timer: null, running: false };
        following.set(ctx, state);
      }
      if (spaces === 'all' || state.spaces === 'all') state.spaces = 'all';
      else if (spaces.length > 0) state.spaces = new Set([...(state.spaces ?? []), ...spaces]);
      if (state.running || state.spaces === null) return;
      const waiting = state;
      waiting.timer ??= setTimeout(() => {
        waiting.timer = null;
        void run(ctx, waiting);
      }, GATHER_MS);
    },
  };
}

export type Keeper = ReturnType<typeof keeper>;
