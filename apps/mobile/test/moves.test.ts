import {
  copyOperations,
  copyFailure,
  copySaid,
  CryptoError,
  endingOperations,
  FinishUnknown,
  moveSaid,
  PagesRefused,
  PageTooLarge,
  sharingOperations,
  type moveOperations,
} from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { describe, expect, it } from 'vite-plus/test';
import type { Tree } from '../src/pages.ts';
import {
  chosenText,
  copyDestinations,
  copyNotes,
  moveNotes,
  moveWay,
  notesText,
  refusedPages,
  saidText,
  spacesToOffer,
  unreadableText,
  untitledCopy,
  withList,
} from '../src/moves.ts';
import { checkedOf, recheckOnNarrowing, saidUnder, titled } from '../src/trust-checked.ts';
import { wordsFor } from '../src/words.ts';

const words = wordsFor('en');
const refusals = {
  CryptoError,
  UnreadableComment: sharingOperations.UnreadableComment,
  UnreadableInShare: endingOperations.UnreadableInShare,
};

const named = (name: string) => ({
  head: 'm1',
  opened: { kind: 'current', metadata: { format: { major: 1, minor: 0 }, name, extensions: {} } },
  region: { kind: 'owner' },
});
const folder = (id: string, name: string | null, parentId: string | null = null) => ({
  id,
  parentId,
  permissionVersion: 0,
  position: null,
  metadata: name === null ? null : named(name),
});
type Role = 'reader' | 'editor' | 'owner';
const tree = ({
  role = 'owner' as Role | null,
  spaceName = 'Home' as string | null,
  shares = [] as { shareId: string; rootId: string | null; role: Role }[],
  folders = [] as object[],
}): Tree =>
  ({
    space:
      role === null
        ? null
        : {
            id: 's1',
            role,
            canPublish: true,
            permissionVersion: 0,
            metadata: spaceName === null ? null : named(spaceName),
          },
    shares: shares.map((share) => ({ spaceId: 's1', canPublish: true, ...share })),
    folders,
    pages: [],
    agentActivity: null,
  }) as unknown as Tree;

const none = () => 'none' as const;

describe('copyDestinations', () => {
  it('offers anywhere the person can make pages, in path order, but inside what is copied', () => {
    const home = tree({
      folders: [folder('b', 'Beta'), folder('a', 'Alpha'), folder('c', 'Child', 'a')],
    });
    expect(copyDestinations(home, new Set(), none).map((each) => each.path)).toEqual([
      ['Home'],
      ['Home', 'Alpha'],
      ['Home', 'Alpha', 'Child'],
      ['Home', 'Beta'],
    ]);
    // A folder copied in its own space goes beside itself, never into itself.
    expect(copyDestinations(home, new Set(['a', 'c']), none).map((each) => each.parentId)).toEqual([
      null,
      'b',
    ]);
  });

  it('goes by the share covering a place, and leaves out folders made here and not sent', () => {
    const reading = tree({
      role: 'reader',
      shares: [{ shareId: 'sh', rootId: 's', role: 'editor' }],
      folders: [folder('s', 'Shared'), folder('o', 'Own'), folder('m', 'Made', 's')],
    });
    expect(
      copyDestinations(reading, new Set(), (id) => (id === 'm' ? 'made' : 'none')).map(
        (each) => each.parentId,
      ),
    ).toEqual(['s']);
  });

  it('never offers a place it can’t name: the top of an unnamed space, or under an unnamed folder', () => {
    const unnamed = tree({
      spaceName: null,
      folders: [folder('x', null), folder('y', 'Inside', 'x'), folder('z', 'Zed')],
    });
    expect(copyDestinations(unnamed, new Set(), none).map((each) => each.parentId)).toEqual(['z']);
  });
});

describe('spacesToOffer', () => {
  const space = (id: string, name: string | null, role: Role) => ({
    id: id as never,
    role,
    metadata: (name === null ? null : named(name)) as never,
  });
  const shared = (spaceId: string, name: string | null, role: Role) => ({
    share: { spaceId: spaceId as never },
    role,
    root: (name === null ? null : named(name)) as never,
  });

  it('puts this space first, whatever the role, then where they can make pages, by name', () => {
    const offered = spacesToOffer(
      {
        spaces: [
          space('here', 'Here', 'reader'),
          space('z', 'Zoo', 'editor'),
          space('r', 'Read only', 'reader'),
          space('a', 'Attic', 'owner'),
          space('u', null, 'owner'),
        ],
        shared: [
          shared('f', 'Garden', 'editor'),
          shared('z', 'Again', 'editor'),
          shared('g', 'Gazette', 'reader'),
        ],
      },
      'here' as never,
    );
    expect(offered.map((each) => [each.spaceId, each.name, each.folderOnly])).toEqual([
      ['here', 'Here', false],
      ['a', 'Attic', false],
      ['f', 'Garden', true],
      ['z', 'Zoo', false],
    ]);
  });

  it('offers this space by no name when it isn’t listed or its name didn’t open', () => {
    expect(spacesToOffer({ spaces: [], shared: [] }, 'here' as never)).toEqual([
      { spaceId: 'here', name: null, folderOnly: false },
    ]);
  });
});

describe('moveWay', () => {
  it('sends a move across a share’s edge only online, and never after what waits here', () => {
    expect(moveWay(false, 'none', 'none', true)).toEqual({ route: 'server' });
    expect(moveWay(true, 'none', 'none', true)).toEqual({ route: null, held: 'needsConnection' });
    expect(moveWay(false, 'changed', 'none', true)).toEqual({ route: null, held: 'sendsFirst' });
    expect(moveWay(false, 'none', 'made', true)).toEqual({ route: null, held: 'sendsFirst' });
  });

  it('keeps any other move on this phone offline, or after what waits here', () => {
    expect(moveWay(false, 'none', 'none', false)).toEqual({ route: 'server' });
    expect(moveWay(true, 'none', 'none', false)).toEqual({ route: 'device' });
    expect(moveWay(false, 'changed', 'none', false)).toEqual({ route: 'device' });
    expect(moveWay(false, 'none', 'made', false)).toEqual({ route: 'device' });
  });
});

describe('the notes a move or copy shows first', () => {
  const withShare = tree({
    shares: [{ shareId: 'sh', rootId: 's', role: 'owner' }],
    folders: [folder('s', 'Garden')],
  });
  const gains = [{ identityId: 'i1', before: null, after: 'drafts' }];

  it('says who gains access by the shared folder it goes into, and agents whose folder ends', () => {
    const preview = {
      gains,
      to: { kind: 'share', spaceId: 's1', shareId: 'sh' },
      endingPicks: [{ agentId: 'a', personId: 'p', name: 'Helper' }],
    } as unknown as moveOperations.MovePreview;
    expect(notesText(words, moveNotes(words, withShare, preview, 'Home'))).toEqual([
      'Members of “⁨Garden⁩” will be able to read it.',
      'It ends the folder the agent ⁨Helper⁩ was given.',
    ]);
  });

  it('says nothing for a move nobody gains from', () => {
    const preview = {
      gains: [],
      to: { kind: 'owner' },
      endingPicks: [],
    } as unknown as moveOperations.MovePreview;
    expect(notesText(words, moveNotes(words, withShare, preview, 'Home'))).toEqual([]);
  });

  it('says what a move into another space ends, by name or by how many, and its history', () => {
    const preview = {
      kind: 'move',
      gains: null,
      destination: { region: { kind: 'owner' } },
      nodes: [
        { sourceId: 'f', name: 'Plans' },
        { sourceId: 'p1', name: 'One' },
        { sourceId: 'p2', name: '  ' },
      ],
      unpublished: [{ pageId: 'p1', title: 'One' }],
      ends: {
        shares: [{ rootId: 'f' }],
        agentPicks: [],
        publicLinks: ['p1', 'p2'],
        publications: [{ pageId: 'p1', spaceId: 'gone' }],
      },
    } as unknown as copyOperations.CopyPreview;
    expect(notesText(words, copyNotes(words, undefined, preview, 'Attic', []))).toEqual([
      'Owners of ⁨Attic⁩ will be able to read it.',
      'It ends sharing “⁨Plans⁩”, 2 public links, updates to “⁨One⁩” published in ⁨another space⁩, and its earlier versions and comments don’t go with it.',
    ]);
  });

  it('says only that earlier versions stay, for a move that ends nothing else', () => {
    const preview = {
      kind: 'move',
      gains: [],
      destination: { region: { kind: 'owner' } },
      nodes: [],
      unpublished: [],
      ends: { shares: [], agentPicks: [], publicLinks: [], publications: [] },
    } as unknown as copyOperations.CopyPreview;
    expect(notesText(words, copyNotes(words, undefined, preview, 'Attic', []))).toEqual([
      words.moves.history,
    ]);
  });

  it('counts what it can’t read, as one or many', () => {
    expect(unreadableText(words, 1)).toMatch(/one item/);
    expect(unreadableText(words, 3)).toMatch(/3 items/);
  });
});

describe('chosenText', () => {
  it('names the top of this space, a folder by its path, and another space from its name', () => {
    expect(
      chosenText(
        words,
        { spaceId: 's' as never, spaceName: 'Home', place: { parentId: null, path: ['Home'] } },
        true,
      ),
    ).toBe('the top of ⁨Home⁩');
    expect(
      chosenText(
        words,
        {
          spaceId: 's' as never,
          spaceName: 'Attic',
          place: { parentId: 'f' as never, path: ['Attic', 'Box'] },
        },
        false,
      ),
    ).toBe('⁨Attic⁩ › ⁨Box⁩');
  });
});

describe('what a failed move or copy says', () => {
  const say = (said: ReturnType<typeof copySaid>, error: unknown) =>
    saidText(words, said, error, refusals);
  const codes = [
    'stale-head',
    'permission-version',
    'key-version',
    'forbidden',
    'share-nesting',
    'too-deep',
    'not-found',
    'binding-mismatch',
    'payload-too-large',
    'page-limit',
    'folder-limit',
    'storage-full',
    'missing-blob',
    'rate-limited',
    'region-mismatch',
    'missing-key',
    'unsupported-format',
    'internal',
  ];
  const errors: unknown[] = [
    ...codes.map((code) => new ApiError(400, code as never, 'Refused')),
    ...['binding-mismatch', 'region-mismatch', 'missing-key', 'unsupported-format'].map(
      (code) => new CryptoError(code as never, 'Stopped'),
    ),
    new FinishUnknown(),
    new PagesRefused('published-elsewhere', ['p']),
    new PagesRefused('nothing-to-copy', ['p']),
    new PageTooLarge('markdown', 5_000_000, 1_000_000),
    new Error('Anything'),
  ];

  it('has words for every message the web’s rules name, in every outcome', () => {
    const missing: string[] = [];
    const check = (said: ReturnType<typeof copySaid>) => {
      const keys = said.kind === 'said' ? said.keys : said.kind === 'tooLarge' ? [said.then] : [];
      for (const key of keys) {
        const text = say({ kind: 'said', keys: [key] }, null);
        if (text === words.trash.failed) missing.push(key);
      }
    };
    for (const error of errors) {
      check(moveSaid(error, 'page'));
      check(moveSaid(error, 'folder'));
      for (const copy of [true, false]) {
        for (const tried of [true, false, 'dropped'] as const) check(copySaid(error, copy, tried));
      }
    }
    expect(missing).toEqual([]);
  });

  it('says a refusal in the phone’s words, two sentences joined, and anything else as sharing does', () => {
    const stale = new ApiError(409, 'stale-head', 'Changed');
    expect(say(copySaid(stale, true, 'dropped'), stale)).toBe(
      'Something in it changed while it was going, so nothing was copied. Try again.',
    );
    const big = new PageTooLarge('markdown', 5 * 1024 * 1024, 1024 * 1024);
    expect(say(copySaid(big, false), big)).toBe(
      'This page’s Markdown is 5 MB, more than the 1 MB a page can hold. Nothing moved.',
    );
    const other = new ApiError(500, 'internal', 'Broken');
    expect(say(moveSaid(other, 'page'), other)).toBe(words.sharing.refusedInternal);
  });

  it('tells a copy that may have finished, and pages refused, from the source’s tree', async () => {
    const kept = new copyOperations.CopyKept(new Error('lost'), false);
    expect(await copyFailure(kept, async () => [])).toBeInstanceOf(FinishUnknown);
    const refused = new ApiError(403, 'forbidden', 'Refused', { nodeIds: ['p'] } as never);
    const empty = await copyFailure(refused, async () => [
      { id: 'p', draftHead: null, publishedHead: null },
    ]);
    expect(empty).toMatchObject({ reason: 'nothing-to-copy', pageIds: ['p'] });
    const elsewhere = await copyFailure(refused, async () => [
      { id: 'p', draftHead: 'r1', publishedHead: null },
    ]);
    expect(elsewhere).toMatchObject({ reason: 'published-elsewhere' });
    const plain = new ApiError(409, 'stale-head', 'Changed');
    expect(await copyFailure(plain, async () => [])).toBe(plain);
  });
});

describe('what a copy’s refusal names, as trust narrows (#1494)', () => {
  const preview = {
    kind: 'copy',
    copyId: 'c1',
    nodes: [
      { sourceId: 'f', kind: 'folder', name: 'Plans' },
      { sourceId: 'p1', kind: 'page', name: 'Sam NEW title' },
      { sourceId: 'p2', kind: 'page', name: '  ' },
    ],
    unpublished: [{ pageId: 'p1', title: 'Sam NEW title' }],
  } as unknown as copyOperations.CopyPreview;
  const refused = new PagesRefused('published-elsewhere', ['p1', 'p2', 'gone']);

  it('names the pages by the preview’s names while trust stands, and each Untitled after', () => {
    const list = refusedPages(words, refused, preview, 3);
    expect(list.message).toBe('Pages to detach first: ⁨Sam NEW title⁩, ⁨Untitled⁩, ⁨Untitled⁩');
    expect(saidUnder(list, 3)).toBe(list.message);
    expect(saidUnder(list, 4)).toBe('Pages to detach first: ⁨Untitled⁩, ⁨Untitled⁩, ⁨Untitled⁩');
    expect(
      refusedPages(words, new PagesRefused('nothing-to-copy', ['p1']), preview, 0).message,
    ).toBe('Pages with nothing to copy: ⁨Sam NEW title⁩');
  });

  it('puts the list under the refusal, both ways', () => {
    const said = withList('Refused.', refusedPages(words, refused, preview, 3));
    expect(saidUnder(said, 3)).toBe(
      'Refused.\nPages to detach first: ⁨Sam NEW title⁩, ⁨Untitled⁩, ⁨Untitled⁩',
    );
    expect(saidUnder(said, 4)).toBe(
      'Refused.\nPages to detach first: ⁨Untitled⁩, ⁨Untitled⁩, ⁨Untitled⁩',
    );
    expect(withList('Refused.', null)).toEqual({ message: 'Refused.' });
  });

  it('strips its pages’ names in place as trust narrows, its folders’ kept, and reads it again', async () => {
    const store = {
      narrowed: 0,
      listeners: new Set<() => void>(),
      subscribe(listener: () => void) {
        this.listeners.add(listener);
        return () => void this.listeners.delete(listener);
      },
    };
    const queries = new QueryClient();
    let reads = 0;
    let answer: (value: copyOperations.CopyPreview) => void = () => {};
    const observer = new QueryObserver(queries, {
      queryKey: ['copy-preview', 'route'],
      ...titled(
        () => store,
        () => {
          reads += 1;
          return reads === 1
            ? Promise.resolve(preview)
            : new Promise<copyOperations.CopyPreview>((resolve) => (answer = resolve));
        },
        untitledCopy,
      ),
      staleTime: Infinity,
      retry: false,
    });
    const unheard = observer.subscribe(() => {});
    await queries.refetchQueries();
    const stop = recheckOnNarrowing(() => store, queries);
    const read = observer.getCurrentResult().data!;
    expect(checkedOf(read)).toBe(0);

    store.narrowed = 1;
    for (const listener of store.listeners) listener();
    const stripped = observer.getCurrentResult().data!;
    expect(stripped.nodes.map((node) => node.name)).toEqual(['Plans', null, null]);
    expect(stripped.unpublished).toEqual([{ pageId: 'p1', title: null }]);
    expect(stripped.copyId).toBe('c1');
    expect(checkedOf(stripped)).toBe(1);
    // What a refusal names from it meanwhile names none.
    expect(refusedPages(words, refused, stripped, checkedOf(stripped)!).message).toBe(
      'Pages to detach first: ⁨Untitled⁩, ⁨Untitled⁩, ⁨Untitled⁩',
    );
    // Asked again: the names come back as read under the trust now.
    await Promise.resolve();
    expect(reads).toBe(2);
    const landed = new Promise<copyOperations.CopyPreview>((resolve) => {
      const off = observer.subscribe(({ data }) => {
        if (data?.copyId !== 'c2') return;
        off();
        resolve(data);
      });
    });
    answer({ ...preview, copyId: 'c2' });
    const again = await landed;
    expect(again.nodes[1]?.name).toBe('Sam NEW title');
    expect(checkedOf(again)).toBe(1);
    stop();
    unheard();
  });
});
