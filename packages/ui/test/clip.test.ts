import {
  ApiError,
  createPageWriter,
  CryptoError,
  FolderId,
  generateIdentity,
  IdentityId,
  InstallationId,
  keptOperations,
  linkKey,
  linkTableOf,
  LINKS_NAMESPACE,
  memoryKeptStore,
  newId,
  newFolderMetadata,
  newPayload,
  OWNER_REGION,
  PageId,
  queueOperations,
  RevisionId,
  ShareId,
  SpaceId,
  splitFrontmatter,
  withoutLinkTable,
  writeLinks,
  type AttachmentRef,
  type DraftSave,
  type KeptStore,
  type PagePayload,
  type PageWriter,
  type QueuedPage,
  type ServerWrites,
} from '@wikistow/client';
import type { ClipImage, ClipMade, DesktopClip } from '@wikistow/contracts';
import { describe, expect, it } from 'vite-plus/test';
import {
  clipFrontmatter,
  clipParts,
  clipTitle,
  imageName,
  planImages,
  textHtml,
} from '../src/clip/clip-page';
import { rememberedPlaces, searchPlaces, type ClipPlace } from '../src/clip/clip-places';
import { hiddenByTrash, saveClip, type SaveClipDeps } from '../src/clip/save-clip';

const spaceId = newId(SpaceId);
const folderId = newId(FolderId);

const clip = (fields: Partial<DesktopClip> = {}): DesktopClip => ({
  id: 'clip1',
  mode: 'article',
  url: 'https://news.example/story?id=1',
  title: 'A story',
  note: '',
  tags: [],
  html: '<p>Hello</p>',
  text: '',
  byline: null,
  folder: { spaceId, folderId },
  screenshot: null,
  waited: false,
  made: null,
  ...fields,
});

describe('a clip’s title', () => {
  it('is the person’s, on one line, or the site’s, or Clip', () => {
    expect(clipTitle({ title: '  Bread\n  | BBC  ', url: 'https://x.test/' })).toBe('Bread | BBC');
    expect(clipTitle({ title: ' ', url: 'https://www.bbc.co.uk/food' })).toBe('www.bbc.co.uk');
    expect(clipTitle({ title: '', url: 'not an address' })).toBe('Clip');
  });
});

describe('a clip’s pieces', () => {
  it('writes text as HTML that shows it, escaped', () => {
    expect(textHtml('One <b>&\nline\n\n\nTwo')).toBe(
      '<p>One &#60;b&#62;&#38;<br>line</p><p>Two</p>',
    );
  });

  it('makes a link the note, the selection as a quote, and the link; a screenshot its note and link apart', () => {
    expect(
      clipParts(clip({ mode: 'screenshot', note: 'Look', text: 'no', html: '<p>no</p>' })),
    ).toEqual([
      { html: '<p>Look</p>', text: '' },
      { html: '<p><a href="https://news.example/story?id=1">A story</a></p>', text: '' },
    ]);
    expect(
      clipParts(clip({ mode: 'link', note: 'Read # later', text: 'Quoted', html: '<p>no</p>' })),
    ).toEqual([
      {
        html: '<p>Read # later</p><blockquote><p>Quoted</p></blockquote><p><a href="https://news.example/story?id=1">A story</a></p>',
        text: '',
      },
    ]);
  });

  it('links only http: and https: addresses, and writes others as text', () => {
    expect(clipParts(clip({ mode: 'link', url: 'file:///home/a.html' }))[0]?.html).toBe(
      '<p>file:///home/a.html</p>',
    );
    expect(clipParts(clip({ mode: 'link', url: 'javascript:alert(1)', title: '<x>' }))).toEqual([
      { html: '<p>javascript:alert(1)</p>', text: '' },
    ]);
  });

  it('keeps the note apart from the clip’s own HTML, which its styles can’t hide', () => {
    expect(
      clipParts(clip({ note: 'Mine', html: '<style>p{display:none}</style><p>x</p>', text: 'x' })),
    ).toEqual([
      { html: '<p>Mine</p>', text: '' },
      { html: '<style>p{display:none}</style><p>x</p>', text: 'x' },
    ]);
  });
});

describe('a clip’s properties', () => {
  it('are its source, the day, its tags and an article’s author, nothing else', () => {
    const frontmatter = clipFrontmatter(
      clip({ tags: [' news ', 'news', '', 'a: b'], byline: ' Ann Smith ' }),
      '2026-11-13',
    );
    expect(frontmatter).toBe(
      '---\nsource: https://news.example/story?id=1\nclipped: 2026-11-13\ntags: [news, "a: b"]\nauthor: Ann Smith\n---\n',
    );
    expect(clipFrontmatter(clip(), '2026-11-13')).toBe(
      '---\nsource: https://news.example/story?id=1\nclipped: 2026-11-13\n---\n',
    );
  });

  it('come before the body, so frontmatter-like text clipped stays the body', () => {
    const markdown = `${clipFrontmatter(clip(), '2026-11-13')}---\ntitle: Evil\n---\n`;
    const { frontmatter, body } = splitFrontmatter(markdown);
    expect(frontmatter).not.toContain('Evil');
    expect(body).toContain('title: Evil');
  });
});

describe('a clip’s images', () => {
  const page = [
    '![one](https://cdn.test/1.png "One") and ![one again](https://cdn.test/1.png)',
    '![data](data:image/png;base64,AAAA)',
    '![blob](blob:https://site.test/x)',
    '[![in a link](https://cdn.test/2.png)](https://site.test/)',
  ].join('\n\n');

  it('fetches each http:, https: or data: address once', () => {
    expect(planImages(page).fetch).toEqual([
      'https://cdn.test/1.png',
      'data:image/png;base64,AAAA',
      'https://cdn.test/2.png',
    ]);
    expect(planImages(page).count).toBe(4);
    expect(planImages(page, undefined, 1).fetch).toEqual(['https://cdn.test/1.png']);
  });

  it('shows those attached from their attachments, and the rest as links or their text', () => {
    const plan = planImages(page);
    expect(plan.written(new Map())).toBe(
      [
        '[one](https://cdn.test/1.png "One") and [one again](https://cdn.test/1.png)',
        'data',
        'blob',
        '[in a link](https://site.test/)',
      ].join('\n\n'),
    );
    expect(
      plan.written(
        new Map([
          ['https://cdn.test/1.png', 'A1'],
          ['data:image/png;base64,AAAA', 'A2'],
          ['https://cdn.test/2.png', 'A3'],
        ]),
      ),
    ).toBe(
      [
        '![one](attachment:A1 "One") and ![one again](attachment:A1)',
        '![data](attachment:A2)',
        'blob',
        '[![in a link](attachment:A3)](https://site.test/)',
      ].join('\n\n'),
    );
  });

  it('are named from their address, as files can be', () => {
    expect(imageName('https://cdn.test/a/My%20photo.jpeg?w=1', 'image/jpeg')).toBe('My photo.jpg');
    expect(imageName('https://cdn.test/a/b:c*d.png', 'image/png')).toBe('b c d.png');
    expect(imageName('https://cdn.test/', 'image/webp')).toBe('image.webp');
    expect(imageName('data:image/png;base64,AAAA', 'image/png')).toBe('image.png');
  });
});

describe('the folder search', () => {
  const place = (...path: string[]): ClipPlace => ({
    spaceId,
    folderId: path.length > 1 ? newId(FolderId) : null,
    path,
  });
  const places = [
    place('Home'),
    place('Home', 'Cooking'),
    place('Home', 'Cooking', 'Recipes'),
    place('Home', 'Récipes old'),
    place('Work', 'Projects', 'Recipe app'),
  ];

  it('finds every word in the path, own names first, and nothing for nothing typed', () => {
    const paths = (query: string) =>
      searchPlaces(places, query, []).matches.map((p) => p.path.join(' / '));
    expect(paths('recip')).toEqual([
      'Home / Cooking / Recipes',
      'Home / Récipes old',
      'Work / Projects / Recipe app',
    ]);
    expect(paths('home cook')).toEqual(['Home / Cooking', 'Home / Cooking / Recipes']);
    expect(paths('  ')).toEqual([]);
  });

  it('answers at most 50, and the five last used that are still places', () => {
    const many = Array.from({ length: 70 }, (_, i) => place('Home', `Box ${i}`));
    expect(searchPlaces(many, 'box', []).matches).toHaveLength(50);
    const gone = { spaceId, folderId: newId(FolderId) };
    const recent = searchPlaces(places, '', [places[2]!, gone, places[0]!]).recent;
    expect(recent.map((p) => p.path.at(-1))).toEqual(['Recipes', 'Home']);
  });

  it('remembers five, the last first, each once', () => {
    let recent: ClipPlace[] = [];
    for (const one of [...places, places[1]!]) recent = rememberedPlaces(recent, one);
    expect(recent.map((p) => p.path.at(-1))).toEqual([
      'Cooking',
      'Recipe app',
      'Récipes old',
      'Recipes',
      'Home',
    ]);
  });
});

/** A page writer that records what it's asked, as the server or queue would answer. */
function fakeWriter({
  refuse,
  made = [],
  gone = [],
  waiting = null,
  savedSince = false,
  whileAttaching,
  version = null,
  refuseIn = [],
  refusal = new ApiError(404, 'not-found', 'Gone'),
}: {
  refuse?:
    | 'page'
    | 'attach'
    | 'attach-failed'
    | 'save'
    | 'save-failed'
    | 'save-moved'
    | 'save-offline'
    | 'save-unread'
    | 'delete'
    | 'delete-forbidden';
  /** Pages made already, which making again is refused as. */
  made?: PageId[];
  /** Pages in the trash, which attaching to is refused as not found. */
  gone?: PageId[];
  /**
   * The page's change waiting on this device, and the head it's on: none for
   * one the server refused. Its page made here and not sent yet, unless it's
   * being sent (`sending`), or a change of a page the server has (`draft`).
   */
  waiting?: {
    head: RevisionId | null;
    payload: PagePayload;
    kind?: 'made' | 'sending' | 'draft';
  } | null;
  /** Another window saved into the waiting change after its head was read. */
  savedSince?: boolean;
  /** The waiting change once a file is attached, as the queue sent it or was refused it meanwhile. */
  whileAttaching?: { waiting: { head: RevisionId | null; payload: PagePayload } | null };
  /** The version of the change a new page is made as on this device, or null for one made on the server. */
  version?: number | null;
  /** Folders that refuse a new page, as gone (404) or out of reach (403), by default as gone. */
  refuseIn?: (FolderId | null)[];
  refusal?: ApiError;
} = {}) {
  const calls: { call: string; input: unknown }[] = [];
  /** The version each save was told the clip's change was made at (`seen`). */
  const seen: (number | null)[] = [];
  const revisionId = newId(RevisionId);
  let n = 0;
  const writer = {
    async newPageDraft(input: {
      parentId: FolderId | null;
      ids?: { pageId: PageId; revisionId: RevisionId };
    }) {
      calls.push({ call: 'newPageDraft', input });
      if (refuse === 'page') throw new ApiError(403, 'forbidden', 'No');
      if (refuseIn.includes(input.parentId)) throw refusal;
      if (input.ids && made.includes(input.ids.pageId)) {
        throw new ApiError(409, 'duplicate', 'That page ID is taken');
      }
      // Made on the server in the owners' region, or here, to be sealed once sent.
      const region = version === null ? OWNER_REGION : null;
      return { pageId: input.ids?.pageId ?? newId(PageId), revisionId, version, region };
    },
    async attach(
      page: { pageId: PageId },
      file: { name: string; mediaType: string; bytes: Uint8Array },
    ) {
      calls.push({ call: 'attach', input: file.name });
      if (whileAttaching) waiting = whileAttaching.waiting;
      if (gone.includes(page.pageId)) throw new ApiError(404, 'not-found', 'Not found');
      if (refuse === 'attach') throw new ApiError(413, 'payload-too-large', 'Too large');
      if (refuse === 'attach-failed') throw new Error('Gone');
      n += 1;
      return { id: `att${n}`, name: file.name, mediaType: file.mediaType } as AttachmentRef;
    },
    async letGo(refs: readonly AttachmentRef[]) {
      calls.push({ call: 'letGo', input: refs.map((ref) => ref.id) });
    },
    async deleteNode(input: unknown) {
      calls.push({ call: 'deleteNode', input });
      if (refuse === 'delete') throw new ApiError(404, 'not-found', 'Gone');
      if (refuse === 'delete-forbidden') throw new ApiError(403, 'forbidden', 'No');
      return 'trashed';
    },
    draft(_page: unknown, opened: { seen: number | null }) {
      return {
        waitingHead: async () => waiting?.head ?? null,
        // Version 1, refused by the server without a head, or saved into after the head was read.
        entryNow: async () =>
          waiting && {
            version: savedSince ? 2 : 1,
            payload: waiting.payload,
            failure: waiting.head ? null : { kind: 'gone' },
            // The page made here and not sent yet, unless said otherwise.
            newPage: waiting.kind === 'draft' ? null : { revisionId: waiting.head },
            sending: waiting.kind === 'sending' ? { revisionId: waiting.head } : null,
          },
        seen: () => (waiting?.head ? 1 : null),
        save: async (input: DraftSave) => {
          calls.push({ call: 'save', input });
          seen.push(opened.seen);
          if (refuse === 'save') throw new ApiError(409, 'stale-head', 'Stale');
          if (refuse === 'save-failed') throw new ApiError(500, 'internal', 'Failed');
          if (refuse === 'save-moved') throw new CryptoError('region-mismatch', 'Moved');
          if (refuse === 'save-offline') throw new ApiError(0, 'network', 'No answer');
          if (refuse === 'save-unread') throw new ApiError(200, 'unreadable-response', 'Not JSON');
          return {} as never;
        },
      };
    },
  } as unknown as PageWriter;
  return { writer, calls, revisionId, seen };
}

// A space's tree as the queue shows it (`withQueued`): folders by ID, each at the top, and pages in them.
type QueueTree = Parameters<typeof queueOperations.withQueued>[0];
const spaceTree = (folders: FolderId[], pages: [PageId, FolderId][]) =>
  ({
    space: null,
    shares: [],
    folders: folders.map((id) => ({
      id,
      parentId: null,
      permissionVersion: 1,
      position: null,
      metadata: null,
    })),
    pages: pages.map(([id, parentId]) => ({
      id,
      parentId,
      permissionVersion: 1,
      draftHead: null,
      publishedHead: null,
      draftChanges: false,
      position: null,
      title: 'Clip',
      emoji: null,
      icon: null,
      symbol: null,
      region: null,
    })),
    agentActivity: null,
  }) as unknown as QueueTree;
const trashOf = (id: PageId | FolderId, failure: unknown = null) =>
  ({
    kind: 'delete',
    id,
    node: 'folder',
    spaceId,
    name: 'Gone',
    failure,
    at: 1,
  }) as unknown as queueOperations.QueueEntry;

describe('a page in the trash on this device', () => {
  const pageId = newId(PageId);
  const chosen = newId(FolderId);
  const tree = spaceTree([folderId, chosen], [[pageId, chosen]]);

  it('is hidden by a trash waiting for it, or for its folder', () => {
    expect(hiddenByTrash(tree, spaceId, [trashOf(pageId)], pageId)).toBe(true);
    expect(hiddenByTrash(tree, spaceId, [trashOf(chosen)], pageId)).toBe(true);
  });

  it('isn’t by one for another folder, as the one a clip was first sent to', () => {
    expect(hiddenByTrash(tree, spaceId, [trashOf(folderId)], pageId)).toBe(false);
  });

  it('isn’t by one the server refused, nor when nothing waits, nor if it isn’t there at all', () => {
    expect(hiddenByTrash(tree, spaceId, [trashOf(chosen, { kind: 'forbidden' })], pageId)).toBe(
      false,
    );
    expect(hiddenByTrash(tree, spaceId, [], pageId)).toBe(false);
    expect(hiddenByTrash(tree, spaceId, [trashOf(chosen)], newId(PageId))).toBe(false);
  });

  it('is by its own, even where its space’s tree can’t be read', () => {
    expect(hiddenByTrash(null, spaceId, [trashOf(pageId)], pageId)).toBe(true);
    expect(hiddenByTrash(null, spaceId, [trashOf(chosen)], pageId)).toBe(false);
    expect(hiddenByTrash(null, spaceId, [trashOf(pageId, { kind: 'forbidden' })], pageId)).toBe(
      false,
    );
  });

  it('is by one waiting beside another the server refused', () => {
    const refused = trashOf(pageId, { kind: 'forbidden' });
    expect(hiddenByTrash(tree, spaceId, [refused, trashOf(chosen)], pageId)).toBe(true);
  });
});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
const here: ClipPlace = { spaceId, folderId, path: ['Home', 'News'] };

/** The person, asked where a clip goes, picking `place`; each reason asked with. */
function chooser(place: ClipPlace | null = here) {
  const why: (string | undefined)[] = [];
  return {
    why,
    choose: async (_clip: DesktopClip, _title: string, reason?: string) => {
      why.push(reason);
      return place;
    },
  };
}

function deps(overrides: Partial<SaveClipDeps> = {}): SaveClipDeps & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    writer: fakeWriter().writer,
    places: async () => ({ places: [here], unread: new Set() }),
    // As `htmlMarkdown` would write the test's HTML: its text, with any image.
    convert: async (html, text) => ({
      markdown: `${html.replace(/<img src="([^"]*)">/g, '![]($1)').replace(/<[^>]+>/g, '') || text}\n`,
      faithful: !html.includes('odd'),
    }),
    image: async (url): Promise<ClipImage> => {
      asked.push(url);
      return url.includes('broken')
        ? { ok: false, reason: 'failed' }
        : { ok: true, bytes: PNG, mediaType: 'image/png' };
    },
    today: '2026-11-13',
    choose: async () => null,
    ...overrides,
  };
}

describe('saving a clip', () => {
  it('makes the page with its text, attaches its images, then points them at the attachments', async () => {
    const { writer, calls, revisionId, seen } = fakeWriter();
    const run = deps({ writer });
    const saved = await saveClip(
      clip({
        html: '<p>Hi<img src="https://cdn.test/a.png"><img src="https://cdn.test/broken.png"></p>',
      }),
      run,
    );
    expect(saved.outcome).toEqual({
      ok: true,
      spaceId,
      pageId: expect.any(String),
      title: 'A story',
      path: 'Home / News',
      images: { saved: 1, skipped: 1 },
      faithful: true,
    });
    expect(calls.map((c) => c.call)).toEqual(['newPageDraft', 'attach', 'save']);
    expect(calls[0]?.input).toEqual({
      spaceId,
      parentId: folderId,
      title: 'A story',
      markdown:
        '---\nsource: https://news.example/story?id=1\nclipped: 2026-11-13\n---\nHi[](https://cdn.test/a.png)[](https://cdn.test/broken.png)\n',
      ids: {
        pageId: (saved.outcome as { pageId: PageId }).pageId,
        revisionId: expect.any(String),
        sent: false,
      },
    });
    expect(calls[1]?.input).toBe('a.png');
    // On its first draft as the clip left it, never moved onto a change that landed.
    const save = calls[2]?.input as DraftSave;
    expect(save.basedOn).toBe(revisionId);
    expect(save.asBased).toBe(true);
    expect(seen).toEqual([null]);
    expect(save.payload.markdown).toBe(
      '---\nsource: https://news.example/story?id=1\nclipped: 2026-11-13\n---\nHi![](attachment:att1)[](https://cdn.test/broken.png)\n',
    );
    expect(save.payload.attachments).toEqual([expect.objectContaining({ id: 'att1' })]);
    expect(run.asked).toEqual(['https://cdn.test/a.png', 'https://cdn.test/broken.png']);
  });

  it('saves no second version without images, and says when it reads otherwise', async () => {
    const { writer, calls } = fakeWriter();
    const saved = await saveClip(clip({ html: '<p>odd</p>' }), deps({ writer }));
    expect(saved.outcome).toMatchObject({
      ok: true,
      images: { saved: 0, skipped: 0 },
      faithful: false,
    });
    expect(calls.map((c) => c.call)).toEqual(['newPageDraft']);
  });

  it('keeps an image too large to upload as a link', async () => {
    const { writer, calls } = fakeWriter({ refuse: 'attach' });
    const saved = await saveClip(
      clip({ html: '<img src="https://cdn.test/a.png">' }),
      deps({ writer }),
    );
    expect(saved.outcome).toMatchObject({ ok: true, images: { saved: 0, skipped: 1 } });
    expect(calls.map((c) => c.call)).toEqual(['newPageDraft', 'attach']);
  });

  it('keeps the text if the save pointing at the images fails, or the page is another window’s by then, letting go of the images', async () => {
    for (const refuse of ['save', 'save-failed'] as const) {
      const { writer, calls } = fakeWriter({ refuse });
      const saved = await saveClip(
        clip({ html: '<img src="https://cdn.test/a.png">' }),
        deps({ writer }),
      );
      expect(saved.outcome).toMatchObject({ ok: true, images: { saved: 0, skipped: 1 } });
      // Kept on this device since they went up (#1048), and listed nowhere now.
      expect(calls.slice(-2)).toEqual([
        { call: 'save', input: expect.anything() },
        { call: 'letGo', input: ['att1'] },
      ]);
    }
  });

  it('saves its images into its change waiting here only as it made it', async () => {
    // Its change still waiting here, as made.
    const waiting = { head: newId(RevisionId), payload: newPayload({ title: '', markdown: '' }) };
    const { writer, seen } = fakeWriter({ version: 1, waiting });
    await saveClip(clip({ html: '<img src="https://cdn.test/a.png">' }), deps({ writer }));
    expect(seen).toEqual([1]);
  });

  it('keeps the link table its page was sent with, as another window may have picked a link’s page in it (#1102)', async () => {
    const twins = [newId(PageId), newId(PageId)] as const;
    const table = { format: 1, links: [{ key: linkKey({ target: 'Twin' }), pageId: twins[1] }] };
    // Made here, then sent under its first draft with the page another window picked for its link.
    const { writer, calls, revisionId } = fakeWriter({ version: 5 });
    const saved = await saveClip(
      clip({ html: '<p>See [[Twin]]<img src="https://cdn.test/a.png"></p>' }),
      deps({
        writer,
        current: async () => {
          const first = newPayload(calls[0]!.input as { title: string; markdown: string });
          const extensions = { [LINKS_NAMESPACE]: table };
          return { head: revisionId, payload: { ...first, extensions }, region: OWNER_REGION };
        },
      }),
    );
    expect(saved.outcome).toMatchObject({ ok: true, images: { saved: 1, skipped: 0 } });
    const save = calls.at(-1)!.input as DraftSave;
    expect(save.payload.markdown).toContain('![](attachment:att1)');
    expect(save.payload.extensions).toEqual({ [LINKS_NAMESPACE]: table });
    // With the region it was checked for, so a save that waits here and goes after a move drops what it can't check.
    expect(save.tableRegion).toEqual(OWNER_REGION);
    // As the save works the table out, the pick stands, where the text alone names neither Twin.
    const tree = {
      shares: [],
      folders: [],
      pages: twins.map((id) => ({
        id,
        parentId: null,
        title: 'Twin',
        region: OWNER_REGION,
        publishedHead: null,
      })),
    };
    const write = {
      page: { id: newId(PageId) },
      audience: 'draft',
      region: OWNER_REGION,
      tableRegion: OWNER_REGION,
      tree: () => tree,
      published: async () => new Map(),
    } as const;
    const picked = (payload: PagePayload) =>
      writeLinks(payload, write).then((linked) => linkTableOf(linked.payload).get('twin'));
    expect(await picked(save.payload)).toBe(twins[1]);
    expect(await picked(withoutLinkTable(save.payload))).toBeUndefined();
  });

  it('refuses a page too long for one version before making anything', async () => {
    const { writer, calls } = fakeWriter();
    const saved = await saveClip(clip({ html: 'x'.repeat(300 * 1024) }), deps({ writer }));
    expect(saved.outcome).toMatchObject({ ok: false, code: 'too-large' });
    expect(calls).toEqual([]);
  });

  it('refuses a folder that isn’t a place, when the popup is there to choose again', async () => {
    const { writer, calls } = fakeWriter();
    const saved = await saveClip(
      clip({ folder: { spaceId, folderId: newId(FolderId) } }),
      deps({ writer }),
    );
    expect(saved.outcome).toMatchObject({ ok: false, code: 'no-folder' });
    expect(calls).toEqual([]);
  });

  it('asks where to put a clip that waited, once its folder can’t take it', async () => {
    const { writer, calls } = fakeWriter();
    const asked: string[] = [];
    const other: ClipPlace = { spaceId, folderId: null, path: ['Home'] };
    const choose = async (_clip: DesktopClip, title: string) => {
      asked.push(title);
      return other;
    };
    const gone = clip({ waited: true, folder: { spaceId, folderId: newId(FolderId) } });
    const saved = await saveClip(gone, deps({ writer, choose }));
    expect(asked).toEqual(['A story']);
    expect(saved).toMatchObject({ outcome: { ok: true, path: 'Home' }, place: other });
    expect(calls[0]?.input).toMatchObject({ parentId: null });
    const dropped = await saveClip(gone, deps({ writer, choose: async () => null }));
    expect(dropped.outcome).toMatchObject({ ok: false, code: 'no-folder' });
  });

  it('says a refusal from the server in its words', async () => {
    const { writer } = fakeWriter({ refuse: 'page' });
    expect((await saveClip(clip(), deps({ writer }))).outcome).toMatchObject({
      ok: false,
      code: 'not-allowed',
    });
  });

  it('finishes a clip whose page was made before a reload, making no other', async () => {
    const { writer, calls } = fakeWriter();
    const pageId = newId(PageId);
    const saved = await saveClip(
      clip({ made: { spaceId, pageId, path: 'Home / News' } }),
      deps({ writer }),
    );
    expect(saved.outcome).toMatchObject({ ok: true, pageId, path: 'Home / News' });
    expect(calls).toEqual([]);
  });

  it('says the page’s ID before it’s made, and that it is as soon as it is, before its images', async () => {
    const { writer, calls } = fakeWriter();
    const told: ClipMade[] = [];
    const when: string[] = [];
    const saved = await saveClip(
      clip({ html: '<img src="https://cdn.test/a.png">' }),
      deps({
        writer,
        made: async (page) => {
          told.push(page);
          when.push(calls.map((c) => c.call).join(','));
        },
      }),
    );
    const { ids } = calls[0]!.input as { ids: { pageId: PageId; revisionId: RevisionId } };
    const { pageId, revisionId } = ids;
    expect(ids).toEqual({ pageId, revisionId, sent: false });
    expect(told).toEqual([
      { spaceId, pageId, revisionId, path: 'Home / News', making: true },
      { spaceId, pageId, path: 'Home / News' },
    ]);
    expect(when).toEqual(['', 'newPageDraft']);
    expect(saved.outcome).toMatchObject({ ok: true, pageId });
  });

  it('makes a page a reload cut short before it was made under the IDs kept', async () => {
    const { writer, calls } = fakeWriter();
    const pageId = newId(PageId);
    const revisionId = newId(RevisionId);
    const told: ClipMade[] = [];
    const saved = await saveClip(
      clip({
        html: '<p>Hi<img src="https://cdn.test/a.png"></p>',
        made: { spaceId, pageId, revisionId, path: 'Home / News', making: true },
      }),
      deps({ writer, made: async (page) => void told.push(page) }),
    );
    expect(saved.outcome).toMatchObject({ ok: true, pageId, images: { saved: 1, skipped: 0 } });
    expect(calls.map((c) => c.call)).toEqual(['newPageDraft', 'attach', 'save']);
    // As sent: the server, or this device, may have it under them.
    expect(calls[0]?.input).toMatchObject({ ids: { pageId, revisionId, sent: true } });
    expect(told).toEqual([{ spaceId, pageId, path: 'Home / News' }]);
  });

  it('finishes a clip whose page a reload cut short just after it was made, making no other', async () => {
    const pageId = newId(PageId);
    const { writer, calls } = fakeWriter({ made: [pageId] });
    const saved = await saveClip(
      clip({
        html: '<p>Hi<img src="https://cdn.test/a.png"></p>',
        made: { spaceId, pageId, revisionId: newId(RevisionId), path: 'Home / News', making: true },
      }),
      deps({ writer }),
    );
    expect(saved.outcome).toMatchObject({ ok: true, spaceId, pageId, path: 'Home / News' });
    expect(calls.map((c) => c.call)).toEqual(['newPageDraft']);
  });

  it('queues a clip to a space not kept offline, whose folders it can’t read', async () => {
    const { writer, calls } = fakeWriter();
    const saved = await saveClip(
      clip(),
      deps({ writer, places: async () => ({ places: [], unread: new Set([spaceId]) }) }),
    );
    expect(saved.outcome).toMatchObject({ ok: true, path: '' });
    expect(calls[0]?.input).toMatchObject({ spaceId, parentId: folderId });
  });

  it('fails a clip whose properties can’t be written, rather than throwing', async () => {
    const { writer, calls } = fakeWriter();
    const saved = await saveClip(clip({ url: '\u0001'.repeat(20_000) }), deps({ writer }));
    expect(saved.outcome).toMatchObject({ ok: false, code: 'failed' });
    expect(calls).toEqual([]);
  });

  it('refuses a clip far too long before reading its links', async () => {
    const { writer } = fakeWriter();
    let read = false;
    const huge = clip({ html: '<img src="https://cdn.test/a.png">x'.repeat(100_000) });
    const saved = await saveClip(
      huge,
      deps({
        writer,
        convert: async (html) => ({ markdown: html, faithful: true }),
        spans: async () => {
          read = true;
          throw new Error('Not read');
        },
      }),
    );
    expect(saved.outcome).toMatchObject({ ok: false, code: 'too-large' });
    expect(read).toBe(false);
  });
});

describe('saving a screenshot', () => {
  const shot = (fields: Partial<DesktopClip> = {}) =>
    clip({
      mode: 'screenshot',
      html: '',
      title: 'A [story]',
      note: 'Look at this',
      screenshot: { bytes: PNG, mediaType: 'image/png' },
      ...fields,
    });

  it('makes the page with its note and link, then shows the screenshot above the link', async () => {
    const { writer, calls, revisionId } = fakeWriter();
    const run = deps({
      writer,
      // As `htmlMarkdown` writes a paragraph and a link.
      convert: async (html) => ({
        markdown: `${html
          .replace(/<a href="([^"]*)">([^<]*)<\/a>/g, '[$2]($1)')
          .replace(/<[^>]+>/g, '')}\n`,
        faithful: true,
      }),
    });
    const saved = await saveClip(shot(), run);
    expect(saved.outcome).toEqual({
      ok: true,
      spaceId,
      pageId: expect.any(String),
      title: 'A [story]',
      path: 'Home / News',
      images: { saved: 1, skipped: 0 },
      faithful: true,
    });
    expect(calls.map((c) => c.call)).toEqual(['newPageDraft', 'attach', 'save']);
    const front = '---\nsource: https://news.example/story?id=1\nclipped: 2026-11-13\n---\n';
    expect(calls[0]?.input).toMatchObject({
      markdown: `${front}Look at this\n\n[A [story]](https://news.example/story?id=1)\n`,
    });
    expect(calls[1]?.input).toBe('Screenshot.png');
    const save = calls[2]?.input as DraftSave;
    expect(save.basedOn).toBe(revisionId);
    expect(save.payload.markdown).toBe(
      `${front}Look at this\n\n![Screenshot](attachment:att1)\n\n[A [story]](https://news.example/story?id=1)\n`,
    );
    expect(save.payload.attachments).toEqual([expect.objectContaining({ id: 'att1' })]);
    expect(run.asked).toEqual([]);
  });

  it('names a JPEG as one', async () => {
    const { writer, calls } = fakeWriter();
    await saveClip(
      shot({ screenshot: { bytes: new Uint8Array([0xff, 0xd8, 0xff]), mediaType: 'image/jpeg' } }),
      deps({ writer }),
    );
    expect(calls[1]?.input).toBe('Screenshot.jpg');
  });

  // Never in the trash (#1059): a trash can't be refused as a save is if
  // another window wrote to the page just before. The page keeps its note
  // and link, made partly, which a reload or a lock finishes; trying the
  // clip again makes a second page.
  it('keeps the page made partly if the screenshot can’t be attached, or saved', async () => {
    for (const [refuse, code] of [
      ['attach', 'too-large'],
      ['attach-failed', 'failed'],
      ['save-failed', 'failed'],
    ] as const) {
      const { writer, calls } = fakeWriter({ refuse });
      const told: ClipMade[] = [];
      const saved = await saveClip(
        shot(),
        deps({ writer, made: async (page) => void told.push(page) }),
      );
      expect(saved.outcome).toMatchObject({
        ok: false,
        code,
        message: expect.stringContaining('Its page keeps your note and link.'),
      });
      expect(calls.map((c) => c.call)).not.toContain('deleteNode');
      expect(told.at(-1)).toMatchObject({ partial: true });
      // Its file, kept on this device since it went up (#1048), is listed nowhere.
      if (refuse === 'save-failed')
        expect(calls.at(-1)).toEqual({ call: 'letGo', input: ['att1'] });
    }
  });

  it('leaves the page to another window that wrote to it meanwhile, for good', async () => {
    const { writer, calls } = fakeWriter({ refuse: 'save' });
    const told: ClipMade[] = [];
    const saved = await saveClip(
      shot(),
      deps({ writer, made: async (page) => void told.push(page) }),
    );
    expect(saved.outcome).toMatchObject({
      ok: false,
      message: expect.stringContaining('Its page changed since WikiStow made it'),
    });
    // Theirs: never trashed, nor its change dropped.
    expect(calls.map((c) => c.call)).toEqual(['newPageDraft', 'attach', 'save', 'letGo']);
    // Still made partly to main, so a lock that hid this meets the same refusal at the unlock.
    expect(told.at(-1)).toMatchObject({ partial: true });
    const again = fakeWriter({ refuse: 'save' });
    const unlocked = await saveClip(shot({ made: told.at(-1)! }), deps({ writer: again.writer }));
    expect(unlocked.outcome).toMatchObject({
      ok: false,
      message: expect.stringContaining('Its page changed since WikiStow made it'),
    });
    // Unlocked offline: unseen, never said saved.
    const offline = fakeWriter();
    const unseen = await saveClip(
      shot({ made: told.at(-1)! }),
      deps({
        writer: offline.writer,
        current: () => Promise.reject(new ApiError(0, 'network', 'No answer')),
      }),
    );
    expect(unseen.outcome).toMatchObject({ ok: false, code: 'failed' });
    expect(offline.calls).toEqual([]);
  });

  // Made on this device and sent before the screenshot went in: what was
  // typed into it before it went may have gone under its first draft.
  it('saves on a page made here and sent since only while its first draft is the clip’s text', async () => {
    const first = async () => {
      const { writer, calls } = fakeWriter();
      await saveClip(shot(), deps({ writer }));
      return { ...newPayload(calls[0]!.input as { title: string; markdown: string }) };
    };
    const clipped = await first();
    const typed = { ...clipped, markdown: `${clipped.markdown}Mine\n` };
    const cover = { ...clipped, extensions: { 'wikistow.cover': { emoji: '🌲' } } };
    for (const [answer, outcome] of [
      [(head: RevisionId) => ({ head, payload: clipped, region: OWNER_REGION }), { ok: true }],
      // With the link table the server's save works out from its text.
      [
        (head: RevisionId) => ({
          head,
          payload: { ...clipped, extensions: { 'wikistow.links': { v: 1, links: [] } } },
          region: OWNER_REGION,
        }),
        { ok: true },
      ],
      [
        (head: RevisionId) => ({ head, payload: typed, region: OWNER_REGION }),
        { ok: false, message: expect.stringContaining('Its page changed') },
      ],
      [
        (head: RevisionId) => ({ head, payload: cover, region: OWNER_REGION }),
        { ok: false, message: expect.stringContaining('Its page changed') },
      ],
      [
        () => ({ head: newId(RevisionId), payload: clipped, region: OWNER_REGION }),
        { ok: false, message: expect.stringContaining('Its page changed') },
      ],
      [
        () => Promise.reject(new ApiError(0, 'network', 'No answer')),
        { ok: false, message: expect.stringContaining('couldn’t see its page offline') },
      ],
      // A server that answers with a failure isn't offline.
      [
        () => Promise.reject(new ApiError(500, 'internal', 'Failed')),
        { ok: false, message: expect.stringContaining('Its page keeps your note and link.') },
      ],
    ] as const) {
      const { writer, calls, revisionId } = fakeWriter({ version: 5 });
      const saved = await saveClip(
        shot(),
        deps({ writer, current: async () => answer(revisionId) }),
      );
      expect(saved.outcome).toMatchObject(outcome);
      expect(calls.map((c) => c.call)).toEqual(
        outcome.ok ? ['newPageDraft', 'attach', 'save'] : ['newPageDraft', 'attach', 'letGo'],
      );
    }
    // Made on the server, its first draft is the clip's: nothing is read.
    const online = fakeWriter();
    const saved = await saveClip(
      shot(),
      deps({ writer: online.writer, current: () => Promise.reject(new Error('Not read')) }),
    );
    expect(saved.outcome).toMatchObject({ ok: true });
  });

  it('adds nothing on a change waiting here that another window saved into, however soon it goes', async () => {
    // Version 1 waits, saved into since the clip made it at 5.
    const waiting = { head: newId(RevisionId), payload: newPayload({ title: '', markdown: '' }) };
    const { writer, calls } = fakeWriter({ version: 5, waiting });
    const saved = await saveClip(shot(), deps({ writer }));
    expect(saved.outcome).toMatchObject({
      ok: false,
      message: expect.stringContaining('Its page changed since WikiStow made it'),
    });
    expect(calls.map((c) => c.call)).toEqual(['newPageDraft', 'attach', 'letGo']);
  });

  it('adds nothing to a page made here again after a reload, which the server may have already', async () => {
    // Its change made afresh here, waiting as made.
    const waiting = { head: newId(RevisionId), payload: newPayload({ title: '', markdown: '' }) };
    const { writer, calls } = fakeWriter({ version: 1, waiting });
    const making = {
      spaceId,
      pageId: newId(PageId),
      revisionId: newId(RevisionId),
      path: 'Home / News',
      making: true,
    };
    const saved = await saveClip(shot({ made: making }), deps({ writer }));
    expect(saved.outcome).toMatchObject({
      ok: false,
      message: expect.stringContaining('couldn’t see its page offline'),
    });
    expect(calls.map((c) => c.call)).toEqual(['newPageDraft', 'attach', 'letGo']);
    // Made again on the server, it wasn't there: its first draft is the clip's.
    const online = fakeWriter();
    const again = await saveClip(shot({ made: making }), deps({ writer: online.writer }));
    expect(again.outcome).toMatchObject({ ok: true });
  });

  it('adds nothing if its change waiting here is refused while the screenshot goes in', async () => {
    const payload = newPayload({ title: 'A [story]', markdown: 'Look at this\n' });
    const { writer, calls } = fakeWriter({
      version: 1,
      whileAttaching: { waiting: { head: null, payload } },
    });
    const saved = await saveClip(shot(), deps({ writer }));
    expect(saved.outcome).toMatchObject({
      ok: false,
      code: 'failed',
      message: expect.stringContaining('Its page keeps your note and link.'),
    });
    // Its file is let go of, and nothing saved into the refused change.
    expect(calls.map((c) => c.call)).toEqual(['newPageDraft', 'attach', 'letGo']);
  });

  it('says its page is made only partly until the screenshot is saved in it', async () => {
    const { writer, calls } = fakeWriter();
    const told: string[] = [];
    await saveClip(
      shot(),
      deps({
        writer,
        made: async (page) => {
          const stage = page.making ? 'making' : page.partial ? 'partly' : 'whole';
          told.push(`${stage} after ${calls.map((c) => c.call).join(',')}`);
        },
      }),
    );
    expect(told).toEqual([
      'making after ',
      'partly after newPageDraft',
      'whole after newPageDraft,attach,save',
    ]);
  });

  it('makes a page a reload cut short before it was made under the ID kept, with the screenshot', async () => {
    const { writer, calls } = fakeWriter();
    const pageId = newId(PageId);
    const revisionId = newId(RevisionId);
    const saved = await saveClip(
      shot({ made: { spaceId, pageId, revisionId, path: 'Home / News', making: true } }),
      deps({ writer }),
    );
    expect(saved.outcome).toMatchObject({ ok: true, pageId, images: { saved: 1, skipped: 0 } });
    expect(calls.map((c) => c.call)).toEqual(['newPageDraft', 'attach', 'save']);
    expect(calls[0]?.input).toMatchObject({ ids: { pageId, revisionId, sent: true } });
  });

  it('adds the screenshot to a page a reload cut short just after it was made, making no other', async () => {
    const pageId = newId(PageId);
    const revisionId = newId(RevisionId);
    const { writer, calls } = fakeWriter({ made: [pageId] });
    const told: ClipMade[] = [];
    const saved = await saveClip(
      shot({ made: { spaceId, pageId, revisionId, path: 'Home / News', making: true } }),
      deps({ writer, made: async (page) => void told.push(page) }),
    );
    expect(saved.outcome).toMatchObject({ ok: true, pageId, images: { saved: 1, skipped: 0 } });
    expect(calls.map((c) => c.call)).toEqual(['newPageDraft', 'attach', 'save']);
    const save = calls[2]!.input as DraftSave;
    expect(save.basedOn).toBe(revisionId);
    expect(save.payload.markdown).toContain('![Screenshot](attachment:att1)');
    expect(told).toEqual([{ spaceId, pageId, path: 'Home / News' }]);
  });

  it('saves the screenshot again if the page a reload cut short is in the trash already', async () => {
    const pageId = newId(PageId);
    const { writer, calls } = fakeWriter({ made: [pageId], gone: [pageId] });
    const person = chooser();
    const saved = await saveClip(
      shot({
        made: { spaceId, pageId, revisionId: newId(RevisionId), path: 'Home / News', making: true },
      }),
      deps({ writer, choose: person.choose }),
    );
    // Where the person says, as its folder may have been shared since (#1137).
    expect(person.why).toEqual(['pageGone']);
    expect(saved.outcome).toMatchObject({ ok: true, images: { saved: 1, skipped: 0 } });
    expect(saved.outcome).not.toMatchObject({ pageId });
    expect(calls.map((c) => c.call)).toEqual([
      'newPageDraft',
      'attach',
      'newPageDraft',
      'attach',
      'save',
    ]);
    // The new page's ID is kept before it's made, as any.
    const { ids: again } = calls[2]!.input as {
      ids: { pageId: PageId; revisionId: RevisionId; sent: boolean };
    };
    expect(again.pageId).not.toBe(pageId);
    expect(again.sent).toBe(false);
  });

  it('asks where to make a page gone again, never its folder as it is now, which may be shared since (#1137)', async () => {
    const pageId = newId(PageId);
    const elsewhere: ClipPlace = { spaceId, folderId: newId(FolderId), path: ['Home', 'Mine'] };
    const partly = shot({
      made: { spaceId, pageId, revisionId: newId(RevisionId), path: 'Home / News', partial: true },
    });
    const told: ClipMade[] = [];
    const { writer, calls } = fakeWriter({ gone: [pageId] });
    const person = chooser(elsewhere);
    const saved = await saveClip(
      partly,
      deps({ writer, choose: person.choose, made: async (page) => void told.push(page) }),
    );
    expect(person.why).toEqual(['pageGone']);
    expect(saved).toMatchObject({ outcome: { ok: true, path: 'Home / Mine' }, place: elsewhere });
    expect(calls[1]).toMatchObject({
      call: 'newPageDraft',
      input: { parentId: elsewhere.folderId },
    });
    // Main hears the folder chosen with the IDs, so a reload makes it there too.
    expect(told[0]).toMatchObject({ making: true, folderId: elsewhere.folderId });
    // Let go: nothing is made, and nothing goes where it was sent.
    const declined = fakeWriter({ gone: [pageId] });
    const dropped = await saveClip(partly, deps({ writer: declined.writer }));
    expect(dropped.outcome).toMatchObject({ ok: false, code: 'no-folder' });
    expect(declined.calls.map((c) => c.call)).toEqual(['attach']);
  });

  it('makes a page a reload cut short in the folder the person chose, or asks again (#1137)', async () => {
    const chosen = newId(FolderId);
    const making = {
      spaceId,
      pageId: newId(PageId),
      revisionId: newId(RevisionId),
      path: 'Home / Mine',
      making: true,
      folderId: chosen,
    };
    const there: ClipPlace = { spaceId, folderId: chosen, path: ['Home', 'Mine'] };
    const { writer, calls } = fakeWriter();
    const person = chooser();
    const saved = await saveClip(
      shot({ made: making }),
      deps({
        writer,
        places: async () => ({ places: [here, there], unread: new Set() }),
        choose: person.choose,
      }),
    );
    expect(saved.outcome).toMatchObject({ ok: true, pageId: making.pageId, path: 'Home / Mine' });
    expect(calls[0]).toMatchObject({ call: 'newPageDraft', input: { parentId: chosen } });
    expect(person.why).toEqual([]);
    // That folder can't take it any more: asked again, never the one it was sent to.
    const gone = fakeWriter();
    const again = chooser(null);
    const asked = await saveClip(
      shot({ made: making }),
      deps({ writer: gone.writer, choose: again.choose }),
    );
    expect(again.why).toEqual([undefined]);
    expect(asked.outcome).toMatchObject({ ok: false, code: 'no-folder' });
    expect(gone.calls).toEqual([]);
  });

  it('asks again when the place a clip that waited goes to refuses its page (#1166)', async () => {
    const { writer, calls } = fakeWriter({ refuseIn: [folderId] });
    const other: ClipPlace = { spaceId, folderId: null, path: ['Home'] };
    const person = chooser(other);
    const told: ClipMade[] = [];
    const saved = await saveClip(
      clip({ waited: true }),
      deps({
        writer,
        choose: person.choose,
        made: async (page) => {
          calls.push({ call: 'made', input: page });
          told.push(page);
        },
      }),
    );
    // Its folder, listed still, refused it: asked as for any folder gone.
    expect(person.why).toEqual([undefined]);
    expect(saved).toMatchObject({ outcome: { ok: true, path: 'Home' }, place: other });
    expect(calls.map((c) => c.call).slice(0, 5)).toEqual([
      'made',
      'newPageDraft',
      'made',
      'made',
      'newPageDraft',
    ]);
    // Main hears it is asking again, then the place chosen, under new IDs,
    // before it is made there.
    const [first, asking, second] = told;
    expect(asking).toMatchObject({ making: true, refused: true });
    expect(asking).not.toHaveProperty('folderId');
    expect(second).toMatchObject({ making: true, folderId: null });
    expect(second?.pageId).not.toBe(first?.pageId);
    expect(calls[4]?.input).toMatchObject({ ids: { sent: false } });
    // Let go: nothing is made.
    const refused = fakeWriter({ refuseIn: [folderId] });
    const dropped = await saveClip(clip({ waited: true }), deps({ writer: refused.writer }));
    expect(dropped.outcome).toMatchObject({ ok: false, code: 'no-folder' });
  });

  it('asks again, saying so, when a place the person chose refuses the page, under unsent IDs each time (#1166)', async () => {
    const chosen = newId(FolderId);
    const making = {
      spaceId,
      pageId: newId(PageId),
      revisionId: newId(RevisionId),
      path: 'Home / Mine',
      making: true,
      folderId: chosen,
    };
    const there: ClipPlace = { spaceId, folderId: chosen, path: ['Home', 'Mine'] };
    const { writer, calls } = fakeWriter({ refuseIn: [chosen] });
    // Chosen before a reload, it refuses; chosen again, it refuses again; then another.
    const answers = [there, here];
    const why: (string | undefined)[] = [];
    const told: ClipMade[] = [];
    const saved = await saveClip(
      shot({ made: making }),
      deps({
        writer,
        places: async () => ({ places: [here, there], unread: new Set() }),
        choose: async (_clip, _title, reason) => {
          why.push(reason);
          calls.push({ call: 'choose', input: reason });
          return answers.shift() ?? null;
        },
        made: async (page) => {
          told.push(page);
          if (page.making) calls.push({ call: page.refused ? 'asking' : 'making', input: page });
        },
        // Never made under the kept IDs: not found.
        current: async () => {
          throw new ApiError(404, 'not-found', 'Not found');
        },
      }),
    );
    // Each choice reaches main before the page is made there, and main
    // hears it is asking before each question.
    expect(calls.map((c) => c.call).filter((c) => c !== 'attach' && c !== 'save')).toEqual([
      'newPageDraft',
      'asking',
      'choose',
      'making',
      'newPageDraft',
      'asking',
      'choose',
      'making',
      'newPageDraft',
    ]);
    expect(why).toEqual(['refused', 'refused']);
    expect(saved).toMatchObject({ outcome: { ok: true, path: 'Home / News' }, place: here });
    const ids = calls
      .filter((c) => c.call === 'newPageDraft')
      .map((c) => (c.input as { ids: { pageId: PageId; sent: boolean } }).ids);
    // First under the kept IDs, which may be made already; after a refusal,
    // never used, under new ones, unsent, even in the same place.
    expect(ids.map((one) => one.sent)).toEqual([true, false, false]);
    expect(ids[0]?.pageId).toBe(making.pageId);
    expect(new Set(ids.map((one) => one.pageId)).size).toBe(3);
    // Each choice reaches main, with its folder, before the page is made there.
    expect(told.filter((page) => page.making)).toMatchObject([
      { refused: true, folderId: chosen },
      { making: true, folderId: chosen, pageId: ids[1]?.pageId },
      { refused: true, folderId: chosen },
      { making: true, folderId, pageId: ids[2]?.pageId },
    ]);
    expect(told.filter((page) => page.making && !page.refused)).toHaveLength(2);
  });

  it('asks again after a reload cut short asking where a refused clip goes, under unsent IDs (#1166)', async () => {
    const chosen = newId(FolderId);
    const there: ClipPlace = { spaceId, folderId: chosen, path: ['Home', 'Mine'] };
    const asking = {
      spaceId,
      pageId: newId(PageId),
      revisionId: newId(RevisionId),
      path: 'Home / Mine',
      making: true,
      refused: true,
      folderId: chosen,
    };
    // The places listed, as when read offline, still show the folder that refused it.
    const { writer, calls } = fakeWriter();
    const person = chooser(here);
    const saved = await saveClip(
      shot({ made: asking }),
      deps({
        writer,
        places: async () => ({ places: [here, there], unread: new Set() }),
        choose: person.choose,
      }),
    );
    expect(person.why).toEqual(['refused']);
    expect(saved).toMatchObject({ outcome: { ok: true, path: 'Home / News' }, place: here });
    expect(calls[0]).toMatchObject({
      call: 'newPageDraft',
      input: { parentId: folderId, ids: { sent: false } },
    });
    expect(calls[0]?.input).not.toMatchObject({ ids: { pageId: asking.pageId } });
  });

  it('finds the page a request before a reload made when its place refuses it again, making no second (#1166)', async () => {
    const chosen = newId(FolderId);
    const there: ClipPlace = { spaceId, folderId: chosen, path: ['Home', 'Mine'] };
    const making = {
      spaceId,
      pageId: newId(PageId),
      revisionId: newId(RevisionId),
      path: 'Home / Mine',
      making: true,
      folderId: chosen,
    };
    const run = (current: SaveClipDeps['current']) => {
      const { writer, calls } = fakeWriter({ refuseIn: [chosen] });
      const person = chooser(null);
      return {
        calls,
        person,
        saved: saveClip(
          clip({ made: making }),
          deps({
            writer,
            places: async () => ({ places: [here, there], unread: new Set() }),
            choose: person.choose,
            ...(current && { current }),
          }),
        ),
      };
    };
    // Made, and moved since out of the folder that refuses it: done, never asked.
    const moved = run(async () => ({
      head: making.revisionId,
      payload: newPayload({ title: 'A story', markdown: 'x' }),
      region: OWNER_REGION,
    }));
    expect((await moved.saved).outcome).toMatchObject({ ok: true, pageId: making.pageId });
    expect(moved.person.why).toEqual([]);
    expect(moved.calls.filter((c) => c.call === 'newPageDraft')).toHaveLength(1);
    // Never made, or in the trash: asked.
    const never = run(async () => {
      throw new ApiError(404, 'not-found', 'Not found');
    });
    expect((await never.saved).outcome).toMatchObject({ ok: false, code: 'no-folder' });
    expect(never.person.why).toEqual(['refused']);
    // It can't be told: nothing is made again.
    const unknown = run(async () => {
      throw new ApiError(500, 'internal', 'Failed');
    });
    expect((await unknown.saved).outcome).toMatchObject({ ok: false, code: 'not-allowed' });
    expect(unknown.person.why).toEqual([]);
  });

  it('says a proxy’s 404 isn’t allowed rather than ask again, as it says nothing of the place (#1166)', async () => {
    const { writer } = fakeWriter({
      refuseIn: [folderId],
      refusal: new ApiError(404, 'unreadable-response', 'Not JSON'),
    });
    // Asked, the person would choose once, then let it go.
    const answers: (ClipPlace | null)[] = [here];
    const why: (string | undefined)[] = [];
    const choose = async (_clip: DesktopClip, _title: string, reason?: string) => {
      why.push(reason);
      return answers.shift() ?? null;
    };
    const saved = await saveClip(clip({ waited: true }), deps({ writer, choose }));
    expect(why).toEqual([]);
    expect(saved.outcome).toMatchObject({ ok: false, code: 'not-allowed' });
  });

  it('asks again where to make a page gone when the place chosen for it refuses it (#1166)', async () => {
    const pageId = newId(PageId);
    const elsewhere: ClipPlace = { spaceId, folderId: newId(FolderId), path: ['Home', 'Mine'] };
    const partly = shot({
      made: { spaceId, pageId, revisionId: newId(RevisionId), path: 'Home / News', partial: true },
    });
    const { writer } = fakeWriter({ gone: [pageId], refuseIn: [elsewhere.folderId] });
    const answers = [elsewhere, here];
    const why: (string | undefined)[] = [];
    const saved = await saveClip(
      partly,
      deps({
        writer,
        choose: async (_clip, _title, reason) => {
          why.push(reason);
          return answers.shift() ?? null;
        },
      }),
    );
    expect(why).toEqual(['pageGone', 'refused']);
    expect(saved).toMatchObject({ outcome: { ok: true, path: 'Home / News' }, place: here });
  });

  it('makes a page under new IDs where the person chooses another place, as the kept ones may be made already (#1137)', async () => {
    const chosen = newId(FolderId);
    const making = {
      spaceId,
      pageId: newId(PageId),
      revisionId: newId(RevisionId),
      path: 'Home / Mine',
      making: true,
      folderId: chosen,
    };
    // Made already under the kept IDs, where it was to go, which the places no longer list.
    const { writer, calls } = fakeWriter({ made: [making.pageId] });
    const told: ClipMade[] = [];
    const saved = await saveClip(
      shot({ made: making }),
      deps({ writer, choose: chooser().choose, made: async (page) => void told.push(page) }),
    );
    expect(saved.outcome).toMatchObject({ ok: true, path: 'Home / News' });
    expect(saved.outcome).not.toMatchObject({ pageId: making.pageId });
    const { ids, parentId } = calls[0]!.input as {
      ids: { pageId: PageId; sent: boolean };
      parentId: FolderId;
    };
    expect(parentId).toBe(folderId);
    expect(ids).toMatchObject({ sent: false });
    expect(ids.pageId).not.toBe(making.pageId);
    // Each choice is kept before the page is made there, so the next reload makes it there.
    expect(told[0]).toMatchObject({ making: true, folderId, pageId: ids.pageId });
  });

  it('asks again when a place the person chose refuses the page, never trying the folder it was sent to (#1137, #1166)', async () => {
    const chosen = newId(FolderId);
    const there: ClipPlace = { spaceId, folderId: chosen, path: ['Home', 'Mine'] };
    const making = {
      spaceId,
      pageId: newId(PageId),
      revisionId: newId(RevisionId),
      path: 'Home / Mine',
      making: true,
      folderId: chosen,
    };
    const { writer, calls } = fakeWriter({ refuse: 'page' });
    // Asked again, the person lets it go.
    const person = chooser(null);
    const saved = await saveClip(
      shot({ made: making }),
      deps({
        writer,
        places: async () => ({ places: [here, there], unread: new Set() }),
        choose: person.choose,
        // Never made under the kept IDs.
        current: async () => {
          throw new ApiError(404, 'not-found', 'Not found');
        },
      }),
    );
    expect(person.why).toEqual(['refused']);
    expect(calls.map((c) => (c.input as { parentId: FolderId }).parentId)).toEqual([chosen]);
    expect(saved.outcome).toMatchObject({ ok: false, code: 'no-folder' });
  });

  it('tells main of the place the person chose before anything else is awaited, so a reload keeps it (#1137)', async () => {
    const pageId = newId(PageId);
    const said: string[] = [];
    const { writer } = fakeWriter({ gone: [pageId] });
    await saveClip(
      shot({
        made: {
          spaceId,
          pageId,
          revisionId: newId(RevisionId),
          path: 'Home / News',
          partial: true,
        },
      }),
      deps({
        writer,
        convert: async (html, text) => {
          said.push('convert');
          return { markdown: `${html.replace(/<[^>]+>/g, '') || text}\n`, faithful: true };
        },
        choose: async () => {
          said.push('choose');
          return here;
        },
        made: async (page) => void said.push(page.making ? 'making' : 'made'),
      }),
    );
    const asked = said.indexOf('choose');
    expect(said.slice(asked, asked + 2)).toEqual(['choose', 'making']);
  });

  it('says a partly made page’s first draft, so a reload can add the screenshot to it', async () => {
    const { writer, revisionId } = fakeWriter();
    const told: ClipMade[] = [];
    await saveClip(shot(), deps({ writer, made: async (page) => void told.push(page) }));
    // With the region the server made it in, which a screenshot added later goes only into.
    expect(told[1]).toMatchObject({ revisionId, partial: true, region: OWNER_REGION });
    // Made here, it has none yet: it is sealed where its folder is once sent.
    const here = fakeWriter({ version: 3 });
    const kept: ClipMade[] = [];
    await saveClip(
      shot(),
      deps({ writer: here.writer, made: async (page) => void kept.push(page) }),
    );
    expect(kept[1]).toMatchObject({ partial: true });
    expect(kept[1]).not.toHaveProperty('region');
  });

  // A page made partly is never put in the trash (#681): a person who can
  // add pages to a shared folder may not trash them, and a save that failed
  // after the trash would leave nothing of the note.
  describe('made partly before a reload', () => {
    const pageId = newId(PageId);
    const revisionId = newId(RevisionId);
    const partly = (fields: Partial<DesktopClip> = {}) =>
      shot({
        made: {
          spaceId,
          pageId,
          revisionId,
          path: 'Home / News',
          partial: true,
          region: OWNER_REGION,
        },
        ...fields,
      });

    it('adds the screenshot to it, making no other', async () => {
      const { writer, calls } = fakeWriter();
      const told: ClipMade[] = [];
      const saved = await saveClip(
        partly(),
        deps({ writer, made: async (page) => void told.push(page) }),
      );
      expect(saved.outcome).toEqual({
        ok: true,
        spaceId,
        pageId,
        title: 'A [story]',
        path: 'Home / News',
        images: { saved: 1, skipped: 0 },
        faithful: true,
      });
      expect(calls.map((c) => c.call)).toEqual(['attach', 'save']);
      const save = calls[1]?.input as DraftSave;
      expect(save.basedOn).toBe(revisionId);
      expect(save.payload.markdown).toContain('![Screenshot](attachment:att1)');
      expect(save.payload.attachments).toEqual([expect.objectContaining({ id: 'att1' })]);
      expect(told).toEqual([{ spaceId, pageId, path: 'Home / News' }]);
    });

    it('adds it even where the person can’t put pages in the trash', async () => {
      const { writer, calls } = fakeWriter({ refuse: 'delete-forbidden' });
      const saved = await saveClip(partly(), deps({ writer }));
      expect(saved.outcome).toMatchObject({ ok: true, pageId });
      expect(calls.map((c) => c.call)).toEqual(['attach', 'save']);
    });

    it('adds it even if the folders can’t be loaded', async () => {
      const { writer, calls } = fakeWriter();
      const saved = await saveClip(
        partly(),
        deps({ writer, places: () => Promise.reject(new ApiError(500, 'internal', 'No')) }),
      );
      expect(saved.outcome).toMatchObject({ ok: true, pageId });
      expect(calls.map((c) => c.call)).toEqual(['attach', 'save']);
    });

    it('keeps it, with the note and link, if the screenshot can’t be added', async () => {
      for (const refuse of ['attach', 'attach-failed'] as const) {
        const { writer, calls } = fakeWriter({ refuse });
        const saved = await saveClip(partly(), deps({ writer }));
        expect(saved.outcome).toMatchObject({
          ok: false,
          code: refuse === 'attach' ? 'too-large' : 'failed',
          message: expect.stringContaining('Its page keeps your note and link.'),
        });
        expect(calls.map((c) => c.call)).not.toContain('deleteNode');
        expect(calls.map((c) => c.call)).not.toContain('newPageDraft');
      }
    });

    // The page as the clip wrote it, first without the screenshot, then with it as `att1`.
    async function written() {
      const { writer, calls } = fakeWriter();
      await saveClip(shot(), deps({ writer }));
      const first = calls[0]!.input as { title: string; markdown: string };
      const whole = (calls[2]!.input as DraftSave).payload;
      return { first: { ...newPayload(first), attachments: [] }, whole };
    }

    it('adds it on the draft the server has now, keeping all else the person changed', async () => {
      const { first } = await written();
      const head = newId(RevisionId);
      const cover = { 'wikistow.cover': { emoji: '🌲' } };
      const markdown = first.markdown.replace(
        'clipped: 2026-11-13',
        'clipped: 2026-11-13\nmine: yes',
      );
      const { writer, calls } = fakeWriter();
      const saved = await saveClip(
        partly(),
        deps({
          writer,
          current: async () => ({
            head,
            payload: { ...first, markdown, extensions: cover },
            region: OWNER_REGION,
          }),
        }),
      );
      expect(saved.outcome).toMatchObject({ ok: true, pageId });
      expect(calls.map((c) => c.call)).toEqual(['attach', 'save']);
      const save = calls[1]!.input as DraftSave;
      expect(save.basedOn).toBe(head);
      expect(save.payload.extensions).toEqual(cover);
      expect(save.payload.markdown).toContain('mine: yes');
      expect(save.payload.markdown).toContain('![Screenshot](attachment:att1)');
    });

    it('leaves it as the person changed it on the server, adding nothing', async () => {
      const { first } = await written();
      const { writer, calls } = fakeWriter();
      const saved = await saveClip(
        partly(),
        deps({
          writer,
          current: async () => ({
            head: newId(RevisionId),
            payload: { ...first, markdown: `${first.markdown}My words\n` },
            region: OWNER_REGION,
          }),
        }),
      );
      expect(saved.outcome).toMatchObject({
        ok: false,
        message: expect.stringContaining('Its page changed since WikiStow made it'),
      });
      expect(calls).toEqual([]);
    });

    it('finds the screenshot in it already, on the server or here, adding no other', async () => {
      const { whole } = await written();
      const head = newId(RevisionId);
      const online = fakeWriter();
      const onServer = await saveClip(
        partly(),
        deps({
          writer: online.writer,
          current: async () => ({ head, payload: whole, region: OWNER_REGION }),
        }),
      );
      expect(onServer.outcome).toMatchObject({ ok: true, pageId });
      expect(online.calls).toEqual([]);
      const offline = fakeWriter({ waiting: { head, payload: whole } });
      const here = await saveClip(partly(), deps({ writer: offline.writer }));
      expect(here.outcome).toMatchObject({ ok: true, pageId });
      expect(offline.calls).toEqual([]);
    });

    it('fails, keeping it, if its change waiting here was refused, screenshot and all', async () => {
      const { whole } = await written();
      const { writer, calls } = fakeWriter({ waiting: { head: null, payload: whole } });
      const saved = await saveClip(partly(), deps({ writer }));
      expect(saved.outcome).toMatchObject({ ok: false, code: 'failed' });
      expect(calls).toEqual([]);
    });

    it('makes it again if the server says it’s gone, and adds nothing offline, unseen', async () => {
      const gone = fakeWriter();
      const remade = await saveClip(
        partly(),
        deps({
          writer: gone.writer,
          current: () => Promise.reject(new ApiError(404, 'not-found', 'Not found')),
          choose: chooser().choose,
        }),
      );
      expect(remade.outcome).toMatchObject({ ok: true });
      expect(remade.outcome).not.toMatchObject({ pageId });
      expect(gone.calls.map((c) => c.call)).toEqual(['newPageDraft', 'attach', 'save']);
      const offline = fakeWriter();
      const added = await saveClip(
        partly(),
        deps({
          writer: offline.writer,
          current: () => Promise.reject(new ApiError(0, 'network', 'No answer')),
        }),
      );
      expect(added.outcome).toMatchObject({
        ok: false,
        message: expect.stringContaining('couldn’t see its page offline'),
      });
      expect(offline.calls).toEqual([]);
    });

    it('looks at the page again once the screenshot is in, as the queue may send it meanwhile', async () => {
      const { first } = await written();
      // Sent while the screenshot went in, with the person's words in it, under its first draft.
      const edited = { ...first, markdown: `${first.markdown}My words\n` };
      const sent = fakeWriter({
        waiting: { head: revisionId, payload: first },
        whileAttaching: { waiting: null },
      });
      const saved = await saveClip(
        partly(),
        deps({
          writer: sent.writer,
          current: async () => ({ head: revisionId, payload: edited, region: OWNER_REGION }),
        }),
      );
      expect(saved.outcome).toMatchObject({
        ok: false,
        message: expect.stringContaining('Its page changed since WikiStow made it'),
      });
      // The screenshot it won't list is let go of (#1048).
      expect(sent.calls.map((c) => c.call)).toEqual(['attach', 'letGo']);
      // Refused by the server meanwhile: the person sorts that out first.
      const refused = fakeWriter({
        waiting: { head: revisionId, payload: first },
        whileAttaching: { waiting: { head: null, payload: first } },
      });
      const stopped = await saveClip(partly(), deps({ writer: refused.writer }));
      expect(stopped.outcome).toMatchObject({ ok: false, code: 'failed' });
      expect(refused.calls.map((c) => c.call)).toEqual(['attach', 'letGo']);
    });

    it('keeps it if a 404 isn’t the server’s own, making no other', async () => {
      const proxy = new ApiError(404, 'unreadable-response', 'Not JSON');
      const read = fakeWriter();
      const unread = await saveClip(
        partly(),
        deps({ writer: read.writer, current: () => Promise.reject(proxy) }),
      );
      expect(unread.outcome).toMatchObject({ ok: false, code: 'failed' });
      expect(read.calls).toEqual([]);
      const attaching = fakeWriter();
      const writer = { ...attaching.writer, attach: () => Promise.reject(proxy) } as PageWriter;
      const unattached = await saveClip(partly(), deps({ writer }));
      expect(unattached.outcome).toMatchObject({ ok: false, code: 'failed' });
      expect(attaching.calls).toEqual([]);
    });

    it('adds it in the folder the person chose, though the one it was sent to waits for the trash', async () => {
      const chosen = newId(FolderId);
      const tree = spaceTree([folderId, chosen], [[pageId, chosen]]);
      const { writer, calls } = fakeWriter();
      const saved = await saveClip(
        partly({ waited: true }),
        deps({
          writer,
          trashedHere: async (page) =>
            hiddenByTrash(tree, spaceId, [trashOf(folderId)], page.pageId),
        }),
      );
      expect(saved.outcome).toMatchObject({ ok: true, pageId });
      expect(calls.map((c) => c.call)).toEqual(['attach', 'save']);
    });

    it('looks for its folder again if the person put that in the trash here meanwhile', async () => {
      const { writer, calls } = fakeWriter();
      const saved = await saveClip(
        partly(),
        deps({
          writer,
          trashedHere: async () => true,
          // As the tree shows it once the folder is in the trash.
          places: async () => ({ places: [], unread: new Set() }),
        }),
      );
      expect(saved.outcome).toMatchObject({ ok: false, code: 'no-folder' });
      expect(calls).toEqual([]);
    });

    it('leaves its change waiting here alone if another window saved into it meanwhile', async () => {
      const { first } = await written();
      const { writer, calls } = fakeWriter({
        waiting: { head: revisionId, payload: first },
        savedSince: true,
      });
      const saved = await saveClip(partly(), deps({ writer }));
      expect(saved.outcome).toMatchObject({
        ok: false,
        message: expect.stringContaining('Its page changed since WikiStow made it'),
      });
      expect(calls).toEqual([]);
    });

    it('says its page changed if the server has a newer draft of it', async () => {
      const { writer, calls } = fakeWriter({ refuse: 'save' });
      const saved = await saveClip(partly(), deps({ writer }));
      expect(saved.outcome).toMatchObject({
        ok: false,
        code: 'failed',
        message: expect.stringContaining('Its page changed since WikiStow made it'),
      });
      expect(calls.map((c) => c.call)).toEqual(['attach', 'save', 'letGo']);
    });

    // A share of the space, which a page can be moved into.
    const share = { kind: 'share', spaceId, shareId: newId(ShareId) } as const;

    it('adds it on the server only in the region its folder was in as the clip made it, which the save names (#1095)', async () => {
      const { first } = await written();
      const { writer, calls } = fakeWriter();
      const made = {
        spaceId,
        pageId,
        revisionId,
        path: 'Home / News',
        partial: true,
        region: share,
      };
      // What main holds when the save goes, as a reload just then would leave it.
      const told: { page: ClipMade; saves: number }[] = [];
      const saved = await saveClip(
        partly({ made }),
        deps({
          writer,
          current: async () => ({ head: revisionId, payload: first, region: share }),
          made: async (page) =>
            void told.push({ page, saves: calls.filter((c) => c.call === 'save').length }),
        }),
      );
      expect(saved.outcome).toMatchObject({ ok: true, pageId });
      expect(calls.map((c) => c.call)).toEqual(['attach', 'save']);
      expect(calls[1]!.input).toMatchObject({
        basedOn: revisionId,
        basedOnRegion: share,
        onlyThere: true,
      });
      // Main hears it may be in before the save goes, then that it is.
      expect(told).toEqual([
        { page: { ...made, unsure: true }, saves: 0 },
        { page: { spaceId, pageId, path: 'Home / News' }, saves: 1 },
      ]);
    });

    it('says the page moved, adding nothing, if it opens in another region now (#1095)', async () => {
      const { first } = await written();
      // Moved into a share on another device while locked: a move writes no
      // draft, and wraps every version again, its first draft included.
      const { writer, calls } = fakeWriter();
      const saved = await saveClip(
        partly(),
        deps({
          writer,
          current: async () => ({ head: revisionId, payload: first, region: share }),
        }),
      );
      expect(saved.outcome).toMatchObject({
        ok: false,
        code: 'failed',
        message: expect.stringContaining('moved into or out of a share'),
      });
      expect(calls).toEqual([]);
      // Moved after it was read: the server refuses the save, in the region it was made in.
      const late = fakeWriter({ refuse: 'save-moved' });
      const refused = await saveClip(
        partly(),
        deps({
          writer: late.writer,
          current: async () => ({ head: revisionId, payload: first, region: OWNER_REGION }),
        }),
      );
      expect(refused.outcome).toMatchObject({
        message: expect.stringContaining('moved into or out of a share'),
      });
      expect(late.calls.map((c) => c.call)).toEqual(['attach', 'save', 'letGo']);
    });

    it('adds nothing on the server where the clip didn’t know its region, but finds it done (#1095)', async () => {
      const { first, whole } = await written();
      const unknown = { spaceId, pageId, revisionId, path: 'Home / News', partial: true };
      const blind = fakeWriter();
      const kept = await saveClip(
        partly({ made: unknown }),
        deps({
          writer: blind.writer,
          current: async () => ({ head: revisionId, payload: first, region: OWNER_REGION }),
        }),
      );
      expect(kept.outcome).toMatchObject({
        ok: false,
        message: expect.stringContaining('Its page keeps your note and link.'),
      });
      expect(blind.calls).toEqual([]);
      // Saved with it already, just before a reload: done, wherever it is now.
      const saved = fakeWriter();
      const done = await saveClip(
        partly({ made: unknown }),
        deps({
          writer: saved.writer,
          current: async () => ({ head: newId(RevisionId), payload: whole, region: share }),
        }),
      );
      expect(done.outcome).toMatchObject({ ok: true, pageId });
      expect(saved.calls).toEqual([]);
    });

    it('never leaves it to wait here for a page the server has, as the queue would send it wherever the page is then (#1095)', async () => {
      const { first, whole } = await written();
      // A change waiting here for a page the server has, or may have, as one being sent.
      for (const kind of ['draft', 'sending'] as const) {
        const waits = fakeWriter({ waiting: { head: revisionId, payload: first, kind } });
        const kept = await saveClip(partly(), deps({ writer: waits.writer }));
        expect(kept.outcome).toMatchObject({
          ok: false,
          message: expect.stringContaining('Its page keeps your note and link.'),
        });
        expect(waits.calls).toEqual([]);
        // One holding the screenshot already, saved just before a reload, is done.
        const saved = fakeWriter({ waiting: { head: revisionId, payload: whole, kind } });
        const done = await saveClip(partly(), deps({ writer: saved.writer }));
        expect(done.outcome).toMatchObject({ ok: true, pageId });
        expect(saved.calls).toEqual([]);
      }
    });

    it('says it can’t confirm the screenshot went in when the save gets no answer, and main hears so (#1095)', async () => {
      const { first, whole } = await written();
      const current = async () => ({ head: revisionId, payload: first, region: OWNER_REGION });
      const unsure = expect.stringContaining('couldn’t confirm whether the screenshot was added');
      // No answer, or an answer to it that can't be read: it may have landed.
      for (const refuse of ['save-offline', 'save-unread'] as const) {
        const lost = fakeWriter({ refuse });
        const told: ClipMade[] = [];
        const saved = await saveClip(
          partly(),
          deps({ writer: lost.writer, current, made: async (page) => void told.push(page) }),
        );
        // Never said unsaved.
        expect(saved).toMatchObject({ outcome: { ok: false, message: unsure }, unsure: true });
        expect(lost.calls.map((c) => c.call)).toEqual(['attach', 'save', 'letGo']);
        // Main still holds it made partly, and that it may be in.
        expect(told).toEqual([{ ...partly().made, unsure: true }]);
      }
      // A lock hid that: the next unlock reads the page, and says the same where it can't.
      const again = partly({ made: { ...partly().made!, unsure: true } });
      for (const error of [
        new ApiError(0, 'network', 'No answer'),
        new ApiError(500, 'internal', 'No'),
      ]) {
        const blind = fakeWriter();
        const saved = await saveClip(
          again,
          deps({ writer: blind.writer, current: () => Promise.reject(error) }),
        );
        expect(saved).toMatchObject({ outcome: { ok: false, message: unsure }, unsure: true });
        expect(blind.calls).toEqual([]);
      }
      // Nor makes another for a page gone, on the server or waiting here for the trash, which may hold it.
      for (const run of [
        { current: () => Promise.reject(new ApiError(404, 'not-found', 'Not found')) },
        { trashedHere: async () => true },
      ]) {
        const gone = fakeWriter();
        const saved = await saveClip(again, deps({ writer: gone.writer, ...run }));
        expect(saved).toMatchObject({ outcome: { ok: false, message: unsure }, unsure: true });
        expect(gone.calls).toEqual([]);
      }
      // Nor where something else stops it: a change waiting here, or the page changed since.
      const { whole: shown } = await written();
      const renamed = { ...shown, title: 'Renamed' };
      for (const run of [
        {
          writer: fakeWriter({ waiting: { head: revisionId, payload: first, kind: 'draft' } })
            .writer,
        },
        {
          writer: fakeWriter().writer,
          current: async () => ({
            head: newId(RevisionId),
            payload: renamed,
            region: OWNER_REGION,
          }),
        },
      ]) {
        const saved = await saveClip(again, deps(run));
        expect(saved).toMatchObject({ outcome: { ok: false, message: unsure }, unsure: true });
      }
      // Read, it was in after all: done.
      const landed = fakeWriter();
      const done = await saveClip(
        again,
        deps({
          writer: landed.writer,
          current: async () => ({ head: newId(RevisionId), payload: whole, region: OWNER_REGION }),
        }),
      );
      expect(done.outcome).toMatchObject({ ok: true, pageId });
      expect(landed.calls).toEqual([]);
      // Read, it wasn't: it goes in now.
      const missed = fakeWriter();
      const added = await saveClip(again, deps({ writer: missed.writer, current }));
      expect(added.outcome).toMatchObject({ ok: true, pageId });
      expect(missed.calls.map((c) => c.call)).toEqual(['attach', 'save']);
    });

    it('keeps it if the screenshot is gone, making nothing', async () => {
      const { writer, calls } = fakeWriter();
      const saved = await saveClip(partly({ screenshot: null }), deps({ writer }));
      expect(saved.outcome).toMatchObject({ ok: false, code: 'failed' });
      expect(calls).toEqual([]);
    });

    it('saves the screenshot again if the page is in the trash already', async () => {
      const { writer, calls } = fakeWriter({ gone: [pageId] });
      const saved = await saveClip(partly(), deps({ writer, choose: chooser().choose }));
      expect(saved.outcome).toMatchObject({ ok: true, images: { saved: 1, skipped: 0 } });
      expect(saved.outcome).not.toMatchObject({ pageId });
      expect(calls.map((c) => c.call)).toEqual(['attach', 'newPageDraft', 'attach', 'save']);
    });
  });

  it('finishes a screenshot whose page was made whole before a reload, making no other', async () => {
    const { writer, calls } = fakeWriter();
    const pageId = newId(PageId);
    const saved = await saveClip(
      shot({ made: { spaceId, pageId, path: 'Home / News' } }),
      deps({ writer }),
    );
    expect(saved.outcome).toMatchObject({ ok: true, pageId, images: { saved: 1, skipped: 0 } });
    expect(calls).toEqual([]);
  });

  it('refuses a screenshot clip with no screenshot, making nothing', async () => {
    const { writer, calls } = fakeWriter();
    const saved = await saveClip(shot({ screenshot: null }), deps({ writer }));
    expect(saved.outcome).toMatchObject({ ok: false, code: 'failed' });
    expect(calls).toEqual([]);
  });
});

// Offline, a clip waits in this device's queue. A lock closes the queue: a
// write after it keeps nothing, so the clip waits for the next unlock, and
// is saved whole then, rather than said saved without its images (#670).
describe('a lock while an offline clip saves', () => {
  const who = {
    identity: generateIdentity({ id: newId(IdentityId), kind: 'human' }),
    installationId: newId(InstallationId),
  };
  const offline = new ApiError(0, 'network', 'No answer');
  const server: ServerWrites = {
    createPage: () => Promise.reject(offline),
    createFolder: () => Promise.reject(offline),
    saveDraft: () => Promise.reject(offline),
    uploadAttachment: () => Promise.reject(offline),
    uploadBlob: () => Promise.reject(offline),
    updateMetadata: () => Promise.reject(offline),
    deleteNode: () => Promise.reject(offline),
  };
  // A session over `store`, offline; `lockAfterAttach` locks it as soon as a file is attached.
  async function unlock(store: KeptStore, { lockAfterAttach = false } = {}) {
    const kept = await keptOperations.KeptContent.open(store, who);
    const writer = createPageWriter({ queue: kept.queue, server, isOnline: () => false });
    const locking: PageWriter = {
      ...writer,
      attach: async (page, file) => {
        const ref = await writer.attach(page, file);
        if (lockAfterAttach) kept.close();
        return ref;
      },
    };
    return { kept, writer: locking };
  }
  // Main's copy of the clip, as `clipMade` keeps it.
  const mainCopy = () => {
    let made: ClipMade | null = null;
    return { made: async (page: ClipMade) => void (made = page), copy: () => made };
  };
  const pages = async (kept: keptOperations.KeptContent) =>
    (await kept.queue.entries()).filter((entry) => entry.kind === 'page');

  async function saveAcrossLock(
    first: DesktopClip,
    convert?: SaveClipDeps['convert'],
    unlocked: Partial<SaveClipDeps> = {},
  ) {
    const store = memoryKeptStore();
    const main = mainCopy();
    const locked = await unlock(store, { lockAfterAttach: true });
    const before = await saveClip(
      first,
      deps({ writer: locked.writer, made: main.made, ...(convert && { convert }) }),
    );
    // Unlocked again: the clip, as main holds it, is saved again.
    const again = await unlock(store);
    const after = await saveClip(
      { ...first, made: main.copy() },
      deps({ writer: again.writer, made: main.made, ...(convert && { convert }), ...unlocked }),
    );
    return { before, after, kept: again.kept };
  }

  const screenshotClip = () =>
    clip({
      mode: 'screenshot',
      html: '',
      note: 'Look at this',
      screenshot: { bytes: PNG, mediaType: 'image/png' },
    });
  const plainText: SaveClipDeps['convert'] = async (html) => ({
    markdown: `${html.replace(/<[^>]+>/g, '')}\n`,
    faithful: true,
  });

  it('saves a screenshot clip offline on the page it made, as the queue keeps it', async () => {
    const { kept, writer } = await unlock(memoryKeptStore());
    const saved = await saveClip(screenshotClip(), deps({ writer, convert: plainText }));
    expect(saved.outcome).toMatchObject({ ok: true, images: { saved: 1, skipped: 0 } });
    const [page, ...others] = await pages(kept);
    expect(others).toEqual([]);
    expect((page as QueuedPage).payload.attachments).toHaveLength(1);
  });

  it('keeps a screenshot clip for the unlock, and saves it with its screenshot then', async () => {
    const { before, after, kept } = await saveAcrossLock(screenshotClip(), plainText);
    expect(before.outcome).toMatchObject({ ok: false, code: 'failed' });
    expect(after.outcome).toMatchObject({ ok: true, images: { saved: 1, skipped: 0 } });
    // One page, the one said saved, showing its screenshot, whose file waits with it.
    const [page, ...others] = await pages(kept);
    expect(others).toEqual([]);
    expect(page).toMatchObject({ id: (after.outcome as { pageId: PageId }).pageId });
    const { payload } = page as QueuedPage;
    expect(payload.attachments).toHaveLength(1);
    expect(payload.markdown).toContain(`![Screenshot](attachment:${payload.attachments[0]!.id})`);
    expect(await kept.queue.blob(payload.attachments[0]!.blobHash)).not.toBeNull();
    // Nothing waits to go to the trash: the page left behind was never sent.
    expect((await kept.queue.entries()).filter((entry) => entry.kind === 'delete')).toEqual([]);
  });

  it('adds the screenshot at the unlock to the page it left, even if the folders can’t be loaded', async () => {
    const { before, after, kept } = await saveAcrossLock(screenshotClip(), plainText, {
      places: () => Promise.reject(new ApiError(500, 'internal', 'No')),
    });
    expect(before.outcome).toMatchObject({ ok: false, code: 'failed' });
    expect(after.outcome).toMatchObject({ ok: true, images: { saved: 1, skipped: 0 } });
    const [page, ...others] = await pages(kept);
    expect(others).toEqual([]);
    expect(page).toMatchObject({ id: (after.outcome as { pageId: PageId }).pageId });
    expect((page as QueuedPage).payload.markdown).toContain('![Screenshot](attachment:');
  });

  it('keeps a page made partly that was sent, putting nothing in the trash and making no other', async () => {
    // Sent before going offline: a trash waiting here would be refused once
    // sent, to a person who can add pages but not trash them (#681). Its
    // draft on the server can't be seen offline, so nothing is written on it.
    const pageId = newId(PageId);
    const revisionId = newId(RevisionId);
    const { kept, writer } = await unlock(memoryKeptStore());
    const saved = await saveClip(
      {
        ...screenshotClip(),
        made: { spaceId, pageId, revisionId, path: 'Home / News', partial: true },
      },
      deps({
        writer,
        convert: plainText,
        current: () => Promise.reject(new ApiError(0, 'network', 'No answer')),
      }),
    );
    expect(saved.outcome).toMatchObject({ ok: false, code: 'failed' });
    expect(await kept.queue.entries()).toEqual([]);
  });

  it('leaves the page a lock cut short as the person changed it, rather than write over it', async () => {
    const store = memoryKeptStore();
    const main = mainCopy();
    const first = screenshotClip();
    const locked = await unlock(store, { lockAfterAttach: true });
    await saveClip(first, deps({ writer: locked.writer, made: main.made, convert: plainText }));
    // Unlocked, the person writes in the page before the clip is saved again.
    const again = await unlock(store);
    const { pageId, spaceId: at } = main.copy()!;
    const drafts = again.writer.draft({ spaceId: at, pageId }, { seen: null });
    const basedOn = (await drafts.waitingHead())!;
    await drafts.save({ basedOn, payload: newPayload({ title: 'Mine', markdown: 'My words\n' }) });
    const after = await saveClip(
      { ...first, made: main.copy() },
      deps({ writer: again.writer, made: main.made, convert: plainText }),
    );
    expect(after.outcome).toMatchObject({ ok: false, code: 'failed' });
    const [page, ...others] = await pages(again.kept);
    expect(others).toEqual([]);
    expect((page as QueuedPage).payload).toMatchObject({ title: 'Mine', markdown: 'My words\n' });
  });

  it('keeps what else the person changed in the page a lock cut short, such as its cover', async () => {
    const store = memoryKeptStore();
    const main = mainCopy();
    const first = screenshotClip();
    const locked = await unlock(store, { lockAfterAttach: true });
    await saveClip(first, deps({ writer: locked.writer, made: main.made, convert: plainText }));
    const again = await unlock(store);
    const { pageId, spaceId: at } = main.copy()!;
    const drafts = again.writer.draft({ spaceId: at, pageId }, { seen: null });
    const basedOn = (await drafts.waitingHead())!;
    const waiting = (await drafts.waitingChange())!;
    const extensions = { 'wikistow.cover': { emoji: '🌲' } };
    await drafts.save({ basedOn, payload: { ...waiting.payload, extensions } });
    const after = await saveClip(
      { ...first, made: main.copy() },
      deps({ writer: again.writer, made: main.made, convert: plainText }),
    );
    expect(after.outcome).toMatchObject({ ok: true, pageId });
    const [page] = (await pages(again.kept)) as QueuedPage[];
    expect(page!.payload.extensions).toEqual(extensions);
    expect(page!.payload.markdown).toContain('![Screenshot](attachment:');
  });

  it('finds the screenshot saved already when a reload came just after, adding no other', async () => {
    const store = memoryKeptStore();
    const told: ClipMade[] = [];
    const { kept, writer } = await unlock(store);
    const first = screenshotClip();
    const before = await saveClip(
      first,
      deps({ writer, made: async (page) => void told.push(page), convert: plainText }),
    );
    expect(before.outcome).toMatchObject({ ok: true });
    const [saved] = (await pages(kept)) as QueuedPage[];
    // Main heard it was made partly, but not yet that it is whole.
    const partly = told.find((page) => page.partial)!;
    const after = await saveClip({ ...first, made: partly }, deps({ writer, convert: plainText }));
    expect(after.outcome).toMatchObject({ ok: true, pageId: partly.pageId });
    const [page, ...others] = await pages(kept);
    expect(others).toEqual([]);
    expect((page as QueuedPage).payload.attachments).toEqual(saved!.payload.attachments);
  });

  it('keeps the properties of the page a lock cut short when it adds the screenshot', async () => {
    const { kept, after } = await saveAcrossLock(screenshotClip(), plainText, {
      today: '2026-11-14',
    });
    expect(after.outcome).toMatchObject({ ok: true });
    const [page] = await pages(kept);
    expect((page as QueuedPage).payload.markdown).toContain('clipped: 2026-11-13');
  });

  it('makes the clip again if the person put its page made partly in the trash here meanwhile', async () => {
    // Sent, then put in the trash offline: the trash waits to be sent.
    const pageId = newId(PageId);
    const revisionId = newId(RevisionId);
    const { kept, writer } = await unlock(memoryKeptStore());
    await writer.deleteNode({ spaceId, nodeId: pageId, node: 'page', name: 'Clip' });
    const tree = spaceTree([folderId], [[pageId, folderId]]);
    const trashedHere = async (page: { pageId: PageId }) =>
      hiddenByTrash(tree, spaceId, await kept.queue.entries(), page.pageId);
    const saved = await saveClip(
      {
        ...screenshotClip(),
        made: { spaceId, pageId, revisionId, path: 'Home / News', partial: true },
      },
      deps({ writer, convert: plainText, trashedHere, choose: chooser().choose }),
    );
    expect(saved.outcome).toMatchObject({ ok: true, images: { saved: 1, skipped: 0 } });
    expect(saved.outcome).not.toMatchObject({ pageId });
    const [page, ...others] = await pages(kept);
    expect(others).toEqual([]);
    expect(page).toMatchObject({ id: (saved.outcome as { pageId: PageId }).pageId });
    expect((page as QueuedPage).payload.markdown).toContain('![Screenshot](attachment:');
  });

  it('keeps the page another window picked for a link in the change the screenshot goes into (#1128)', async () => {
    const store = memoryKeptStore();
    const main = mainCopy();
    const first = clip({
      mode: 'screenshot',
      html: '',
      note: 'See [[Twin]]',
      screenshot: { bytes: PNG, mediaType: 'image/png' },
    });
    const locked = await unlock(store, { lockAfterAttach: true });
    await saveClip(first, deps({ writer: locked.writer, made: main.made, convert: plainText }));
    // Unlocked, another window opens the page and picks which Twin its
    // link opens: only the change's picks say so, as the text is the same.
    const again = await unlock(store);
    const { pageId, spaceId: at } = main.copy()!;
    const twin = newId(PageId);
    const key = linkKey({ target: 'Twin' });
    const other = again.writer.draft({ spaceId: at, pageId }, { seen: null });
    const basedOn = (await other.waitingHead())!;
    const { payload } = (await other.waitingChange())!;
    expect(payload.markdown).toContain('[[Twin]]');
    await other.save({ basedOn, payload, linkChoices: new Map([[key, twin]]) });
    const after = await saveClip(
      { ...first, made: main.copy() },
      deps({ writer: again.writer, made: main.made, convert: plainText }),
    );
    expect(after.outcome).toMatchObject({ ok: true, pageId });
    const [page, ...others] = (await pages(again.kept)) as QueuedPage[];
    expect(others).toEqual([]);
    expect(page!.payload.markdown).toContain('![Screenshot](attachment:');
    expect(page!.picks).toEqual({ [key]: twin });
  });

  it('says a text clip’s images a lock stopped weren’t saved, keeping them as links', async () => {
    const store = memoryKeptStore();
    const { kept, writer } = await unlock(store, { lockAfterAttach: true });
    const saved = await saveClip(
      clip({ html: '<p>Hi<img src="https://cdn.test/a.png"></p>' }),
      deps({ writer }),
    );
    expect(saved.outcome).toMatchObject({ ok: true, images: { saved: 0, skipped: 1 } });
    const after = await unlock(store);
    const [page, ...others] = await pages(after.kept);
    expect(others).toEqual([]);
    expect(page).toMatchObject({ id: (saved.outcome as { pageId: PageId }).pageId });
    expect((page as QueuedPage).payload.markdown).toContain('Hi[](https://cdn.test/a.png)');
    expect(kept.closed).toBe(true);
  });
});

// Another window writing to the clip's new page while its files go up
// (#1059): the clip's save names the page as the clip left it, so it meets
// theirs as a conflict, and the page stays as they wrote it.
describe('another window’s change to a clip’s page', () => {
  const who = {
    identity: generateIdentity({ id: newId(IdentityId), kind: 'human' }),
    installationId: newId(InstallationId),
  };
  async function online() {
    const kept = await keptOperations.KeptContent.open(memoryKeptStore(), who);
    const saves: unknown[] = [];
    const server = {
      createPage: async () => {},
      uploadBlob: async () => {},
      saveDraft: async (input: unknown) => {
        saves.push(input);
        return {} as never;
      },
    } as unknown as ServerWrites;
    const writer = createPageWriter({ queue: kept.queue, server, isOnline: () => true });
    return { kept, writer, saves };
  }
  // A writer whose `attach` lets another window, offline, queue its change to the page first.
  const typedIntoWhileAttaching = (writer: PageWriter, kept: keptOperations.KeptContent) =>
    ({
      ...writer,
      attach: async (page, file) => {
        const ref = await writer.attach(page, file);
        const theirs = createPageWriter({
          queue: kept.queue,
          server: {} as ServerWrites,
          isOnline: () => false,
        }).draft(page, { seen: null });
        const basedOn = (await theirs.waitingHead()) ?? newId(RevisionId);
        await theirs.save({ basedOn, payload: newPayload({ title: 'Mine', markdown: 'Mine\n' }) });
        return ref;
      },
    }) as PageWriter;

  it('isn’t taken for the clip’s own, nor written over, made online or here', async () => {
    for (const parentWaits of [false, true]) {
      const { kept, writer, saves } = await online();
      // A folder made here and not sent yet: the page is made here too.
      const parentId = parentWaits
        ? (
            await kept.queue.newFolder({
              spaceId,
              parentId: null,
              metadata: newFolderMetadata('News'),
            })
          ).id
        : folderId;
      const place = { spaceId, folderId: parentId, path: ['News'] };
      const saved = await saveClip(
        clip({
          mode: 'screenshot',
          html: '',
          note: 'Look',
          screenshot: { bytes: PNG, mediaType: 'image/png' },
          folder: { spaceId, folderId: parentId },
        }),
        deps({
          writer: typedIntoWhileAttaching(writer, kept),
          places: async () => ({ places: [place], unread: new Set() }),
        }),
      );
      expect(saved.outcome).toMatchObject({
        ok: false,
        message: expect.stringContaining('Its page changed since WikiStow made it'),
      });
      expect(saves).toEqual([]);
      const [page, ...others] = await kept.queue
        .entries()
        .then((all) => all.filter((entry): entry is QueuedPage => entry.kind === 'page'));
      expect(others).toEqual([]);
      expect(page!.payload).toMatchObject({ title: 'Mine', markdown: 'Mine\n', attachments: [] });
    }
  });
});

// A screenshot's page the server has, made partly before a lock (#1095):
// its save names the region it was read in, and never waits on this device,
// as the queue would send it wherever the page is when it goes.
describe('a page made partly on the server, after a lock', () => {
  const who = {
    identity: generateIdentity({ id: newId(IdentityId), kind: 'human' }),
    installationId: newId(InstallationId),
  };
  const screenshot = () =>
    clip({
      mode: 'screenshot',
      html: '',
      note: 'Look',
      screenshot: { bytes: PNG, mediaType: 'image/png' },
    });

  it('keeps nothing here when the connection drops after its draft is read, or is down', async () => {
    const made = fakeWriter();
    await saveClip(screenshot(), deps({ writer: made.writer }));
    const first = newPayload(made.calls[0]!.input as { title: string; markdown: string });
    for (const online of [true, false]) {
      const kept = await keptOperations.KeptContent.open(memoryKeptStore(), who);
      const saves: unknown[] = [];
      const server = {
        uploadBlob: async () => {},
        saveDraft: (input: unknown) => {
          saves.push(input);
          return Promise.reject(new ApiError(0, 'network', 'No answer'));
        },
      } as unknown as ServerWrites;
      const writer = createPageWriter({ queue: kept.queue, server, isOnline: () => online });
      const pageId = newId(PageId);
      const revisionId = newId(RevisionId);
      const saved = await saveClip(
        {
          ...screenshot(),
          made: {
            spaceId,
            pageId,
            revisionId,
            path: 'Home / News',
            partial: true,
            region: OWNER_REGION,
          },
        },
        deps({
          writer,
          current: async () => ({ head: revisionId, payload: first, region: OWNER_REGION }),
        }),
      );
      expect(saved.outcome).toMatchObject({
        ok: false,
        message: expect.stringContaining('couldn’t confirm whether the screenshot was added'),
      });
      expect(saves).toHaveLength(online ? 1 : 0);
      expect(await kept.queue.entries()).toEqual([]);
    }
  });
});
