import { ApiError } from '@wikistow/client/api';
import { childrenInOrder } from '@wikistow/client';
import { describe, expect, it } from 'vite-plus/test';
import {
  sizeText,
  initials,
  nodeRows,
  pageAddress,
  placeName,
  sharedRows,
  shown,
  spaceRows,
  type PagesLibrary,
  type Tree,
  orKept,
  readImages,
} from '../src/pages.ts';

const UNNAMED = { space: 'Space', folder: 'Unreadable folder', page: 'Untitled' };
const SHARED = {
  spaceBy: 'A whole space, shared by {{name}}',
  folderBy: 'A folder, shared by {{name}}',
  spaceByOwner: 'A whole space, shared by an owner',
  folderByOwner: 'A folder, shared by an owner',
};

// A space's or folder's name as the client library opens it, or one that didn't open.
const named = (name: string, emoji?: string) => ({
  head: 'm1',
  opened: {
    kind: 'current',
    metadata: { format: { major: 1, minor: 0 }, name, ...(emoji && { emoji }), extensions: {} },
  },
  region: { kind: 'owner' },
});
const newer = { head: 'm2', opened: { kind: 'newer-format', format: { major: 2, minor: 0 } } };

type Loaded = Parameters<typeof spaceRows>[0];
type Shared = Parameters<typeof sharedRows>[0];
const spaces = (...list: object[]) => list as unknown as Loaded;
const shares = (...list: object[]) => list as unknown as Shared;
const tree = (shape: object) => shape as unknown as Tree;
const library = { childrenInOrder } as Pick<PagesLibrary, 'childrenInOrder'>;

describe('shown', () => {
  it('shows controls, direction marks and invisible characters as code points', () => {
    expect(shown('evil\u202Etxt.exe')).toBe('evil[U+202E]txt.exe');
    expect(shown('a\u200Bb')).toBe('a[U+200B]b');
    expect(shown('line\nbreak')).toBe('line[U+000A]break');
    expect(shown('pay\u00ADroll')).toBe('pay[U+00AD]roll');
    expect(shown('Garden 🌱 plan')).toBe('Garden 🌱 plan');
  });
});

describe('initials', () => {
  it('takes the first letter of up to two words, whole characters', () => {
    expect(initials('garden plans for spring')).toBe('GP');
    expect(initials('  ')).toBe('?');
    expect(initials('𝒜lpha')).toBe('𝒜');
    expect(initials('🇳🇴 trip')).toBe('🇳🇴T');
  });
});

describe('spaceRows', () => {
  it('keeps the server’s order and names each space by its emoji or initials', () => {
    const rows = spaceRows(
      spaces(
        { id: 's-home', metadata: named('Home', '🏠') },
        { id: 's-work', metadata: named('Work notes') },
        { id: 's-new', metadata: newer },
        { id: 's-bad', metadata: null },
      ),
      UNNAMED,
    );
    expect(rows.map((row) => [row.spaceId, row.name, row.badge, row.folderId])).toEqual([
      ['s-home', 'Home', '🏠', null],
      ['s-work', 'Work notes', 'WN', null],
      ['s-new', 'Space', '⚠️', null],
      ['s-bad', 'Space', '⚠️', null],
    ]);
  });

  it('shows the controls in a name and an emoji', () => {
    const [row] = spaceRows(
      spaces({ id: 's1', metadata: named('Plans\u202Eslp', '\u202E🌱') }),
      UNNAMED,
    );
    expect(row?.name).toBe('Plans[U+202E]slp');
    expect(row?.badge).toBe('[U+202E]🌱');
  });
});

describe('sharedRows', () => {
  const share = (shareId: string, folderId: string | null, extra: object) => ({
    share: { shareId, spaceId: `space-of-${shareId}`, rootId: folderId, currentKeyVersion: 1 },
    role: 'reader',
    canPublish: false,
    folderId,
    root: named(`Root ${shareId}`),
    sharedBy: null,
    ...extra,
  });

  it('says who shared each, or that an owner did, in the server’s order', () => {
    const rows = sharedRows(
      shares(
        share('b', 'f-b', { sharedBy: { identity: {}, label: 'Ana\u202E' } }),
        share('a', null, { sharedBy: { identity: {}, label: 'Bo' } }),
        share('c', 'f-c', {}),
        share('d', null, { sharedBy: { identity: {}, label: null } }),
      ),
      UNNAMED,
      SHARED,
    );
    expect(rows.map((row) => [row.name, row.spaceId, row.folderId, row.detail])).toEqual([
      ['Root b', 'space-of-b', 'f-b', 'A folder, shared by \u2068Ana[U+202E]\u2069'],
      ['Root a', 'space-of-a', null, 'A whole space, shared by \u2068Bo\u2069'],
      ['Root c', 'space-of-c', 'f-c', 'A folder, shared by an owner'],
      ['Root d', 'space-of-d', null, 'A whole space, shared by an owner'],
    ]);
  });

  it('names one that doesn’t open as a space or a folder', () => {
    const rows = sharedRows(
      shares(share('a', 'f-a', { root: null }), share('b', null, { root: null })),
      UNNAMED,
      SHARED,
    );
    expect(rows.map((row) => [row.name, row.badge])).toEqual([
      ['Unreadable folder', '⚠️'],
      ['Space', '⚠️'],
    ]);
  });
});

describe('nodeRows', () => {
  const folder = (
    id: string,
    parentId: string | null,
    metadata: object | null,
    position = null,
  ) => ({
    id,
    parentId,
    permissionVersion: 1,
    position,
    metadata,
  });
  const page = (
    id: string,
    parentId: string | null,
    title: string | null,
    emoji: string | null = null,
    position: string | null = null,
  ) => ({ id, parentId, title, emoji, position });

  const listed = tree({
    space: { id: 's1', metadata: named('Garden') },
    folders: [
      folder('f-veg', null, named('Vegetables', '🥕')),
      folder('f-plain', null, named('Archive')),
      folder('f-bad', null, newer),
      folder('f-deep', 'f-veg', named('Roots')),
    ],
    pages: [
      page('p-z', null, 'Zinnias', '🌼'),
      page('p-a', null, 'Asters'),
      page('p-u', null, null),
      page('p-blank', null, '   '),
      page('p-in', 'f-veg', 'Carrots'),
    ],
  });

  // ⭐ on blue, for a folder whose metadata names no tint, as on the web.
  const BLUE = 'blue';

  it('lists a level folders first, each by name, with their emoji or a star', () => {
    expect(nodeRows(listed, null, library, UNNAMED)).toEqual([
      {
        kind: 'folder',
        id: 'f-plain',
        name: 'Archive',
        emoji: '⭐',
        tint: BLUE,
        image: null,
        symbol: null,
      },
      {
        kind: 'folder',
        id: 'f-bad',
        name: 'Unreadable folder',
        emoji: '⚠️',
        tint: BLUE,
        image: null,
        symbol: null,
      },
      {
        kind: 'folder',
        id: 'f-veg',
        name: 'Vegetables',
        emoji: '🥕',
        tint: BLUE,
        image: null,
        symbol: null,
      },
      { kind: 'page', id: 'p-a', name: 'Asters', emoji: null, symbol: null, icon: null },
      // Equal names go by ID.
      { kind: 'page', id: 'p-blank', name: 'Untitled', emoji: null, symbol: null, icon: null },
      { kind: 'page', id: 'p-u', name: 'Untitled', emoji: null, symbol: null, icon: null },
      { kind: 'page', id: 'p-z', name: 'Zinnias', emoji: '🌼', symbol: null, icon: null },
    ]);
  });

  it('gives a folder’s and a page’s icon of the icon set, by name', () => {
    const rows = nodeRows(
      tree({
        space: null,
        folders: [
          folder('f1', null, {
            ...named('Tools', '🧰'),
            opened: {
              kind: 'current',
              metadata: {
                format: { major: 1, minor: 0 },
                name: 'Tools',
                emoji: '🧰',
                extensions: { 'wikistow.symbol': { format: 1, name: 'wrench' } },
              },
            },
          }),
        ],
        pages: [
          { ...page('p1', null, 'Shell', '🐚'), symbol: 'square-terminal' },
          // An image an older app added beside the icon shows in its place.
          {
            ...page('p2', null, 'Snail', '🐌'),
            symbol: 'shell',
            icon: { ref: {}, audience: 'draft' },
          },
        ],
      }),
      null,
      library,
      UNNAMED,
    );
    expect(rows.map((row) => [row.id, row.symbol])).toEqual([
      ['f1', 'wrench'],
      ['p1', 'square-terminal'],
      ['p2', null],
    ]);
  });

  it('lists only what is directly in a folder', () => {
    expect(nodeRows(listed, 'f-veg' as never, library, UNNAMED).map((row) => row.id)).toEqual([
      'f-deep',
      'p-in',
    ]);
  });

  it('follows a folder’s own order where it has one', () => {
    const ordered = tree({
      space: null,
      folders: [folder('f1', null, named('B folder'), 'a2' as never)],
      pages: [page('p1', null, 'A page', null, 'a1'), page('p2', null, 'C page', null, 'a3')],
    });
    expect(nodeRows(ordered, null, library, UNNAMED).map((row) => row.id)).toEqual([
      'p1',
      'f1',
      'p2',
    ]);
  });

  it('orders by the names as written, and shows them after', () => {
    const rows = nodeRows(
      tree({
        space: null,
        folders: [],
        pages: [page('p1', null, '\u200BZebra'), page('p2', null, 'Apple')],
      }),
      null,
      library,
      UNNAMED,
    );
    expect(rows.map((row) => row.name)).toEqual(['Apple', '[U+200B]Zebra']);
  });

  it('shows the controls in a title', () => {
    const [row] = nodeRows(
      tree({ space: null, folders: [], pages: [page('p1', null, 'Pay\u202Etxt', '\u200B📄')] }),
      null,
      library,
      UNNAMED,
    );
    expect(row).toMatchObject({ name: 'Pay[U+202E]txt', emoji: '[U+200B]📄' });
  });
});

describe('placeName', () => {
  it('names the space, or a folder, or nothing the tree doesn’t list', () => {
    const listed = tree({
      space: { id: 's1', metadata: named('Garden') },
      folders: [{ id: 'f1', parentId: null, metadata: null }],
      pages: [],
    });
    expect(placeName(listed, null, UNNAMED)).toBe('Garden');
    expect(placeName(listed, 'f1' as never, UNNAMED)).toBe('Unreadable folder');
    expect(placeName(listed, 'f2' as never, UNNAMED)).toBeNull();
    // Someone who holds only folders in a space sees no space (section 7.7).
    expect(placeName(tree({ space: null, folders: [], pages: [] }), null, UNNAMED)).toBeNull();
  });
});

describe('pageAddress', () => {
  it('is the web app’s page', () => {
    expect(pageAddress('https://wiki.example.com', 's1' as never, 'p 1' as never)).toBe(
      'https://wiki.example.com/s/s1/p/p%201',
    );
  });
});

describe('reading what the phone kept', () => {
  class NotKept extends Error {}
  const lib = { NotKept };
  const noAnswer = () => Promise.reject(new ApiError(0, 'network', 'No answer'));

  it('reads only what’s kept, offline', async () => {
    let asked = 0;
    const read = await orKept(
      false,
      async () => {
        asked += 1;
        return 'served';
      },
      () => 'kept',
      lib,
    );
    expect([read, asked]).toEqual(['kept', 0]);
  });

  it('reads what’s kept when the server doesn’t answer, and says the connection was lost', async () => {
    let lost = 0;
    expect(
      await orKept(
        true,
        noAnswer,
        () => 'kept',
        lib,
        () => (lost += 1),
      ),
    ).toBe('kept');
    expect(lost).toBe(1);
  });

  it('reads what’s kept when WikiStow fails with a 5xx of its own', async () => {
    const failing = () => Promise.reject(new ApiError(500, 'internal', 'Oops'));
    let lost = 0;
    expect(
      await orKept(
        true,
        failing,
        () => 'kept',
        lib,
        () => (lost += 1),
      ),
    ).toBe('kept');
    // The connection saw the 5xx, and tells an outage from a request that fails alone (#1688).
    expect(lost).toBe(0);
  });

  it('reads nothing kept for a request the app gave up itself, as at Lock', async () => {
    let lost = 0;
    const locked = () =>
      Promise.reject(
        new ApiError(
          0,
          'network',
          'No answer',
          {},
          { cause: new DOMException('Locked', 'AbortError') },
        ),
      );
    await expect(
      orKept(
        true,
        locked,
        () => 'kept',
        lib,
        () => (lost += 1),
      ),
    ).rejects.toMatchObject({
      code: 'network',
    });
    expect(lost).toBe(0);
  });

  it('keeps the server’s failure when nothing is kept, or the server refused', async () => {
    const nothing = () => {
      throw new NotKept();
    };
    await expect(orKept(true, noAnswer, nothing, lib)).rejects.toMatchObject({ code: 'network' });
    const refused = () => Promise.reject(new ApiError(403, 'forbidden', 'No'));
    await expect(orKept(true, refused, () => 'kept', lib)).rejects.toMatchObject({
      code: 'forbidden',
    });
  });
});

describe('a page’s images', () => {
  const image = (id: string, size: number, uses = 1) => ({ id, uses, size, attachment: id });
  const bytesOf = (size: number) => new Uint8Array(size);

  it('reads a few at a time, within the limits, in the page’s order', async () => {
    let running = 0;
    let most = 0;
    const read = async (id: string) => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 1));
      running -= 1;
      if (id === 'broken') throw new Error('no');
      return bytesOf(id === 'liar' ? 9 : Number(id.slice(1)));
    };
    const wanted = [
      image('a4', 4),
      image('broken', 1),
      image('a3', 3, 2),
      image('big', 11),
      image('liar', 1),
      image('a2', 2),
      image('a1', 1),
      image('a5', 5),
    ];
    const got = await readImages(wanted, read, { each: 10, all: 16, atOnce: 2 });
    expect(most).toBe(2);
    // 4 + 3×2 + 2 + 1 listed; 'big' is too large, 'a5' over the whole; 'liar' read larger than it said.
    expect([...got.keys()]).toEqual(['a4', 'a3', 'a2', 'a1']);
  });

  it('gives a failed read’s share to the images after it', async () => {
    const read = async (id: string) => {
      if (id === 'first') throw new Error('no');
      return bytesOf(8);
    };
    const wanted = ['first', 'second', 'third', 'fourth'].map((id) => image(id, 8));
    const got = await readImages(wanted, read, { each: 8, all: 24 });
    expect([...got.keys()]).toEqual(['second', 'third', 'fourth']);
  });

  it('reads no more than a few at once, whatever they come to', async () => {
    let reading = 0;
    let most = 0;
    // Each lists one byte, and reads as nine: none is shown.
    const read = async () => {
      reading += 1;
      most = Math.max(most, reading);
      await new Promise((resolve) => setTimeout(resolve, 1));
      reading -= 1;
      return bytesOf(9);
    };
    const wanted = Array.from({ length: 12 }, (_, at) => image(`i${at}`, 1));
    const got = await readImages(wanted, read, { each: 10, all: 10, atOnce: 3 });
    expect([...got.keys()]).toEqual([]);
    expect(most).toBe(3);
  });

  it('asks for no more once the page is left', async () => {
    const asked: string[] = [];
    const leaving = new AbortController();
    const read = async (id: string) => {
      asked.push(id);
      leaving.abort();
      return bytesOf(1);
    };
    const wanted = ['a', 'b', 'c', 'd'].map((id) => image(id, 1));
    await readImages(wanted, read, { each: 10, all: 10, atOnce: 1, signal: leaving.signal });
    expect(asked).toEqual(['a']);
  });
});

describe('a size as shown', () => {
  it('says bytes in the largest unit under a thousand and twenty-four', () => {
    expect(sizeText(0)).toBe('0 B');
    expect(sizeText(900)).toBe('900 B');
    expect(sizeText(1536)).toBe('1.5 KB');
    expect(sizeText(12 * 1024 * 1024)).toBe('12 MB');
    expect(sizeText(3.25 * 1024 ** 3)).toBe('3.3 GB');
  });
});
