import { searchOperations } from '@wikistow/client';
import type { PageId, SpaceId } from '@wikistow/contracts';
import { describe, expect, it } from 'vite-plus/test';
import { found, runs } from '../src/search.ts';

const WORDS = { untitled: 'Untitled', unreadableFolder: 'Unreadable folder' };

const page = (pageId: string, title: string, text: string, path: (string | null)[]) => ({
  doc: {
    spaceId: 'space-1' as SpaceId,
    pageId: pageId as PageId,
    revisionId: `rev-${pageId}` as never,
    parentId: null,
    folderIds: [],
    path,
    draft: false,
    unpublished: false,
  },
  content: { title, text },
});

function indexOf(...pages: ReturnType<typeof page>[]) {
  const index = new searchOperations.PageIndex();
  for (const { doc, content } of pages) index.addText(doc, content as never);
  return index;
}

describe('what the Search tab finds', () => {
  it('finds the pages with the words, with where they are and what matched', () => {
    const index = indexOf(
      page('a', 'Beds', 'Peas and beans in the north bed.', ['Home', 'Garden']),
      page('b', 'Kitchen', 'Nothing to see.', ['Home']),
    );
    const hits = found(index, 'peas', WORDS);
    expect(hits.map((hit) => hit.pageId)).toEqual(['a']);
    expect(hits[0]?.place).toBe('Home / Garden');
    const matched = runs(hits[0]!.snippet()).filter((run) => run.match);
    expect(matched.map((run) => run.text.toLowerCase())).toContain('peas');
  });

  it('names an untitled page and an unreadable folder in the person’s words', () => {
    const index = indexOf(page('c', '', 'Seed list', ['Home', null]));
    const [hit] = found(index, 'seed', WORDS);
    expect(hit?.title.text).toBe('Untitled');
    expect(hit?.place).toBe('Home / Unreadable folder');
  });

  it('marks nothing where a name shows a character otherwise, rather than mark the wrong text', () => {
    const index = indexOf(page('d', 'Peas‮ list', 'Text', ['Home']));
    const [hit] = found(index, 'peas', WORDS);
    expect(hit?.title.text).toContain('[U+202E]');
    expect(hit?.title.highlights).toEqual([]);
  });

  it('finds nothing the server took away since the index was built', () => {
    const index = indexOf(
      page('a', 'Beds', 'Peas', ['Home']),
      page('b', 'Peas notes', 'More', ['Home']),
    );
    const hits = found(index, 'peas', WORDS, (doc) => doc.pageId !== 'b');
    expect(hits.map((hit) => hit.pageId)).toEqual(['a']);
  });
});
