// A query table (`wikistow-query`, ADR 0006 decision 7) as the phone runs
// it: over the session's search index (`PhoneIndex`), so only pages this
// person can open, in the versions search shows them, as the web's
// `QueryTable` runs it over their index. What the server took away since
// the index was built isn't listed (`PhoneIndex.allowed`). Kept apart from
// the screens, so it runs in Node's tests; the reader and the editor both
// show what it gives.
import type { IndexedLink, PropertyData, searchOperations } from '@wikistow/client';
import type { PageId, SpaceId } from '@wikistow/contracts';

/** The calls this needs, from the client library. */
export interface QueryLibrary {
  parsePageQuery: typeof import('@wikistow/client').parsePageQuery;
  runPageQuery: typeof import('@wikistow/client').runPageQuery;
  /** A folder's name, or null where it can't be opened (`searchOperations.nameOf`). */
  nameOf: typeof import('@wikistow/client').searchOperations.nameOf;
}

/** A page a table lists: its title, its links as the index keeps them, and its value for each column. */
export type QueryRowShown = {
  pageId: string;
  title: string;
  links: readonly IndexedLink[];
  values: (Readonly<PropertyData> | null)[];
};

/** What a query block shows, as the web's `QueryTable` draws it. */
export type QueryShown =
  /** It doesn't read, or can't run (a folder not found): its code, and why. */
  | { kind: 'failed'; error: string }
  /** While the index is first built. */
  | { kind: 'building' }
  /** The index couldn't be built, or the space's folders loaded. */
  | { kind: 'noIndex' }
  | { kind: 'noFolders' }
  | { kind: 'table'; columns: string[]; rows: QueryRowShown[]; total: number };

/** The space's folders, as its tree lists them, for a query's `from`. */
type Folders = readonly {
  id: string;
  parentId: string | null;
  metadata: Parameters<QueryLibrary['nameOf']>[0];
}[];

/**
 * What the query block `source` shows in `spaceId`: its table from `index`,
 * with only the pages `allowed` lets this person see now, else why there is
 * none. `folders` are the space's, from its tree, null while it loads and
 * undefined if it couldn't be.
 */
export function queryShown(
  source: string,
  {
    index,
    failed,
    allowed,
    spaceId,
    folders,
  }: {
    /** The index as built, or null while it is first built. */
    index: searchOperations.PageIndex | null;
    /** The index failed to build, and none was built before. */
    failed: boolean;
    allowed: (doc: searchOperations.IndexedEntry) => boolean;
    spaceId: SpaceId;
    folders: Folders | null | undefined;
  },
  lib: QueryLibrary,
): QueryShown {
  const read = lib.parsePageQuery(source);
  if (!read.ok) return { kind: 'failed', error: read.error };
  if (!index) return failed ? { kind: 'noIndex' } : { kind: 'building' };
  if (folders === undefined) return { kind: 'noFolders' };
  if (folders === null) return { kind: 'building' };
  const pages = index.list({ spaceId }).filter(allowed);
  const result = lib.runPageQuery(read.query, {
    pages,
    folders: folders.map((folder) => ({
      id: folder.id,
      parentId: folder.parentId,
      name: lib.nameOf(folder.metadata),
    })),
  });
  if (!result.ok) return { kind: 'failed', error: result.error };
  return {
    kind: 'table',
    columns: result.columns,
    rows: result.rows.map(({ page, values }) => ({
      pageId: page.pageId as PageId,
      title: page.title,
      links: page.links,
      values: values.map((value) => value ?? null),
    })),
    total: result.total,
  };
}
