import { splitFrontmatter } from './frontmatter.ts';

/**
 * What a page's headings' names are read from for the search index
 * (`indexHeadings` in `@wikistow/client/reader`, #1355): its body without
 * frontmatter, cut at a line's end once longer than `limit`, and whether it
 * was cut. Cheap to take as the index reads the page, so an index that reads
 * the names later holds only this, not the page's whole text.
 */
export type HeadingSource = { body: string; cut: boolean };

/** How much of a page's body its headings' names are read from: as much as the index keeps of its text. */
export const HEADING_SOURCE_LIMIT = 64 * 1024;

/** The part of `markdown` its headings' names are read from (`HeadingSource`). */
export function headingSource(markdown: string, limit = HEADING_SOURCE_LIMIT): HeadingSource {
  const { body } = splitFrontmatter(markdown);
  if (body.length <= limit) return { body, cut: false };
  return { body: body.slice(0, Math.max(body.lastIndexOf('\n', limit), 0)), cut: true };
}
