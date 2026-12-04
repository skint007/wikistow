import { linkablePages, type LinkablePage, type SpaceId } from '@wikistow/client';
import { useQueries } from '@tanstack/react-query';
import { memo, useCallback, useMemo } from 'react';
import { MarkdownReading, type ReadingLinks } from '../comments/comment-text';
import { treeQuery } from '../data/queries';
import { useClient } from '../vault/store';
import { streamingMarkdown } from './streaming-markdown';

/** Wikilinks that go nowhere: each stays its text. */
export const NO_LINKS: ReadingLinks = { pages: null, selfId: '', spaceOf: () => undefined };

/**
 * Where an assistant's wikilinks go: the pages the person can open in the
 * spaces it works in, by title across them all, so a title two of them
 * share is as ambiguous as one twice in a space and stays text. Until every
 * space's tree is known, each link is its text, so a space whose tree can't
 * be read, or read again, leaves them all text rather than linking a title
 * it may share.
 */
export function useSpacesLinks(spaceIds: readonly SpaceId[]): ReadingLinks {
  const ctx = useClient();
  // One space can hold several of its folders.
  const key = [...new Set(spaceIds)].sort().join(' ');
  const spaces = useMemo(() => (key ? (key.split(' ') as SpaceId[]) : []), [key]);
  const combine = useCallback(
    (results: { data?: Tree | undefined; isError: boolean }[]) => combined(spaces, results),
    [spaces],
  );
  return useQueries({ queries: spaces.map((spaceId) => treeQuery(ctx, spaceId)), combine });
}

type Tree = Parameters<typeof linkablePages>[0];

function combined(
  spaceIds: readonly SpaceId[],
  results: { data?: Tree | undefined; isError: boolean }[],
): ReadingLinks {
  // Without one space's pages, a title only it has too would look unique; and
  // one that failed to load again may be out of date, so its pages count for none.
  if (spaceIds.length === 0 || results.some((result) => !result.data || result.isError)) {
    return NO_LINKS;
  }
  const pages: LinkablePage[] = [];
  const spaces = new Map<string, SpaceId>();
  results.forEach((result, index) => {
    for (const page of linkablePages(result.data!)) {
      pages.push(page);
      spaces.set(page.id, spaceIds[index]!);
    }
  });
  return { pages, selfId: '', spaceOf: (pageId) => spaces.get(pageId) };
}

/**
 * An assistant's reply (#879), in the page chat and the workshop: Markdown
 * read as a comment is, so nothing in it loads or runs, and links go
 * through the same check. While it streams in (`streaming`), what's left
 * open at its end reads as it will once the rest arrives. Code and tables
 * wider than the column scroll sideways in their own box. Memoized, so the
 * replies before one arriving aren't read again at each piece of it.
 */
export const ReplyText = memo(function ReplyText({
  text,
  streaming,
  links,
}: {
  text: string;
  streaming: boolean;
  links: ReadingLinks;
}) {
  return (
    <MarkdownReading
      text={streaming ? streamingMarkdown(text) : text}
      links={links}
      className="reply-text [&_:is(h1,h2,h3,h4,h5,h6)]:font-bold [&_blockquote]:border-s-2 [&_blockquote]:ps-3 [&_blockquote]:text-muted-foreground [&_h1]:text-base [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_td]:border [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:bg-muted [&_th]:px-2 [&_th]:py-1 [&_th]:text-start"
    />
  );
});
