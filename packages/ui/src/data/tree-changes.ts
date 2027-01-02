import { watchTreeChanges, type ClientContext, type PageId, type SpaceId } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { streamFetch } from '../api';
import { takeConfirmedLate } from '../vault/confirm';
import { PLAIN } from '../vault/store';
import { connection, useOffline } from './connection';
import { contentChanged } from './content-changed';
import { keepChanged } from './keeper';
import { pageFlushing } from '../page/reading-changes-model';
import {
  dialogLinksAfresh,
  followRunning,
  historyQuery,
  invalidateFollowing,
  loadPageInfo,
  pageQuery,
  publicLinksChanged,
  publicLinksQuery,
  searchIndexChanged,
  sharedWithMeQuery,
  spacesQuery,
  treeQuery,
} from './queries';

/**
 * While the vault is open (`ctx`), load a space's tree again when the
 * server says it changed: pages an agent adds, edits from another device
 * or from someone the space is shared with. The spaces and shares listed
 * load again too, for a space renamed, deleted or newly shared, and so do
 * the space's public links, which turning one on or off tells of, and the
 * search index, which lists those spaces again now only if something shows
 * it, and the pages kept for offline (`keepChanged`), which follow those
 * spaces, or every space when unlocked or back in view. The page that is
 * open follows its space's tree (`useOpenPageFollows`). A tab out of view stops
 * listening, so a dozen tabs don't hold a dozen connections, and its trees
 * load again when it is back in view, as every query does
 * (`refetchOnWindowFocus`); the index, which doesn't, then lists every
 * space again, once. Offline it stops listening too, and what is shown reads
 * what's kept at once; back online
 * (ADR 0009, decision 4) it starts again as when back in view, after what's
 * shown loads again (`refetchOnReconnect`). Either joins a load of a tree
 * still running, which may have read before a change that went unheard, or
 * only what's kept, so that one is followed by another (#1966). Unlocked
 * offline, the trees load as the app comes online, and it listens only once
 * the session is confirmed, so they load once more as it does (#1990); any
 * other unlock loads them as it starts to listen. A stream refused for want of a
 * session re-checks who is signed in (`streamFetch`).
 */
export function useTreeChanges(ctx: ClientContext | null) {
  const queryClient = useQueryClient();
  const visible = useSyncExternalStore(onVisibility, () => document.visibilityState === 'visible');
  const offline = useOffline();
  useEffect(() => {
    // Heard as the tab is back in view, or the app online, before the loads
    // that starts, which read late enough: only those running since before
    // are followed, so no tree loads twice at every return. With no `ctx`
    // too: unlocked offline, the session is confirmed only after this.
    const back = () => {
      if (document.visibilityState !== 'visible' || !connection.get().online) return;
      void followRunning(queryClient, [PLAIN, 'tree']);
    };
    const stops = [onVisibility(back), connection.subscribe(back)];
    return () => stops.forEach((stop) => stop());
  }, [queryClient]);
  useEffect(() => {
    if (!ctx) return;
    // Confirmed out of view or offline, they load again as it is back anyway.
    const late = takeConfirmedLate(ctx);
    // Gone offline: the trees and lists shown read what's kept at once, so
    // the sidebar shows the kept pages only (ADR 0009, decision 4).
    if (offline) {
      void invalidateFollowing(queryClient, [PLAIN, 'tree']);
      void queryClient.invalidateQueries({ queryKey: spacesQuery(ctx).queryKey });
      void queryClient.invalidateQueries({ queryKey: sharedWithMeQuery(ctx).queryKey });
      // The index too, which then holds the kept pages only.
      searchIndexChanged(queryClient);
      return;
    }
    if (!visible) return;
    // Trees load again when the tab is back in view, being stale at once;
    // the index is told it may have missed changes anywhere.
    // One nothing shows now, as a closed list's (`useListedNodes`), is marked
    // out of date, so it isn't shown as it was: offline, only the kept pages.
    void queryClient.invalidateQueries({
      queryKey: [PLAIN, 'tree'],
      type: 'inactive',
      refetchType: 'none',
    });
    searchIndexChanged(queryClient);
    keepChanged(ctx);
    // But for a public link dialog still waiting for an answer, which may be from before.
    void dialogLinksAfresh(queryClient);
    const stop = new AbortController();
    const reloadLists = () => {
      void queryClient.invalidateQueries({ queryKey: spacesQuery(ctx).queryKey });
      void queryClient.invalidateQueries({ queryKey: sharedWithMeQuery(ctx).queryKey });
    };
    // One loading now may have read before what went unheard (#1742).
    const reloadTrees = () => {
      void invalidateFollowing(queryClient, [PLAIN, 'tree']);
      void publicLinksChanged(queryClient, [PLAIN, 'public-links']);
      reloadLists();
    };
    void watchTreeChanges({
      fetch: streamFetch(queryClient),
      signal: stop.signal,
      onListening: late ? reloadTrees : undefined,
      onChange: (spaceIds) => {
        void contentChanged(
          queryClient,
          ctx,
          spaceIds.map((spaceId) => ({ spaceId })),
        );
        for (const spaceId of spaceIds) {
          void publicLinksChanged(queryClient, publicLinksQuery(ctx, spaceId).queryKey);
        }
        reloadLists();
        keepChanged(ctx, { spaces: spaceIds });
      },
      onMissed: () => {
        reloadTrees();
        searchIndexChanged(queryClient);
        keepChanged(ctx);
      },
    });
    return () => stop.abort();
  }, [ctx, visible, offline, queryClient]);
}

/** What the open page's info says of it that its space's tree says too. */
type Followed = {
  permissionVersion: number;
  heads: {
    draftHead: string | null;
    publishedHead: string | null;
    draftChanges: boolean;
    draftRestored?: boolean | undefined;
  };
};

/**
 * How the open page follows its tree: as `reading` its publication, as
 * `draft` the draft its address asks for, or not at all (null).
 */
export type Following = 'reading' | 'draft' | null;

/**
 * The open page `pageId` follows its space's tree, which loads again as
 * the space changes (`useTreeChanges`): where the tree lists it with other
 * heads or permissions than its info (`info`) has, or no longer lists it,
 * or the space is no longer theirs to list, what opening it says is loaded
 * again (#820). The reading view then shows the newer version where the
 * person is reading, and a page they can no longer open says so, as
 * opening it now would. A load that fails otherwise, as a server error,
 * shows nothing, so the page isn't swapped for an error that a retry would
 * take back. A flush of the person's own ticks settles first, as it loads
 * the page again itself, and between its save and its publish the page
 * would show unpublished changes.
 *
 * The draft view (`draft`) follows the heads only, so it hears that someone
 * else saved, and keeps only what still lets the person edit: an editor
 * replaced by an error or the reading view, as a page moved to the trash
 * or access taken away would make it, would take what is typed with it.
 * A draft opened only as the page has no publication yet doesn't follow
 * (null), as the page's first publication would turn it to the reading
 * view. Offline the tree is what's kept, which says nothing new of the page.
 */
export function useOpenPageFollows(
  ctx: ClientContext,
  spaceId: SpaceId,
  pageId: PageId,
  info: Followed | undefined,
  following: Following,
) {
  const queryClient = useQueryClient();
  const offline = useOffline();
  const tree = useQuery(treeQuery(ctx, spaceId));
  const editing = following === 'draft';
  const listedAs = listing(tree, pageId, editing);
  const shownAs = info ? said(info, editing) : null;
  const behind =
    following !== null && !offline && listedAs !== null && shownAs !== null && listedAs !== shownAs;
  // A tree that failed to load, as on a server error, may hide a newer
  // version: it is loaded again after a pause, longer each time.
  const treeFailed = following !== null && !offline && tree.error !== null && !pageGone(tree.error);
  const { errorUpdateCount, refetch: listAgain } = tree;
  // Failures counted from this run of them, as the query counts them all.
  const [failedBefore, setFailedBefore] = useState(errorUpdateCount);
  if (!treeFailed && failedBefore !== errorUpdateCount) setFailedBefore(errorUpdateCount);
  const failures = errorUpdateCount - failedBefore;
  useEffect(() => {
    if (!treeFailed) return;
    const timer = setTimeout(
      () => void listAgain({ cancelRefetch: false }),
      Math.min(RETRY_MS * 2 ** Math.max(0, failures - 1), MAX_RETRY_MS),
    );
    return () => clearTimeout(timer);
  }, [treeFailed, failures, listAgain]);
  useEffect(() => {
    if (!behind) return;
    let live = true;
    const { queryKey } = pageQuery(ctx, pageId);
    const stillBehind = () => {
      const now = queryClient.getQueryState(treeQuery(ctx, spaceId).queryKey);
      const loaded = queryClient.getQueryData(queryKey);
      if (!live || !now || !loaded) return false;
      const listed = listing(now, pageId, editing);
      return listed !== null && listed !== said(loaded, editing);
    };
    // Whether it loaded, kept or not, or failed, to be tried again.
    const load = async (): Promise<boolean> => {
      // Kept only if nothing loaded it meanwhile, which may be newer.
      const before = queryClient.getQueryState(queryKey)?.dataUpdatedAt;
      let loaded: Awaited<ReturnType<typeof loadPageInfo>>;
      try {
        loaded = await loadPageInfo(ctx, pageId);
      } catch (error) {
        // Gone, or no longer theirs: the page says so, as opening it would.
        if (!pageGone(error)) return false;
        if (live && !editing) await queryClient.invalidateQueries({ queryKey });
        return true;
      }
      if (editing && loaded.role === 'reader') return true;
      // A flush of the person's own ticks begun meanwhile loads it itself, once settled.
      if (!editing && pageFlushing(ctx, pageId)) return true;
      if (live && queryClient.getQueryState(queryKey)?.dataUpdatedAt === before) {
        const was = queryClient.getQueryData(queryKey)?.heads.publishedHead;
        queryClient.setQueryData(queryKey, loaded);
        // History, if open, lists the publication shown now.
        if (loaded.heads.publishedHead !== was)
          void queryClient.invalidateQueries({
            queryKey: historyQuery(ctx, { spaceId, pageId }).queryKey,
          });
      }
      return true;
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const pause = (ms: number) => new Promise((resolve) => (timer = setTimeout(resolve, ms)));
    void (async () => {
      // Its draft saved but not yet published, as a tick from reading
      // elsewhere does in two steps: the publish, if it comes, comes first,
      // so the boxes aren't disabled between them.
      if (!editing && draftOnly(listedAs, shownAs)) await pause(DRAFT_SETTLES_MS);
      if (!editing) await pageFlushing(ctx, pageId)?.catch(() => {});
      // A load already running, as one this person's own save starts, may be all it takes.
      if (queryClient.isFetching({ queryKey }) > 0)
        await queryClient.refetchQueries({ queryKey }, { cancelRefetch: false });
      // Twice at most, as the first may have started before the change; one
      // that fails, as a server error, is tried again after a pause, longer
      // each time.
      for (let loads = 0, failed = 0; loads < 2 && stillBehind();) {
        if (await load()) loads++;
        else await pause(Math.min(RETRY_MS * 2 ** failed++, MAX_RETRY_MS));
      }
    })();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [behind, listedAs, shownAs, queryClient, ctx, spaceId, pageId, editing]);
}

/** A refusal that says the page or space isn't there for this person. */
export const pageGone = (error: unknown) =>
  error instanceof ApiError && (error.code === 'not-found' || error.code === 'forbidden');

/**
 * What the tree says of the page, as `said` puts it: `unlisted` where it
 * doesn't list it, or the space is no longer this person's to list (whose
 * tree keeps what it had); null while it's unknown, and where the draft
 * view doesn't follow it.
 */
function listing(
  tree: {
    data?:
      | { pages: readonly ({ id: string } & Followed['heads'] & { permissionVersion: number })[] }
      | undefined;
    error: unknown;
  },
  pageId: PageId,
  editing: boolean,
): string | null {
  if (pageGone(tree.error)) return editing ? null : 'unlisted';
  if (!tree.data) return null;
  const listed = tree.data.pages.find((entry) => entry.id === pageId);
  if (listed) return said({ permissionVersion: listed.permissionVersion, heads: listed }, editing);
  return editing ? null : 'unlisted';
}

/**
 * What of the page the view follows: the draft view its heads, and the
 * reading view its publication, permissions and whether its draft has
 * changes, which decides who may tick, not each save of the draft, and
 * whether a discard left it as the publication, which it shows (#978).
 */
const said = ({ permissionVersion, heads }: Followed, editing: boolean) =>
  JSON.stringify(
    editing
      ? [heads.draftHead, heads.publishedHead, heads.draftChanges]
      : [permissionVersion, heads.publishedHead, heads.draftChanges, heads.draftRestored ?? false],
  );

/**
 * How long the reading view waits on a draft that has changes now, before
 * showing so: a tick from reading elsewhere is published within it, and a
 * tick here meanwhile goes into the draft, as its flush finds the heads.
 */
const DRAFT_SETTLES_MS = 15_000;

/** Whether the reading view's `listed` and `shown` differ only in whether the draft has changes. */
function draftOnly(listed: string | null, shown: string | null) {
  if (listed === null || shown === null || listed === 'unlisted') return false;
  const [a, b] = [JSON.parse(listed) as unknown[], JSON.parse(shown) as unknown[]];
  return a[0] === b[0] && a[1] === b[1] && a[2] !== b[2];
}

/** How long a load that failed waits before it is tried again, at first and at most. */
const RETRY_MS = 5000;
const MAX_RETRY_MS = 60_000;

function onVisibility(changed: () => void) {
  document.addEventListener('visibilitychange', changed);
  return () => document.removeEventListener('visibilitychange', changed);
}
