// What the Search tab finds: the pages this person can read, searched on
// the phone as the web searches them (the client library's `PageIndex`).
// Kept apart from the screen, so it runs in Node's tests.
import type { Marked, searchOperations } from '@wikistow/client';

type PageIndex = searchOperations.PageIndex;
import type { PageId, SpaceId } from '@wikistow/contracts';
import { shown } from './pages';

/** A page found, as a result shows it. */
export type Found = {
  spaceId: SpaceId;
  pageId: PageId;
  /** Its title, with what matched marked; the untitled word if it has none. */
  title: Marked;
  /** Where it is: its space, then each folder down to its own. */
  place: string;
  /** The words around the match, marked: worked out when a result is drawn. */
  snippet: () => Marked;
  /** A draft readers don't see, or a copy unpublished where it is. */
  draft: boolean;
  unpublished: boolean;
  /**
   * Found in the page's draft, which the result opens, as the web's search
   * does: a draft a discard left as the publication too, which `draft`
   * doesn't mark, as the server's word on that is for display only.
   */
  inDraft: boolean;
};

/** The words a result needs where a name is missing. */
export type FoundWords = { untitled: string; unreadableFolder: string };

/** The most results shown, as the web's search lists them. */
export const MOST_FOUND = 50;

/**
 * The pages of `index` that `query` finds, best first: each with its
 * title and the words around the match marked, and where it is. Names are
 * shown as the tree shows them (`shown`), and a folder whose name doesn't
 * open by the unreadable word.
 */
export function found(
  index: PageIndex,
  query: string,
  words: FoundWords,
  /**
   * Whether the page, at the version indexed, is this person's to see now:
   * what the server took away since the index was built isn't found.
   */
  allowed: (page: {
    spaceId: SpaceId;
    pageId: PageId;
    revisionId: string;
    draft: boolean;
    unpublished: boolean;
  }) => boolean = () => true,
): Found[] {
  // Those not allowed are left out before the most are taken, so none crowds one out.
  const hits = index
    .search(query, { limit: Math.max(index.size, MOST_FOUND) })
    .filter((hit) => allowed(hit.doc))
    .slice(0, MOST_FOUND);
  return hits.map((hit) => {
    const { doc } = hit;
    const title =
      hit.title.text.trim() === '' ? { text: words.untitled, highlights: [] } : safe(hit.title);
    return {
      spaceId: doc.spaceId,
      pageId: doc.pageId,
      title,
      place: doc.path
        .map((name) => (name === null ? words.unreadableFolder : shown(name)))
        .join(' / '),
      snippet: () => safe(hit.snippet()),
      draft: doc.draft && !doc.restored,
      unpublished: doc.unpublished,
      inDraft: doc.draft,
    };
  });
}

/**
 * `marked` as it can be shown (`shown`): a character it writes otherwise
 * moves what follows, so its marks go rather than mark the wrong text.
 */
function safe(marked: Marked): Marked {
  const text = shown(marked.text);
  return text === marked.text ? marked : { text, highlights: [] };
}

/**
 * `marked` as runs of text, each saying whether it matched: what a result
 * draws, bold where it matched.
 */
export function runs(marked: Marked): { text: string; match: boolean }[] {
  const out: { text: string; match: boolean }[] = [];
  let at = 0;
  for (const { start, end } of [...marked.highlights].sort((a, b) => a.start - b.start)) {
    if (start < at) continue;
    if (start > at) out.push({ text: marked.text.slice(at, start), match: false });
    out.push({ text: marked.text.slice(start, end), match: true });
    at = end;
  }
  if (at < marked.text.length) out.push({ text: marked.text.slice(at), match: false });
  return out;
}
