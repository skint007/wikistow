import {
  commentOperations,
  type ClientContext,
  type PageId,
  type Region,
  type SpaceId,
} from '@wikistow/client';
import { isCancelledError, queryOptions, type QueryClient } from '@tanstack/react-query';
import { fetchLatest, treeQuery } from '../data/queries';
import { PLAIN } from '../vault/store';
import { sharingT } from '../sharing/text';

const regionKey = (region: Region) => (region.kind === 'owner' ? 'owner' : region.shareId);

/**
 * A page's threads, opened against the region of the version on screen
 * (ADR 0014, decision 4): another region opens them afresh. Nothing is
 * asked until that version has opened (`region` null), nor offline:
 * comments need the connection (decision 9).
 */
export const pageCommentsQuery = (
  ctx: ClientContext,
  {
    spaceId,
    pageId,
    region,
    version,
  }: Omit<commentOperations.CommentPage, 'region'> & { region: Region | null },
  { offline = false }: { offline?: boolean } = {},
) =>
  queryOptions({
    queryKey: [PLAIN, 'comments', pageId, region && regionKey(region)],
    queryFn: () => {
      if (!region) throw new Error(sharingT()('comments.stillOpening'));
      return commentOperations.pageComments(ctx, { spaceId, pageId, region, version });
    },
    enabled: region !== null && !offline,
    networkMode: 'online',
  });

/**
 * The space's tree as the sidebar shows it, but never one marked out of
 * date, or loading again: as read from what the device keeps, just after an
 * offline spell, it may lack the very page a comment is on, which is then
 * left out (#1785). A save cancels a load to put the page's new title in and
 * loads the tree again (`contentChanged`): that load is waited for in turn,
 * as a cancellation passed on would end New comments' own load, saying
 * nothing. A tree that goes on so is taken as it is. `afresh`, after one this
 * gave lacked a page: loaded again, with whatever load began since (#1989).
 */
async function currentTree(
  client: QueryClient,
  ctx: ClientContext,
  spaceId: SpaceId,
  { afresh = false }: { afresh?: boolean } = {},
) {
  const tree = treeQuery(ctx, spaceId);
  let cancelled = afresh;
  for (let tries = 1; tries <= 5; tries++) {
    try {
      return await fetchLatest(client, {
        ...tree,
        staleTime: ({ state }) =>
          cancelled || state.fetchStatus === 'fetching' ? 0 : Number.POSITIVE_INFINITY,
      });
    } catch (error) {
      // Dropped, as when locking, it isn't asked for again.
      if (!isCancelledError(error) || !client.getQueryState(tree.queryKey)) throw error;
      cancelled = true;
    }
  }
  return client.ensureQueryData(tree);
}

/** New comments (decision 8), each page's title from the tree the sidebar shows. */
export const newCommentsQuery = (ctx: ClientContext) =>
  queryOptions({
    queryKey: [PLAIN, 'new-comments'],
    queryFn: ({ client }) =>
      commentOperations.newComments(ctx, (spaceId, options) =>
        currentTree(client, ctx, spaceId, options),
      ),
    networkMode: 'online',
  });

/** Comments changed on these pages, or anywhere: what shows them loads again. */
export function commentsChanged(queryClient: QueryClient, pageIds?: readonly PageId[]) {
  void queryClient.invalidateQueries({ queryKey: [PLAIN, 'new-comments'] });
  if (!pageIds) {
    void queryClient.invalidateQueries({ queryKey: [PLAIN, 'comments'] });
    return;
  }
  for (const pageId of pageIds) {
    void queryClient.invalidateQueries({ queryKey: [PLAIN, 'comments', pageId] });
  }
}
