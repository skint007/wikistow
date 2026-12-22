// What Search lists by meaning (#1269), as the web's search dialog does
// (`useMeaningSearch`): the query embedded once typing pauses, the pages
// nearest it by their best passage, narrowed by the query's filters and by
// what Search may show, and those it lists by their words left out.
import type { searchOperations } from '@wikistow/client';
import type { MeaningSource } from '@wikistow/client/meaning-search';
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { PhoneMeaning } from '../meaning';
import { meaningProgressText } from '../meaning-state';
import { foundByMeaning, type Allowed, type Found, type FoundWords } from '../search';
import type { Words } from '../words';

/** What Search lists by meaning, and how far the vectors have got. */
export type MeaningResults = {
  /** The pages close enough in meaning, best first, none of them listed by their words. */
  hits: Found[];
  /** "By meaning: 340 of 1,200 pages so far", while pages are left and the query asks. */
  progress: string | null;
};

const NONE: MeaningResults = { hits: [], progress: null };
const noMeaning = (_listener: () => void) => () => {};

/**
 * Search `index` by meaning for `query`, where search by meaning runs, of
 * the pages `allowed` lets Search show, leaving out those `listed`
 * (`spaceId/pageId`). The model starts once the query searches pages; the
 * words are embedded once typing pauses, so typing never waits on it.
 */
export function useMeaningResults(
  meaning: PhoneMeaning | undefined,
  index: searchOperations.PageIndex | null,
  query: string,
  listed: readonly string[],
  /** What Search may show now: asked afresh for each scan. */
  allowed: () => Allowed,
  words: Pick<Words, 'meaning'> & { pages: FoundWords },
): MeaningResults {
  const source = useSyncExternalStore(
    meaning?.subscribe ?? noMeaning,
    () => meaning?.source() ?? null,
  );
  const library = meaning?.library() ?? null;
  const text = library?.meaningText(query) ?? null;
  const [asked, setAsked] = useState<{ source: MeaningSource; vector: Float32Array } | null>(null);
  const searchesPages = query.trim() !== '';
  useEffect(() => {
    if (searchesPages) source?.prepare();
  }, [source, searchesPages]);
  useEffect(() => {
    if (!source || !library || text === null) {
      setAsked(null);
      return;
    }
    let current = true;
    const timer = setTimeout(() => {
      source.query(text).then(
        (vector) => {
          if (current) setAsked({ source, vector });
        },
        // The model couldn't load, or stopped: words alone, with no other query's vector standing.
        () => {
          if (current) setAsked(null);
        },
      );
    }, library.MEANING_PAUSE_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [source, library, text]);
  const follow = useCallback(
    (listener: () => void) => source?.subscribe(listener) ?? (() => {}),
    [source],
  );
  const snapshot = useSyncExternalStore(follow, () => source?.snapshot() ?? null);
  const vector = text !== null && asked?.source === source ? asked.vector : null;
  const filtersKey = library ? JSON.stringify(library.meaningFilters(query)) : '';
  // Scanned once for each vector, set of filters, change to the vectors and
  // to what may be shown, not for each change to the word matches (`meaningScan`).
  const scan = useMemo(() => {
    if (!source || !library || !index || !vector) return null;
    const filters = library.filtersInclude(
      JSON.parse(filtersKey) as ReturnType<typeof library.meaningFilters>,
    );
    const shows = allowed();
    return library.meaningScan(source, index, vector, (entry) => filters(entry) && shows(entry));
    // `snapshot` changes as the vectors do.
  }, [source, library, index, vector, filtersKey, allowed, snapshot]);
  const listedKey = listed.join('\n');
  // Listed again for each query as typed, as word matches are found, each
  // checked against what Search may show now: the scan's check is as of its
  // vector, and the keeper may take a page away before the next one.
  const hits = useMemo(() => {
    if (!scan || !library) return [];
    const shown = new Set(listedKey === '' ? [] : listedKey.split('\n'));
    const shows = allowed();
    const current = (wanted: number) => scan(wanted).filter((hit) => shows(hit.page.doc));
    return library
      .meaningListed(current, shown)
      .map((hit) => foundByMeaning(hit, words.pages, library.passageSnippet));
    // `query`: each as typed, though its words and vector stay the same.
  }, [scan, library, listedKey, words.pages, allowed, query]);
  const status = useMemo(
    () => (source && index ? source.status(index) : null),
    [source, index, snapshot],
  );
  if (!source || !library) return NONE;
  return { hits, progress: text === null ? null : meaningProgressText(words, status) };
}
