import type { ClientContext, Favourite, movedOperations, SpaceId } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { useQueries, type UseQueryResult } from '@tanstack/react-query';
import { useEffect, useMemo, useRef } from 'react';
import { useOffline } from './connection';
import { movedQuery, treeQuery, type SpaceTree } from './queries';

// Pages and folders listed by ID across spaces, as favourites and recent
// pages are (#1733): each as its space's tree has it now.

type Folder = SpaceTree['folders'][number];
type Page = SpaceTree['pages'][number];

/** One listed: `loading` until its space's tree has. */
export type ListedNode = { spaceId: SpaceId; space: SpaceTree['space'] | null } & (
  | { kind: 'loading'; id: string }
  | { kind: 'page'; id: Page['id']; page: Page }
  | { kind: 'folder'; id: Folder['id']; folder: Folder }
);

type Trees = { data: SpaceTree | undefined; error: Error | null; settled: boolean }[];
const treesOf = (results: UseQueryResult<SpaceTree>[]): Trees =>
  results.map(({ data, error, isFetching }) => ({ data, error, settled: !isFetching }));

type Moves = (movedOperations.MovedPlace | null | undefined)[];
const movesOf = (results: UseQueryResult<movedOperations.MovedPlace | null>[]): Moves =>
  results.map(({ data }) => data);

/** A space that isn't there for this person any more. Its tree, if it had one, is from before. */
const refused = (error: Error | null) =>
  error instanceof ApiError && (error.code === 'not-found' || error.code === 'forbidden');

// Trees change under what lists them, which hears of it (`useTreeChanges`);
// one of another space is otherwise read again as the search index is.
const STALE_MS = 60_000;
// Where something went is asked once for the few places that list it.
const ASKED_MS = 30_000;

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
    })),
    combine: treesOf,
  });
  const { nodes, missing } = useMemo(() => {
    const spaces = new Map(
      spaceIds.map((spaceId, at) => {
        const { data, error, settled } = trees[at]!;
        const gone = refused(error);
        const tree = gone ? undefined : data;
        return [
          spaceId,
          {
            space: tree?.space ?? null,
            pages: new Map(tree?.pages.map((page) => [page.id as string, page])),
            folders: new Map(tree?.folders.map((folder) => [folder.id as string, folder])),
            loading: !data && !error,
            // Whether what it doesn't have isn't there, rather than not known yet.
            sure: settled && (gone || (!error && data !== undefined && !data.changesUnread)),
          },
        ] as const;
      }),
    );
    const nodes: ListedNode[] = [];
    const missing: Favourite[] = [];
    for (const entry of enabled ? entries : []) {
      const { id, spaceId } = entry;
      const { space, pages, folders, loading, sure } = spaces.get(spaceId)!;
      const page = entry.kind === 'page' ? pages.get(id) : undefined;
      const folder = entry.kind === 'folder' ? folders.get(id) : undefined;
      if (page) nodes.push({ kind: 'page', id: page.id, spaceId, space, page });
      else if (folder) nodes.push({ kind: 'folder', id: folder.id, spaceId, space, folder });
      else if (loading) nodes.push({ kind: 'loading', id, spaceId, space });
      else if (sure) missing.push(entry);
    }
    return { nodes, missing };
  }, [entries, enabled, spaceIds, trees]);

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
