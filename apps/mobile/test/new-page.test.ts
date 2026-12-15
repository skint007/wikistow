import { fillTemplate, templatesIn } from '@wikistow/client';
import { describe, expect, it } from 'vite-plus/test';
import { nameOf, suggestedTitle, templatesOf } from '../src/new-page.ts';
import type { Tree } from '../src/pages.ts';

const library = { templatesIn, fillTemplate };

const folder = (id: string, name: string | null, parentId: string | null = null) => ({
  id,
  parentId,
  permissionVersion: 0,
  position: null,
  metadata:
    name === null
      ? null
      : {
          head: 'm1',
          opened: {
            kind: 'current',
            metadata: { format: { major: 1, minor: 0 }, name, extensions: {} },
          },
          region: { kind: 'owner' },
        },
});
const page = (
  id: string,
  title: string | null,
  parentId: string | null,
  heads: { draftHead?: string | null; publishedHead?: string | null } = { draftHead: `r-${id}` },
) => ({
  id,
  parentId,
  permissionVersion: 0,
  position: null,
  draftHead: heads.draftHead ?? null,
  publishedHead: heads.publishedHead ?? null,
  draftChanges: false,
  title,
  emoji: null,
});
const tree = (folders: object[], pages: object[]) =>
  ({ space: null, shares: [], folders, pages, agentActivity: null }) as unknown as Tree;

describe('templatesOf', () => {
  it('lists the pages in Templates folders as the web does, by their folders and title', () => {
    const found = templatesOf(
      tree(
        [folder('t', 'Templates'), folder('f', 'Family'), folder('ft', 'templates', 'f')],
        [
          page('a', 'Meeting', 't'),
          page('b', 'Recipe', 'ft'),
          page('c', 'Not one', null),
          page('d', null, 't'),
        ],
      ),
      library,
      'Untitled',
    );
    expect(found.map((each) => each.label)).toEqual(['Untitled', 'Meeting', 'Family › Recipe']);
    expect(found[1]).toMatchObject({ pageId: 'a', head: 'r-a' });
  });

  it('copies the publication for a reader, and leaves out what has no version to copy', () => {
    const found = templatesOf(
      tree(
        [folder('t', 'Templates')],
        [
          page('a', 'Read', 't', { draftHead: null, publishedHead: 'p-a' }),
          page('b', 'Unpublished copy', 't', { draftHead: null, publishedHead: null }),
        ],
      ),
      library,
      'Untitled',
    );
    expect(found).toEqual([{ pageId: 'a', label: 'Read', head: 'p-a' }]);
  });

  it('shows hidden characters in a template’s names', () => {
    const found = templatesOf(
      tree([folder('t', 'Templates')], [page('a', 'Me‮et', 't')]),
      library,
      'Untitled',
    );
    expect(found[0]?.label).toBe('Me[U+202E]et');
  });
});

describe('suggestedTitle', () => {
  const values = { me: 'Sam', asked: { client: 'Acme' }, now: new Date(2026, 11, 14) };

  it('fills in a title with variables', () => {
    expect(suggestedTitle(library, 'Notes for {{Client}}, {{me}}', values)).toBe(
      'Notes for Acme, Sam',
    );
  });

  it('suggests nothing for a title with no variables, as two pages of one title are ambiguous', () => {
    expect(suggestedTitle(library, 'Weekly review', values)).toBe('');
  });
});

describe('nameOf', () => {
  it('takes a name trimmed, and none for only spaces', () => {
    expect(nameOf('  Beds  ')).toBe('Beds');
    expect(nameOf('   ')).toBeNull();
    expect(nameOf('')).toBeNull();
  });
});
