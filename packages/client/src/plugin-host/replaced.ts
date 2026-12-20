// What a plugin replacing one of the app's regions is given, as every app
// works it out (#1270): the web's `Replaceable` and the phone's Search.
import type { PageRef, SearchResultsProps } from '@wikistow/plugin-sdk';
import type { HostPages } from './pages.ts';

export type { SearchResultsProps };

/** What a replacing plugin reaches, as its page operations and spaces. */
export type ReplacerReach = {
  pages: Pick<HostPages, 'tree'>;
  spaces: () => Promise<readonly unknown[]>;
};

/**
 * What a plugin replacing `search.results` is given: the query and its
 * results, only where it has page access and can read every result, so
 * none goes missing; null otherwise, and the app's own list shows.
 */
export async function searchResultsProps(
  { pages, spaces }: ReplacerReach,
  { query, results }: SearchResultsProps,
): Promise<SearchResultsProps | null> {
  if ((await spaces()).length === 0) return null;
  const trees = await Promise.all(
    [...new Set(results.map((result) => result.spaceId))].map((spaceId) => pages.tree(spaceId)),
  );
  const key = (page: PageRef) => `${page.spaceId}/${page.pageId}`;
  const readable = new Set(
    trees.flat().flatMap((entry) => (entry.kind === 'page' ? [key(entry)] : [])),
  );
  return results.every((result) => readable.has(key(result))) ? { query, results } : null;
}
