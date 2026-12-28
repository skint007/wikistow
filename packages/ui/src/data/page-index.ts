import { searchOperations, type ClientContext, type queueOperations } from '@wikistow/client';
import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';
import { queueQuery } from './offline-changes';
import { searchIndexQuery, searchProgressKey } from './queries';
import { useTrustNow } from './trust-now';

/** The search index as a component sees it (`usePageIndex`). */
export type PageIndexState = {
  /** The latest index built, kept while a newer one builds; undefined before the first. */
  index: searchOperations.PageIndex | undefined;
  /** How far the index being built has got. */
  progress: searchOperations.IndexProgress | undefined;
  /** Why the last build failed, or null. `index` may still hold an older one. */
  error: Error | null;
  /** `index` is being updated behind it. */
  updating: boolean;
  /** Build it again, after an error. */
  retry: () => void;
};

type Placing = {
  entries: readonly queueOperations.QueueEntry[];
  index: searchOperations.PageIndex;
};
// Each index as last placed, for every caller to share: an open page alone
// has several, and a draft saved offline changes the queue each time.
const lastPlaced = new WeakMap<searchOperations.PageIndex, Placing>();

function placed(
  built: searchOperations.PageIndex,
  waiting: readonly queueOperations.QueueEntry[],
): searchOperations.PageIndex {
  // Not a page's own draft or publish, which put it nowhere else.
  const entries = waiting.filter(({ kind }) => kind !== 'page' && kind !== 'publish');
  const last = lastPlaced.get(built);
  if (
    last?.entries.length === entries.length &&
    // The query keeps an entry's object while it holds the same.
    last.entries.every((entry, i) => entry === entries[i])
  ) {
    return last.index;
  }
  const index = searchOperations.asQueued(built, entries);
  lastPlaced.set(built, { entries, index });
  return index;
}

/**
 * The pages this person can open, as their search index holds them, each
 * in the version they see: titles, text, properties and links
 * (`PageIndex`), and where the tree shows them with the changes waiting on
 * this device (`asQueued`, #1312), for search, for whatever lists pages by
 * their properties, and for the pages linking to a page (`LinkedFrom`).
 *
 * One index serves every caller. While a component uses this (and
 * `enabled`), the index is built if it isn't, and updated after a change
 * to a page, this person's own or one the server tells of
 * (`contentChanged`, `searchIndexChanged`), or once a minute old when the component mounts.
 * Each update that changes anything is a new `index` object, so derive
 * from it with `useMemo([index])`, and a component shows changes as they
 * come; one that finds nothing changed keeps the same object. A page a key
 * declined since signed goes from it at once (`readableIndex`). Building it
 * the first time reads every space's tree, and opens each page whose
 * version changed, so leave it disabled until it is needed: for instance
 * until a menu that suggests keys opens.
 */
export function usePageIndex(
  ctx: ClientContext,
  { enabled = true }: { enabled?: boolean } = {},
): PageIndexState {
  const queryClient = useQueryClient();
  const query = useQuery({ ...searchIndexQuery(ctx, queryClient), enabled });
  const { data: entries } = useQuery({ ...queueQuery(ctx), enabled });
  // Read again as whom this app trusts narrows: `readableIndex` goes by it.
  const trustNow = useTrustNow(ctx);
  const index = useMemo(() => {
    const readable = query.data && searchOperations.readableIndex(ctx, query.data);
    return enabled && readable ? placed(readable, entries ?? []) : readable;
  }, [ctx, enabled, query.data, entries, trustNow]);
  const { data: progress } = useQuery<searchOperations.IndexProgress>({
    queryKey: searchProgressKey,
    queryFn: skipToken,
  });
  return {
    index,
    progress,
    error: query.error,
    updating: query.isFetching && query.data !== undefined,
    retry: () => void query.refetch(),
  };
}
