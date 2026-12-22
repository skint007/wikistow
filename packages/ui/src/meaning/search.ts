import { parseSearch, type SearchFilter, type searchOperations } from '@wikistow/client';
import {
  filtersInclude,
  MEANING_PAUSE_MS,
  meaningListed,
  meaningScan,
  meaningText,
  queueSource,
  type MeaningHit,
  type MeaningSource,
} from '@wikistow/client/meaning-search';
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { meaningProgress } from './meaning-index';
import { meaningIndexer, meaningReader, subscribeRunning } from './running';

export {
  closeEnough,
  cutFrom,
  MEANING_FLOOR,
  MEANING_GAP,
  MEANING_LIMIT,
  MEANING_PAUSE_MS,
  meaningText,
  MeaningReader,
  passageSnippet,
  queueSource,
  type Include,
  type MeaningSource,
  type ReaderWork,
} from '@wikistow/client/meaning-search';

// Search by meaning in the search dialog (ADR 0016, decision 6): what the
// client library finds (`MeaningReader`, `meaningScan`), with the hooks that
// run it as the dialog's query changes.
/**
 * Where this tab finds pages by meaning: the queue, if this tab runs it,
 * else the vectors kept; null while search by meaning isn't on here.
 */
export function useMeaningSource(): MeaningSource | null {
  const indexer = useSyncExternalStore(subscribeRunning, meaningIndexer);
  const reader = useSyncExternalStore(subscribeRunning, meaningReader);
  return indexer ? queueSource(indexer) : reader;
}

/** What the search dialog lists by meaning, and how far the vectors have got. */
export type MeaningResults = {
  /** The pages close enough in meaning, best first, none of them `listed`. */
  hits: MeaningHit[];
  /** "By meaning: 340 of 1,200 pages so far", while pages are left. */
  progress: string | null;
  /** The query has words enough to search by meaning (`meaningText`). */
  asks: boolean;
};

/**
 * Search `index` by meaning for `query` (ADR 0016, decision 6), or null
 * while search by meaning isn't on here. The worker and its model start
 * once the query searches pages, so not for commands. The query's words
 * are embedded once typing pauses (`MEANING_PAUSE_MS`), in the worker, so
 * typing never waits on it; until a new vector comes, the last stands,
 * unless the new one fails. Its filters narrow the pages as they narrow
 * word matches, and pages already `listed`, as `spaceId/pageId`, are left
 * out.
 */
export function useMeaningSearch(
  index: searchOperations.PageIndex | undefined,
  query: string,
  listed: readonly string[],
): MeaningResults | null {
  const source = useMeaningSource();
  const text = meaningText(query);
  const [asked, setAsked] = useState<{ source: MeaningSource; vector: Float32Array } | null>(null);
  const searchesPages = query.trim() !== '';
  useEffect(() => {
    if (searchesPages) source?.prepare();
  }, [source, searchesPages]);
  useEffect(() => {
    if (!source || text === null) {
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
    }, MEANING_PAUSE_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [source, text]);
  const follow = useCallback(
    (listener: () => void) => source?.subscribe(listener) ?? (() => {}),
    [source],
  );
  const snapshot = useSyncExternalStore(follow, () => source?.snapshot() ?? null);
  const vector = text !== null && asked?.source === source ? asked.vector : null;
  const filtersKey = JSON.stringify(parseSearch(query).filters);
  // The pages are scanned once for each vector, set of filters and change
  // to the vectors, not for the word matches, which change at almost every
  // key (`meaningScan`).
  const scan = useMemo(() => {
    if (!source || !index || !vector) return null;
    const include = filtersInclude(JSON.parse(filtersKey) as SearchFilter[]);
    return meaningScan(source, index, vector, include);
    // `snapshot` changes as the vectors do.
  }, [source, index, vector, filtersKey, snapshot]);
  const listedKey = listed.join('\n');
  const hits = useMemo(
    () => (scan ? meaningListed(scan, new Set(listedKey === '' ? [] : listedKey.split('\n'))) : []),
    [scan, listedKey],
  );
  const status = useMemo(
    () => (source && index ? source.status(index) : null),
    [source, index, snapshot],
  );
  if (!source) return null;
  return { hits, progress: meaningProgress(status), asks: text !== null };
}
