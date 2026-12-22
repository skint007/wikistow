// The pages the speed check of search by meaning indexes (`meaning-check.ts`).

/**
 * `text` cut into `count` pages of about the same length, each at the end
 * of a line, titled by number, with where its Markdown headings start.
 */
export function checkPages(text: string, count: number) {
  const pages: { title: string; text: string; headings: number[] }[] = [];
  let from = 0;
  for (let at = 1; at <= count && from < text.length; at++) {
    const target = Math.round((text.length * at) / count);
    const line = at === count ? -1 : text.indexOf('\n', Math.max(target, from + 1));
    const to = line === -1 ? text.length : line;
    const body = text.slice(from, to).replace(/^\n/, '');
    const headings: number[] = [];
    for (const heading of body.matchAll(/^#{1,6} /gm)) headings.push(heading.index);
    pages.push({ title: `Changes, part ${at}`, text: body, headings });
    from = to;
  }
  return pages;
}
