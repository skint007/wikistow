// How fast search by meaning runs on this phone (#1269), opened by the link
// `wikistow://checks/meaning` (docs/mobile.md#search-by-meaning): the model
// in its page, made to index about 200 pages of real text, cut and embedded
// as the queue cuts and embeds a person's pages, and then asked a query. The
// pages are the app's own changelog, cut into 200. The model is the one
// search by meaning downloaded from the person's server, so the check asks
// nobody else for it (ADR 0016, decision 3); only a development build, with
// none downloaded, fetches it from Hugging Face at its pinned revision, into
// the app's cache.
import { estimateTokens, meaningPassages, nearestPages, quantizeVector } from '@wikistow/client';
import { Embedder } from '@wikistow/client/meaning-search';
import { Directory, Paths } from 'expo-file-system';
import changelog from '../../../CHANGELOG.md';
import type { Report } from './checks';
import { checkPages } from './check-pages';
import { fromHuggingFace, ModelFiles } from './meaning-files';
import type { MeaningHost } from './meaning-host';

/** How many pages the check indexes. */
export const CHECK_PAGES = 200;

/** A few searches, each asked once the pages are indexed. */
const QUERIES = [
  'sharing a folder with someone else',
  'what happens to my changes when I am offline',
  'pictures in a page',
  'locking the vault after a while',
  'plugins on a phone',
];

const median = (values: readonly number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
};

const megabytes = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

/**
 * Index `CHECK_PAGES` pages and ask `QUERIES`, saying how long each step
 * took and how much memory the model's runtime held at most.
 */
export async function meaningSpeed(report: Report, host: MeaningHost, folder?: Directory) {
  const said = (error: unknown) => (error instanceof Error ? error.message : String(error));
  const own = new ModelFiles(fromHuggingFace);
  const checkFiles = new ModelFiles(
    fromHuggingFace,
    folder ?? new Directory(Paths.cache, 'meaning-check'),
  );
  if (!own.here && !__DEV__) {
    report('meaning FAILED: turn on Search by meaning under You first, which downloads the model');
    return;
  }
  const files = own.here ? own : checkFiles;
  host.files = () => files;
  const embedder = new Embedder({ keep: true, start: host.start, idleMs: 10 * 60_000 });
  try {
    let started = Date.now();
    const { downloaded } = await files.ensure();
    report(
      downloaded
        ? `meaning download ${megabytes(files.size)} in ${seconds(Date.now() - started)}`
        : `meaning files here already: ${megabytes(files.size)}`,
    );
    started = Date.now();
    await embedder.load();
    const loadMs = Date.now() - started;
    report(
      `meaning load ${loadMs} ms, ${host.handedMs} ms of it handing the page the files; runtime holds ${megabytes(host.heap)}`,
    );
    const pages = checkPages(changelog, CHECK_PAGES);
    const passageMs: number[] = [];
    const kept: (readonly {
      hash: string;
      start: number;
      vector: ReturnType<typeof quantizeVector>;
    }[])[] = [];
    let countMs = 0;
    const indexing = Date.now();
    for (const [at, page] of pages.entries()) {
      let begun = Date.now();
      const words = [
        ...new Set([...`${page.title}\n${page.text}`.matchAll(/\S+/g)].map(([word]) => word)),
      ];
      const counts = await embedder.count(words);
      countMs += Date.now() - begun;
      const counted = new Map(words.map((word, i) => [word, counts[i] ?? estimateTokens(word)]));
      const passages = meaningPassages(page, {
        countTokens: (word) => counted.get(word) ?? estimateTokens(word),
      });
      const made = [];
      for (const passage of passages) {
        begun = Date.now();
        const { vectors } = await embedder.embed('passage', [passage.text]);
        passageMs.push(Date.now() - begun);
        made.push({
          hash: passage.hash,
          start: passage.start,
          vector: quantizeVector(vectors[0]!),
        });
      }
      kept.push(made);
      if ((at + 1) % 50 === 0)
        report(`meaning ${at + 1} pages in ${seconds(Date.now() - indexing)}`);
    }
    const indexMs = Date.now() - indexing;
    const embedMs = passageMs.reduce((total, ms) => total + ms, 0);
    report(
      `meaning indexed ${pages.length} pages, ${passageMs.length} passages, in ${seconds(indexMs)}: ` +
        `a passage ${median(passageMs)} ms (median), ${Math.max(...passageMs)} ms at most; counting words ${seconds(countMs)}`,
    );
    // The queue rests half as long as each passage took (`REST_SHARE`), so a person's pages take longer.
    report(`meaning in the background, with its rests: about ${seconds(indexMs + embedMs * 0.5)}`);
    const queryMs: number[] = [];
    const scanMs: number[] = [];
    for (const query of QUERIES) {
      let begun = Date.now();
      const { vectors } = await embedder.embed('query', [query]);
      queryMs.push(Date.now() - begun);
      begun = Date.now();
      const found = nearestPages(
        vectors[0]!,
        kept.map((passages, i) => [i, passages] as const),
        5,
      );
      scanMs.push(Date.now() - begun);
      const best = found[0];
      report(
        `meaning "${query}": ${queryMs.at(-1)} ms, best ${best ? `${pages[best.key]?.title} (${best.score.toFixed(2)})` : 'none'}`,
      );
    }
    report(`meaning query ${median(queryMs)} ms (median), scanning ${median(scanMs)} ms`);
    report(`meaning runtime held ${megabytes(host.heap)} at most`);
  } catch (error) {
    report(`meaning FAILED: ${said(error)}`);
  } finally {
    embedder.stop();
    checkFiles.forget();
  }
}
