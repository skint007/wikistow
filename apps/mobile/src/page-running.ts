// One action on a page's version at a time: Publish, Discard changes and
// Unpublish each change what readers see, and one finishing while another
// waits on the server would undo the other, as a Publish going out after
// an Unpublish the person confirmed meanwhile. Held for the session, not
// the screen, so a page opened again waits for what is still running.
import type { ClientContext } from '@wikistow/client';

const running = new WeakMap<ClientContext, Map<string, string>>();
const listeners = new Set<() => void>();
let changes = 0;

const tell = () => {
  changes += 1;
  for (const listener of listeners) listener();
};

/** Start the action `action` on `pageId`: false, starting nothing, while one runs on it. */
export function startOn(ctx: ClientContext, pageId: string, action: string): boolean {
  let pages = running.get(ctx);
  if (!pages) running.set(ctx, (pages = new Map()));
  if (pages.has(pageId)) return false;
  pages.set(pageId, action);
  tell();
  return true;
}

/** The action started on `pageId` is done, failed or not. */
export function doneOn(ctx: ClientContext, pageId: string): void {
  if (running.get(ctx)?.delete(pageId)) tell();
}

/** The action running on `pageId` now, or null. */
export const runningOn = (ctx: ClientContext, pageId: string): string | null =>
  running.get(ctx)?.get(pageId) ?? null;

/** For `useSyncExternalStore`: told as actions start and end. */
export const onRunning = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export const runningChanges = () => changes;
