import { fillTemplate, templatesIn } from '@wikistow/client';
import { describe, expect, it } from 'vite-plus/test';
import { madeRoutes, nameOf, suggestedTitle, takenSince, templatesOf } from '../src/new-page.ts';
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
    expect(found[1]).toMatchObject({ pageId: 'a', head: 'r-a', draft: true });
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
    expect(found).toEqual([{ pageId: 'a', label: 'Read', head: 'p-a', draft: false }]);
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

describe('madeRoutes', () => {
  const page = { kind: 'page', spaceId: 's1', pageId: 'p1', name: 'Plan' } as const;
  it('opens a page made with its editor over its draft, over what the tab shows', () => {
    const shown = [
      { key: 'Places-1', name: 'Places' },
      { key: 'Tree-2', name: 'Tree' },
    ];
    expect(madeRoutes(shown, page as never, 'Plan')).toEqual([
      ...shown,
      {
        name: 'Page',
        params: { spaceId: 's1', pageId: 'p1', title: 'Plan', emoji: null, view: 'draft' },
      },
      { name: 'Edit', params: { spaceId: 's1', pageId: 'p1' } },
    ]);
  });
  it('starts from the spaces where the tab shows nothing yet', () => {
    expect(madeRoutes(undefined, page as never, 'Plan')[0]).toEqual({ name: 'Places' });
    expect(madeRoutes([], page as never, 'Plan')).toHaveLength(3);
  });
  it('opens a folder made in its tree', () => {
    const folder = { kind: 'folder', spaceId: 's1', folderId: 'f1', name: 'Notes' } as const;
    expect(madeRoutes(undefined, folder as never, 'Notes')).toEqual([
      { name: 'Places' },
      { name: 'Tree', params: { spaceId: 's1', folderId: 'f1', title: 'Notes' } },
    ]);
  });
});

describe('takenSince', () => {
  const reader = { kind: 'version', asked: 5, audience: 'published', role: 'reader' } as const;
  const editor = { kind: 'version', asked: 5, audience: 'draft', role: 'editor' } as const;
  it('hides nothing taken before it was read', () => {
    expect(takenSince(undefined, editor)).toBe(false);
    expect(takenSince({ at: 4, refused: true }, editor)).toBe(false);
  });
  it('hides what was read once the server refused it since', () => {
    expect(takenSince({ at: 6, refused: true }, reader)).toBe(true);
  });
  it('hides a draft once the person reads only the publication', () => {
    expect(takenSince({ at: 6, refused: false }, editor)).toBe(true);
  });
  it("keeps a reader's publication when the server only says again that they read it", () => {
    expect(takenSince({ at: 6, refused: false }, reader)).toBe(false);
  });
});
