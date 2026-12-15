import { CryptoError, PageTooLarge } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import type { SpaceId } from '@wikistow/contracts';
import { describe, expect, it } from 'vite-plus/test';
import type { Tree } from '../src/pages.ts';
import {
  endMessage,
  holdingsOf,
  listedCopies,
  placeLabel,
  placesOf,
  publicationMessage,
  publishPlaces,
  publishSpaces,
  readsAs,
  versionShown,
  type ListedCopy,
} from '../src/publish-elsewhere.ts';
import { wordsFor } from '../src/words.ts';

const words = wordsFor('en');
/** Text without the isolates around each name, to compare as read. */
const bare = (text: string) => text.replace(/[\u2068\u2069]/g, '');
const named = (name: string) =>
  ({
    head: 'm1',
    opened: { kind: 'current', metadata: { format: { major: 1, minor: 0 }, name, extensions: {} } },
    region: { kind: 'owner' },
  }) as never;
const id = (text: string) => text as SpaceId;

describe('publishSpaces', () => {
  it('offers every other space by name, a folder-only one once, in name order', () => {
    const offered = publishSpaces(
      [
        { id: id('home'), role: 'owner', metadata: named('Home') },
        { id: id('work'), role: 'editor', metadata: named('Work') },
        { id: id('lost'), role: 'owner', metadata: null },
      ],
      [
        { share: { spaceId: id('work'), rootId: 'f1' }, role: 'editor', root: named('Shared') },
        { share: { spaceId: id('club'), rootId: 'f2' }, role: 'reader', root: named('Club notes') },
      ],
      id('home'),
    );
    expect(offered).toEqual([
      { spaceId: 'club', name: 'Club notes', folderOnly: true },
      { spaceId: 'work', name: 'Work', folderOnly: false },
    ]);
  });
});

const folder = (folderId: string, name: string | null, parentId: string | null = null) => ({
  id: folderId,
  parentId,
  permissionVersion: 0,
  position: null,
  metadata: name === null ? null : named(name),
});
type Role = 'reader' | 'editor' | 'owner';
const tree = ({
  role = 'editor' as Role | null,
  canPublish = true,
  spaceName = 'Work' as string | null,
  shares = [] as { shareId: string; rootId: string | null; role: Role; canPublish: boolean }[],
  folders = [] as ReturnType<typeof folder>[],
}) =>
  ({
    space:
      role === null
        ? null
        : {
            id: 's2',
            role,
            canPublish,
            permissionVersion: 0,
            metadata: spaceName === null ? null : named(spaceName),
          },
    shares: shares.map((share) => ({ spaceId: 's2', ...share })),
    folders,
    pages: [],
  }) as unknown as Tree;

describe('publishPlaces', () => {
  it('offers the top and every named folder where the person can publish, in path order', () => {
    const places = publishPlaces(
      tree({
        folders: [folder('b', 'Notes'), folder('a', 'Archive'), folder('c', 'Old', 'a')],
      }),
      words.pageCopies.unreadableFolder,
    );
    expect(places.map((place) => place.path)).toEqual([
      [],
      ['Archive'],
      ['Archive', 'Old'],
      ['Notes'],
    ]);
    expect(bare(placeLabel(words, places[0]!, 'Work'))).toBe('Top of Work');
    expect(bare(placeLabel(words, places[2]!, 'Work'))).toBe('Archive › Old');
  });

  it('leaves out where a share or the space doesn’t let them publish', () => {
    const places = publishPlaces(
      tree({
        canPublish: false,
        shares: [
          { shareId: 'h1', rootId: 'a', role: 'editor', canPublish: true },
          { shareId: 'h2', rootId: 'b', role: 'reader', canPublish: true },
        ],
        folders: [folder('a', 'Team'), folder('b', 'Read only'), folder('c', 'Loose')],
      }),
      words.pageCopies.unreadableFolder,
    );
    expect(places.map((place) => place.parentId)).toEqual(['a']);
  });

  it('never offers a folder whose name didn’t open, nor the top of a space whose name didn’t', () => {
    const places = publishPlaces(
      tree({ spaceName: null, folders: [folder('a', null), folder('b', 'Inside', 'a')] }),
      words.pageCopies.unreadableFolder,
    );
    expect(places).toEqual([{ parentId: 'b', path: ['Unreadable folder', 'Inside'] }]);
  });
});

const live = (spaceId: string, spaceName: string | null, path: (string | null)[] = []) =>
  ({
    spaceId: id(spaceId),
    spaceName,
    copy: { state: 'live', pageId: 'p9', path },
  }) as ListedCopy;
const blocked = (spaceId: string, spaceName: string | null = null) =>
  ({ spaceId: id(spaceId), spaceName, copy: { state: 'blocked' } }) as ListedCopy;

describe('placesOf', () => {
  it('names each copy by the names this phone can read, in its words', () => {
    const shared = [
      { share: { spaceId: id('s3'), rootId: 'f1' }, role: 'editor' as const, root: named('Club') },
    ];
    const places = placesOf(
      words,
      [live('s2', 'Work', ['Notes']), blocked('s3'), blocked('s4')],
      holdingsOf([], shared),
    );
    expect(bare(readsAs(places.get(id('s2'))!.steps))).toBe('Work › Notes');
    expect(bare(readsAs(places.get(id('s3'))!.steps))).toBe(
      'The space holding Club (a folder shared with you)',
    );
    expect(bare(places.get(id('s4'))!.inSentence)).toBe('another space');
  });

  it('tells apart places that read alike only once numbered, as they read', () => {
    const places = placesOf(
      words,
      [live('s2', 'Work'), live('s3', 'Work'), live('s5', 'Work (2)')],
      holdingsOf([], []),
    );
    const read = ['s2', 's3', 's5'].map((spaceId) => bare(readsAs(places.get(id(spaceId))!.steps)));
    expect(new Set(read).size).toBe(3);
  });

  it('numbers places that would read the same', () => {
    const places = placesOf(words, [live('s2', 'Work'), live('s3', 'Work')], holdingsOf([], []));
    expect(bare(readsAs(places.get(id('s3'))!.steps))).toBe('Work (2)');
  });

  it('lists no copy that never got a version', () => {
    const pending = {
      spaceId: id('s5'),
      spaceName: 'X',
      copy: { state: 'pending', pageId: 'p', path: [] },
    };
    expect(listedCopies([live('s2', 'Work'), pending] as never)).toEqual([live('s2', 'Work')]);
  });
});

describe('messages', () => {
  const library = { PageTooLarge, CryptoError };
  it('says a refused publication as the web does', () => {
    expect(publicationMessage(words, library, new ApiError(409, 'stale-head', 'x'))).toBe(
      words.pageCopies.refusedStaleHead,
    );
    expect(publicationMessage(words, library, new CryptoError('binding-mismatch', 'x'))).toBe(
      words.pageCopies.stoppedBinding,
    );
    expect(publicationMessage(words, library, new Error('?'))).toBe(words.pagePublish.generic);
  });

  it('says a refused end as the web does', () => {
    expect(endMessage(words, new ApiError(403, 'forbidden', 'x'))).toBe(
      words.pageCopies.endForbidden,
    );
  });
});

describe('versionShown', () => {
  const opened = (audience: 'draft' | 'published', publishedHead: string | null) => ({
    audience,
    info: { heads: { draftHead: 'd1' } },
    heads: { publishedHead },
    lastPublished: 'r9',
  });
  it('sends the draft from the draft view, the publication otherwise', () => {
    expect(versionShown(opened('draft', 'r2'))).toBe('d1');
    expect(versionShown(opened('published', 'r2'))).toBe('r2');
  });
  it('sends an unpublished copy’s newest version, which the page shows', () => {
    expect(versionShown(opened('published', null))).toBe('r9');
  });
});
