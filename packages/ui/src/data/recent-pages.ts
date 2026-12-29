import { recentPages, type ClientContext, type RecentPage } from '@wikistow/client';
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { desktop } from '../desktop';

// The pages opened lately on this device (#1733), as the web and the
// desktop app read and note them: kept sealed here, never sent.

/** The pages opened, the latest first. */
export function useRecentPages(ctx: ClientContext): readonly RecentPage[] {
  const recent = recentPages(ctx);
  return useSyncExternalStore(
    useCallback((listener) => recent.subscribe(listener), [recent]),
    () => recent.get(),
  );
}

/** Whether they were read yet: until then, none may only mean not yet. */
export function useRecentReady(ctx: ClientContext): boolean {
  const recent = recentPages(ctx);
  return useSyncExternalStore(
    useCallback((listener) => recent.subscribe(listener), [recent]),
    () => recent.ready,
  );
}

/** Note `page` as opened, once it is known to open: null until then. */
export function useNoteOpened(ctx: ClientContext, page: RecentPage | null) {
  const { spaceId, pageId } = page ?? {};
  useEffect(() => {
    if (spaceId && pageId) void recentPages(ctx).opened({ spaceId, pageId });
  }, [ctx, spaceId, pageId]);
}

// How tabs tell each other that the pages opened changed: nothing but that.
const CHANNEL = 'wikistow-recent-pages';

/** While the vault is open: follow what the browser's other tabs open. */
export function useFollowRecentPages(ctx: ClientContext | null) {
  useEffect(() => {
    if (!ctx || desktop || typeof BroadcastChannel === 'undefined') return;
    const recent = recentPages(ctx);
    const channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = () => void recent.heard();
    const stop = recent.onKept(() => channel.postMessage(null));
    return () => {
      stop();
      channel.close();
    };
  }, [ctx]);
}
