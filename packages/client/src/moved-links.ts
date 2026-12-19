// Which pages of a link table's entries a reader looks for elsewhere: those
// not among the viewer's pages, which a move may have taken into another
// space the viewer can open (protocol section 10, "Old addresses"). The web
// (`useMovedLinks`, `useMovedRows`) and the phone ask `movedTo` about them.
import { linkKey } from './link-table.ts';
import type { LinkablePage } from './links.ts';
import { parseWikilink, type PropertyData } from './markdown/index.ts';
import type { IndexedLink } from './search.ts';

/**
 * The page IDs of `table`'s entries that aren't among `pages`, the viewer's
 * pages of the space, nor the page itself (`selfId`): each once. None until
 * `pages` is known.
 */
export function linksAway(
  pages: readonly LinkablePage[] | null,
  table: ReadonlyMap<string, string>,
  selfId: string,
): string[] {
  if (pages === null) return [];
  const here = new Set(pages.map((p) => p.id));
  return [...new Set(table.values())].filter((id) => !here.has(id) && id !== selfId);
}

/** A row of a table of pages: its page, with its links as the index keeps them, and the values it shows. */
export type RowLinks = {
  page: { pageId: string; links: readonly IndexedLink[] };
  values: readonly (Readonly<PropertyData> | null | undefined)[];
};

/**
 * `linksAway` for a table whose rows are other pages, each with its own
 * links (the folder table, a query block): the pages its shown values that
 * are one wikilink name by each row's entry for it, when they aren't among
 * `pages`. Each once, so a page many rows link to is asked about once.
 */
export function rowLinksAway(
  pages: readonly LinkablePage[] | null,
  rows: readonly RowLinks[],
): string[] {
  if (pages === null) return [];
  const here = new Set(pages.map((p) => p.id));
  const ids = new Set<string>();
  for (const { page, values } of rows) {
    for (const property of values) {
      if (property?.type !== 'wikilink') continue;
      const link = parseWikilink(String(property.value));
      const key = link && linkKey(link);
      const id = key ? page.links.find((each) => each.key === key)?.pageId : null;
      if (id && id !== page.pageId && !here.has(id)) ids.add(id);
    }
  }
  return [...ids];
}

/** A row's links as a link table, key → page ID. */
export const rowTable = (links: readonly IndexedLink[]): ReadonlyMap<string, string> =>
  new Map(links.flatMap(({ key, pageId }) => (pageId === null ? [] : [[key, pageId] as const])));
