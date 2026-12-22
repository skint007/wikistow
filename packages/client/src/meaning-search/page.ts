// What the phone says to its hidden page that runs the model (#1269,
// `apps/mobile-editor/src/meaning-page.ts`), and what the page answers: the
// embedding worker's requests and answers (`EmbedRequest`, `EmbedAnswer`),
// as text, with the model's files handed in parts first, since the page
// fetches nothing.
import type { EmbedAnswer, EmbedRequest } from './embedder';

/** One of the files the page is handed before it loads the model. */
export type PageFile = 'model' | 'tokenizer';

/** What the app tells the page. */
export type PageAsk =
  /**
   * A part of a file, in base64url, at `at` bytes into it, of `size` bytes
   * in all; the parts come in order, and `last` ends the file.
   */
  | { op: 'file'; file: PageFile; part: string; at: number; size: number; last: boolean }
  | EmbedRequest;

/**
 * What the page tells the app: that it has started, or why it couldn't, or
 * an answer, with each vector's bytes in base64url. Each answer says how much
 * memory the runtime holds then (`heap`, in bytes), for the checks.
 */
export type PageSaid =
  | { op: 'ready' }
  | { op: 'broken'; message: string }
  | ((
      | Exclude<EmbedAnswer, { op: 'embed' }>
      | { id: number; op: 'embed'; vectors: string[]; tokens: number[] }
    ) & { heap?: number | undefined });

/** The bytes in each part a file is handed in: a whole number of base64's three. */
export const PAGE_PART_BYTES = 3 * 1024 * 1024;
