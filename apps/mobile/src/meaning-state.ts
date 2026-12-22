// What the phone's **Search by meaning** setting says (#1269), as the web's
// one line of it (`meaningSettingState`): what it needs, what it does, with
// what turning it on downloads, or how far indexing has got.
import type { Words } from './words';
import { filled } from './words';

/** How far the vectors have got: pages with vectors, of the pages the index holds. */
export type MeaningProgress = { pages: number; total: number };

/** The setting's line: `every` is Keep for offline on Every page, without which it isn't offered. */
export function meaningState(
  words: Pick<Words, 'meaning'>,
  { every, on, status }: { every: boolean; on: boolean; status: MeaningProgress | null },
): string {
  if (!every) return words.meaning.everyPage;
  if (!on) return words.meaning.doesDownload;
  const progress = meaningProgressText(words, status);
  if (progress) return progress;
  if (!status || status.total === 0) return words.meaning.does;
  return filled(words.meaning.indexed, { total: status.total.toLocaleString() });
}

/** "By meaning: 340 of 1,200 pages so far" while pages are left, else null. */
export function meaningProgressText(
  words: Pick<Words, 'meaning'>,
  status: MeaningProgress | null,
): string | null {
  if (!status || status.pages >= status.total) return null;
  return filled(words.meaning.progress, {
    done: status.pages.toLocaleString(),
    total: status.total.toLocaleString(),
  });
}
