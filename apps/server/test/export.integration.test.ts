import {
  exportOperations,
  pageOperations as pages,
  linkKey,
  linkSpans,
  LINKS_NAMESPACE,
  newId,
  type LinkSpans,
} from '@wikistow/client';
import { PageId } from '@wikistow/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';
import { personWithVault } from './support/content.ts';
import { createTestApp, type TestApp } from './support/harness.ts';
import { ABOVE, library } from './support/sharing.ts';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.drop());

describe('a page whose links can’t be read', () => {
  it('is exported as written, and the others as usual', async () => {
    const alice = await personWithVault(t);
    const lib = await library(alice);
    await pages.editDraft(alice.ctx, lib.page, { markdown: 'See [[private]].' });
    const path = `${ABOVE}/Shared/Plan.md`;
    const plan = async (read?: (markdown: string) => Promise<LinkSpans>) => {
      const files = new Map<string, string>();
      const { unread } = await exportOperations.exportMarkdown(alice.ctx, {
        scope: { spaceId: lib.spaceId },
        ...(read ? { read } : {}),
        write: (entry) => {
          if (entry.kind === 'file') files.set(entry.path, new TextDecoder().decode(entry.bytes));
        },
      });
      return { markdown: files.get(path), unread: unread.map((page) => page.path) };
    };
    // Read, the link names the page's file.
    expect(await plan()).toEqual({ markdown: 'See [[Private]].', unread: [] });
    // Too slow, say: none of its links is rewritten, and the summary says so.
    expect(await plan(() => Promise.reject(new Error('Too slow')))).toEqual({
      markdown: 'See [[private]].',
      unread: [path],
    });
    // Read, but its rewrite too slow to check: as written, not half rewritten.
    const once = async (markdown: string) => {
      if (markdown !== 'See [[private]].') throw new Error('Too slow');
      return linkSpans(markdown);
    };
    expect(await plan(once)).toEqual({ markdown: 'See [[private]].', unread: [path] });
  }, 60_000);
});

describe('one page exported alone', () => {
  it('is written at the top, with only itself opened, so its links stay as written', async () => {
    const alice = await personWithVault(t);
    const lib = await library(alice);
    await pages.editDraft(alice.ctx, lib.page, { markdown: 'See [[private]] and [[#Top]].' });
    const run = async (links: 'wiki' | 'markdown') => {
      const entries: string[] = [];
      const files = new Map<string, string>();
      const progress: string[] = [];
      const summary = await exportOperations.exportMarkdown(alice.ctx, {
        scope: { spaceId: lib.spaceId, pageId: lib.page.pageId },
        links,
        onProgress: ({ phase, done, total }) => progress.push(`${phase} ${done}/${total}`),
        write: (entry) => {
          entries.push(entry.path);
          if (entry.kind === 'file') files.set(entry.path, new TextDecoder().decode(entry.bytes));
        },
      });
      return { entries, files, summary, progress };
    };
    const wiki = await run('wiki');
    expect(wiki.entries).toEqual(['Plan.md']);
    expect(wiki.files.get('Plan.md')).toBe('See [[private]] and [[#Top]].');
    expect(wiki.summary.pages.map((page) => page.path)).toEqual(['Plan.md']);
    expect(wiki.summary.skipped).toEqual([]);
    // Only the page itself is opened, however many the space has.
    expect(wiki.progress).toContain('pages 1/1');
    // A link to another page stays a wikilink, and says so; one to its own heading doesn't.
    const markdown = await run('markdown');
    expect(markdown.files.get('Plan.md')).toBe('See [[private]] and [Top](#top).');
    expect(markdown.summary.wikilinks).toBe(1);
    // Its table naming another page of its title keeps the link to that page, as written.
    const other = await pages.createPage(alice.ctx, {
      spaceId: lib.spaceId,
      parentId: lib.above,
      title: 'Plan',
    });
    await pages.editDraft(alice.ctx, lib.page, {
      markdown: 'See [[Plan]].',
      extensions: {
        [LINKS_NAMESPACE]: {
          format: 1,
          links: [{ key: linkKey({ target: 'Plan' }), pageId: other }],
        },
      },
    });
    const tabled = await run('markdown');
    expect(tabled.files.get('Plan.md')).toBe('See [[Plan]].');
    expect(tabled.summary.wikilinks).toBe(1);
    // A page not in the space is refused, as a folder is.
    await expect(
      exportOperations.exportMarkdown(alice.ctx, {
        scope: { spaceId: lib.spaceId, pageId: newId(PageId) },
        write: () => {},
      }),
    ).rejects.toMatchObject({ status: 404 });
  }, 60_000);
});
