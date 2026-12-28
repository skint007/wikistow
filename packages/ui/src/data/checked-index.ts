import { searchOperations, type ClientContext } from '@wikistow/client';
import { QueryObserver, type QueryClient } from '@tanstack/react-query';
import { builtFromKept, searchIndexQuery } from './queries';

// The search index as it may be read now (#1559). The query's own copy
// stays as it was built: a page in a version whose author's key opens no
// more since, as once a contacts write merged another device's **Not
// them?**, is left out here, where each reader takes the index, so whatever
// put that copy there, or puts it back, as a cancelled update does, no
// reader finds the page.

/**
 * Follow the search index, shown while this does, as search by meaning and
 * plugins do outside React (`usePageIndex` inside it): `heard` is told of
 * each new one, and again when whom the app trusts narrows, with the index
 * as it may be read (`readableIndex`), or undefined while there is none.
 * `partial` says it was built from what's kept alone (`builtFromKept`).
 */
export function followSearchIndex(
  ctx: ClientContext,
  queryClient: QueryClient,
  heard: (
    index: searchOperations.PageIndex | undefined,
    by: { partial: boolean; narrowed: boolean },
  ) => void,
) {
  const observer = new QueryObserver(queryClient, searchIndexQuery(ctx, queryClient));
  const tell = (built: searchOperations.PageIndex | undefined, narrowed: boolean) =>
    heard(built && searchOperations.readableIndex(ctx, built), {
      partial: built !== undefined && builtFromKept(built),
      narrowed,
    });
  tell(observer.getCurrentResult().data, false);
  const stops = [
    observer.subscribe(({ data }) => tell(data, false)),
    ctx.trust.subscribe(() => tell(observer.getCurrentResult().data, true)),
  ];
  return () => {
    for (const stop of stops) stop();
  };
}
