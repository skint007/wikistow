// What the Search tab finds: the pages this person can read, searched on
// the phone as the web searches them (the client library's `PageIndex`).
// Kept apart from the screen, so it runs in Node's tests.
import type { Marked, searchOperations } from '@wikistow/client';
import type { MeaningHit } from '@wikistow/client/meaning-search';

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
 * A page found by meaning, as a result shows it, as the web's search does:
 * no word marked, and the start of the passage that matched, or of the
 * page while its passages are another version's (`current`), cut to a
 * snippet by `snippetOf` (`passageSnippet`).
 */
export function foundByMeaning(
  { page, passage, current }: MeaningHit,
  words: FoundWords,
  snippetOf: (text: string, start: number) => string,
): Found {
  const { doc } = page;
  return {
    spaceId: doc.spaceId,
    pageId: doc.pageId,
    title:
      page.title.trim() === ''
        ? { text: words.untitled, highlights: [] }
        : { text: shown(page.title), highlights: [] },
    indexedTitle: page.title,
    place: doc.path
      .map((name) => (name === null ? words.unreadableFolder : shown(name)))
      .join(' / '),
    snippet: () => ({
      text: shown(snippetOf(page.text, current ? passage.start : 0)),
      highlights: [],
    }),
    draft: doc.draft && !doc.restored,
    unpublished: doc.unpublished,
    inDraft: doc.draft,
  };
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

/** The most a one-line snippet keeps before its first match. */
export const ONE_LINE_LEAD = 16;

/**
 * `marked`, a snippet, for one line of a result (#1503): from the start of
 * a word shortly before its first match, so the match shows on a phone's
 * narrow line, with `…` for the text left out. As it is with no match, or
 * one near its start.
 */
export function oneLine(marked: Marked, lead = ONE_LINE_LEAD): Marked {
  const first = Math.min(...marked.highlights.map(({ start }) => start));
  // Past an `…` the snippet starts with, which stays.
  const opening = marked.text.startsWith('…') ? 1 : 0;
  if (!Number.isFinite(first) || first - opening <= lead) return marked;
  let from = first - lead;
  // From the next word's start, where one starts before the match.
  const gap = marked.text.slice(from, first).search(/\s\S/u);
  if (gap >= 0) from += gap + 1;
  // Not inside a character written as two.
  if (/[\uDC00-\uDFFF]/u.test(marked.text.charAt(from))) from += 1;
  const shift = from - 1;
  return {
    text: `…${marked.text.slice(from)}`,
    highlights: marked.highlights
      .filter(({ start }) => start >= from)
      .map(({ start, end }) => ({ start: start - shift, end: end - shift })),
  };
}

/** The calls the Search tab's hints need, from the client library (#1268). */
export type HintsLibrary = {
  parseSearch: typeof import('@wikistow/client').parseSearch;
  searchTerms: typeof import('@wikistow/client').searchTerms;
  tagProperties: typeof import('@wikistow/client').tagProperties;
  searchFilter: typeof import('@wikistow/client').searchFilter;
  foldTerm: typeof import('@wikistow/client').foldTerm;
  toggleSearchFilter: typeof import('@wikistow/client').toggleSearchFilter;
  isTagFilter: typeof import('@wikistow/client').isTagFilter;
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
  return tagsIn(
    index.pages().flatMap(({ doc, properties }) => (allowed(doc) ? [properties] : [])),
    lib,
  )
    .slice(0, MOST_TAGS)
    .map(({ tag, query }) => ({ tag, query }));
}

/** A tag chip under the search field: its tag as shown, and whether the query filters by it. */
export type TagChip = { tag: string; on: boolean };

/**
 * The tag chips under the search field while `query` looks for something
 * (#1503): the tags it filters by, on, as written, every one, so each can
 * be taken out; then the tags of the pages it found (`results`), most used
 * first, as `tagShortcuts` orders them, filling up to `MOST_TAGS` chips. A chip toggles its filter in the query
 * (`toggleSearchFilter`).
 */
export function tagChips(
  index: PageIndex,
  results: readonly Pick<Found, 'spaceId' | 'pageId'>[],
  query: string,
  lib: Pick<
    HintsLibrary,
    'parseSearch' | 'tagProperties' | 'searchFilter' | 'foldTerm' | 'isTagFilter'
  >,
): TagChip[] {
  const chips: TagChip[] = [];
  const keys = new Set<string>();
  for (const { key, value } of lib.parseSearch(query).filters) {
    const tag = value.trim();
    const folded = tagKey(lib, tag);
    if (!lib.isTagFilter(key) || keys.has(folded) || shown(tag) !== tag) continue;
    keys.add(folded);
    chips.push({ tag, on: true });
  }
  const found = results.flatMap(({ spaceId, pageId }) => {
    const entry = index.page(spaceId, pageId);
    return entry ? [entry.properties] : [];
  });
  for (const { tag, key } of tagsIn(found, lib)) {
    if (chips.length >= Math.max(MOST_TAGS, keys.size)) break;
    if (!keys.has(key)) chips.push({ tag, on: false });
  }
  return chips;
}

/** A tag as search compares tags (`hasTag`): whatever its accents and case, without a `#`. */
const tagKey = (lib: Pick<HintsLibrary, 'foldTerm'>, tag: string) =>
  lib.foldTerm(tag.trim().replace(/^#/, ''));

/**
 * The tags of pages with `pages`' properties, most used first, then by
 * name, each once whatever its accents and case, as first written. A tag
 * is an item of the page's tags (`tagProperties`), or of a list in them,
 * as search finds it (`hasTag`); one no search can name, or that shows
 * otherwise (`shown`), is left out.
 */
function tagsIn(
  pages: Iterable<IndexedProperties>,
  lib: Pick<HintsLibrary, 'tagProperties' | 'searchFilter' | 'foldTerm'>,
): (TagShortcut & { key: string })[] {
  const tags = new Map<string, TagShortcut & { key: string; uses: number }>();
  for (const properties of pages) {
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
        const key = tagKey(lib, tag);
        if (here.has(key)) continue;
        here.add(key);
        const known = tags.get(key);
        if (known) known.uses += 1;
        else tags.set(key, { tag, query, key, uses: 1 });
      }
    }
  }
  return [...tags.values()]
    .sort((a, b) => b.uses - a.uses || a.tag.localeCompare(b.tag))
    .map(({ tag, query, key }) => ({ tag, query, key }));
}

type IndexedProperties = ReturnType<PageIndex['pages']>[number]['properties'];
