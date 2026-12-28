// A page index derived change by change (`PageIndex.with`) against one
// built afresh from the same pages: they must hold, list and find the same.
import { describe, expect, it } from 'vite-plus/test';
import {
  FolderId,
  IdentityId,
  indexedContent,
  InstallationId,
  PageId,
  RevisionId,
  searchOperations,
  SpaceId,
  TrustStore,
  type ClientContext,
  type IndexedText,
} from '../src/index.ts';
import { cpuTime } from './support/timing.ts';

const { PageIndex } = searchOperations;
type PageIndex = InstanceType<typeof PageIndex>;
type SearchPage = searchOperations.SearchPage;

/** mulberry32: the same seed, the same changes. */
function random(seed: number) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number) => Math.floor(next() * n);
  const pick = <T>(items: readonly T[]): T => items[int(items.length)] as T;
  return { next, int, pick };
}
type Random = ReturnType<typeof random>;

// Few words and titles, so pages share terms, prefixes and titles, and hits tie.
const WORDS = ['soup', 'sour', 'bean', 'bread', 'pie', 'apple', 'apricot', 'cook', 'time', 'café'];
const TITLES = ['Soup', 'Bean soup', 'Bread', 'Notes', 'Apple pie', 'Notes'];
const TAGS = ['soup', 'Soup', '#bread', 'pie'];
const QUERIES = [
  'so',
  'soup',
  'bean so',
  'ap',
  'cafe',
  'notes',
  'b',
  'tag:soup',
  'servings:2',
  'tag:bread bre',
  'cook time',
];

const SPACES = ['home', 'work', 'shared'].map((id) => SpaceId.parse(id));
const FOLDERS = ['recipes', 'soups', 'notes'].map((id) => FolderId.parse(id));

/** A page as the world holds it: where it is, and its version. */
type Page = { doc: SearchPage; content: IndexedText };

/** The pages this person can open, as `indexSpaces` would read them now. */
type World = Map<string, Page>;

const keyOf = (doc: SearchPage) => `${doc.spaceId}/${doc.pageId}`;
let revisions = 0;

function content(r: Random): IndexedText {
  const words = Array.from({ length: 1 + r.int(12) }, () => r.pick(WORDS)).join(' ');
  const tags = Array.from({ length: r.int(3) }, () => r.pick(TAGS));
  const block = [
    tags.length > 0 ? `tags: [${tags.join(', ')}]` : '',
    r.int(2) ? `servings: ${1 + r.int(3)}` : '',
    r.int(3) ? '' : 'Cook time: 30',
  ].filter(Boolean);
  const markdown = block.length > 0 ? `---\n${block.join('\n')}\n---\n${words}` : words;
  return { title: r.pick(TITLES), ...indexedContent(markdown) };
}

function placed(r: Random, spaceId: SpaceId, pageId: PageId): SearchPage {
  const depth = r.int(3);
  const folderIds = FOLDERS.slice(0, depth);
  return {
    spaceId,
    pageId,
    revisionId: RevisionId.parse(`r${++revisions}`),
    parentId: folderIds.at(-1) ?? null,
    folderIds,
    path: [spaceId, ...folderIds],
    draft: r.int(2) === 0,
    unpublished: false,
  };
}

function newPage(r: Random, world: World): Page {
  const doc = placed(r, r.pick(SPACES), PageId.parse(`p${world.size}-${revisions}`));
  return { doc, content: content(r) };
}

function fresh(world: World): PageIndex {
  const index = new PageIndex();
  for (const { doc, content } of world.values()) index.addText(doc, content);
  return index;
}

/** Everything a reader of an index can see of it. */
function seen(index: PageIndex) {
  const scopes = SPACES.flatMap((spaceId) => [
    { spaceId },
    { spaceId, folderId: null },
    ...FOLDERS.flatMap((folderId) => [
      { spaceId, folderId },
      { spaceId, folderId, nested: true },
    ]),
    ...TAGS.map((tag) => ({ spaceId, tag })),
  ]);
  return {
    size: index.size,
    pages: index
      .pages()
      .map(({ doc, title, text, properties }) => ({ doc, title, text, properties }))
      .sort((a, b) => (keyOf(a.doc) < keyOf(b.doc) ? -1 : 1)),
    lists: scopes.map((scope) => index.list(scope)),
    keys: scopes.map((scope) => index.keys(scope)),
    found: QUERIES.map((query) =>
      index.search(query, { limit: 7 }).map(({ doc, score, title, snippet }) => ({
        doc,
        score,
        title,
        snippet: snippet(),
      })),
    ),
    pageOf: index
      .pages()
      .map(({ doc }) => doc)
      .sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : 1))
      .map((doc) => index.page(doc.spaceId, doc.pageId)),
  };
}

/**
 * One random change to `world`, and how the index follows it: the pages
 * given, and the spaces listed again, as `updateIndex` gives them.
 */
function change(r: Random, world: World, index: PageIndex) {
  const pages = [...world.values()];
  const any = pages.length > 0 ? r.pick(pages) : null;
  const relist = (spaceId: SpaceId) => ({
    pages: [...world.values()]
      .filter(({ doc }) => doc.spaceId === spaceId)
      // A version the index holds needs no content.
      .map(({ doc, content }) =>
        index.page(doc.spaceId, doc.pageId)?.revisionId === doc.revisionId
          ? ([doc] as const)
          : ([doc, content] as const),
      ),
    spaces: [spaceId],
  });
  switch (r.int(9)) {
    case 0:
    case 1: {
      // This person's own save: a new version of one page, given alone.
      if (!any) break;
      const saved = { ...any.doc, revisionId: RevisionId.parse(`r${++revisions}`), draft: true };
      const written = content(r);
      world.set(keyOf(saved), { doc: saved, content: written });
      return { pages: [[saved, written] as const], spaces: [] };
    }
    case 2: {
      // Someone else's edit, heard of for its space.
      if (!any) break;
      const saved = { ...any.doc, revisionId: RevisionId.parse(`r${++revisions}`) };
      world.set(keyOf(saved), { doc: saved, content: content(r) });
      return relist(saved.spaceId);
    }
    case 3: {
      // A page moved, or published: the same version, elsewhere or labelled anew.
      if (!any) break;
      const moved = {
        ...placed(r, any.doc.spaceId, any.doc.pageId),
        revisionId: any.doc.revisionId,
      };
      world.set(keyOf(moved), { doc: moved, content: any.content });
      return relist(moved.spaceId);
    }
    case 4: {
      // Deleted, unpublished, moved out of a share, or access to it lost.
      if (!any) break;
      world.delete(keyOf(any.doc));
      return relist(any.doc.spaceId);
    }
    case 5: {
      const added = newPage(r, world);
      world.set(keyOf(added.doc), added);
      return relist(added.doc.spaceId);
    }
    case 6: {
      // A space deleted, or this person's access to it lost.
      const spaceId = r.pick(SPACES);
      for (const [key, { doc }] of world) if (doc.spaceId === spaceId) world.delete(key);
      return relist(spaceId);
    }
    case 7: {
      // A folder renamed: every page under it is somewhere new by name.
      const folder = r.pick(FOLDERS);
      const name = `${folder}-${++revisions}`;
      for (const [key, page] of world) {
        const at = page.doc.folderIds.indexOf(folder);
        if (at < 0) continue;
        const path = [...page.doc.path];
        path[at + 1] = name;
        world.set(key, { ...page, doc: { ...page.doc, path } });
      }
      return { ...relist(SPACES[0] as SpaceId), all: true };
    }
    default:
      // Nothing changed, but a space is listed again: the echo of a save.
      return relist(r.pick(SPACES));
  }
  return relist(r.pick(SPACES));
}

describe('a page index derived change by change', () => {
  // Some seconds alone; more on a busy runner.
  it(
    'holds, lists and finds what one built afresh does, whatever the changes',
    { timeout: 60_000 },
    () => {
      for (let seed = 1; seed <= 12; seed++) {
        const r = random(seed);
        const world: World = new Map();
        for (let i = 0; i < 20 + r.int(30); i++) {
          const page = newPage(r, world);
          world.set(keyOf(page.doc), page);
        }
        let index = fresh(world);
        for (let step = 0; step < 300; step++) {
          const before = index;
          const was = seen(before);
          const { pages, spaces, all } = { all: false, ...change(r, world, index) };
          if (all) {
            index = index.with(
              [...world.values()].map(({ doc, content }) => [doc, content] as const),
              { spaces: 'all' },
            );
          } else {
            index = index.with(pages, { spaces });
          }
          const context = `seed ${seed}, step ${step}`;
          expect(seen(index), context).toEqual(seen(fresh(world)));
          // The index derived from is as it was.
          expect(seen(before), context).toEqual(was);
        }
      }
    },
  );

  it('is the same index when nothing changed, and keeps what didn’t change as it was', () => {
    const r = random(7);
    const world: World = new Map();
    for (let i = 0; i < 10; i++) {
      const page = newPage(r, world);
      world.set(keyOf(page.doc), page);
    }
    const index = fresh(world);
    const all = [...world.values()].map(({ doc }) => [doc] as const);
    expect(index.with(all, { spaces: 'all' })).toBe(index);
    expect(index.with([])).toBe(index);
    const [first, second] = [...world.values()];
    if (!first || !second) throw new Error('No pages');
    const kept = index.page(second.doc.spaceId, second.doc.pageId);
    const saved = { ...first.doc, revisionId: RevisionId.parse('saved') };
    const next = index.with([[saved, { title: 'Saved', text: 'new words' }]]);
    expect(next).not.toBe(index);
    expect(next.page(second.doc.spaceId, second.doc.pageId)).toBe(kept);
    expect(next.page(saved.spaceId, saved.pageId)?.title).toBe('Saved');
    expect(index.page(saved.spaceId, saved.pageId)?.revisionId).toBe(first.doc.revisionId);
  });

  it('needs the content of a version it doesn’t hold, and can’t be added to once derived', () => {
    const r = random(3);
    const world: World = new Map();
    const page = newPage(r, world);
    world.set(keyOf(page.doc), page);
    const index = fresh(world);
    const other = { ...page.doc, revisionId: RevisionId.parse('other') };
    expect(() => index.with([[other]])).toThrow(/content is needed/);
    // A page moved keeps the content it had.
    const moved = { ...page.doc, parentId: null, folderIds: [], path: [] };
    expect(index.with([[moved]]).page(moved.spaceId, moved.pageId)?.title).toBe(page.content.title);
    expect(() => index.addText(other, { title: 'x', text: 'x' })).toThrow(/doesn’t change/);
  });

  it('drops a page whose access was lost, a space too, from every read', () => {
    const r = random(11);
    const world: World = new Map();
    for (let i = 0; i < 30; i++) {
      const page = newPage(r, world);
      world.set(keyOf(page.doc), page);
    }
    const secret = {
      doc: placed(r, SPACES[0] as SpaceId, PageId.parse('secret')),
      content: { title: 'Secret plan', text: 'unreadablezebra soup', properties: [] },
    };
    world.set(keyOf(secret.doc), secret);
    let index = fresh(world);
    // A few saves of its own first, so the page lost sits beside pages
    // added since the index compacted.
    for (const page of [...world.values()].slice(0, 5)) {
      const saved = { ...page.doc, revisionId: RevisionId.parse(`${page.doc.revisionId}-s`) };
      world.set(keyOf(saved), { doc: saved, content: page.content });
      index = index.with([[saved, page.content]]);
    }
    expect(index.search('unreadablezebra')).toHaveLength(1);
    world.delete(keyOf(secret.doc));
    const relisted = (spaceId: SpaceId) =>
      [...world.values()]
        .filter(({ doc }) => doc.spaceId === spaceId)
        .map(({ doc, content }) => [doc, content] as const);
    index = index.with(relisted(secret.doc.spaceId), { spaces: [secret.doc.spaceId] });
    expect(index.search('unreadablezebra')).toEqual([]);
    expect(index.search('secret')).toEqual([]);
    expect(index.page(secret.doc.spaceId, secret.doc.pageId)).toBeUndefined();
    expect(index.pages().some(({ doc }) => doc.pageId === 'secret')).toBe(false);
    expect(index.list({ spaceId: secret.doc.spaceId }).map(({ pageId }) => pageId)).not.toContain(
      'secret',
    );
    // The whole space, as when it is deleted or shared no more.
    const gone = SPACES[1] as SpaceId;
    index = index.with([], { spaces: [gone] });
    expect(index.list({ spaceId: gone })).toEqual([]);
    expect(index.pages().some(({ doc }) => doc.spaceId === gone)).toBe(false);
    for (const [key, { doc }] of world) if (doc.spaceId === gone) world.delete(key);
    expect(seen(index)).toEqual(seen(fresh(world)));
  });

  it('says when an index lets a version go, but for a draft this person saved over', () => {
    const r = random(13);
    const world: World = new Map();
    const page = newPage(r, world);
    world.set(keyOf(page.doc), page);
    const index = fresh(world);
    const more = newPage(r, world);
    const { letGo } = searchOperations;
    expect(letGo(index, index.with([[more.doc, more.content]]))).toBe(false);
    const next = { ...page.doc, revisionId: RevisionId.parse('next') };
    const replaced = index.with([[next, page.content]]);
    // Someone else's version, or a publication for a draft: let go.
    expect(letGo(index, replaced)).toBe(true);
    // This person's own save over the version held: theirs to open.
    const saved = {
      spaceId: next.spaceId,
      pageId: next.pageId,
      basedOn: page.doc.revisionId,
      revisionId: next.revisionId,
      payload: { title: page.content.title, markdown: '', extensions: {} },
    };
    expect(letGo(index, replaced, [saved])).toBe(false);
    // Saved over, but someone else's version stands in, as when its editor
    // is made a reader as they save.
    const other = { ...page.doc, revisionId: RevisionId.parse('published') };
    expect(letGo(index, index.with([[other, page.content]]), [saved])).toBe(true);
    // Gone, whatever was saved.
    expect(letGo(index, index.with([], { spaces: [page.doc.spaceId] }), [saved])).toBe(true);
  });

  it('takes time for what changed, not for every page held', () => {
    const r = random(5);
    const world: World = new Map();
    const words = Array.from({ length: 3000 }, (_, i) => `word${i}`);
    for (let i = 0; i < 4000; i++) {
      const doc = placed(r, r.pick(SPACES), PageId.parse(`p${i}`));
      const text = Array.from({ length: 150 }, () => r.pick(words)).join(' ');
      world.set(keyOf(doc), { doc, content: { title: `Page ${i}`, text } });
    }
    const built = cpuTime(() => fresh(world));
    let index = built.value;
    index.list({ spaceId: SPACES[0] as SpaceId });
    index.search('word1');
    // Two hundred saves of a page, as autosaves make them, one at a time.
    const pages = [...world.values()];
    const saves = cpuTime(() => {
      for (let i = 0; i < 200; i++) {
        const { doc, content } = r.pick(pages);
        const saved = { ...doc, revisionId: RevisionId.parse(`s${i}`) };
        index = index.with([[saved, { ...content, text: `${content.text} word${i}` }]]);
        index.list({ spaceId: saved.spaceId });
      }
      return index;
    });
    expect(saves.value.size).toBe(4000);
    // A full rebuild per save would take 200 times as long as one.
    expect(saves.ms).toBeLessThan(built.ms * 10);
    // A space listed again with nothing changed is next to nothing.
    const echo = [...world.values()]
      .filter(({ doc }) => doc.spaceId === SPACES[2])
      .map(({ doc }) => [doc] as const);
    const fresher = fresh(world);
    fresher.list({ spaceId: SPACES[0] as SpaceId });
    // The fastest of five, as it takes so little that one pause of the machine's passes the limit.
    const unchanged = Array.from({ length: 5 }, () =>
      cpuTime(() => fresher.with(echo, { spaces: [SPACES[2] as SpaceId] })),
    );
    for (const { value } of unchanged) expect(value).toBe(fresher);
    expect(Math.min(...unchanged.map(({ ms }) => ms))).toBeLessThan(built.ms / 20);
  });
});

describe('an update with this person’s own saves', () => {
  // A session whose every call to the server is noted, and refused.
  function session() {
    const called: string[] = [];
    const ctx = {
      revisions: { generation: 0 },
      trust: new TrustStore(InstallationId.parse('test')),
      api: {
        call: async (route: { path: string }) => {
          called.push(route.path);
          throw new Error('listed');
        },
      },
    } as unknown as ClientContext;
    return { ctx, called };
  }

  const r = random(21);
  const world: World = new Map();
  for (let i = 0; i < 12; i++) {
    const page = newPage(r, world);
    world.set(keyOf(page.doc), page);
  }
  const index = fresh(world);
  const [first] = world.values();
  if (!first) throw new Error('No pages');
  const save = (basedOn: RevisionId, n: number, markdown: string) => ({
    spaceId: first.doc.spaceId,
    pageId: first.doc.pageId,
    basedOn,
    revisionId: RevisionId.parse(`own-${n}`),
    payload: { title: `Saved ${n}`, markdown, extensions: {} },
  });

  it('puts each in where it was, asking the server for nothing', async () => {
    const { ctx, called } = session();
    const one = save(first.doc.revisionId, 1, '---\ntags: [mine]\n---\nfirst words');
    const two = save(one.revisionId, 2, '---\ntags: [mine]\n---\nsecond words');
    const next = await searchOperations.updateIndex(ctx, index, { spaces: [], saved: [one, two] });
    expect(called).toEqual([]);
    const doc = { ...first.doc, revisionId: two.revisionId, draft: true, unpublished: false };
    const expected = new Map(world).set(keyOf(doc), {
      doc,
      content: { title: two.payload.title, ...indexedContent(two.payload.markdown) },
    });
    expect(seen(next)).toEqual(seen(fresh(expected)));
    expect(next.list({ spaceId: doc.spaceId, tag: 'mine' }).map(({ pageId }) => pageId)).toEqual([
      doc.pageId,
    ]);
    // The index it came from is as it was.
    expect(seen(index)).toEqual(seen(fresh(world)));
  });

  it('gives each save its time, and one waiting on this device the time of what it’s on', async () => {
    const { ctx, called } = session();
    const at = '2026-11-13T09:30:00.000Z';
    const taken = { ...save(first.doc.revisionId, 5, 'taken'), updated: at };
    // Saved into this device's queue: on its base, as typed.
    const waiting = { ...save(taken.revisionId, 6, 'waiting'), revisionId: taken.revisionId };
    const next = await searchOperations.updateIndex(ctx, index, {
      spaces: [],
      saved: [taken, waiting],
    });
    expect(called).toEqual([]);
    expect(next.page(first.doc.spaceId, first.doc.pageId)).toMatchObject({
      revisionId: taken.revisionId,
      title: 'Saved 6',
      updated: at,
    });
    // Waiting alone, over a publication, it keeps the time the index holds for it.
    const held = index.with([
      [
        { ...first.doc, draft: false },
        { ...first.content, updated: at },
      ],
    ]);
    const alone = await searchOperations.updateIndex(ctx, held, {
      spaces: [],
      saved: [{ ...save(first.doc.revisionId, 8, 'alone'), revisionId: first.doc.revisionId }],
    });
    expect(alone.page(first.doc.spaceId, first.doc.pageId)?.updated).toBe(at);
    // A save the server took, its time not known, has none.
    const unknown = await searchOperations.updateIndex(ctx, next, {
      spaces: [],
      saved: [save(taken.revisionId, 7, 'unknown')],
    });
    expect(unknown.page(first.doc.spaceId, first.doc.pageId)?.updated).toBeNull();
  });

  it('lists the space instead when the save wasn’t over the version held', async () => {
    // Someone else's version came between.
    const { ctx, called } = session();
    const over = save(RevisionId.parse('someone-else'), 3, 'words');
    await expect(
      searchOperations.updateIndex(ctx, index, { spaces: [], saved: [over] }),
    ).rejects.toThrow('listed');
    expect(called).toEqual(['/api/spaces/:spaceId/tree']);
    // A page the index doesn't hold, as one new to it, or no longer this person's.
    const unknown = session();
    const elsewhere = { ...save(first.doc.revisionId, 4, 'w'), pageId: PageId.parse('new') };
    await expect(
      searchOperations.updateIndex(unknown.ctx, index, { spaces: [], saved: [elsewhere] }),
    ).rejects.toThrow('listed');
    expect(unknown.called).toEqual(['/api/spaces/:spaceId/tree']);
  });

  it('takes a listing of the space over the saves in it', async () => {
    const { ctx, called } = session();
    const one = save(first.doc.revisionId, 5, 'w');
    await expect(
      searchOperations.updateIndex(ctx, index, { spaces: 'all', saved: [one] }),
    ).rejects.toThrow('listed');
    // Every space, as `readableSpaces` lists them first.
    expect(called).toContain('/api/spaces');
  });
});

describe('a change waiting on this device (#423)', () => {
  const session = () =>
    ({
      revisions: { generation: 0 },
      trust: new TrustStore(InstallationId.parse('test')),
      api: {
        call: async () => {
          throw new Error('listed');
        },
      },
    }) as unknown as ClientContext;

  // A page with draft changes, indexed as its draft.
  const doc: SearchPage = {
    spaceId: SpaceId.parse('home'),
    pageId: PageId.parse('plan'),
    revisionId: RevisionId.parse('draft-1'),
    parentId: null,
    folderIds: [],
    path: ['home'],
    draft: true,
    unpublished: false,
  };
  const at = '2026-11-13T09:30:00.000Z';
  const base = new PageIndex();
  base.addText(doc, { title: 'Base', ...indexedContent('base words'), updated: at });
  // As `OfflineQueue.drafts` gives it: on its base, named as the version.
  const waiting = (n: number, markdown: string) => ({
    spaceId: doc.spaceId,
    pageId: doc.pageId,
    basedOn: doc.revisionId,
    revisionId: doc.revisionId,
    payload: { title: `Typed ${n}`, markdown, extensions: {} },
  });

  it('goes in over a draft held at the version it is on, as typed', async () => {
    const next = await searchOperations.updateIndex(session(), base, {
      spaces: [],
      saved: [waiting(1, '---\ntags: [typed]\n---\ntypedzebra words')],
    });
    expect({
      same: next === base,
      title: next.page(doc.spaceId, doc.pageId)?.title,
      hits: next.search('typedzebra').length,
    }).toEqual({ same: false, title: 'Typed 1', hits: 1 });
    expect(next.page(doc.spaceId, doc.pageId)).toMatchObject({
      revisionId: doc.revisionId,
      draft: true,
      updated: at,
    });
    expect(next.list({ spaceId: doc.spaceId, tag: 'typed' })).toHaveLength(1);
    expect(next.search('base')).toEqual([]);
    // Typed on, over the same version: in again.
    const again = await searchOperations.updateIndex(session(), next, {
      spaces: [],
      saved: [waiting(2, 'typedyak words')],
    });
    expect(again.page(doc.spaceId, doc.pageId)?.title).toBe('Typed 2');
    expect(again.search('typedyak')).toHaveLength(1);
    expect(again.search('typedzebra')).toEqual([]);
    // The same text again changes nothing.
    const same = await searchOperations.updateIndex(session(), again, {
      spaces: [],
      saved: [waiting(2, 'typedyak words')],
    });
    expect(same).toBe(again);
  });

  it('keeps whose key signed the version it is on (#1345)', async () => {
    const signed = { authorId: IdentityId.parse('sam'), keyVersion: 2, signer: 'sam-k2' };
    const index = new PageIndex();
    index.addText(doc, { title: 'Base', text: 'base', updated: at, signed });
    const next = await searchOperations.updateIndex(session(), index, {
      spaces: [],
      saved: [waiting(1, 'typedzebra words')],
    });
    expect(next.pages().map((page) => [page.title, page.signed])).toEqual([['Typed 1', signed]]);
    // Sent, it is a version of this person's own.
    const own = { ...waiting(1, 'typedzebra words'), revisionId: RevisionId.parse('draft-2') };
    const sent = await searchOperations.updateIndex(session(), next, { spaces: [], saved: [own] });
    expect(sent.pages().map((page) => page.signed)).toEqual([null]);
  });

  it('keeps what it holds through a move or a time, and isn’t kept as the version’s text', async () => {
    const typed = base.with([[doc, { title: 'Typed', text: 'typedzebra', waiting: true }]]);
    expect(typed.waiting(doc.spaceId, doc.pageId)).toBe(true);
    expect(base.waiting(doc.spaceId, doc.pageId)).toBe(false);
    const moved = typed.with([[{ ...doc, parentId: null, path: ['home', 'renamed'] }]]);
    expect(moved.page(doc.spaceId, doc.pageId)?.title).toBe('Typed');
    expect(moved.waiting(doc.spaceId, doc.pageId)).toBe(true);
    const timed = typed.with([[doc, { updated: '2026-11-13T10:00:00.000Z' }]]);
    expect(timed.page(doc.spaceId, doc.pageId)?.title).toBe('Typed');
    expect(timed.waiting(doc.spaceId, doc.pageId)).toBe(true);
    // A later index never takes what was typed for the version it was typed on.
    expect(searchOperations.keptPages(typed).has(doc.revisionId)).toBe(false);
    expect(searchOperations.keptPages(base).get(doc.revisionId)?.title).toBe('Base');
  });

  it('gives way to the version’s own text, and to the version it was sent as', async () => {
    const typed = base.with([[doc, { title: 'Typed', text: 'typedzebra', waiting: true }]]);
    // Opened again from the server, as when the change was discarded.
    const own = typed.with([
      [doc, { title: 'Base', ...indexedContent('base words'), updated: at }],
    ]);
    expect(own.page(doc.spaceId, doc.pageId)?.title).toBe('Base');
    expect(own.search('typedzebra')).toEqual([]);
    expect(own.waiting(doc.spaceId, doc.pageId)).toBe(false);
    expect(searchOperations.keptPages(own).has(doc.revisionId)).toBe(true);
    // Sent: the server took it as a version of its own, saved over the base.
    const sent = await searchOperations.updateIndex(session(), typed, {
      spaces: [],
      saved: [
        {
          ...waiting(3, 'sentzebra words'),
          revisionId: RevisionId.parse('draft-2'),
          updated: '2026-11-13T11:00:00.000Z',
        },
      ],
    });
    expect(sent.page(doc.spaceId, doc.pageId)).toMatchObject({
      revisionId: 'draft-2',
      title: 'Typed 3',
      updated: '2026-11-13T11:00:00.000Z',
    });
    expect(sent.search('typedzebra')).toEqual([]);
    expect(sent.waiting(doc.spaceId, doc.pageId)).toBe(false);
    expect([...searchOperations.keptPages(sent).keys()]).toEqual(['draft-2']);
  });
});
