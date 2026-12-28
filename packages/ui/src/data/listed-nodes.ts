import {
  listedNodes,
  type ClientContext,
  type Favourite,
  type ListedNode as ListedIn,
  type ListedTree,
  type movedOperations,
} from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { useQueries, type UseQueryResult } from '@tanstack/react-query';
import { useEffect, useMemo, useRef } from 'react';
import { useOffline } from './connection';
import { movedQuery, treeQuery, type SpaceTree } from './queries';

/** A page or folder listed by ID, as favourites and recent pages are, as its tree has it now. */
export type ListedNode = ListedIn<SpaceTree>;

type Trees = ListedTree<SpaceTree>[];
const treesOf = (results: UseQueryResult<SpaceTree>[]): Trees =>
  results.map(({ data, error, isFetching, errorUpdateCount }) => {
    const gone = refused(error);
    return {
      // One this person lost has what it had from before.
      tree: gone ? undefined : data,
      // Only the first time: one that failed, as a space this person lost, is read again unseen.
      loading: !data && errorUpdateCount === 0,
      sure: !isFetching && (gone || (!error && data !== undefined && !data.changesUnread)),
    };
  });

type Moves = (movedOperations.MovedPlace | null | undefined)[];
const movesOf = (results: UseQueryResult<movedOperations.MovedPlace | null>[]): Moves =>
  results.map(({ data }) => data);

/** A space that isn't there for this person any more. */
const refused = (error: Error | null) =>
  error instanceof ApiError && (error.code === 'not-found' || error.code === 'forbidden');

// Trees change under what lists them, which hears of it (`useTreeChanges`).
// Mounting, as the sidebar does for each space, reads one again once it is a
// minute old, as the search index is. Back online or in view it always is:
// changes meanwhile weren't heard, and what's kept lacks pages.
const STALE_MS = 60_000;
// Moves are rare, and one that went nowhere, as deleted, may stay listed for good.
const ASKED_MS = 5 * 60_000;

/**
 * `entries` as their spaces' trees have them now, in order. One its tree
 * doesn't have, deleted or no longer this person's to open, is left out,
 * and so is one whose tree doesn't load, or offline isn't kept. Where a
 * move took one into another space, `onMoved` is told where it is, for the
 * list to follow. While not `enabled`, nothing loads and none are listed.
 */
export function useListedNodes(
  ctx: ClientContext,
  entries: readonly Favourite[],
  {
    enabled = true,
    onMoved,
  }: { enabled?: boolean; onMoved: (entry: Favourite, to: Favourite) => void },
): ListedNode[] {
  const offline = useOffline();
  const spaceIds = useMemo(() => [...new Set(entries.map(({ spaceId }) => spaceId))], [entries]);
  const trees = useQueries({
    queries: spaceIds.map((spaceId) => ({
      ...treeQuery(ctx, spaceId),
      enabled,
      staleTime: STALE_MS,
      refetchOnReconnect: 'always' as const,
      refetchOnWindowFocus: 'always' as const,
    })),
    combine: treesOf,
  });
  const { nodes, missing } = useMemo(
    () =>
      listedNodes(
        enabled ? entries : [],
        new Map(spaceIds.map((spaceId, at) => [spaceId, trees[at]!])),
      ),
    [entries, enabled, spaceIds, trees],
  );

  const moves = useQueries({
    queries: missing.map(({ spaceId, id }) => ({
      ...movedQuery(ctx, { spaceId, nodeId: id }),
      enabled: !offline,
      staleTime: ASKED_MS,
      refetchOnWindowFocus: false,
    })),
    combine: movesOf,
  });
  const told = useRef(onMoved);
  useEffect(() => {
    told.current = onMoved;
  });
  useEffect(() => {
    missing.forEach((entry, at) => {
      const place = moves[at];
      if (!place) return;
      const { kind, spaceId, nodeId: id } = place;
      told.current(entry, { kind, spaceId, id } as Favourite);
    });
  }, [missing, moves]);
  return nodes;
}
