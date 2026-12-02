import { watchTreeChanges, type ClientContext, type PageId, type SpaceId } from '@wikistow/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useSyncExternalStore } from 'react';
import { PLAIN } from '../vault/store';
import { useOffline } from './connection';
import { contentChanged } from './content-changed';
import { keepChanged } from './keeper';
import {
  pageQuery,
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
 * shown loads again (`refetchOnReconnect`).
 */
export function useTreeChanges(ctx: ClientContext | null) {
  const queryClient = useQueryClient();
  const visible = useSyncExternalStore(onVisibility, () => document.visibilityState === 'visible');
  const offline = useOffline();
  useEffect(() => {
    if (!ctx) return;
    // Gone offline: the trees and lists shown read what's kept at once, so
    // the sidebar shows the kept pages only (ADR 0009, decision 4).
    if (offline) {
      void queryClient.invalidateQueries({ queryKey: [PLAIN, 'tree'] });
      void queryClient.invalidateQueries({ queryKey: spacesQuery(ctx).queryKey });
      void queryClient.invalidateQueries({ queryKey: sharedWithMeQuery(ctx).queryKey });
      // The index too, which then holds the kept pages only.
      searchIndexChanged(queryClient);
      return;
    }
    if (!visible) return;
    // Trees load again when the tab is back in view, being stale at once;
    // the index is told it may have missed changes anywhere.
    searchIndexChanged(queryClient);
    keepChanged(ctx);
    const stop = new AbortController();
    const reloadLists = () => {
      void queryClient.invalidateQueries({ queryKey: spacesQuery(ctx).queryKey });
      void queryClient.invalidateQueries({ queryKey: sharedWithMeQuery(ctx).queryKey });
    };
    void watchTreeChanges({
      signal: stop.signal,
      onChange: (spaceIds) => {
        void contentChanged(
          queryClient,
          ctx,
          spaceIds.map((spaceId) => ({ spaceId })),
        );
        for (const spaceId of spaceIds) {
          void queryClient.invalidateQueries({ queryKey: publicLinksQuery(ctx, spaceId).queryKey });
        }
        reloadLists();
        keepChanged(ctx, { spaces: spaceIds });
      },
      onMissed: () => {
        void queryClient.invalidateQueries({ queryKey: [PLAIN, 'tree'] });
        void queryClient.invalidateQueries({ queryKey: [PLAIN, 'public-links'] });
        reloadLists();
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
  heads: { draftHead: string | null; publishedHead: string | null; draftChanges: boolean };
};

/**
 * The open page `pageId` follows its space's tree, which loads again as
 * the space changes (`useTreeChanges`): where the tree lists it with other
 * heads or permissions than its info (`info`) has, or no longer lists it,
 * what opening it says is loaded again (#820). The reading view then shows
 * the newer version where the person is reading, and a page they can no
 * longer open says so, as opening it now would.
 *
 * The draft view (`editing`) follows the heads only, so it hears that
 * someone else saved: an editor gone, as a page moved to the trash or
 * access taken away would make it, would take what is typed with it.
 * Offline the tree is what's kept, which says nothing new of the page.
 */
export function useOpenPageFollows(
  ctx: ClientContext,
  spaceId: SpaceId,
  pageId: PageId,
  info: Followed | undefined,
  { editing }: { editing: boolean },
) {
  const queryClient = useQueryClient();
  const offline = useOffline();
  const { data: tree } = useQuery(treeQuery(ctx, spaceId));
  const listedAs = tree ? listing(tree.pages, pageId, editing) : null;
  const shownAs = info ? said(info, editing) : null;
  const behind = !offline && listedAs !== null && shownAs !== null && listedAs !== shownAs;
  useEffect(() => {
    if (!behind) return;
    const { queryKey } = pageQuery(ctx, pageId);
    const stillBehind = () => {
      const now = queryClient.getQueryData(treeQuery(ctx, spaceId).queryKey);
      const loaded = queryClient.getQueryData(queryKey);
      if (!now || !loaded) return false;
      const listed = listing(now.pages, pageId, editing);
      return listed !== null && listed !== said(loaded, editing);
    };
    void (async () => {
      // A load already running is waited for, as one this person's own save started is.
      await queryClient.invalidateQueries({ queryKey }, { cancelRefetch: false });
      // It may have started before the change: then once more.
      if (stillBehind())
        await queryClient.invalidateQueries({ queryKey }, { cancelRefetch: false });
    })();
  }, [behind, listedAs, shownAs, queryClient, ctx, spaceId, pageId, editing]);
}

/** What the tree says of the page, as `said` puts it; null where the draft view doesn't follow it. */
function listing(
  pages: readonly ({ id: string } & Followed['heads'] & { permissionVersion: number })[],
  pageId: PageId,
  editing: boolean,
): string | null {
  const listed = pages.find((entry) => entry.id === pageId);
  if (listed) return said({ permissionVersion: listed.permissionVersion, heads: listed }, editing);
  return editing ? null : 'unlisted';
}

const said = ({ permissionVersion, heads }: Followed, editing: boolean) =>
  JSON.stringify([
    editing ? null : permissionVersion,
    heads.draftHead,
    heads.publishedHead,
    heads.draftChanges,
  ]);

function onVisibility(changed: () => void) {
  document.addEventListener('visibilitychange', changed);
  return () => document.removeEventListener('visibilitychange', changed);
}
