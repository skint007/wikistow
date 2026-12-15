import type { ClientContext } from '@wikistow/client';
import { tick } from './access';

/**
 * For each session, the pages whose draft the server took away (a reader
 * now), or that it refused: a draft, or a page, opened before isn't drawn
 * while what the server allows opens.
 */
const withdrawals = new WeakMap<ClientContext, Map<string, { at: number; refused: boolean }>>();
let withdrawn = 0;
const withdrawnListeners = new Set<() => void>();
/** A draft, or with `refused` the page, the server took away at `at`; or for an editor, nothing. */
export function withdraw(
  ctx: ClientContext,
  pageId: string,
  reader: boolean,
  { refused = false, at = tick() }: { refused?: boolean; at?: number } = {},
) {
  let pages = withdrawals.get(ctx);
  if (!pages) withdrawals.set(ctx, (pages = new Map()));
  const before = pages.get(pageId);
  // Each answer noted at its time, a second downgrade's too: what was
  // asked for before it isn't drawn.
  if (!reader && !before) return;
  if (reader) pages.set(pageId, { at, refused });
  else pages.delete(pageId);
  withdrawn += 1;
  for (const listener of withdrawnListeners) listener();
}
export const onWithdrawn = (listener: () => void) => {
  withdrawnListeners.add(listener);
  return () => withdrawnListeners.delete(listener);
};

/** Changes with each withdrawal, for `useSyncExternalStore`. */
export const withdrawnCount = () => withdrawn;

/** What the server took away of the page in this session, and when (`tick`), if anything. */
export const takenAway = (ctx: ClientContext, pageId: string) => withdrawals.get(ctx)?.get(pageId);

/**
 * The page's access as it changes, from what was taken away (`takenAway`):
 * an editor's, a reader's, or a refusal, by when. A reader's every answer
 * notes its time again (`withdraw`) with nothing changed, which this
 * doesn't follow: what holds to the page's access, as its sheets, goes by this.
 */
export const accessNow = (taken: ReturnType<typeof takenAway>): string =>
  taken === undefined ? 'editor' : taken.refused ? `refused:${taken.at}` : 'reader';
