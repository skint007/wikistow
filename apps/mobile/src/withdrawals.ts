import type { ClientContext } from '@wikistow/client';
import { tick } from './access';

/**
 * For each session, the pages whose draft the server took away (a reader
 * now), or that it refused: a draft, or a page, opened before isn't drawn
 * while what the server allows opens.
 */
const withdrawals = new WeakMap<
  ClientContext,
  Map<string, { at: number; refused: boolean; went?: true }>
>();
let withdrawn = 0;
const withdrawnListeners = new Set<() => void>();
/**
 * A draft, or with `refused` the page, the server took away at `at`; or for
 * an editor, nothing. `asked`, when the answer was asked for: one asked
 * before the page went (`pageWent`) leaves that as it is, as it may have
 * been read before the page went.
 */
export function withdraw(
  ctx: ClientContext,
  pageId: string,
  reader: boolean,
  {
    refused = false,
    at = tick(),
    asked,
    went,
  }: { refused?: boolean; at?: number; asked?: number; went?: true } = {},
) {
  let pages = withdrawals.get(ctx);
  if (!pages) withdrawals.set(ctx, (pages = new Map()));
  const before = pages.get(pageId);
  if (before?.went && asked !== undefined && asked < before.at) return;
  // Each answer noted at its time, a second downgrade's too: what was
  // asked for before it isn't drawn.
  if (!reader && !before) return;
  if (reader) pages.set(pageId, { at, refused, ...(went && { went }) });
  else pages.delete(pageId);
  withdrawn += 1;
  for (const listener of withdrawnListeners) listener();
}
/**
 * `pageId` went, as when a plugin moved it to the trash: noted for the
 * session as the server's refusal of it would be (`withdraw`), so an
 * editor whose draft was read before now takes its page as taken away,
 * whether it is open or still opening, keeping what wasn't saved (#1395).
 * An answer asked for before it, as that editor's own, doesn't undo it.
 */
export const pageWent = (ctx: ClientContext, pageId: string) =>
  withdraw(ctx, pageId, true, { refused: true, went: true });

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
