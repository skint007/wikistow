import { describe, expect, it } from 'vite-plus/test';
import {
  sharedMarkdown,
  sharePlaces,
  sharedTitle,
  TITLE_LIMIT,
  type PlaceTree,
} from '../src/share.ts';

describe('what a share makes', () => {
  it('titles a page by its subject, its first line, or its first file', () => {
    expect(sharedTitle({ subject: 'Peas', text: 'https://x.example', fileNames: [] })).toBe('Peas');
    expect(sharedTitle({ subject: null, text: '\n Seed list \nmore', fileNames: [] })).toBe(
      'Seed list',
    );
    expect(sharedTitle({ subject: null, text: null, fileNames: ['bed.jpg'] })).toBe('bed');
    expect(sharedTitle({ subject: null, text: null, fileNames: [] })).toBe('');
    expect(sharedTitle({ subject: 'x'.repeat(200), text: null, fileNames: [] })).toHaveLength(
      TITLE_LIMIT,
    );
    // Never cut inside an emoji: the cut falls before it, whole.
    const cut = sharedTitle({ subject: `${'a'.repeat(78)}🌱🌱 more`, text: null, fileNames: [] });
    expect(cut).toBe(`${'a'.repeat(78)}🌱…`);
    expect(cut.isWellFormed()).toBe(true);
  });

  it('writes a link alone as a link, then each file, an image shown', () => {
    expect(sharedMarkdown('https://x.example/a b', [])).toBe('https://x.example/a b');
    expect(sharedMarkdown(' https://x.example/peas ', [])).toBe('<https://x.example/peas>');
    expect(
      sharedMarkdown('Look', [
        { id: 'a1' as never, name: 'bed [1].jpg', mediaType: 'image/jpeg' },
        { id: 'a2' as never, name: 'plan.pdf', mediaType: 'application/pdf' },
      ]),
    ).toBe('Look\n\n![bed \\[1\\].jpg](attachment:a1)\n\n[plan.pdf](attachment:a2)');
  });

  it('offers the places the person can make pages, by the share covering each', () => {
    const tree: PlaceTree = {
      space: { role: 'reader', name: 'Home' },
      shares: [
        { rootId: null, role: 'reader' },
        { rootId: 'f-garden', role: 'editor' },
      ],
      folders: [
        { id: 'f-garden' as never, parentId: null, name: 'Garden' },
        { id: 'f-seeds' as never, parentId: 'f-garden' as never, name: 'Seeds' },
        { id: 'f-lost' as never, parentId: 'f-garden' as never, name: null },
        { id: 'f-under' as never, parentId: 'f-lost' as never, name: 'Under' },
        { id: 'f-notes' as never, parentId: null, name: 'Notes' },
      ],
    };
    // A reader at the top and in Notes; an editor in Garden and below it,
    // but not under a folder whose name didn't open.
    expect(sharePlaces('s1' as never, tree).map((place) => place.path)).toEqual([
      ['Home', 'Garden'],
      ['Home', 'Garden', 'Seeds'],
    ]);
    // An editor of the space: its top too, whose name opened.
    const editor = { ...tree, space: { role: 'editor' as const, name: 'Home' }, shares: [] };
    expect(sharePlaces('s1' as never, editor).map((place) => place.folderId)).toEqual([
      null,
      'f-garden',
      'f-seeds',
      'f-notes',
    ]);
    // Its name failed its checks: no top, nor a path through it.
    expect(
      sharePlaces('s1' as never, { ...editor, space: { role: 'editor', name: null } }).map(
        (place) => place.path,
      ),
    ).toEqual([['Garden'], ['Garden', 'Seeds'], ['Notes']]);
    // Holding only a shared folder: paths start at it.
    const folderOnly: PlaceTree = {
      space: null,
      shares: [{ rootId: 'f-seeds', role: 'editor' }],
      folders: [{ id: 'f-seeds' as never, parentId: 'f-garden' as never, name: 'Seeds' }],
    };
    expect(sharePlaces('s1' as never, folderOnly)).toEqual([
      { spaceId: 's1', folderId: 'f-seeds', path: ['Seeds'] },
    ]);
  });
});
