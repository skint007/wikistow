// How the reader reads a page body, up to the tree it turns into HTML. No
// React here: the reader's worker (`packages/ui/src/page/markdown.worker.ts`)
// loads this.
import {
  highlightFromMarkdown,
  highlightSyntax,
  highlightToMarkdown,
  markdownNodes,
  markdownText,
  mathFromMarkdownExtension,
  mathSyntax,
  mathToMarkdownExtension,
  parseMarkdown,
  splitFrontmatter,
  wikilinkFromMarkdown,
  wikilinkSyntax,
  wikilinkToMarkdown,
} from '../markdown/index.ts';
import type { Root, RootContent } from 'mdast';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import type {} from 'remark-stringify';
import { unified, type PluggableList, type Processor } from 'unified';
import { remarkAlerts } from './alerts.ts';
import { headingIds } from './heading-ids.ts';

/** A remark plugin: reads `[[…]]` and `![[…]]` as wikilink nodes, and writes them back verbatim. */
export function remarkWikilinks(this: Processor) {
  const data = this.data();
  (data.micromarkExtensions ??= []).push(wikilinkSyntax);
  (data.fromMarkdownExtensions ??= []).push(wikilinkFromMarkdown);
  (data.toMarkdownExtensions ??= []).push(wikilinkToMarkdown);
}

/**
 * A remark plugin: reads math (`$$` blocks, `$…$` inline) as `math` and
 * `inlineMath` nodes, and writes them back (`mathSyntax`).
 */
export function remarkMath(this: Processor) {
  const data = this.data();
  (data.micromarkExtensions ??= []).push(mathSyntax);
  (data.fromMarkdownExtensions ??= []).push(mathFromMarkdownExtension);
  (data.toMarkdownExtensions ??= []).push(mathToMarkdownExtension);
}

/**
 * A remark plugin: reads highlights (`==text==`) and the theme's colours in
 * HTML (`<span data-color="red">`, `<mark data-color="red">`), and writes
 * them back as written (`highlightSyntax`).
 */
export function remarkHighlights(this: Processor) {
  const data = this.data();
  (data.micromarkExtensions ??= []).push(highlightSyntax);
  (data.fromMarkdownExtensions ??= []).push(highlightFromMarkdown);
  (data.toMarkdownExtensions ??= []).push(highlightToMarkdown);
}

/**
 * How a syntax beyond GitHub's is read: the remark plugins that read it
 * into `type` nodes. Its entry in `markdownSyntaxes`
 * (`packages/ui/src/registries.tsx`) adds
 * how each view shows them.
 */
export type SyntaxReading = { type: RootContent['type']; remarkPlugins: PluggableList };

export const wikilinkReading = {
  type: 'wikilink',
  remarkPlugins: [remarkWikilinks],
} satisfies SyntaxReading;

/** Math blocks (`$$`), read with inline math by one plugin. */
export const mathReading = { type: 'math', remarkPlugins: [remarkMath] } satisfies SyntaxReading;

/** Inline math (`$…$`), which `mathReading`'s plugin reads. */
export const inlineMathReading = {
  type: 'inlineMath',
  remarkPlugins: [],
} satisfies SyntaxReading;

/** Highlights (`==text==`), read with the theme's colours by one plugin. */
export const highlightReading = {
  type: 'highlight',
  remarkPlugins: [remarkHighlights],
} satisfies SyntaxReading;

/** A highlight in a theme colour (`<mark data-color>`), which `highlightReading`'s plugin reads. */
export const colorHighlightReading = {
  type: 'colorHighlight',
  remarkPlugins: [],
} satisfies SyntaxReading;

/** Text in a theme colour (`<span data-color>`), which `highlightReading`'s plugin reads. */
export const textColorReading = { type: 'textColor', remarkPlugins: [] } satisfies SyntaxReading;

/** Every syntax a page body is read with beyond GitHub's, each registered in `markdownSyntaxes`. */
export const syntaxReadings: readonly SyntaxReading[] = [
  wikilinkReading,
  mathReading,
  inlineMathReading,
  highlightReading,
  colorHighlightReading,
  textColorReading,
];

/**
 * Remark plugins every page body is read with, in order: GitHub's syntax
 * and its alerts, the others (`syntaxReadings`), then heading ids. The page
 * renders raw HTML (`pageHtml`).
 */
const markdownExtensions: PluggableList = [
  remarkGfm,
  remarkAlerts,
  ...syntaxReadings.flatMap((syntax) => syntax.remarkPlugins),
  headingIds,
];

/**
 * A page body, frontmatter split off, read as the reader reads it: the
 * Markdown tree its plugins leave, which the page turns into HTML. This is
 * the part whose time grows faster than the body (#47).
 */
export function readBody(body: string): Root {
  const processor = unified().use(remarkParse).use(markdownExtensions);
  const tree = processor.parse(body);
  // Each plugin changes the tree in place; none returns another.
  processor.runSync(tree);
  return tree;
}

/** The text of each heading of a page's Markdown, in order, outside its frontmatter and code. */
export function headingTexts(markdown: string): string[] {
  const texts: string[] = [];
  for (const node of markdownNodes(parseMarkdown(splitFrontmatter(markdown).body))) {
    if (node.type === 'heading') texts.push(markdownText(node).trim());
  }
  return texts;
}

/**
 * The names of a page's headings as `headingTexts` gives them, which is
 * what `headingId` names and a link to one names, for the search index to
 * keep (`readHeadings` in `indexSpaces`, #1355). Only the first `limit`
 * characters of the body are read, cut at a line's end, so a page of any
 * size is read in bounded time: a heading past them isn't there, and one
 * whose setext underline is past them isn't one. The cut only leaves
 * headings out: one before it is read as in the whole page, as a
 * heading's block ends on its own line, but for a link or footnote a
 * definition past the cut could make of its brackets, so a page cut
 * leaves out its headings written with a bracket.
 */
export function indexHeadings(markdown: string, limit = INDEX_HEADINGS_LIMIT): string[] {
  const { body } = splitFrontmatter(markdown);
  const cut = body.length > limit;
  const read = cut ? body.slice(0, Math.max(body.lastIndexOf('\n', limit), 0)) : body;
  const texts: string[] = [];
  for (const node of markdownNodes(parseMarkdown(read))) {
    if (node.type !== 'heading') continue;
    // A definition past the cut could make a bracket in it a link or a
    // footnote, which reads otherwise: such a heading is left out.
    const { start, end } = node.position ?? {};
    if (cut && read.slice(start?.offset ?? 0, end?.offset ?? read.length).includes('[')) continue;
    texts.push(markdownText(node).trim());
  }
  return texts;
}

/** How much of a page's body `indexHeadings` reads: as much as the index keeps of its text. */
const INDEX_HEADINGS_LIMIT = 64 * 1024;

/**
 * A comment's text, read as the reader reads a page but with only GitHub's
 * syntax and wikilinks (ADR 0014, decision 4): no raw HTML, math, alerts
 * or heading ids. What the tree holds is drawn plainly; nothing in it
 * loads or runs.
 */
export function readComment(text: string): Root {
  const processor = unified().use(remarkParse).use([remarkGfm, remarkWikilinks]);
  const tree = processor.parse(text);
  processor.runSync(tree);
  return tree;
}
