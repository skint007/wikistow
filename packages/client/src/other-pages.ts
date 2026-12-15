import { PageId, SpaceId } from '@wikistow/contracts';
import { resolveLinked } from './link-table.ts';
import { pageIndex, type LinkablePage } from './links.ts';
import type { PropertyData } from './markdown/properties.ts';
import type { Wikilink } from './markdown/wikilink.ts';
import type { PageIndex } from './operations/search.ts';

// The page a reference to another page's value names (`` `=[[Page]].key` ``,
// ADR 0006 decision 5), as its viewer sees it: resolved as a wikilink is,
// through the version's link table, then the page as the viewer's search
// index holds it, in the version they see. A page the viewer can't open is
// never in their index, so a reader is told nothing more of a missing
// page, an unpublished one or one outside their access than of a missing
// key: each shows the reference as written. The web's reader and editors
// and the phone's read it so.

/** What a reference's page is to its viewer. */
export type OtherPage =
  /** A page they can open, its title and properties in the version they see. */
  | { kind: 'page'; pageId: string; title: string; properties: readonly PropertyData[] }
  /** None they can open, as far as their tree and index say. */
  | { kind: 'none' };

/** The page each reference names; undefined until the viewer's index and pages are loaded. */
export type OtherPages = (page: Wikilink) => OtherPage | undefined;

/** Where references are read: the page's space, the page, the pages its viewer can open there, and its link table. */
export type OtherPagesScope = {
  spaceId: string;
  selfId: string;
  /** The pages the viewer can open in the space; null until loaded. */
  pages: readonly LinkablePage[] | null;
  /** The version's link table, key → page ID. */
  links: ReadonlyMap<string, string>;
};

/**
 * Other pages as `scope`'s viewer sees them, from `index`, their search
 * index. A reference to this page itself takes `own` if given, its
 * properties in the version shown, which the index may not hold.
 */
export function otherPages(
  index: Pick<PageIndex, 'page'> | undefined,
  scope: OtherPagesScope,
  own?: readonly PropertyData[] | null,
): OtherPages {
  // Titles looked up once, not each page read for each reference.
  const titles = scope.pages && pageIndex(scope.pages);
  return (link) => {
    if (!index || !scope.pages || !titles) return undefined;
    const [found] = resolveLinked([link], {
      pages: scope.pages,
      selfId: scope.selfId,
      table: scope.links,
      index: titles,
    });
    const pageId = found?.status === 'resolved' ? found.targets[0] : undefined;
    if (pageId === undefined) return { kind: 'none' };
    if (pageId === scope.selfId && own !== undefined) {
      const title = scope.pages.find((page) => page.id === pageId)?.title ?? link.target;
      return { kind: 'page', pageId, title, properties: own ?? [] };
    }
    const entry = index.page(SpaceId.parse(scope.spaceId), PageId.parse(pageId));
    return entry
      ? { kind: 'page', pageId, title: entry.title, properties: entry.properties }
      : { kind: 'none' };
  };
}
