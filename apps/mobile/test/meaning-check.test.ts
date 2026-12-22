import { describe, expect, it } from 'vite-plus/test';
import { checkPages } from '../src/check-pages';

describe('the pages the speed check of search by meaning indexes', () => {
  const lines = Array.from({ length: 1000 }, (_, at) =>
    at % 50 === 0 ? `## Release ${at}` : `- Line ${at} ${'word '.repeat(at % 7)}`,
  );
  const text = lines.join('\n');

  it('cuts the text into as many pages as asked, at the ends of lines, none lost', () => {
    const pages = checkPages(text, 200);
    expect(pages).toHaveLength(200);
    expect(pages.map((page) => page.text).join('\n')).toBe(text);
    expect(pages.every((page) => page.text !== '' && !page.text.startsWith('\n'))).toBe(true);
    expect(pages[0]?.title).toBe('Changes, part 1');
  });

  it('says where each heading starts in its page', () => {
    for (const page of checkPages(text, 30)) {
      for (const at of page.headings) expect(page.text.slice(at, at + 3)).toBe('## ');
      expect(page.headings).toHaveLength(page.text.match(/^## /gm)?.length ?? 0);
    }
  });
});
