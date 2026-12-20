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
  /** Its title as the index holds it, empty if it has none: what a plugin is given, as on the web. */
  indexedTitle: string;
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

/** Whether a page, at the version indexed, is this person's to see now. */
export type Allowed = (page: {
  spaceId: SpaceId;
  pageId: PageId;
  revisionId: string;
  draft: boolean;
  unpublished: boolean;
}) => boolean;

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
  allowed: Allowed = () => true,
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
      indexedTitle: hit.title.text,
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

/** The calls the Search tab's hints need, from the client library (#1268). */
export type HintsLibrary = {
  parseSearch: typeof import('@wikistow/client').parseSearch;
  searchTerms: typeof import('@wikistow/client').searchTerms;
  tagProperties: typeof import('@wikistow/client').tagProperties;
  searchFilter: typeof import('@wikistow/client').searchFilter;
  foldTerm: typeof import('@wikistow/client').foldTerm;
};

/**
 * Whether `query` has something to look for, as the web's `looksFor`
 * says: not yet while it is empty, or a filter is half typed (`tag:`), so
 * the hints show instead of "No pages match".
 */
export function looksFor(query: string, lib: Pick<HintsLibrary, 'parseSearch' | 'searchTerms'>) {
  const { words, filters } = lib.parseSearch(query);
  return filters.length > 0 || lib.searchTerms(words).length > 0;
}

/** A tag the Search tab offers before anything is typed: its name as shown, and its search. */
export type TagShortcut = { tag: string; query: string };

/** The most tags offered. */
export const MOST_TAGS = 12;

/**
 * The tags on the pages of `index` that are this person's to see now
 * (`allowed`), most used first, then by name, each once whatever its accents and case,
 * as first written: what the Search tab offers before anything is typed,
 * each opening its search (`tag:soup`), as a tag on a page does. A tag is
 * an item of the page's tags (`tagProperties`), or of a list in
 * them, as search finds it (`hasTag`); one no search can name, or that
 * shows otherwise (`shown`), isn't offered.
 */
export function tagShortcuts(
  index: PageIndex,
  lib: Pick<HintsLibrary, 'tagProperties' | 'searchFilter' | 'foldTerm'>,
  allowed: Allowed = () => true,
): TagShortcut[] {
  const tags = new Map<string, TagShortcut & { uses: number }>();
  for (const { doc, properties } of index.pages()) {
    if (!allowed(doc)) continue;
    // Each tag counts once a page, however often the page has it.
    const here = new Set<string>();
    for (const { value } of lib.tagProperties(properties)) {
      // As search reads them (`hasTag`): a list's items, and those of a list in it.
      const items = Array.isArray(value)
        ? value.flatMap((item) => (Array.isArray(item) ? item : [item]))
        : [value];
      for (const item of items) {
        if (item === null || item === undefined) continue;
        const tag = String(item).trim();
        const query = lib.searchFilter('tag', tag);
        if (query === null || shown(tag) !== tag) continue;
        // As search compares tags (`hasTag`): whatever their accents and case, without a `#`.
        const key = lib.foldTerm(tag.replace(/^#/, ''));
        if (here.has(key)) continue;
        here.add(key);
        const known = tags.get(key);
        if (known) known.uses += 1;
        else tags.set(key, { tag, query, uses: 1 });
      }
    }
  }
  return [...tags.values()]
    .sort((a, b) => b.uses - a.uses || a.tag.localeCompare(b.tag))
    .slice(0, MOST_TAGS)
    .map(({ tag, query }) => ({ tag, query }));
}
