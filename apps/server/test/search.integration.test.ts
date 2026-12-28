import {
  closeSession,
  memoryKeptStore,
  moveOperations as moves,
  newPayload,
  openSession,
  pageOperations as pages,
  type queueOperations,
  readWikilinksHere,
  searchOperations as search,
  sharingOperations as sharing,
  spaceOperations,
  type ClientContext,
  type SearchIndex,
  type SpaceId,
} from '@wikistow/client';
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';
import { personWithVault } from './support/content.ts';
import { createTestApp, type TestApp } from './support/harness.ts';
import { draftHead, invite, library, shareFolder, type Person } from './support/sharing.ts';
import { schema } from '@wikistow/server';
import { headingNamesOf } from '@wikistow/client/reader';
import { eq } from 'drizzle-orm';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.drop());

/** A word only the shared page's newest draft holds. */
const DRAFT_ONLY = 'unpublishedzebra';

/**
 * Alice's library, its page's newest draft holding `DRAFT_ONLY`, shared
 * with Bob to read and Ed to edit.
 */
async function shared() {
  const [alice, bob, ed] = await Promise.all([
    personWithVault(t),
    personWithVault(t),
    personWithVault(t),
  ]);
  const lib = await library(alice);
  await pages.editDraft(alice.ctx, lib.page, { markdown: `draft words ${DRAFT_ONLY}` });
  const shareId = await shareFolder(alice.ctx, {
    spaceId: lib.spaceId,
    rootId: lib.shared,
    people: [await invite(alice, bob, 'reader'), await invite(alice, ed, 'editor')],
  });
  return { alice, bob, ed, lib, shareId };
}

const hits = async (ctx: ClientContext, query: string) =>
  (await search.indexSpaces(ctx)).search(query).map(({ doc, snippet }) => ({
    ...doc,
    snippet: snippet().text,
  }));

const found = (index: SearchIndex<search.SearchPage>, query: string) =>
  index.search(query).map(({ doc }) => doc.pageId);

/** What an index holds and finds, to compare an updated one with one built afresh. */
const held = (index: search.PageIndex) => ({
  pages: index
    .pages()
    .map(({ doc, title, text }) => ({ doc, title, text }))
    .sort((a, b) => (a.doc.pageId < b.doc.pageId ? -1 : 1)),
  found: ['published', 'republished', 'draft', 'private', 'plan', 'words', DRAFT_ONLY].map((q) =>
    index.search(q).map(({ doc, score }) => ({ doc, score })),
  ),
});

/** The paths of the routes `ctx` calls from now on. */
function calls(ctx: ClientContext): string[] {
  const paths: string[] = [];
  const call = ctx.api.call.bind(ctx.api);
  ctx.api.call = ((route, ...rest) => {
    paths.push(route.path);
    return call(route, ...rest);
  }) as typeof ctx.api.call;
  return paths;
}

const identityOf = (person: Person) => person.vault.identity.public.id;

describe('a search index', () => {
  it('holds only published text for a reader, never a draft, and an editor’s drafts', async () => {
    const { bob, ed, lib } = await shared();
    expect(await hits(bob.ctx, 'published')).toEqual([
      {
        spaceId: lib.spaceId,
        pageId: lib.page.pageId,
        revisionId: expect.any(String),
        parentId: lib.shared,
        // Bob holds a folder, not the space: its name isn't his to read,
        // nor the folder above it.
        folderIds: [lib.shared],
        path: ['Shared'],
        draft: false,
        unpublished: false,
        snippet: 'published words',
      },
    ]);
    expect(await hits(bob.ctx, DRAFT_ONLY)).toEqual([]);
    expect(await hits(bob.ctx, 'draft')).toEqual([]);
    // The page beside the share stays out, title and all.
    expect(await hits(bob.ctx, 'private')).toEqual([]);
    // An editor finds the draft.
    expect(await hits(ed.ctx, DRAFT_ONLY)).toMatchObject([
      { pageId: lib.page.pageId, draft: true },
    ]);
  });

  it('shows a draft left as the publication by a discard without its label, until it changes (#978)', async () => {
    const { ed, lib } = await shared();
    // The label shown, and whether the text indexed (and the view a hit opens) is the draft's.
    const labels = async () => {
      const doc = (await search.indexSpaces(ed.ctx)).page(lib.spaceId, lib.page.pageId);
      return doc && [search.showsDraft(doc), doc.draft];
    };
    expect(await labels()).toEqual([true, true]);
    const { heads } = await pages.loadPage(ed.ctx, lib.page.pageId);
    if (!heads.publishedHead) throw new Error('expected a publication');
    // Discard changes: the publication readers see restored as the draft.
    await pages.restorePublished(ed.ctx, lib.page, heads.publishedHead);
    expect(await labels()).toEqual([false, true]);
    await pages.editDraft(ed.ctx, lib.page, { markdown: `changed again ${DRAFT_ONLY}` });
    expect(await labels()).toEqual([true, true]);
  });

  it('keeps each page’s properties from the version it holds, a draft only for its editors', async () => {
    const { bob, ed, lib } = await shared();
    await pages.editDraft(ed.ctx, lib.page, {
      markdown: `---\nstatus: in progress\ntags: [plan]\n---\n${DRAFT_ONLY}`,
    });
    const read = await search.indexSpaces(bob.ctx);
    expect(read.page(lib.spaceId, lib.page.pageId)?.properties).toEqual([]);
    expect(read.list({ spaceId: lib.spaceId, tag: 'plan' })).toEqual([]);
    expect(read.page(lib.spaceId, lib.beside.pageId)).toBeUndefined();
    const edited = await search.indexSpaces(ed.ctx);
    expect(edited.page(lib.spaceId, lib.page.pageId)).toMatchObject({
      draft: true,
      properties: [
        { key: 'status', type: 'text', value: 'in progress' },
        { key: 'tags', type: 'list', value: ['plan'] },
      ],
    });
    expect(
      edited.list({ spaceId: lib.spaceId, folderId: lib.shared, tag: 'plan' }).map((p) => p.pageId),
    ).toEqual([lib.page.pageId]);
  });

  it('gives each page when the server took the version it holds, a reader’s the publication’s', async () => {
    const { bob, ed, lib } = await shared();
    const takenAt = async (revisionId: string | undefined) => {
      const [row] = await t.db
        .select({ at: schema.revisions.createdAt })
        .from(schema.revisions)
        .where(eq(schema.revisions.id, revisionId ?? ''));
      return row?.at.toISOString();
    };
    const read = (await search.indexSpaces(bob.ctx)).page(lib.spaceId, lib.page.pageId);
    const edited = (await search.indexSpaces(ed.ctx)).page(lib.spaceId, lib.page.pageId);
    expect(read).toMatchObject({ draft: false, updated: expect.any(String) });
    expect(edited).toMatchObject({ draft: true, updated: expect.any(String) });
    expect(read?.updated).toBe(await takenAt(read?.revisionId));
    expect(edited?.updated).toBe(await takenAt(edited?.revisionId));
    expect(read?.revisionId).not.toBe(edited?.revisionId);
    // Kept with the index, so one built from it has them too, unopened.
    const kept = search.keptPages(await search.indexSpaces(ed.ctx));
    const opened = search.openKept(ed.ctx, search.sealKept(ed.ctx, kept, '1.0.0'), '1.0.0');
    // Nothing in memory either: what isn't kept is opened again.
    ed.ctx.revisions.clear();
    const paths = calls(ed.ctx);
    const again = await search.indexSpaces(ed.ctx, { kept: opened });
    expect(paths).not.toContain('/api/revisions/batch');
    expect(again.page(lib.spaceId, lib.page.pageId)?.updated).toBe(edited?.updated);
  });

  it('asks the server again for a time it doesn’t hold, building or updating', async () => {
    const { ed, lib } = await shared();
    const index = await search.indexSpaces(ed.ctx);
    const taken = index.page(lib.spaceId, lib.page.pageId)?.updated;
    expect(taken).toEqual(expect.any(String));
    // As an index and versions a build before times kept: none.
    const timeless = new search.PageIndex();
    for (const { doc, title, text, properties, links } of index.pages()) {
      timeless.addText(doc, { title, text, properties, links });
    }
    const untimed = (ctx: ClientContext) => {
      const cached = [...search.keptPages(index)].map(([revisionId, page]) =>
        ctx.revisions.get({
          spaceId: page.spaceId,
          pageId: page.pageId,
          revisionId,
          audience: 'draft',
        }),
      );
      ctx.revisions.clear();
      for (const opened of cached) if (opened) ctx.revisions.put({ ...opened, createdAt: null });
    };
    untimed(ed.ctx);
    const paths = calls(ed.ctx);
    // A kept index entry without a time is opened again, and asked for.
    const kept = new Map(
      [...search.keptPages(index)].map(([id, page]) => [id, { ...page, updated: null }]),
    );
    const built = await search.indexSpaces(ed.ctx, { kept });
    expect(built.page(lib.spaceId, lib.page.pageId)?.updated).toBe(taken);
    expect(paths).toContain('/api/revisions/batch');
    // An update asks again for what it holds without one.
    untimed(ed.ctx);
    paths.length = 0;
    const updated = await search.updateIndex(ed.ctx, timeless, { spaces: [lib.spaceId] });
    expect(updated.page(lib.spaceId, lib.page.pageId)?.updated).toBe(taken);
    expect(paths).toContain('/api/revisions/batch');
  });

  it('takes unchanged pages from a kept index, sealed for its person and build, and opens changed ones', async () => {
    const { bob, ed, lib } = await shared();
    // Kept text stands in for the version's, so what was opened again shows.
    const kept = new Map(
      [...search.keptPages(await search.indexSpaces(ed.ctx))].map(([id, page]) => [
        id,
        { ...page, text: 'kept words' },
      ]),
    );
    const sealed = search.sealKept(ed.ctx, kept, '1.0.0');
    expect(search.openKept(bob.ctx, sealed, '1.0.0')).toBeNull();
    expect(search.openKept(ed.ctx, sealed, '1.0.1')).toBeNull();
    const opened = search.openKept(ed.ctx, sealed, '1.0.0');
    expect(opened).toEqual(kept);
    expect(found(await search.indexSpaces(ed.ctx, { kept: opened }), 'kept')).toEqual([
      lib.page.pageId,
    ]);
    await pages.editDraft(ed.ctx, lib.page, { markdown: 'changed words' });
    const next = await search.indexSpaces(ed.ctx, { kept: opened });
    expect(found(next, 'kept')).toEqual([]);
    expect(found(next, 'changed')).toEqual([lib.page.pageId]);
  });

  it('drops what a reader loses as it is updated, as one built afresh would', async () => {
    const { alice, bob, lib, shareId } = await shared();
    const update = (index: search.PageIndex) =>
      search.updateIndex(bob.ctx, index, { spaces: [lib.spaceId] });
    let index = await search.indexSpaces(bob.ctx);
    expect(found(index, 'published')).toEqual([lib.page.pageId]);
    // Published again: the reader's index holds the new publication only.
    await pages.editDraft(alice.ctx, lib.page, { markdown: 'republished words' });
    await pages.publishPage(alice.ctx, lib.page);
    index = await update(index);
    expect(found(index, 'republished')).toEqual([lib.page.pageId]);
    expect(found(index, 'published')).toEqual([]);
    expect(held(index)).toEqual(held(await search.indexSpaces(bob.ctx)));
    // Moved out of the share: gone from every read.
    const out = await moves.previewMove(alice.ctx, {
      spaceId: lib.spaceId,
      nodeId: lib.page.pageId,
      parentId: lib.above,
    });
    await moves.moveNode(alice.ctx, { preview: out });
    index = await update(index);
    expect(index.page(lib.spaceId, lib.page.pageId)).toBeUndefined();
    expect(found(index, 'republished')).toEqual([]);
    expect(index.size).toBe(0);
    expect(held(index)).toEqual(held(await search.indexSpaces(bob.ctx)));
    // Moved back, then Bob is taken out of the share.
    const back = await moves.previewMove(alice.ctx, {
      spaceId: lib.spaceId,
      nodeId: lib.page.pageId,
      parentId: lib.shared,
    });
    await moves.moveNode(alice.ctx, { preview: back });
    index = await update(index);
    expect(found(index, 'republished')).toEqual([lib.page.pageId]);
    await sharing.removeMember(alice.ctx, {
      spaceId: lib.spaceId,
      shareId,
      identityId: identityOf(bob),
    });
    const removed = await update(index);
    expect(removed.size).toBe(0);
    expect(found(removed, 'republished')).toEqual([]);
    expect(removed.list({ spaceId: lib.spaceId })).toEqual([]);
    // Listing every space drops it too, as no longer shared with him.
    expect((await search.updateIndex(bob.ctx, index, { spaces: 'all' })).size).toBe(0);
  });

  it('holds each space’s folders as listed, which changes waiting on the device apply to (#1312)', async () => {
    const { alice, lib } = await shared();
    const index = await search.indexSpaces(alice.ctx);
    const folderId = await spaceOperations.createFolder(alice.ctx, {
      spaceId: lib.spaceId,
      parentId: null,
      name: 'Made since',
    });
    const move: queueOperations.QueueEntry = {
      kind: 'move',
      id: lib.page.pageId,
      node: 'page',
      spaceId: lib.spaceId,
      name: '',
      parentId: folderId,
      failure: null,
      at: 1,
    };
    const placeOf = (from: search.PageIndex) =>
      search.asQueued(from, [move]).page(lib.spaceId, lib.page.pageId);
    expect(placeOf(index)).toEqual(index.page(lib.spaceId, lib.page.pageId));
    // No page is in it: only the folders listed again say it is there.
    const next = await search.updateIndex(alice.ctx, index, { spaces: [lib.spaceId] });
    expect(held(next)).toEqual(held(index));
    for (const built of [next, await search.indexSpaces(alice.ctx)]) {
      expect(placeOf(built)).toMatchObject({ parentId: folderId, folderIds: [folderId] });
      expect(placeOf(built)?.path.at(-1)).toBe('Made since');
    }
    // Listed the same again, it is the same index.
    expect(await search.updateIndex(alice.ctx, next, { spaces: [lib.spaceId] })).toBe(next);
  });

  it('drops what a key declined since signed, as it is updated, the rest not opened again (#1345)', async () => {
    const { alice, ed, lib } = await shared();
    await pages.editDraft(ed.ctx, lib.page, { markdown: `ed’s words ${DRAFT_ONLY}` });
    const index = await search.indexSpaces(alice.ctx);
    expect(found(index, DRAFT_ONLY)).toEqual([lib.page.pageId]);
    alice.ctx.trust.declineKey(ed.vault.identity.public);
    const asked = calls(alice.ctx);
    const next = await search.updateIndex(alice.ctx, index, { spaces: [lib.spaceId] });
    expect(found(next, DRAFT_ONLY)).toEqual([]);
    expect(next.page(lib.spaceId, lib.page.pageId)).toBeUndefined();
    expect(next.page(lib.spaceId, lib.beside.pageId)).toBeDefined();
    // Refused from the copy in memory: the same signed record isn't asked for.
    expect(asked).not.toContain('/api/revisions/batch');
    expect(held(next)).toEqual(held(await search.indexSpaces(alice.ctx)));
  });

  it('drops a space deleted, and an editor’s draft another replaced, as it is updated', async () => {
    const { alice, ed, lib } = await shared();
    let index = await search.indexSpaces(ed.ctx);
    expect(found(index, DRAFT_ONLY)).toEqual([lib.page.pageId]);
    await pages.editDraft(alice.ctx, lib.page, { markdown: 'replaced words' });
    index = await search.updateIndex(ed.ctx, index, { spaces: [lib.spaceId] });
    expect(found(index, DRAFT_ONLY)).toEqual([]);
    expect(found(index, 'replaced')).toEqual([lib.page.pageId]);
    expect(held(index)).toEqual(held(await search.indexSpaces(ed.ctx)));
    // A second space of Alice's, a home space being one that can't be deleted.
    const second = await library(alice);
    await shareFolder(alice.ctx, {
      spaceId: second.spaceId,
      rootId: second.shared,
      people: [await invite(alice, ed, 'editor')],
    });
    index = await search.updateIndex(ed.ctx, index, { spaces: [second.spaceId] });
    expect(index.list({ spaceId: second.spaceId })).toHaveLength(1);
    const [space] = await t.db
      .select({ permissionVersion: schema.spaces.permissionVersion })
      .from(schema.spaces)
      .where(eq(schema.spaces.id, second.spaceId));
    await spaceOperations.deleteSpace(alice.ctx, {
      spaceId: second.spaceId,
      permissionVersion: space?.permissionVersion ?? 1,
    });
    index = await search.updateIndex(ed.ctx, index, { spaces: [second.spaceId] });
    expect(index.list({ spaceId: second.spaceId })).toEqual([]);
    expect(held(index)).toEqual(held(await search.indexSpaces(ed.ctx)));
  });

  it('lists only the spaces named, and opens only the versions it doesn’t hold', async () => {
    const { alice, ed, lib } = await shared();
    const other: SpaceId = await spaceOperations.createSpace(ed.ctx, { name: 'Notes' });
    const mine = await pages.createPage(ed.ctx, { spaceId: other, parentId: null, title: 'Mine' });
    const index = await search.indexSpaces(ed.ctx);
    const paths = calls(ed.ctx);
    // The echo of a change already held: one tree listed, nothing opened,
    // and the same index.
    const same = await search.updateIndex(ed.ctx, index, { spaces: [lib.spaceId] });
    expect(same).toBe(index);
    expect(paths).toEqual(['/api/spaces/:spaceId/tree']);
    // Someone else's edit: the one version opened, besides the tree.
    paths.length = 0;
    await pages.editDraft(alice.ctx, lib.page, { markdown: 'edited elsewhere' });
    const next = await search.updateIndex(ed.ctx, index, { spaces: [lib.spaceId] });
    expect(found(next, 'elsewhere')).toEqual([lib.page.pageId]);
    expect(paths.filter((path) => path === '/api/spaces/:spaceId/tree')).toHaveLength(1);
    expect(paths).not.toContain('/api/spaces');
    expect(paths.length).toBeLessThanOrEqual(3);
    // The space not named is kept as it was.
    expect(next.page(other, mine)).toBe(index.page(other, mine));
  });

  it('takes an editor’s own save as written, asking nothing, and its echo lists one tree', async () => {
    const { ed, lib } = await shared();
    const index = await search.indexSpaces(ed.ctx);
    const basedOn = await draftHead(ed, lib.page);
    const markdown = '---\ntags: [mine]\n---\nsaved here';
    const before = new Date().toISOString();
    const written = await pages.editDraft(ed.ctx, lib.page, { markdown });
    // Its answer says no time: held with this device's, once the server took it.
    const own = ed.ctx.revisions.get({
      ...lib.page,
      revisionId: written.revisionId,
      audience: 'draft',
    })?.createdAt;
    expect(own && own >= before && own <= new Date().toISOString()).toBe(true);
    const paths = calls(ed.ctx);
    const saved = await search.updateIndex(ed.ctx, index, {
      spaces: [],
      saved: [
        {
          ...lib.page,
          basedOn,
          revisionId: written.revisionId,
          payload: written.payload,
          updated: '2026-11-13T09:30:00.000Z',
        },
      ],
    });
    expect(paths).toEqual([]);
    expect(found(saved, 'saved')).toEqual([lib.page.pageId]);
    expect(saved.page(lib.spaceId, lib.page.pageId)?.updated).toBe('2026-11-13T09:30:00.000Z');
    expect(saved.list({ spaceId: lib.spaceId, tag: 'mine' }).map((p) => p.pageId)).toEqual([
      lib.page.pageId,
    ]);
    expect(held(saved)).toEqual(held(await search.indexSpaces(ed.ctx)));
    // The server's word of it: the same index.
    paths.length = 0;
    expect(await search.updateIndex(ed.ctx, saved, { spaces: [lib.spaceId] })).toBe(saved);
    expect(paths).toEqual(['/api/spaces/:spaceId/tree']);
  });

  it('takes a change waiting on this device over a draft, until the server answers for the page (#423)', async () => {
    const { ed, lib } = await shared();
    const index = await search.indexSpaces(ed.ctx);
    const basedOn = await draftHead(ed, lib.page);
    expect(index.page(lib.spaceId, lib.page.pageId)).toMatchObject({ draft: true });
    // As `OfflineQueue.drafts` gives it: on its base, named as the version.
    const waiting = (markdown: string) => ({
      ...lib.page,
      basedOn,
      revisionId: basedOn,
      payload: { title: 'Plan', markdown, extensions: {} },
    });
    const paths = calls(ed.ctx);
    const typed = await search.updateIndex(ed.ctx, index, {
      spaces: [],
      saved: [waiting('typedzebra words')],
    });
    expect(paths).toEqual([]);
    expect(found(typed, 'typedzebra')).toEqual([lib.page.pageId]);
    expect(found(typed, DRAFT_ONLY)).toEqual([]);
    expect(search.keptPages(typed).has(basedOn)).toBe(false);
    // Listed again while the page is still at that version, as when the
    // change was discarded: the draft as the server has it.
    const listed = await search.updateIndex(ed.ctx, typed, { spaces: [lib.spaceId] });
    expect(found(listed, 'typedzebra')).toEqual([]);
    expect(held(listed)).toEqual(held(await search.indexSpaces(ed.ctx)));
    expect(search.keptPages(listed).has(basedOn)).toBe(true);
    // Sent: saved over its base, then heard of for its space.
    const written = await pages.editDraft(ed.ctx, lib.page, { markdown: 'typedzebra sent' });
    const sent = await search.updateIndex(ed.ctx, typed, {
      spaces: [],
      saved: [{ ...lib.page, basedOn, revisionId: written.revisionId, payload: written.payload }],
    });
    expect(sent.page(lib.spaceId, lib.page.pageId)?.revisionId).toBe(written.revisionId);
    expect(held(sent)).toEqual(held(await search.indexSpaces(ed.ctx)));
    const echo = await search.updateIndex(ed.ctx, typed, { spaces: [lib.spaceId] });
    expect(echo.page(lib.spaceId, lib.page.pageId)?.revisionId).toBe(written.revisionId);
    expect(held(echo)).toEqual(held(await search.indexSpaces(ed.ctx)));
  });

  // What the phone's editor offers after `[[Page#` (#1355).
  it('keeps each page’s headings as the reader names them, from the version each person sees, when asked', async () => {
    const { bob, ed, lib } = await shared();
    await pages.editDraft(ed.ctx, lib.page, {
      markdown: `# user_id\n\n## Draft *only*\n\n${DRAFT_ONLY}`,
    });
    const readHeadings: search.ReadHeadings = async (source) => headingNamesOf(source);
    const names = (index: search.PageIndex) => index.headings(lib.spaceId, lib.page.pageId);
    // Read once the index is built.
    const read = async (index: search.PageIndex) => {
      expect(names(index)).toBeNull();
      await index.readHeadings();
      return index;
    };
    expect(names(await search.indexSpaces(ed.ctx))).toEqual([]);
    const edited = await read(await search.indexSpaces(ed.ctx, { readHeadings }));
    expect(names(edited)).toEqual(['user_id', 'Draft only']);
    // A reader's are the publication's, which has none.
    expect(names(await read(await search.indexSpaces(bob.ctx, { readHeadings })))).toEqual([]);
    // A save over the version held brings its own.
    const basedOn = await draftHead(ed, lib.page);
    const written = await pages.editDraft(ed.ctx, lib.page, { markdown: '# Renamed' });
    const saved = await search.updateIndex(
      ed.ctx,
      edited,
      {
        spaces: [],
        saved: [{ ...lib.page, basedOn, revisionId: written.revisionId, payload: written.payload }],
      },
      { readHeadings },
    );
    expect(names(await read(saved))).toEqual(['Renamed']);
  });

  it('drops a page saved into the index once its editor loses it', async () => {
    const { alice, ed, lib, shareId } = await shared();
    let index = await search.indexSpaces(ed.ctx);
    const basedOn = await draftHead(ed, lib.page);
    const written = await pages.editDraft(ed.ctx, lib.page, { markdown: 'mysavedsecret' });
    index = await search.updateIndex(ed.ctx, index, {
      spaces: [],
      saved: [
        {
          ...lib.page,
          basedOn,
          revisionId: written.revisionId,
          payload: written.payload,
        },
      ],
    });
    expect(found(index, 'mysavedsecret')).toEqual([lib.page.pageId]);
    await sharing.removeMember(alice.ctx, {
      spaceId: lib.spaceId,
      shareId,
      identityId: identityOf(ed),
    });
    // As the server tells of the space.
    index = await search.updateIndex(ed.ctx, index, { spaces: [lib.spaceId] });
    expect(found(index, 'mysavedsecret')).toEqual([]);
    expect(index.page(lib.spaceId, lib.page.pageId)).toBeUndefined();
    expect(index.size).toBe(0);
    expect(held(index)).toEqual(held(await search.indexSpaces(ed.ctx)));
    // A late save given for it lists its space, and keeps it out.
    const late = await search.updateIndex(ed.ctx, index, {
      spaces: [],
      saved: [
        {
          ...lib.page,
          basedOn: written.revisionId,
          revisionId: written.revisionId,
          payload: { title: 'Plan', markdown: 'mysavedsecret again', extensions: {} },
        },
      ],
    });
    expect(found(late, 'mysavedsecret')).toEqual([]);
    expect(late.size).toBe(0);
  });

  it('takes a change waiting on this device over the version a listing finds, until it is discarded (#453)', async () => {
    const person = await personWithVault(t);
    const ctx = await openSession(person.api, person.vault, { content: memoryKeptStore() });
    const queue = ctx.keptContent?.queue;
    if (!queue) throw new Error('The session keeps nothing');
    const told: queueOperations.QueueEvent[] = [];
    queue.subscribe((event) => told.push(event));
    const spaceId = await spaceOperations.createSpace(ctx, { name: 'Notes' });
    const pageId = await pages.createPage(ctx, {
      spaceId,
      parentId: null,
      title: 'Plan',
      markdown: 'serverwords',
    });
    const page = { spaceId, pageId };
    const index = await search.indexSpaces(ctx);
    const { heads } = await pages.loadPage(ctx, pageId);
    if (!heads.draftHead) throw new Error('No draft');
    const basedOn = heads.draftHead;
    const typed = (markdown: string) => newPayload({ title: 'Plan', markdown });
    // Typed over the draft into this device's queue, as when its entry stopped.
    const version = await queue.saveDraft({
      page,
      basedOn,
      region: null,
      payload: typed('typedzebra words'),
      seen: null,
    });
    // The save gathered with a listing of its space, as `OfflineQueue.drafts` gives it.
    const saved = await queue.drafts();
    const gathered = await search.updateIndex(ctx, index, { spaces: [spaceId], saved });
    expect(found(gathered, 'typedzebra')).toEqual([pageId]);
    expect(found(gathered, 'serverwords')).toEqual([]);
    expect(gathered.waiting(spaceId, pageId)).toBe(true);
    expect(gathered.page(spaceId, pageId)).toMatchObject({
      revisionId: basedOn,
      draft: true,
      updated: index.page(spaceId, pageId)?.updated,
    });
    expect(search.keptPages(gathered).has(basedOn)).toBe(false);
    // Its save noted as its space alone, as while nothing shows the index, or every space.
    for (const spaces of [[spaceId], 'all'] as const) {
      const listed = await search.updateIndex(ctx, index, { spaces });
      expect(found(listed, 'typedzebra')).toEqual([pageId]);
    }
    // Listed again with nothing changed: the same index.
    expect(await search.updateIndex(ctx, gathered, { spaces: [spaceId] })).toBe(gathered);
    // Typed on: a listing takes what's waiting now.
    await queue.saveDraft({
      page,
      basedOn,
      region: null,
      payload: typed('typedyak words'),
      seen: version,
    });
    const on = await search.updateIndex(ctx, gathered, { spaces: [spaceId] });
    expect(found(on, 'typedyak')).toEqual([pageId]);
    expect(found(on, 'typedzebra')).toEqual([]);
    // Discarded: told for its space, whose listing then finds the server's draft.
    told.length = 0;
    await queue.discard({ kind: 'page', id: pageId });
    expect(told).toEqual([
      { kind: 'changed', spaceId, id: pageId },
      { kind: 'discarded', spaceId, pageId },
    ]);
    const discarded = await search.updateIndex(ctx, on, { spaces: [spaceId] });
    expect(found(discarded, 'typedyak')).toEqual([]);
    expect(found(discarded, 'serverwords')).toEqual([pageId]);
    expect(discarded.waiting(spaceId, pageId)).toBe(false);
    expect(held(discarded)).toEqual(held(await search.indexSpaces(ctx)));
  });

  it('links a change waiting on this device to the page picked for its link (#1301)', async () => {
    const person = await personWithVault(t);
    const ctx = await openSession(person.api, person.vault, { content: memoryKeptStore() });
    const queue = ctx.keptContent?.queue;
    if (!queue) throw new Error('The session keeps nothing');
    const spaceId = await spaceOperations.createSpace(ctx, { name: 'Notes' });
    const make = (title: string) => pages.createPage(ctx, { spaceId, parentId: null, title });
    await make('Plan');
    const second = await make('Plan');
    const pageId = await make('Trip');
    const readLinks = readWikilinksHere;
    const index = await search.indexSpaces(ctx, { readLinks });
    const { heads } = await pages.loadPage(ctx, pageId);
    await queue.saveDraft({
      page: { spaceId, pageId },
      basedOn: heads.draftHead!,
      region: null,
      payload: newPayload({ title: 'Trip', markdown: '[[Plan]]' }),
      seen: null,
      linkChoices: new Map([['plan', second]]),
    });
    const saved = await queue.drafts();
    const given = await search.updateIndex(ctx, index, { spaces: [], saved }, { readLinks });
    const listed = await search.updateIndex(ctx, index, { spaces: [spaceId] }, { readLinks });
    for (const found of [given, listed]) {
      expect(found.linksTo(spaceId, second).map((page) => page.pageId)).toEqual([pageId]);
    }
  });

  it('gives way to another version than the one a change waiting on this device was typed over', async () => {
    const person = await personWithVault(t);
    const ctx = await openSession(person.api, person.vault, { content: memoryKeptStore() });
    const queue = ctx.keptContent?.queue;
    if (!queue) throw new Error('The session keeps nothing');
    const spaceId = await spaceOperations.createSpace(ctx, { name: 'Notes' });
    const pageId = await pages.createPage(ctx, { spaceId, parentId: null, title: 'Plan' });
    const page = { spaceId, pageId };
    const { heads } = await pages.loadPage(ctx, pageId);
    if (!heads.draftHead) throw new Error('No draft');
    await queue.saveDraft({
      page,
      basedOn: heads.draftHead,
      region: null,
      payload: newPayload({ title: 'Plan', markdown: 'typedzebra' }),
      seen: null,
    });
    // Someone else's version came between: the change waits as a conflict.
    await pages.editDraft(ctx, page, { markdown: 'theirwords' });
    const index = await search.updateIndex(ctx, await search.indexSpaces(ctx), { spaces: 'all' });
    expect(found(index, 'typedzebra')).toEqual([]);
    expect(found(index, 'theirwords')).toEqual([pageId]);
    expect(index.waiting(spaceId, pageId)).toBe(false);
  });

  it('is abandoned when the vault locks while it is built', async () => {
    const { bob } = await shared();
    const locking = search.indexSpaces(bob.ctx, { onProgress: () => closeSession(bob.ctx) });
    await expect(locking).rejects.toBeInstanceOf(search.IndexAbandoned);
  });
});
