// What a device keeps for offline use (ADR 0009, step 2): the keeper over a
// fake server, and what the store holds afterwards.
import { describe, expect, it, vi } from 'vite-plus/test';
import {
  AccountId,
  applyContactsChange,
  AttachmentId,
  contactsHash,
  createApiClient,
  enrollAgent,
  enrollmentFingerprint,
  FolderKeyring,
  generateIdentity,
  hash,
  IdentityId,
  InstallationId,
  KeptMarks,
  keptOperations,
  keptSealer,
  keptUnlock,
  keyHash,
  memoryKeptStore,
  MemoryKeyVersionMarks,
  newContactsPayloads,
  newFolderMetadata,
  newId,
  newPayload,
  openKeptSession,
  pageOperations,
  PageId,
  searchOperations,
  refusing,
  RevisionCache,
  RevisionId,
  sealContacts,
  SpaceId,
  TrustStore,
  utf8,
  type ApiClient,
  type Audience,
  type ClientContext,
  type KeptFile,
  type KeptStore,
  type PrivateIdentity,
  type UnlockedVault,
} from '../src/index.ts';
import { DRAFT_PAUSE_MS, MeaningIndexer } from '../src/meaning-search/index.ts';
import { JoinId, LiveSessionId } from '@wikistow/contracts';
import { directoryEntry } from './support/testing.ts';

type KeptTree = keptOperations.KeptTree;
type OpenedRevision = pageOperations.OpenedRevision;
type PageSummary = KeptTree['pages'][number];

const installationId = newId(InstallationId);
const SECRET = 'PLAINTEXT-KEPT-c0ffee';

/**
 * A server as the keeper sees it: spaces with pages, each with a published
 * version and, for an editor, a draft, some with an image. Counts what it
 * is asked for.
 */
function fakeServer(identity: PrivateIdentity) {
  const trees = new Map<SpaceId, PageSummary[]>();
  const versions = new Map<RevisionId, OpenedRevision>();
  const blobs = new Map<string, Uint8Array>();
  const asked = { versions: 0, blobs: 0 };

  function version(
    spaceId: SpaceId,
    pageId: PageId,
    audience: Audience,
    text: string,
    author?: PrivateIdentity,
  ) {
    const revisionId = newId(RevisionId);
    const blob = utf8(`image ${text}`);
    const blobHash = hash(blob);
    blobs.set(blobHash, blob);
    const payload = newPayload({
      title: `${text} ${SECRET}`,
      markdown: `![photo](attachment:a1) ${text} ${SECRET}`,
    });
    payload.attachments = [
      {
        id: newId(AttachmentId),
        name: 'photo.png',
        mediaType: 'image/png',
        size: blob.length,
        key: hash(utf8('key')),
        blobHash,
      },
    ];
    versions.set(revisionId, {
      record: {
        protocol: 1,
        installationId,
        spaceId,
        pageId,
        revisionId,
        audience,
        basedOn: null,
        authorId: (author ?? identity).public.id,
        authorKeyVersion: (author ?? identity).public.keyVersion,
        payloadHash: hash(utf8(text)),
      },
      opened: { kind: 'current', payload },
      region: { kind: 'owner' },
      keyVersion: null,
      createdAt: '2026-11-13T09:00:00.000Z',
      timeFrom: 'server',
      ...(author && { signer: keyHash(author.public) }),
    });
    return { revisionId, blobHash };
  }

  const server = {
    trees,
    asked,
    /** A page with a published version and a draft, the draft signed by `author` if given. */
    addPage(spaceId: SpaceId, text: string, author?: PrivateIdentity) {
      const pageId = newId(PageId);
      const published = version(spaceId, pageId, 'published', `${text} published`);
      const draft = version(spaceId, pageId, 'draft', `${text} draft`, author);
      const pages = trees.get(spaceId) ?? [];
      pages.push({
        id: pageId,
        parentId: null,
        permissionVersion: 1,
        draftHead: draft.revisionId,
        publishedHead: published.revisionId,
        draftChanges: true,
        position: null,
      });
      trees.set(spaceId, pages);
      return { pageId, published, draft };
    },
    /** An old version the server let go of, with its image. */
    forget({ revisionId, blobHash }: { revisionId: RevisionId; blobHash: string }) {
      versions.delete(revisionId);
      blobs.delete(blobHash);
    },
    /** A new draft of the page. */
    saveDraft(spaceId: SpaceId, pageId: PageId, text: string, picture?: string) {
      const page = trees.get(spaceId)?.find((p) => p.id === pageId);
      if (!page) throw new Error('No such page');
      page.draftHead = version(spaceId, pageId, 'draft', text).revisionId;
      const saved = versions.get(page.draftHead)?.opened;
      const [ref] = saved?.kind === 'current' ? saved.payload.attachments : [];
      if (ref && picture) ref.blobHash = picture;
      return page.draftHead;
    },
    source: {
      async spaces() {
        const ids = [...trees.keys()];
        return {
          list: { spaces: [], order: { homeId: ids[0] ?? null, spaceIds: ids }, shared: [] },
          ids,
        };
      },
      async tree(spaceId: SpaceId): Promise<KeptTree | null> {
        const pages = trees.get(spaceId);
        if (!pages) return null;
        return {
          space: {
            id: spaceId,
            role: 'editor',
            canPublish: true,
            permissionVersion: 1,
            metadata: null,
          },
          shares: [],
          folders: [],
          pages: structuredClone(pages),
          agentActivity: null,
        };
      },
      async versions(
        spaceId: SpaceId,
        wanted: ReadonlyMap<RevisionId, { pageId: PageId; audience: Audience }>,
      ) {
        asked.versions += wanted.size;
        const found = new Map<RevisionId, () => OpenedRevision>();
        for (const [id, { audience }] of wanted) {
          const opened = versions.get(id);
          if (opened?.record.spaceId !== spaceId) continue;
          found.set(id, () => {
            if (opened.record.audience !== audience) throw new Error('Another audience');
            return structuredClone(opened);
          });
        }
        return found;
      },
      async blob(blobHash: string) {
        asked.blobs += 1;
        const blob = blobs.get(blobHash);
        if (!blob) throw new Error('No such blob');
        return blob;
      },
    },
  };
  return server;
}

/** A session for `identity` that keeps pages in `store`, and whose API answers nothing. */
async function session(identity: PrivateIdentity, store: KeptStore): Promise<ClientContext> {
  return {
    api: createApiClient({
      fetch: async () => {
        throw new Error('The server was asked');
      },
    }),
    installationId,
    identity,
    trust: new TrustStore(installationId),
    contacts: {
      book: { record: null, sealed: null, payloads: newContactsPayloads(), mark: null },
      pending: [],
    },
    keyring: new FolderKeyring(),
    revisions: new RevisionCache(),
    marks: new MemoryKeyVersionMarks(),
    spaces: new Map(),
    keptContent: await keptOperations.KeptContent.open(store, { identity, installationId }),
  };
}

const names = async (store: KeptStore) =>
  (await store.items.list()).map((item) => item.name).sort();

const person = () => generateIdentity({ id: newId(IdentityId), kind: 'human' });

describe('keeping pages for offline', () => {
  it('keeps every page sealed, and a later session reads it with no server', async () => {
    const identity = person();
    const store = memoryKeptStore();
    const server = fakeServer(identity);
    const spaceId = newId(SpaceId);
    const recipes = server.addPage(spaceId, 'Recipes');
    server.addPage(spaceId, 'Notes');
    const ctx = await session(identity, store);
    await keptOperations.keep(ctx, { scope: 'every', source: server.source });

    // Each version, image, tree and the index is its own item, and none
    // shows an ID or what it holds.
    const items = await store.items.list();
    expect(items).toHaveLength(4 + 4 + 1 + 1);
    const stored = JSON.stringify(
      await Promise.all(
        items.map(async ({ name }) => [name, [...((await store.items.read(name)) ?? [])]]),
      ),
    );
    for (const hidden of [SECRET, spaceId, recipes.pageId, recipes.draft.revisionId]) {
      expect(stored).not.toContain(hidden);
    }

    // The next session opens the draft from the device: the API throws if asked.
    const later = await session(identity, store);
    const opened = await pageOperations.openRevisionOf(
      later,
      { spaceId, pageId: recipes.pageId },
      'draft',
      recipes.draft.revisionId,
    );
    expect(opened.opened.kind === 'current' && opened.opened.payload.title).toBe(
      `Recipes draft ${SECRET}`,
    );
    // With when the server took it, as it said when it was kept, and that
    // it was the server's word, not this device's clock (#646).
    expect(opened).toMatchObject({ createdAt: '2026-11-13T09:00:00.000Z', timeFrom: 'server' });
    expect(await pageOperations.downloadBlob(later, recipes.draft.blobHash)).toEqual(
      utf8('image Recipes draft'),
    );
    // Asked for as another page's, or the other audience, it isn't given.
    await expect(
      pageOperations.openRevisionOf(
        later,
        { spaceId, pageId: newId(PageId) },
        'draft',
        recipes.draft.revisionId,
      ),
    ).rejects.toThrow('No answer from /api/revisions/batch');
    expect(
      await later.keptContent?.version({
        spaceId,
        pageId: recipes.pageId,
        audience: 'published',
        revisionId: recipes.draft.revisionId,
      }),
    ).toBeUndefined();
    expect((await later.keptContent?.usage())?.pages).toBe(2);

    // Someone else's vault opens none of it.
    const other = await session(person(), store);
    expect(other.keptContent?.spaceIds()).toEqual([]);
  });

  it('opens only versions it doesn’t keep, and lets go of what is replaced or gone', async () => {
    const identity = person();
    const store = memoryKeptStore();
    const server = fakeServer(identity);
    const spaceId = newId(SpaceId);
    const other = newId(SpaceId);
    const recipes = server.addPage(spaceId, 'Recipes');
    const notes = server.addPage(spaceId, 'Notes');
    server.addPage(other, 'Elsewhere');
    const ctx = await session(identity, store);
    const keep = (spaces: SpaceId[] | 'all' = 'all') =>
      keptOperations.keep(ctx, { scope: 'every', source: server.source, spaces });
    await keep();
    expect(server.asked).toEqual({ versions: 6, blobs: 6 });
    const before = (await store.items.list()).length;

    // Nothing changed: nothing is opened again.
    await keep();
    expect(server.asked).toEqual({ versions: 6, blobs: 6 });

    // A new draft replaces the old one, and its image goes with it.
    server.saveDraft(spaceId, recipes.pageId, 'Recipes again');
    await keep([spaceId]);
    expect(server.asked).toEqual({ versions: 7, blobs: 7 });
    expect((await store.items.list()).length).toBe(before);
    expect(ctx.keptContent?.hasVersion(recipes.draft.revisionId)).toBe(false);
    expect(ctx.keptContent?.hasBlob(recipes.draft.blobHash)).toBe(false);

    // A page no longer listed goes, and a space no longer listed goes whole.
    server.trees.set(
      spaceId,
      (server.trees.get(spaceId) ?? []).filter((page) => page.id !== notes.pageId),
    );
    server.trees.delete(other);
    await keep();
    expect(ctx.keptContent?.page(spaceId, notes.pageId)).toBeUndefined();
    expect(ctx.keptContent?.spaceIds()).toEqual([spaceId]);
    // The index, the space, two versions and their images.
    expect(await store.items.list()).toHaveLength(1 + 1 + 2 + 2);
  });

  it('with Pages I open, keeps only the pages opened here', async () => {
    const identity = person();
    const store = memoryKeptStore();
    const server = fakeServer(identity);
    const spaceId = newId(SpaceId);
    const recipes = server.addPage(spaceId, 'Recipes');
    const notes = server.addPage(spaceId, 'Notes');
    const ctx = await session(identity, store);
    const page = { spaceId, pageId: recipes.pageId };
    await keptOperations.keep(ctx, {
      scope: 'opened',
      source: server.source,
      spaces: [],
      opened: [page],
    });
    expect(ctx.keptContent?.page(spaceId, recipes.pageId)?.opened).toBe(true);
    expect(ctx.keptContent?.page(spaceId, notes.pageId)).toBeUndefined();

    // Kept current from then on.
    const draft = server.saveDraft(spaceId, recipes.pageId, 'Recipes again');
    await keptOperations.keep(ctx, { scope: 'opened', source: server.source });
    expect(ctx.keptContent?.hasVersion(draft)).toBe(true);
    expect(ctx.keptContent?.page(spaceId, notes.pageId)).toBeUndefined();

    // Every page keeps the rest; back to Pages I open, they go again.
    await keptOperations.keep(ctx, { scope: 'every', source: server.source });
    expect(ctx.keptContent?.page(spaceId, notes.pageId)?.opened).toBe(false);
    expect(await ctx.keptContent?.markOpened(page)).toBe(true);
    await keptOperations.keep(ctx, { scope: 'opened', source: server.source });
    expect(ctx.keptContent?.page(spaceId, notes.pageId)).toBeUndefined();
    expect(ctx.keptContent?.page(spaceId, recipes.pageId)?.versions).toHaveLength(2);
  });

  it('stops when the session ends, and keeps nothing after', async () => {
    const identity = person();
    const store = memoryKeptStore();
    const server = fakeServer(identity);
    const spaceId = newId(SpaceId);
    server.addPage(spaceId, 'Recipes');
    const ctx = await session(identity, store);
    const keeping = keptOperations.keep(ctx, {
      scope: 'every',
      source: {
        ...server.source,
        // The vault locks while the tree loads.
        tree: async (id) => {
          ctx.keptContent?.close();
          return server.source.tree(id);
        },
      },
    });
    await expect(keeping).rejects.toBeInstanceOf(keptOperations.KeepingStopped);
    // Only the space list, written before it stopped.
    expect(await store.items.list()).toHaveLength(1);
  });

  /**
   * `store`, whose items a test can make fail to be read for now: `held`
   * says which, by name, and whether a read of one throws or answers as if
   * it weren't there.
   */
  const holding = (store: KeptStore) => {
    const held = { names: new Set<string>(), as: 'throws' as 'throws' | 'missing' };
    const items: KeptStore['items'] = {
      ...store.items,
      read: async (name) => {
        if (!held.names.has(name)) return store.items.read(name);
        if (held.as === 'missing') return null;
        throw new Error('Held by another program');
      },
    };
    return { held, store: { ...store, items } };
  };
  for (const what of ['the index', 'a space'] as const) {
    for (const as of ['throws', 'missing'] as const) {
      it(`lets nothing go while ${what} can’t be read for a moment, its read ${as === 'throws' ? 'failing' : 'answering nothing'} (#1552)`, async () => {
        const identity = person();
        const { held, store } = holding(memoryKeptStore());
        held.as = as;
        const server = fakeServer(identity);
        const spaceId = newId(SpaceId);
        const other = newId(SpaceId);
        const recipes = server.addPage(spaceId, 'Recipes');
        server.addPage(other, 'Elsewhere');
        await keptOperations.keep(await session(identity, store), {
          scope: 'every',
          source: server.source,
        });
        const before = await names(store);
        const item = keptSealer({ identity, installationId }).name(
          what === 'the index' ? 'index' : `space ${spaceId}`,
        );

        // Held as the session opens, and as the keeper then runs for another space.
        held.names.add(item);
        const ctx = await session(identity, store);
        const run = () =>
          keptOperations.keep(ctx, { scope: 'every', source: server.source, spaces: [other] });
        await expect(run()).rejects.toBeInstanceOf(keptOperations.KeptReadFailed);
        // Nor does whatever lets go outside a run (the phone's `changeResolved`).
        await ctx.keptContent?.collect();
        expect(await names(store)).toEqual(before);

        // Read again: all of it is still kept, and nothing is downloaded anew.
        held.names.clear();
        const { versions } = server.asked;
        await run();
        expect(await names(store)).toEqual(before);
        expect(ctx.keptContent?.page(spaceId, recipes.pageId)?.versions).toHaveLength(2);
        expect(server.asked.versions).toBe(versions);
      });
    }
  }

  it('lets nothing go while what’s kept is listed as nothing, as the desktop answers (#1552)', async () => {
    const identity = person();
    const memory = memoryKeptStore();
    const { name } = keptSealer({ identity, installationId });
    const spaceId = newId(SpaceId);
    let fails = false;
    const store: KeptStore = {
      ...memory,
      items: {
        ...memory.items,
        read: async (item) =>
          fails && item === name(`space ${spaceId}`) ? null : memory.items.read(item),
        list: async () => (fails ? [] : memory.items.list()),
        listOrFail: async () => {
          if (fails) throw new Error('Held by another program');
          return memory.items.list();
        },
      },
    };
    const server = fakeServer(identity);
    server.addPage(spaceId, 'Recipes');
    const ctx = await session(identity, store);
    const keep = () => keptOperations.keep(ctx, { scope: 'every', source: server.source });
    await keep();
    const before = await names(memory);
    fails = true;
    await expect(keep()).rejects.toBeInstanceOf(keptOperations.KeptReadFailed);
    await expect(ctx.keptContent?.collect()).resolves.toBeUndefined();
    expect(await names(memory)).toEqual(before);
  });

  it('a run that can’t read what’s kept leaves what the session has as it was (#1552)', async () => {
    const identity = person();
    const { held, store } = holding(memoryKeptStore());
    const server = fakeServer(identity);
    const spaceId = newId(SpaceId);
    const recipes = server.addPage(spaceId, 'Recipes');
    const ctx = await session(identity, store);
    const keep = () => keptOperations.keep(ctx, { scope: 'every', source: server.source });
    await keep();
    held.names.add(keptSealer({ identity, installationId }).name(`space ${spaceId}`));
    await expect(keep()).rejects.toBeInstanceOf(keptOperations.KeptReadFailed);
    expect(ctx.keptContent?.hasVersion(recipes.draft.revisionId)).toBe(true);
  });

  for (const what of ['the index', 'a space'] as const) {
    it(`keeps afresh what ${what}, damaged or gone, named (#1552)`, async () => {
      const identity = person();
      const store = memoryKeptStore();
      const server = fakeServer(identity);
      const spaceId = newId(SpaceId);
      server.addPage(spaceId, 'Recipes');
      const ctx = await session(identity, store);
      const keep = () => keptOperations.keep(ctx, { scope: 'every', source: server.source });
      await keep();
      const before = await names(store);
      const item = keptSealer({ identity, installationId }).name(
        what === 'the index' ? 'index' : `space ${spaceId}`,
      );
      for (const damage of [
        () => store.items.write(item, utf8('damaged')),
        () => store.items.remove([item]),
      ]) {
        await damage();
        const { versions } = server.asked;
        await keep();
        expect(server.asked.versions).toBe(versions + 2);
        expect(await names(store)).toEqual(before);
      }
    });
  }

  for (const what of ['listed again', 'no longer listed', 'closed to this person'] as const) {
    it(`keeps what a change saved while the server was asked is based on, its space ${what} (#1553)`, async () => {
      const identity = person();
      const store = memoryKeptStore();
      const server = fakeServer(identity);
      const spaceId = newId(SpaceId);
      const { pageId, draft } = server.addPage(spaceId, 'Recipes');
      const ctx = await session(identity, store);
      await keptOperations.keep(ctx, { scope: 'every', source: server.source });

      // Someone else saves a newer draft, or the space goes, and as the
      // keeper asks the server, a change goes into the queue on the draft before.
      if (what === 'listed again') server.saveDraft(spaceId, pageId, 'Theirs');
      const save = () =>
        ctx.keptContent?.queue.saveDraft({
          page: { spaceId, pageId },
          basedOn: draft.revisionId,
          region: { kind: 'owner' },
          payload: newPayload({ title: 'Mine', markdown: 'Mine' }),
          seen: null,
        });
      await keptOperations.keep(ctx, {
        scope: 'every',
        source: {
          ...server.source,
          spaces: async () => {
            const listed = await server.source.spaces();
            if (what !== 'no longer listed') return listed;
            await save();
            return { ...listed, ids: [] };
          },
          tree: async (id) => {
            const tree = await server.source.tree(id);
            await save();
            return what === 'closed to this person' ? null : tree;
          },
        },
      });
      const later = await session(identity, store);
      expect(later.keptContent?.hasVersion(draft.revisionId)).toBe(true);
      expect(await later.keptContent?.blob(draft.blobHash)).not.toBeNull();
      // Kept for the change alone: a space gone or closed shows no page of it.
      const shown = () => keptOperations.keptPageInfo(later, pageId);
      if (what === 'listed again') expect(shown().role).toBeDefined();
      else expect(shown).toThrow(keptOperations.NotKept);

      // Resolved, the next run lets it go.
      const entry = await ctx.keptContent?.queue.entry(pageId);
      if (entry) await ctx.keptContent?.queue.discard(entry);
      if (what !== 'listed again') server.trees.delete(spaceId);
      await keptOperations.keep(ctx, { scope: 'every', source: server.source });
      expect(ctx.keptContent?.hasVersion(draft.revisionId)).toBe(false);
    });
  }

  for (const how of [
    'fails to read',
    'reads as missing',
    'reads as missing once',
    'fails to be listed',
    'is listed as nothing, as the desktop answers',
  ] as const) {
    it(`lets go of nothing a queued change that ${how} for now may need (#1552)`, async () => {
      const identity = person();
      const memory = memoryKeptStore();
      let fails = false;
      let missed = false;
      const store: KeptStore = {
        ...memory,
        queue: {
          ...memory.queue,
          read: async (name) => {
            if (fails && how === 'fails to read') throw new Error('Held by another program');
            if (fails && how === 'reads as missing once' && !missed) {
              missed = true;
              return null;
            }
            return fails && how === 'reads as missing' ? null : memory.queue.read(name);
          },
          list: async () => {
            if (fails && how === 'fails to be listed') throw new Error('Held by another program');
            return fails && how.startsWith('is listed as nothing') ? [] : memory.queue.list();
          },
          ...(how.startsWith('is listed as nothing') && {
            listOrFail: async () => {
              if (fails) throw new Error('Held by another program');
              return memory.queue.list();
            },
          }),
        },
      };
      const server = fakeServer(identity);
      const spaceId = newId(SpaceId);
      const { pageId, draft, published } = server.addPage(spaceId, 'Recipes');
      const taken = server.addPage(spaceId, 'Taken away');
      const ctx = await session(identity, store);
      const keep = () => keptOperations.keep(ctx, { scope: 'every', source: server.source });
      await keep();
      await ctx.keptContent?.queue.saveDraft({
        page: { spaceId, pageId },
        basedOn: draft.revisionId,
        region: { kind: 'owner' },
        payload: newPayload({ title: 'Mine', markdown: 'Mine' }),
        seen: null,
      });
      // Someone saves a newer draft, unpublishes the page, and takes another away.
      const theirs = server.saveDraft(spaceId, pageId, 'Theirs');
      for (const page of server.trees.get(spaceId) ?? []) page.publishedHead = null;
      server.trees.set(
        spaceId,
        (server.trees.get(spaceId) ?? []).filter((page) => page.id !== taken.pageId),
      );
      fails = true;
      await keep();
      // Only the page whose change it is keeps what it had, its base with it:
      // what was taken away goes at once, for a session opened now too.
      const next = await session(identity, store);
      const { tree } = next.keptContent?.space(spaceId) ?? {};
      expect(tree && next.keptContent?.shownPages(tree).map((page) => page.draftHead)).toEqual([
        theirs,
      ]);
      expect(next.keptContent?.hasVersion(draft.revisionId)).toBe(true);
      expect(next.keptContent?.hasVersion(taken.draft.revisionId)).toBe(false);
      // No draft is based on a publication, and one withdrawn mustn't open again.
      expect(next.keptContent?.hasVersion(published.revisionId)).toBe(false);
      // Read again, and the change resolved, its base goes too.
      fails = false;
      await keep();
      expect(ctx.keptContent?.hasVersion(draft.revisionId)).toBe(true);
      const entry = await ctx.keptContent?.queue.entry(pageId);
      if (entry) await ctx.keptContent?.queue.discard(entry);
      await keep();
      expect(ctx.keptContent?.hasVersion(draft.revisionId)).toBe(false);
    });
  }

  it('keeps a file and marks a page opened while another space can’t be read (#1552)', async () => {
    const identity = person();
    const { held, store } = holding(memoryKeptStore());
    const server = fakeServer(identity);
    const spaceId = newId(SpaceId);
    const other = newId(SpaceId);
    const { pageId, draft } = server.addPage(spaceId, 'Recipes');
    server.addPage(other, 'Elsewhere');
    const blob = async () => {
      throw new Error('No answer');
    };
    const ctx = await session(identity, store);
    await keptOperations.keep(ctx, { scope: 'every', source: { ...server.source, blob } });
    held.names.add(keptSealer({ identity, installationId }).name(`space ${other}`));
    const page = { spaceId, pageId };
    await ctx.keptContent?.attachmentOpened(page, draft.blobHash, utf8('opened here'));
    expect(await ctx.keptContent?.markOpened(page)).toBe(true);

    // At once, for the next session: no run had to come first.
    held.names.clear();
    const later = await session(identity, store);
    expect(await later.keptContent?.blob(draft.blobHash)).toEqual(utf8('opened here'));
    expect(later.keptContent?.page(spaceId, pageId)?.opened).toBe(true);
    expect(later.keptContent?.page(other, server.trees.get(other)![0]!.id)).toBeDefined();
  });

  it('holds no file it kept in memory, where it would put out one still to keep (#1552)', async () => {
    const identity = person();
    const server = fakeServer(identity);
    const spaceId = newId(SpaceId);
    const { pageId, draft } = server.addPage(spaceId, 'Recipes');
    const blob = async () => {
      throw new Error('No answer');
    };
    const ctx = await session(identity, memoryKeptStore());
    await keptOperations.keep(ctx, { scope: 'every', source: { ...server.source, blob } });
    // Two files that don't fit in what is held together: one no kept version
    // lists yet, then one the draft kept lists.
    const waiting = new Uint8Array(17 * 1024 * 1024);
    const page = { spaceId, pageId };
    await ctx.keptContent?.attachmentOpened(page, 'of a newer draft', waiting);
    await ctx.keptContent?.attachmentOpened(page, draft.blobHash, waiting.slice());
    expect(ctx.keptContent?.hasBlob(draft.blobHash)).toBe(true);
    expect(ctx.keptContent?.opened('of a newer draft')).toBe(waiting);
  });

  it('has what another tab kept once it reads the space again (#1552)', async () => {
    const identity = person();
    const store = memoryKeptStore();
    const server = fakeServer(identity);
    const spaceId = newId(SpaceId);
    const [first, second] = [server.addPage(spaceId, 'One'), server.addPage(spaceId, 'Two')];
    const blob = async () => {
      throw new Error('No answer');
    };
    const [here, there] = [await session(identity, store), await session(identity, store)];
    await keptOperations.keep(here, { scope: 'every', source: { ...server.source, blob } });
    await there.keptContent?.reload();
    for (const { pageId, draft } of [first, second]) {
      const page = { spaceId, pageId };
      await here.keptContent?.markOpened(page);
      await here.keptContent?.attachmentOpened(page, draft.blobHash, utf8('opened'));
    }
    // The other tab opens only the first, which is kept already.
    const page = { spaceId, pageId: first.pageId };
    await there.keptContent?.attachmentOpened(page, first.draft.blobHash, utf8('opened'));
    expect(await there.keptContent?.blob(second.draft.blobHash)).toEqual(utf8('opened'));
    expect(there.keptContent?.page(spaceId, second.pageId)?.opened).toBe(true);
  });

  it('marks no page opened in a space the index doesn’t name (#1552)', async () => {
    const identity = person();
    const memory = memoryKeptStore();
    const index = keptSealer({ identity, installationId }).name('index');
    let full = false;
    const store: KeptStore = {
      ...memory,
      items: {
        ...memory.items,
        write: async (name, sealed) => {
          if (full && name === index) throw new Error('No room');
          return memory.items.write(name, sealed);
        },
      },
    };
    const server = fakeServer(identity);
    const ctx = await session(identity, store);
    await keptOperations.keep(ctx, { scope: 'every', source: server.source });
    // A new space is written, but not the index that names it.
    const spaceId = newId(SpaceId);
    const { pageId } = server.addPage(spaceId, 'Recipes');
    full = true;
    const keep = () =>
      keptOperations.keep(ctx, { scope: 'every', source: server.source, spaces: [spaceId] });
    await expect(keep()).rejects.toThrow('No room');
    full = false;
    // So the app has the keeper keep it, rather than count it as kept.
    expect(await ctx.keptContent?.markOpened({ spaceId, pageId })).toBe(false);
  });

  it('keeps a page without an opened file the device can’t take, and the rest (#1552)', async () => {
    const identity = person();
    const memory = memoryKeptStore();
    const { name } = keptSealer({ identity, installationId });
    const refused = new Set<string>();
    const store: KeptStore = {
      ...memory,
      items: {
        ...memory.items,
        write: async (item, sealed) => {
          if (refused.has(item)) throw new Error('No room');
          return memory.items.write(item, sealed);
        },
      },
    };
    const server = fakeServer(identity);
    const [one, two] = [newId(SpaceId), newId(SpaceId)];
    const { pageId, draft } = server.addPage(one, 'Recipes');
    server.addPage(two, 'Elsewhere');
    const ctx = await session(identity, store);
    await ctx.keptContent?.attachmentOpened({ spaceId: one, pageId }, draft.blobHash, utf8('big'));
    refused.add(name(`blob ${draft.blobHash}`));
    await keptOperations.keep(ctx, { scope: 'every', source: server.source });
    expect(ctx.keptContent?.spaceIds()).toEqual([one, two]);
    expect(ctx.keptContent?.hasVersion(draft.revisionId)).toBe(true);
    // Room again: the next run keeps it.
    refused.clear();
    await keptOperations.keep(ctx, { scope: 'every', source: server.source });
    expect(await ctx.keptContent?.blob(draft.blobHash)).toEqual(utf8('big'));
  });

  // The keeper downloads images alone, so what was opened is all it has of
  // another file: held until a kept version names it, whatever fails first.
  for (const when of [
    'its space can’t be read',
    'the space can’t be written',
    'the keeper keeps its page, and can’t write the space',
  ] as const) {
    it(`keeps a file opened as ${when} with the next run (#1552)`, async () => {
      const identity = person();
      const { held, store } = holding(memoryKeptStore());
      const server = fakeServer(identity);
      const spaceId = newId(SpaceId);
      const other = newId(SpaceId);
      const { pageId, draft } = server.addPage(spaceId, 'Recipes');
      server.addPage(other, 'Elsewhere');
      const source = {
        ...server.source,
        blob: async () => {
          throw new Error('No answer');
        },
      };
      const ctx = await session(identity, store);
      const kept = ctx.keptContent;
      if (!kept) throw new Error('Nothing is kept');
      const keep = () => keptOperations.keep(ctx, { scope: 'every', source });
      const early = when === 'the keeper keeps its page, and can’t write the space';
      if (!early) await keep();

      const space = keptSealer({ identity, installationId }).name(`space ${spaceId}`);
      if (when === 'its space can’t be read') held.names.add(space);
      const keepSpace = kept.keepSpace.bind(kept);
      if (when !== 'its space can’t be read') {
        kept.keepSpace = async () => {
          throw new Error('It couldn’t be read or written');
        };
      }
      const opened = utf8('opened here');
      const opening = kept.attachmentOpened({ spaceId, pageId }, draft.blobHash, opened);
      if (early) {
        await opening;
        await expect(keep()).rejects.toThrow('couldn’t be read');
      } else await expect(opening).rejects.toThrow('couldn’t be read');

      held.names.clear();
      kept.keepSpace = keepSpace;
      await keep();
      expect(await kept.blob(draft.blobHash)).toEqual(opened);
      // Named now, so no longer held in memory beside it.
      expect(kept.opened(draft.blobHash)).toBeUndefined();
    });
  }

  it('reads what is kept with no server: trees, page info and search (step 3)', async () => {
    const identity = person();
    const store = memoryKeptStore();
    const server = fakeServer(identity);
    const spaceId = newId(SpaceId);
    const recipes = server.addPage(spaceId, 'Recipes');
    const notes = server.addPage(spaceId, 'Notes');
    // Listed as a discard left it (#978): written without saying so, as a
    // tab still on an older build reads what is kept strictly.
    const listed = server.trees.get(spaceId)?.find((p) => p.id === recipes.pageId);
    if (listed) listed.draftRestored = true;
    const ctx = await session(identity, store);
    // The person owns the space, and opened Recipes here only.
    const source = {
      ...server.source,
      tree: async (id: SpaceId) => {
        const tree = await server.source.tree(id);
        return (
          tree && {
            ...tree,
            space: {
              id,
              role: 'owner' as const,
              canPublish: true,
              permissionVersion: 1,
              metadata: null,
            },
          }
        );
      },
      // As a build before times kept them: none, which offline doesn't ask for.
      versions: async (id: SpaceId, wanted: Parameters<typeof server.source.versions>[1]) =>
        new Map(
          [...(await server.source.versions(id, wanted))].map(([revisionId, open]) => [
            revisionId,
            () => ({ ...open(), createdAt: null }),
          ]),
        ),
    };
    await keptOperations.keep(ctx, {
      scope: 'opened',
      source,
      opened: [{ spaceId, pageId: recipes.pageId }],
    });
    // This session still knows it, as it goes offline; it isn't written.
    const keptNow = await keptOperations.keptTree(ctx, spaceId);
    expect(keptNow.pages.find((page) => page.id === recipes.pageId)?.draftRestored).toBe(true);
    expect(keptOperations.keptPageInfo(ctx, recipes.pageId).heads.draftRestored).toBe(true);

    // A later session, whose API throws if asked.
    const later = await session(identity, store);
    const asked: string[] = [];
    const call = later.api.call.bind(later.api);
    later.api.call = ((route, ...rest) => {
      asked.push(route.path);
      return call(route, ...rest);
    }) as typeof later.api.call;
    const tree = await keptOperations.keptTree(later, spaceId);
    expect(tree.pages.some((page) => 'draftRestored' in page)).toBe(false);
    expect(tree.pages.map((page) => [page.id, page.title])).toEqual([
      [recipes.pageId, `Recipes draft ${SECRET}`],
    ]);
    expect([...keptOperations.notKeptIn(later, spaceId)]).toEqual([notes.pageId]);
    const info = keptOperations.keptPageInfo(later, recipes.pageId);
    expect(info).toMatchObject({
      spaceId,
      role: 'owner',
      canPublish: true,
      heads: { draftHead: recipes.draft.revisionId, publishedHead: recipes.published.revisionId },
    });
    expect(info.heads).not.toHaveProperty('draftRestored');
    expect(() => keptOperations.keptPageInfo(later, notes.pageId)).toThrow(keptOperations.NotKept);

    const index = await searchOperations.indexSpaces(later, { from: 'kept' });
    expect(index.search('Recipes').map(({ doc }) => doc.pageId)).toEqual([recipes.pageId]);
    expect(index.search('Notes')).toEqual([]);
    expect(index.page(spaceId, recipes.pageId)?.updated).toBeNull();
    expect(asked).toEqual([]);

    // Headings' names, read once the index is ready, and taken from the
    // last index offline too, rather than read again for each rebuild (#1355).
    const sources: string[] = [];
    const readHeadings: searchOperations.ReadHeadings = async ({ body }) => (
      sources.push(body),
      [body.length > 0 ? 'Named' : 'None']
    );
    const named = await searchOperations.indexSpaces(later, { from: 'kept', readHeadings });
    expect(named.headings(spaceId, recipes.pageId)).toBeNull();
    expect(await named.readHeadings()).toBe(1);
    expect(named.headings(spaceId, recipes.pageId)).toEqual(['Named']);
    const again = await searchOperations.indexSpaces(later, {
      from: 'kept',
      readHeadings,
      named: searchOperations.keptPages(named),
    });
    expect(again.headings(spaceId, recipes.pageId)).toEqual(['Named']);
    expect(await again.readHeadings()).toBe(0);
    expect(sources).toHaveLength(1);
    // Without them, each is read again.
    const fresh = await searchOperations.indexSpaces(later, { from: 'kept', readHeadings });
    expect(await fresh.readHeadings()).toBe(1);
    expect(asked).toEqual([]);
  });
});

// The apps on a device lose, or can't read, one version of what it keeps (#2017).
describe('a kept version that can’t be read', () => {
  const unreadable = [
    'missing',
    'held for now',
    'damaged',
    'without its payload',
    'by a declined key',
  ];

  /** Two pages kept, the draft of one of which can’t be read, in a later session that notes what it asks. */
  async function oneUnread(how: string) {
    const identity = person();
    const sam = person();
    const memory = memoryKeptStore();
    const server = fakeServer(identity);
    const spaceId = newId(SpaceId);
    const notes = server.addPage(spaceId, 'Notes');
    const recipes = server.addPage(spaceId, 'Recipes', sam);
    await keptOperations.keep(await session(identity, memory), {
      scope: 'every',
      source: server.source,
    });
    const sealer = keptSealer({ identity, installationId });
    const item = sealer.name(`version ${recipes.draft.revisionId}`);
    const sealed = await memory.items.read(item);
    const plaintext = sealed && sealer.open(item, sealed);
    if (!plaintext) throw new Error('The draft wasn’t kept');
    let held = how === 'held for now';
    const store: KeptStore = {
      ...memory,
      items: {
        ...memory.items,
        read: async (name) => {
          if (held && name === item) throw new Error('Held');
          return memory.items.read(name);
        },
      },
    };
    if (how === 'missing') await memory.items.remove([item]);
    if (how === 'damaged') await memory.items.write(item, utf8('damaged'));
    if (how === 'without its payload') {
      const json = { ...JSON.parse(new TextDecoder().decode(plaintext)), payload: null };
      await memory.items.write(item, sealer.seal(item, utf8(JSON.stringify(json))));
    }
    const ctx = await session(identity, store);
    if (how === 'by a declined key') ctx.trust.declineKey(sam.public);
    const asked: string[] = [];
    const call = ctx.api.call.bind(ctx.api);
    ctx.api.call = ((route, ...rest) => {
      asked.push(route.path);
      return call(route, ...rest);
    }) as typeof ctx.api.call;
    const release = () => void (held = false);
    return { ctx, spaceId, notes, recipes, asked, release };
  }

  for (const how of unreadable) {
    it(`leaves the rest of the tree, the pages and the search as they were: ${how}`, async () => {
      const { ctx, spaceId, notes, recipes, asked } = await oneUnread(how);
      // It stays listed, as any page whose version doesn't open, without its title.
      const tree = await keptOperations.keptTree(ctx, spaceId);
      expect(tree.pages.map(({ id, title }) => [id, title])).toEqual([
        [notes.pageId, `Notes draft ${SECRET}`],
        [recipes.pageId, null],
      ]);

      const open = async (
        page: typeof notes,
        audience: Audience,
        { revisionId }: { revisionId: RevisionId },
      ) => {
        const { heads } = await keptOperations.keptPageNow(ctx, page.pageId);
        expect([heads.draftHead, heads.publishedHead]).toContain(revisionId);
        const at = { spaceId, pageId: page.pageId };
        const { opened } = await pageOperations.openRevisionOf(ctx, at, audience, revisionId);
        return opened.kind === 'current' ? opened.payload.title : null;
      };
      expect(await open(notes, 'draft', notes.draft)).toBe(`Notes draft ${SECRET}`);
      // Its publication, which can be read, still opens.
      expect(await open(recipes, 'published', recipes.published)).toBe(
        `Recipes published ${SECRET}`,
      );

      const index = await searchOperations.indexSpaces(ctx, { from: 'kept' });
      expect(index.pages().map(({ doc }) => doc.pageId)).toEqual([notes.pageId]);
      expect(index.search('Notes').map(({ doc }) => doc.pageId)).toEqual([notes.pageId]);
      expect(index.search('Recipes')).toEqual([]);
      expect(asked).toEqual([]);

      // Opened itself, it doesn't open: the server is asked for it, as it may have it.
      await expect(open(recipes, 'draft', recipes.draft)).rejects.toThrow();
      expect(asked).toEqual(how === 'by a declined key' ? [] : ['/api/revisions/batch']);
    });
  }

  it('joins an index built without it once it can be read, and changes nothing else', async () => {
    const { indexSpaces, updateIndex, withKeptNow } = searchOperations;
    const { ctx, spaceId, notes, recipes, asked, release } = await oneUnread('held for now');
    const built = await indexSpaces(ctx, { from: 'kept' });
    const basedOn = notes.draft.revisionId;
    const payload = newPayload({ title: 'Notes', markdown: 'typed offline' });
    const index = await updateIndex(ctx, built, {
      spaces: [],
      saved: [{ spaceId, pageId: notes.pageId, basedOn, revisionId: basedOn, payload }],
    });
    expect(await withKeptNow(ctx, index)).toBe(index);
    const given = new AbortController();
    const givenUp = withKeptNow(ctx, index, { signal: given.signal });
    given.abort();
    await expect(givenUp).rejects.toBeInstanceOf(searchOperations.IndexAbandoned);
    release();
    const more = await withKeptNow(ctx, index);
    expect(more.search('Recipes').map(({ doc }) => doc.pageId)).toEqual([recipes.pageId]);
    expect(more.search('typed').map(({ doc }) => doc.pageId)).toEqual([notes.pageId]);
    expect(await withKeptNow(ctx, more)).toBe(more);
    expect(asked).toEqual([]);
    // One refused, or gone for good, leaves the index itself.
    for (const how of ['missing', 'damaged', 'by a declined key']) {
      const gone = await oneUnread(how);
      const lacking = await indexSpaces(gone.ctx, { from: 'kept' });
      expect(await withKeptNow(gone.ctx, lacking)).toBe(lacking);
      expect(gone.asked).toEqual([]);
    }
  });

  it('asks the server for it as ever where the read isn’t of what’s kept alone', async () => {
    const { ctx, spaceId, notes, recipes, asked } = await oneUnread('missing');
    const wanted = new Map(
      [notes, recipes].map(({ pageId, draft }) => [
        draft.revisionId,
        { pageId, audience: 'draft' as const },
      ]),
    );
    await expect(pageOperations.fetchRevisions(ctx, spaceId, wanted)).rejects.toThrow('No answer');
    expect(asked).toEqual(['/api/revisions/batch']);
    const found = await pageOperations.fetchRevisions(ctx, spaceId, wanted, { from: 'kept' });
    expect([...found.keys()]).toEqual([notes.draft.revisionId]);
    expect(asked).toHaveLength(1);
  });

  it('gives no tree where the vault locks as it is read', async () => {
    const { ctx, spaceId } = await oneUnread('missing');
    const reading = keptOperations.keptTree(ctx, spaceId);
    ctx.keptContent?.close();
    ctx.identity.boxSecretKey.fill(0);
    await expect(reading).rejects.toBeInstanceOf(keptOperations.NotKept);
  });
});

describe('a kept index that is there but doesn’t open (#1967)', () => {
  /** A space of two pages kept, a change typed offline on the draft of the first, and the server without that draft since. */
  async function waiting(store: KeptStore = memoryKeptStore()) {
    const identity = person();
    const server = fakeServer(identity);
    const spaceId = newId(SpaceId);
    const [a, b] = [server.addPage(spaceId, 'a'), server.addPage(spaceId, 'b')];
    const ctx = await session(identity, store);
    await keptOperations.keep(ctx, { scope: 'every', source: server.source });
    const wanted = {
      spaceId,
      pageId: a.pageId,
      audience: 'draft' as const,
      revisionId: a.draft.revisionId,
    };
    const base = await ctx.keptContent!.version(wanted);
    if (base?.opened.kind !== 'current') throw new Error('expected the base');
    const { payload } = base.opened;
    await ctx.keptContent!.queue.saveDraft({
      page: { spaceId, pageId: a.pageId },
      basedOn: a.draft.revisionId,
      region: { kind: 'owner' },
      payload: { ...payload, markdown: `${payload.markdown} Typed offline` },
      seen: null,
    });
    server.saveDraft(spaceId, a.pageId, 'theirs');
    server.forget(a.draft);
    const sealer = keptSealer({ identity, installationId });
    const damage = (what: string) => store.items.write(sealer.name(what), utf8('damaged'));
    /** A new session, as after the app was opened again, and its keeper's run. */
    const keepAgain = async (scope: 'every' | 'opened' = 'every') => {
      const next = await session(identity, store);
      await keptOperations.keep(next, { scope, source: server.source });
      return next.keptContent!;
    };
    return { identity, server, store, spaceId, a, b, ctx, wanted, sealer, damage, keepAgain };
  }
  type Waiting = Awaited<ReturnType<typeof waiting>>;
  const whole = async (w: Waiting, kept: keptOperations.KeptContent) => {
    expect(await kept.version(w.wanted)).toBeDefined();
    expect(await kept.blob(w.a.draft.blobHash)).not.toBeNull();
  };

  it.each(['index', 'space'] as const)(
    'loses nothing a waiting change needs where the %s is damaged',
    async (what) => {
      const w = await waiting();
      await w.damage(what === 'index' ? 'index' : `space ${w.spaceId}`);
      for (const scope of ['opened', 'every', 'every'] as const) {
        await whole(w, await w.keepAgain(scope));
      }
    },
  );

  it('keeps the base of a change whose space is gone, listed nowhere', async () => {
    const w = await waiting();
    await w.damage('index');
    w.server.trees.delete(w.spaceId);
    for (const _ of [1, 2]) {
      const kept = await w.keepAgain();
      await whole(w, kept);
      expect(kept.shownPages(kept.space(w.spaceId)!.tree)).toEqual([]);
    }
  });

  it('keeps the picture of a change whose base is damaged too', async () => {
    const w = await waiting();
    await w.damage('index');
    await w.damage(`version ${w.a.draft.revisionId}`);
    for (const _ of [1, 2]) {
      const kept = await w.keepAgain();
      expect(await kept.queue.blob(w.a.draft.blobHash)).not.toBeNull();
    }
  });

  it('cleans up the rest where the device has no room for the picture, and keeps it still', async () => {
    const w = await waiting();
    await w.damage('index');
    await w.damage(`version ${w.a.draft.revisionId}`);
    await w.store.items.write('left-behind', utf8('of a run cut short'));
    const { write } = w.store.queue;
    w.store.queue.write = async () => {
      throw new Error('No room');
    };
    await w.keepAgain();
    expect(await names(w.store)).not.toContain('left-behind');
    w.store.queue.write = write;
    const kept = await w.keepAgain();
    expect(await kept.queue.blob(w.a.draft.blobHash)).not.toBeNull();
  });

  it('cleans up all the rest at once, and the base once the change is resolved', async () => {
    const w = await waiting();
    await w.damage('index');
    await w.store.items.write('left-behind', utf8('of a run cut short'));
    const kept = await w.keepAgain();
    // The index, the space, four heads with an image each, and the base with its own.
    expect(await names(w.store)).toHaveLength(2 + 4 + 4 + 2);
    await kept.queue.discard({ kind: 'page', id: w.a.pageId });
    const after = await w.keepAgain();
    expect(after.hasVersion(w.a.draft.revisionId)).toBe(false);
    expect(await names(w.store)).toHaveLength(2 + 4 + 4);
  });

  for (const [what, as] of [
    ['the change', 'fails'],
    ['the change', 'reads as missing'],
    ['the base', 'fails'],
    ['its picture', 'fails'],
  ] as const) {
    it(`loses nothing where ${what} can’t be read for now (${as}), and holds up nothing else`, async () => {
      const w = await waiting();
      await w.damage('index');
      await w.store.items.write('left-behind', utf8('of a run cut short'));
      const items = what === 'the change' ? w.store.queue : w.store.items;
      const bad =
        what === 'the base'
          ? w.sealer.name(`version ${w.a.draft.revisionId}`)
          : w.sealer.name(`blob ${w.a.draft.blobHash}`);
      const { read } = items;
      items.read = async (name) => {
        if (what === 'the change' ? name.startsWith('e') : name === bad) {
          if (as === 'reads as missing') return null;
          throw new Error('Input/output error');
        }
        return read(name);
      };
      // Run after run, the pages are kept and the rest is cleaned up.
      for (const _ of [1, 2, 3]) {
        const kept = await w.keepAgain();
        expect(kept.hasVersion(w.b.draft.revisionId)).toBe(true);
        expect(await names(w.store)).not.toContain('left-behind');
      }
      items.read = read;
      await whole(w, await w.keepAgain());
    });
  }

  it('loses nothing where any one read of the change fails', async () => {
    for (let step = 1; ; step += 1) {
      const w = await waiting();
      await w.damage('index');
      let reads = 0;
      const { read } = w.store.queue;
      w.store.queue.read = async (name) => {
        if (name.startsWith('e') && (reads += 1) === step) throw new Error('Input/output error');
        return read(name);
      };
      await w.keepAgain();
      w.store.queue.read = read;
      await whole(w, await w.keepAgain());
      if (reads < step) return expect(step).toBeGreaterThan(2);
    }
  });

  it.each(['can’t be read', 'is damaged'])(
    'keeps the picture where the change can’t be read for now, and its base %s',
    async (how) => {
      const w = await waiting();
      await w.damage('index');
      const base = `version ${w.a.draft.revisionId}`;
      if (how === 'is damaged') await w.damage(base);
      const plain = { items: w.store.items.read, queue: w.store.queue.read };
      w.store.queue.read = async (name) => (name.startsWith('e') ? null : plain.queue(name));
      if (how === 'can’t be read') {
        w.store.items.read = async (name) =>
          name === w.sealer.name(base) ? null : plain.items(name);
      }
      for (const _ of [1, 2]) await w.keepAgain();
      w.store.queue.read = plain.queue;
      w.store.items.read = plain.items;
      const kept = await w.keepAgain();
      const picture = w.a.draft.blobHash;
      expect((await kept.blob(picture)) ?? (await kept.queue.blob(picture))).not.toBeNull();
      // Once the change is resolved, nothing of it stays.
      await kept.queue.discard({ kind: 'page', id: w.a.pageId });
      await w.keepAgain();
      expect(await names(w.store)).toHaveLength(2 + 4 + 4);
    },
  );

  it('cleans up the rest where the base can’t be listed for want of room, and keeps it still', async () => {
    const w = await waiting();
    await w.damage('index');
    await w.store.items.write('left-behind', utf8('of a run cut short'));
    const { write } = w.store.items;
    let writes = 0;
    w.store.items.write = async (name, sealed) => {
      if (name === w.sealer.name(`space ${w.spaceId}`) && (writes += 1) === 2) {
        throw new Error('No room');
      }
      return write(name, sealed);
    };
    await w.keepAgain();
    expect(writes).toBe(2);
    expect(await names(w.store)).not.toContain('left-behind');
    w.store.items.write = write;
    await whole(w, await w.keepAgain());
  });

  it.each(['index', 'space'])(
    'keeps the picture where the %s and base are damaged as the session is open',
    async (what) => {
      const w = await waiting();
      await w.damage(what === 'index' ? what : `space ${w.spaceId}`);
      await w.damage(`version ${w.a.draft.revisionId}`);
      const { read } = w.store.queue;
      w.store.queue.read = async (name) => (name.startsWith('e') ? null : read(name));
      const keep = () => keptOperations.keep(w.ctx, { scope: 'every', source: w.server.source });
      for (const _ of [1, 2]) await keep();
      w.store.queue.read = read;
      await keep();
      expect(await w.ctx.keptContent!.queue.blob(w.a.draft.blobHash)).not.toBeNull();
    },
  );

  it('holds and reads nothing more at each run where the change can never be read', async () => {
    const w = await waiting();
    const other = newId(SpaceId);
    w.server.addPage(other, 'Elsewhere');
    const plain = { items: w.store.items.read, queue: w.store.queue.read };
    w.store.queue.read = async (name) => (name.startsWith('e') ? null : plain.queue(name));
    await w.damage('index');
    await w.damage(`version ${w.a.draft.revisionId}`);
    const ctx = await session(w.identity, w.store);
    const keep = () => keptOperations.keep(ctx, { scope: 'every', source: w.server.source });
    await keep();
    const before = (await names(w.store)).length;
    for (const text of ['one', 'two', 'three']) {
      // A run stops after the first space, with what it let go of still there.
      w.server.saveDraft(w.spaceId, w.b.pageId, text);
      w.server.saveDraft(other, w.server.trees.get(other)![0]!.id, `${text} elsewhere`);
      const versions: typeof w.server.source.versions = async (spaceId, wanted) => {
        if (spaceId === other) throw new Error('No answer');
        return w.server.source.versions(spaceId, wanted);
      };
      const source = { ...w.server.source, versions };
      await expect(keptOperations.keep(ctx, { scope: 'every', source })).rejects.toThrow();
      await keep();
      expect(await names(w.store)).toHaveLength(before);
    }
    const reads: string[] = [];
    w.store.items.read = async (name) => {
      reads.push(name);
      return plain.items(name);
    };
    await keep();
    // The index and the two spaces.
    expect(reads).toHaveLength(3);
  });

  it('brings back no version the phone hid as the base was looked for', async () => {
    for (let step = 1; ; step += 1) {
      const w = await waiting();
      await w.damage('index');
      const ctx = await session(w.identity, w.store);
      const kept = ctx.keptContent!;
      const { published } = w.a;
      let steps = 0;
      const hide = async () => {
        const space = kept.space(w.spaceId);
        const page = space?.pages.get(w.a.pageId);
        if (!space || !page?.versions.some(({ id }) => id === published.revisionId)) return;
        steps += 1;
        if (steps !== step) return;
        const pages = new Map(space.pages);
        pages.delete(w.a.pageId);
        await kept.keepSpace(w.spaceId, { ...space, pages });
      };
      const { read } = w.store.items;
      w.store.items.read = async (name) => {
        const sealed = await read(name);
        await hide();
        return sealed;
      };
      await keptOperations.keep(ctx, { scope: 'every', source: w.server.source });
      w.store.items.read = read;
      expect(kept.hasVersion(published.revisionId), `hidden at ${step}`).toBe(steps < step);
      await whole(w, kept);
      if (steps < step) return expect(step).toBeGreaterThan(1);
    }
  });

  it('cleans up as ever where the change can never be read', async () => {
    const w = await waiting();
    const { read } = w.store.queue;
    w.store.queue.read = async (name) => {
      if (name.startsWith('e')) throw new Error('Input/output error');
      return read(name);
    };
    await w.damage('index');
    await w.keepAgain();
    const before = (await names(w.store)).length;
    // Each new draft of the other page takes the place of the one before it.
    for (const text of ['one', 'two', 'three']) {
      w.server.saveDraft(w.spaceId, w.b.pageId, text);
      await w.keepAgain();
      expect(await names(w.store)).toHaveLength(before);
    }
  });

  it('loses nothing where the run stops at any write, or the vault locks at any read', async () => {
    for (const how of ['write', 'read'] as const) {
      for (let step = 1; ; step += 1) {
        const w = await waiting();
        await w.damage('index');
        const key = { ...w.identity, boxSecretKey: w.identity.boxSecretKey.slice() };
        const ctx = await session(key, w.store);
        let steps = 0;
        const plain = { ...w.store.items };
        const at =
          <A extends unknown[], T>(real: (...args: A) => Promise<T>, stops: boolean) =>
          async (...args: A) => {
            steps += 1;
            if (stops && steps >= step) throw new Error('Closed');
            const done = await real(...args);
            if (!stops && steps === step) {
              ctx.keptContent!.close();
              key.boxSecretKey.fill(0);
            }
            return done;
          };
        if (how === 'write') {
          w.store.items.write = at(plain.write, true);
          w.store.items.remove = at(plain.remove, true);
        } else {
          w.store.items.read = at(plain.read, false);
        }
        await keptOperations.keep(ctx, { scope: 'every', source: w.server.source }).catch(() => {});
        Object.assign(w.store.items, plain);
        await whole(w, await w.keepAgain());
        if (steps < step) {
          expect(step).toBeGreaterThan(3);
          break;
        }
      }
    }
  });
});

describe('once a contact’s key is declined (#1345)', () => {
  /** A device that keeps a page Sam drafted beside one of the person's own, and the session that kept them. */
  async function keptFromSam() {
    const identity = person();
    const sam = person();
    const store = memoryKeptStore();
    const server = fakeServer(identity);
    const spaceId = newId(SpaceId);
    const own = server.addPage(spaceId, 'Notes');
    const theirs = { spaceId, ...server.addPage(spaceId, 'Recipes', sam) };
    const ctx = await session(identity, store);
    await keptOperations.keep(ctx, {
      scope: 'opened',
      source: server.source,
      spaces: [],
      opened: [own, theirs].map(({ pageId }) => ({ spaceId, pageId })),
    });
    expect(ctx.keptContent?.hasVersion(theirs.draft.revisionId)).toBe(true);
    return { identity, sam, store, server, spaceId, own, theirs, ctx };
  }

  it('search finds none of it, nor takes it back from an index read before', async () => {
    const { identity, sam, store, own, theirs, ctx } = await keptFromSam();
    const { indexSpaces, keptPages, openKept, sealKept } = searchOperations;
    const before = await indexSpaces(ctx, { from: 'kept' });
    const found = (index: InstanceType<typeof searchOperations.PageIndex>) =>
      index.search(SECRET).map(({ doc }) => doc.pageId);
    expect(new Set(found(before))).toEqual(new Set([own.pageId, theirs.pageId]));
    // As the web and the desktop app keep it on the device between sessions.
    const sealed = sealKept(ctx, keptPages(before), '1.0.0');

    // Taken back while the key is trusted, so nothing is read again.
    const later = await session(identity, store);
    const taken = openKept(later, sealed, '1.0.0');
    expect(taken).toEqual(keptPages(before));
    expect(new Set(found(await indexSpaces(later, { from: 'kept', kept: taken })))).toEqual(
      new Set([own.pageId, theirs.pageId]),
    );
    // Declined as an index is built, once its pages are read, as when a
    // contacts write merges another device's: the index given has none of it.
    const declined = await indexSpaces(later, {
      from: 'kept',
      onProgress: ({ pages }) => {
        if (pages > 0) later.trust.declineKey(sam.public);
      },
    });
    expect(found(declined)).toEqual([own.pageId]);
    expect(found(await indexSpaces(later, { from: 'kept', kept: taken }))).toEqual([own.pageId]);
    // Nor where the tree the server gave lists the page twice.
    const { pages } = later.keptContent!.space(theirs.spaceId)!.tree;
    pages.push({ ...pages.find(({ id }) => id === theirs.pageId)! });
    expect(found(await indexSpaces(later, { from: 'kept', kept: taken }))).toEqual([own.pageId]);
  });

  it('an index held since is read without it, though it still holds it (#1559)', async () => {
    const { sam, own, theirs, ctx } = await keptFromSam();
    const { indexSpaces, readableIndex } = searchOperations;
    const built = await indexSpaces(ctx, { from: 'kept' });
    const pages = (index: typeof built) => new Set(index.pages().map(({ doc }) => doc.pageId));
    // Nothing refused: the index itself, for whoever compares it with the last.
    expect(readableIndex(ctx, built)).toBe(built);
    ctx.trust.declineKey(person().public);
    expect(readableIndex(ctx, built)).toBe(built);
    ctx.trust.declineKey(sam.public);
    const readable = readableIndex(ctx, built);
    expect(pages(readable)).toEqual(new Set([own.pageId]));
    expect(readableIndex(ctx, built)).toBe(readable);
    expect(pages(built)).toEqual(new Set([own.pageId, theirs.pageId]));
  });

  it('search by meaning finds none of it, from the vectors it had', async () => {
    const { sam, own, theirs, ctx } = await keptFromSam();
    const { indexSpaces, keptPages } = searchOperations;
    const before = await indexSpaces(ctx, { from: 'kept' });
    const indexer = new MeaningIndexer({
      embedder: {
        count: async (words) => words.map(() => 1),
        embed: async (_kind, texts) => ({ vectors: texts.map(() => Float32Array.of(1, 0)) }),
        stop: () => {},
      },
      file: async () => null,
      seal: () => new Uint8Array(),
      open: () => null,
      refusing: () => refusing(ctx),
      busy: () => false,
      idle: async () => {},
    });
    const near = () => indexer.nearest([1, 0], 5).map(({ pageId }) => pageId);
    vi.useFakeTimers();
    try {
      indexer.indexChanged(before);
      // Drafts wait out their pause first.
      await vi.advanceTimersByTimeAsync(DRAFT_PAUSE_MS * 4);
      expect(new Set(near())).toEqual(new Set([own.pageId, theirs.pageId]));
      // Declined: the word index goes, and is built afresh from what the one
      // this device kept had read.
      ctx.trust.declineKey(sam.public);
      indexer.indexGone();
      expect(near()).toEqual([]);
      indexer.indexChanged(await indexSpaces(ctx, { from: 'kept', kept: keptPages(before) }));
      expect(near()).toEqual([own.pageId]);
      await vi.advanceTimersByTimeAsync(DRAFT_PAUSE_MS * 4);
      expect(near()).toEqual([own.pageId]);
    } finally {
      indexer.stop();
      vi.useRealTimers();
    }
  });
});

describe('opened offline from a contacts record out of date (#1560)', () => {
  it('opens what the person and their agents wrote, and nothing of others’, till a newer one is loaded', async () => {
    const identity = person();
    const sam = person();
    const agent = generateIdentity({ kind: 'agent', installationId, ownerId: identity.public.id });
    const store = memoryKeptStore();
    await keptUnlock(store).keepInstallationId(installationId);
    const server = fakeServer(identity);
    const spaceId = newId(SpaceId);
    const own = server.addPage(spaceId, 'Notes');
    const byAgent = server.addPage(spaceId, 'Report', agent);
    const theirs = server.addPage(spaceId, 'Recipes', sam);
    const online = await session(identity, store);
    await keptOperations.keep(online, { scope: 'every', source: server.source });

    // The record that pins Sam, kept; then the one that declines his key, which wasn't.
    const enrollment = enrollAgent({
      installationId,
      owner: identity,
      agent: agent.public,
      comparedFingerprint: enrollmentFingerprint({
        installationId,
        owner: identity.public,
        agent: agent.public,
      }),
    });
    const trust = new TrustStore(installationId);
    trust.use(directoryEntry(sam.public, 'Sam'));
    const label = { name: 'Laptop', enrolledAt: '2026-11-13T09:00:00.000Z' };
    const first = [
      ...trust.takeChanges(),
      { kind: 'enroll' as const, agent: { enrollment, label, shares: [] } },
    ].reduce(applyContactsChange, newContactsPayloads());
    const sealed = sealContacts({ owner: identity, installationId, previous: null, ...first });
    let bytes: Uint8Array | null = null;
    const file: KeptFile = {
      read: async () => bytes,
      write: async (next) => {
        bytes = next;
      },
    };
    const marks = await KeptMarks.open(file, { identity, installationId, store });
    marks.keepContacts({
      mark: { version: 1, contactsHash: contactsHash(sealed.record) },
      sealed,
    });
    const vault: UnlockedVault = {
      accountId: AccountId.parse('kept-account'),
      identity,
      retired: [],
      vaultKey: new Uint8Array(32),
    };
    const noServer = createApiClient({ fetch: () => Promise.reject(new TypeError('Offline')) });
    const offline = async () => {
      const ctx = await openKeptSession(noServer, vault, {
        kept: file,
        content: store,
        vaultVersion: 1,
      });
      if (!ctx) throw new Error('Nothing kept to open offline');
      return ctx;
    };
    const opens = async (ctx: ClientContext, page: typeof own) => {
      const wanted = { pageId: page.pageId, audience: 'draft' as const };
      const { revisionId } = page.draft;
      const read = await pageOperations.fetchRevisions(
        ctx,
        spaceId,
        new Map([[revisionId, wanted]]),
      );
      return read.get(revisionId)?.().record.pageId;
    };
    const found = async (ctx: ClientContext) => {
      const index = await searchOperations.indexSpaces(ctx, { from: 'kept' });
      return new Set(index.search(SECRET).map(({ doc }) => doc.pageId));
    };

    await expect.poll(() => keptUnlock(store).contactsNote()).toBe(1);
    const current = await offline();
    expect(await opens(current, theirs)).toBe(theirs.pageId);
    expect(await found(current)).toEqual(new Set([own.pageId, byAgent.pageId, theirs.pageId]));

    file.write = () => Promise.reject(new Error('No room left'));
    marks.keepContacts({ mark: { version: 2, contactsHash: 'B'.repeat(43) }, sealed: { next: 1 } });
    await expect.poll(() => keptUnlock(store).contactsNote()).toBeNull();
    marks.close();
    const { sealKept, keptPages, openKept, indexSpaces } = searchOperations;
    const sealedIndex = sealKept(
      current,
      keptPages(await indexSpaces(current, { from: 'kept' })),
      '1',
    );
    const outdated = await offline();
    expect(await opens(outdated, own)).toBe(own.pageId);
    expect(await opens(outdated, byAgent)).toBe(byAgent.pageId);
    await expect(opens(outdated, theirs)).rejects.toMatchObject({ code: 'contacts-outdated' });
    expect(await found(outdated)).toEqual(new Set([own.pageId, byAgent.pageId]));
    // Nor from the index the device kept before.
    const kept = openKept(outdated, sealedIndex, '1');
    const again = await indexSpaces(outdated, { from: 'kept', kept });
    expect(again.pages().map(({ doc }) => doc.pageId)).not.toContain(theirs.pageId);
    // The tree still lists it, without its title.
    const listed = await keptOperations.keptTree(outdated, spaceId);
    expect(listed.pages.find(({ id }) => id === theirs.pageId)).toMatchObject({ title: null });
    // One known to be declined doesn't open once back online, so it isn't said to.
    const declining = await offline();
    declining.trust.declineKey(sam.public);
    await expect(opens(declining, theirs)).rejects.toMatchObject({ code: 'unknown-identity' });
    // Loaded afresh, the record is gone by again.
    outdated.trust.load(first);
    expect(await opens(outdated, theirs)).toBe(theirs.pageId);
  });
});

describe('after replacing keys (section 4.6)', () => {
  it('says what is kept under an earlier key only, so nothing collects it', async () => {
    const store = memoryKeptStore();
    const id = IdentityId.parse('kept-person');
    const first = generateIdentity({ kind: 'human', id });
    const second = generateIdentity({ kind: 'human', id, keyVersion: 2 });
    const installationId = InstallationId.parse('kept-installation');
    const before = await keptOperations.KeptContent.open(store, {
      identity: first,
      installationId,
    });
    await before.keepList({ spaces: [], order: [], shared: [] } as never);
    const under = (identity: typeof first, retired: (typeof first)[]) =>
      keptOperations.keptUnderEarlierKeys(store, { identity, installationId, retired });
    expect(await under(second, [first])).toBe(true);
    expect(await under(first, [])).toBe(false);
    expect(await under(second, [])).toBe(false);
  });
  for (const interrupted of [false, true]) {
    it(`moves what marks a queued change’s base in doubt with the change${interrupted ? ', through a run that stopped and a keep made meanwhile' : ''} (#1199)`, async () => {
      const store = memoryKeptStore();
      const id = IdentityId.parse('kept-person');
      const first = generateIdentity({ kind: 'human', id });
      const second = generateIdentity({ kind: 'human', id, keyVersion: 2 });
      const installationId = InstallationId.parse('kept-installation');
      const before = await keptOperations.KeptContent.open(store, {
        identity: first,
        installationId,
      });
      await before.keepList({ spaces: [], order: { homeId: null, spaceIds: [] }, shared: [] });
      const page = { spaceId: newId(SpaceId), pageId: newId(PageId) };
      const basedOn = newId(RevisionId);
      const payload = newPayload({ title: 'Typed live', markdown: 'Mine' });
      const live = (seq: number) => ({
        base: newPayload({ title: 'Typed live', markdown: '' }),
        typed: payload,
        sessionId: LiveSessionId.parse('session-1'),
        joinId: JoinId.parse('join-1'),
        baseSeq: 0,
        seq,
        putIn: null,
      });
      const seen = await before.queue.saveDraft({
        page,
        basedOn,
        region: null,
        payload,
        seen: null,
        live: live(2),
        liveInDoubt: true,
      });
      const again = () =>
        keptOperations.sealKeptAgain(store, { identity: second, installationId, retired: [first] });
      if (interrupted) {
        // The first run stops as it writes the change under the new key.
        const write = store.queue.write.bind(store.queue);
        store.queue.write = async (name, bytes) => {
          if (name.startsWith('e')) throw new Error('No room');
          return write(name, bytes);
        };
        await expect(again()).rejects.toThrow('No room');
        store.queue.write = write;
        // A tab still under the earlier key keeps another base in doubt.
        await before.queue.saveDraft({
          page,
          basedOn,
          region: null,
          payload,
          seen,
          live: live(3),
          liveInDoubt: true,
        });
      }
      await again();
      const after = await keptOperations.KeptContent.open(store, {
        identity: second,
        installationId,
      });
      const moved = await after.queue.entryNow(page.pageId);
      expect(moved?.live?.seq).toBe(interrupted ? 3 : 2);
      expect(await after.queue.inDoubt(moved!)).toBe(true);
      // Nothing of it stays under the earlier key.
      expect(
        await keptOperations.keptUnderEarlierKeys(store, {
          identity: second,
          installationId,
          retired: [first],
        }),
      ).toBe(false);
    });
  }

  it('moves a file two queued changes name once, with both changes', async () => {
    const store = memoryKeptStore();
    const id = IdentityId.parse('kept-person');
    const first = generateIdentity({ kind: 'human', id });
    const second = generateIdentity({ kind: 'human', id, keyVersion: 2 });
    const installationId = InstallationId.parse('kept-installation');
    const before = await keptOperations.KeptContent.open(store, {
      identity: first,
      installationId,
    });
    await before.keepList({ spaces: [], order: { homeId: null, spaceIds: [] }, shared: [] });
    const page = { spaceId: newId(SpaceId), pageId: newId(PageId) };
    const basedOn = newId(RevisionId);
    const ref = await before.queue.attach(page, {
      name: 'photo.png',
      mediaType: 'image/png',
      bytes: utf8('an image'),
    });
    const version = await before.queue.saveDraft({
      page,
      basedOn,
      region: null,
      payload: {
        ...newPayload({ title: 'With a photo', markdown: 'A photo' }),
        attachments: [ref],
      },
      seen: null,
    });
    await before.queue.publish({ page, title: 'With a photo', draftHead: basedOn, version });
    const kinds = async (content: keptOperations.KeptContent) =>
      (await content.queue.entries()).map((entry) => entry.kind).sort();
    expect(await kinds(before)).toEqual(['page', 'publish']);

    // A read that fails moves nothing, so the Publish never goes without its draft.
    const read = store.queue.read.bind(store.queue);
    let fail = true;
    let entries = 0;
    store.queue.read = async (name) => {
      // The second change's read fails, once the first has read.
      if (fail && name.startsWith('e') && ++entries === 2) throw new Error('A read failed');
      return read(name);
    };
    await expect(
      keptOperations.sealKeptAgain(store, { identity: second, installationId, retired: [first] }),
    ).rejects.toThrow('A read failed');
    expect(await kinds(before)).toEqual(['page', 'publish']);
    // Nor the pages kept, so the session keeps nothing there until it can.
    expect(
      await keptOperations.keptUnderEarlierKeys(store, {
        identity: second,
        installationId,
        retired: [first],
      }),
    ).toBe(true);
    // A file listed that reads as nothing, as the desktop app reads a failure, too.
    fail = false;
    store.queue.read = async (name) => (name.startsWith('b') ? null : read(name));
    await expect(
      keptOperations.sealKeptAgain(store, { identity: second, installationId, retired: [first] }),
    ).rejects.toThrow('could not be read');
    expect(await kinds(before)).toEqual(['page', 'publish']);
    store.queue.read = read;
    await keptOperations.sealKeptAgain(store, {
      identity: second,
      installationId,
      retired: [first],
    });
    const after = await keptOperations.KeptContent.open(store, {
      identity: second,
      installationId,
    });
    expect(await kinds(after)).toEqual(['page', 'publish']);
    expect(await after.queue.held([ref])).toEqual([ref]);
    expect(await before.queue.entries()).toEqual([]);
    // Once everything is sealed again, a change that can't be read stops nothing.
    store.queue.read = async (name) => {
      if (name.startsWith('e')) throw new Error('A read failed');
      return read(name);
    };
    await keptOperations.sealKeptAgain(store, {
      identity: second,
      installationId,
      retired: [first],
    });
  });

  describe('the current index held as an earlier one is still there (#1645)', () => {
    /** A run that sealed everything again but couldn't remove the old items, then a newer draft kept and changed. */
    async function halfDone() {
      const first = person();
      const second = generateIdentity({ kind: 'human', id: first.public.id, keyVersion: 2 });
      const store = memoryKeptStore();
      const server = fakeServer(first);
      const spaceId = newId(SpaceId);
      const { pageId } = server.addPage(spaceId, 'Recipes');
      const before = await session(first, store);
      await keptOperations.keep(before, { scope: 'every', source: server.source });
      const { items } = store;
      const [remove, read] = [items.remove.bind(items), items.read.bind(items)];
      const who = { identity: second, installationId, retired: [first] };
      items.remove = async () => {
        throw new Error('Held by another program');
      };
      await expect(keptOperations.sealKeptAgain(store, who)).rejects.toThrow('Held');
      // The session goes on: a newer draft is kept, and a change based on it queued.
      const newer = server.saveDraft(spaceId, pageId, 'Theirs') as RevisionId;
      const ctx = await session(second, store);
      await keptOperations.keep(ctx, { scope: 'every', source: server.source }).catch(() => {});
      await ctx.keptContent!.queue.saveDraft({
        page: { spaceId, pageId },
        basedOn: newer,
        region: { kind: 'owner' },
        payload: newPayload({ title: 'Mine', markdown: 'Mine' }),
        seen: null,
      });
      expect(ctx.keptContent!.hasVersion(newer)).toBe(true);
      items.remove = remove;
      const index = keptSealer({ identity: second, installationId }).name('index');
      const hold = (how: 'throws' | 'reads as missing') => {
        items.read = async (name) => {
          if (name !== index) return read(name);
          if (how === 'throws') throw new Error('Held by another program');
          return null;
        };
      };
      const letGo = () => void (items.read = read);
      return { store, server, second, spaceId, pageId, newer, who, hold, letGo };
    }

    for (const how of ['throws', 'reads as missing'] as const) {
      it(`keeps the version a queued change is based on where its read ${how}`, async () => {
        const { store, server, second, spaceId, pageId, newer, who, hold, letGo } =
          await halfDone();
        hold(how);
        await keptOperations.sealKeptAgain(store, who);
        letGo();
        await keptOperations.sealKeptAgain(store, who);
        // Someone saved a newer draft still.
        server.saveDraft(spaceId, pageId, 'Theirs again');
        const after = await session(second, store);
        await keptOperations.keep(after, { scope: 'every', source: server.source });
        expect(after.keptContent!.hasVersion(newer)).toBe(true);
      });

      it(`opens with the changes waiting, and lets nothing go, where its read ${how}`, async () => {
        const { store, server, second, pageId, newer, who, hold, letGo } = await halfDone();
        hold(how);
        await keptOperations.sealKeptAgain(store, who);
        // What both an online and an offline session ask before they open what is kept.
        expect(await keptOperations.keptUnderEarlierKeys(store, who)).toBe(false);
        const held = await session(second, store);
        expect((await held.keptContent!.queue.entries()).map((entry) => entry.id)).toEqual([
          pageId,
        ]);
        await expect(
          keptOperations.keep(held, { scope: 'every', source: server.source }),
        ).rejects.toThrow(keptOperations.KeptReadFailed);
        letGo();
        const after = await session(second, store);
        expect(after.keptContent!.hasVersion(newer)).toBe(true);
      });
    }

    it('goes back to the earlier one where it is damaged, not held', async () => {
      const { store, second, who } = await halfDone();
      const index = keptSealer({ identity: second, installationId }).name('index');
      await store.items.write(index, new Uint8Array(64));
      expect(await keptOperations.keptUnderEarlierKeys(store, who)).toBe(true);
      await keptOperations.sealKeptAgain(store, who);
      const after = await session(second, store);
      expect(after.keptContent!.spaceIds()).toHaveLength(1);
    });
  });

  describe('a queued change that can’t be read as the keys are replaced (#1596)', () => {
    const HOUR = 60 * 60 * 1000;
    const START = Date.parse('2026-12-25T08:00:00.000Z');

    /** A page kept under a first key, a change to it queued, and that change held; with `older`, a key from before. */
    async function replaced(older?: PrivateIdentity) {
      const first = person();
      const second = generateIdentity({ kind: 'human', id: first.public.id, keyVersion: 2 });
      const store = memoryKeptStore();
      const server = fakeServer(first);
      const spaceId = newId(SpaceId);
      const { pageId, draft } = server.addPage(spaceId, 'Recipes');
      const ctx = await session(first, store);
      await keptOperations.keep(ctx, { scope: 'every', source: server.source });
      const queue = async (title: string, onto: PageId, basedOn: RevisionId) => {
        await ctx.keptContent?.queue.saveDraft({
          page: { spaceId, pageId: onto },
          basedOn,
          region: { kind: 'owner' },
          payload: newPayload({ title, markdown: title }),
          seen: null,
        });
      };
      await queue('Mine', pageId, draft.revisionId);
      const [change] = await store.queue.list();
      if (!change) throw new Error('Nothing is queued');
      const held = new Set([change.name]);
      const read = store.queue.read.bind(store.queue);
      store.queue.read = async (name) => {
        if (held.has(name)) throw new Error('Held by another program');
        return read(name);
      };
      const retired = older ? [older, first] : [first];
      const who = { identity: second, installationId, retired };
      /**
       * A session opening `hours` after the first: whether the pages are under
       * the second key then. If not, they are all still under the first.
       */
      const opens = async (hours: number) => {
        await keptOperations
          .sealKeptAgain(store, { ...who, now: START + hours * HOUR })
          .catch(() => {});
        // Of the pages alone: a session that takes up the queue ends its count.
        const pages = { ...store, queue: memoryKeptStore().queue };
        const under = async (identity: PrivateIdentity) =>
          (await session(identity, pages)).keptContent?.hasVersion(draft.revisionId) ?? false;
        const [before, now] = [await under(first), await under(second)];
        expect(before).toBe(!now);
        return now;
      };
      return { store, server, first, second, spaceId, pageId, draft, change, held, queue, opens };
    }

    it('keeps its base: nothing moves until it can be read', async () => {
      const { store, server, second, spaceId, pageId, draft, held, opens } = await replaced();
      expect(await opens(0)).toBe(false);
      held.clear();
      expect(await opens(1)).toBe(true);
      // Someone saved a newer draft; the keeper's run keeps the one the change needs.
      server.saveDraft(spaceId, pageId, 'Theirs');
      const after = await session(second, store);
      await keptOperations.keep(after, { scope: 'every', source: server.source });
      expect(await after.keptContent?.queue.entry(pageId)).toMatchObject({ kind: 'page' });
      expect(after.keptContent?.hasVersion(draft.revisionId)).toBe(true);
      expect(await after.keptContent?.blob(draft.blobHash)).not.toBeNull();
    });

    it('goes on without it once it can’t be read for good, says so, and sends what comes after', async () => {
      const { store, server, second, spaceId, change, opens } = await replaced();
      expect(await opens(0)).toBe(false);
      expect(await opens(1)).toBe(false);
      // Three failures, but not yet a day.
      expect(await opens(23)).toBe(false);
      expect(await opens(24)).toBe(true);
      // Gone, as left there it would hold up every send.
      expect((await store.queue.list()).map((item) => item.name)).not.toContain(change.name);
      const after = await session(second, store);
      const queue = after.keptContent!.queue;
      expect((await queue.lostItems()).map((lost) => lost.what)).toEqual([
        { kind: 'change', change: { kind: 'page', name: expect.stringContaining('Recipes') } },
      ]);
      const other = server.addPage(spaceId, 'Notes');
      await queue.saveDraft({
        page: { spaceId, pageId: other.pageId },
        basedOn: other.draft.revisionId,
        region: { kind: 'owner' },
        payload: newPayload({ title: 'Notes', markdown: 'More' }),
        seen: null,
      });
      let asked = 0;
      const api = {
        ...after.api,
        call: async () => {
          asked += 1;
          throw new Error('No answer');
        },
      } as unknown as ApiClient;
      await queue.send({ ...after, api }).catch(() => {});
      expect(asked).toBeGreaterThan(0);
      // Nothing is counted any more, and nothing stops the sessions after.
      expect((await store.queue.list()).some((item) => item.name.startsWith('u'))).toBe(false);
      expect(await opens(25)).toBe(true);
    });

    it('counts tabs unlocking at once, or one unlocked again soon, as one', async () => {
      const { opens } = await replaced();
      for (const hours of [0, 0, 0, 0.5, 24, 24]) expect(await opens(hours)).toBe(false);
      expect(await opens(25)).toBe(true);
    });

    it('takes a failure long after another for one of the moment', async () => {
      const { opens } = await replaced();
      expect(await opens(0)).toBe(false);
      expect(await opens(24 * 30)).toBe(false);
      expect(await opens(24 * 30 + 1)).toBe(true);
    });

    it('counts from now when the clock was set back', async () => {
      const { opens } = await replaced();
      for (const hours of [48, 49, 0, 1, 23]) expect(await opens(hours)).toBe(false);
      expect(await opens(24)).toBe(true);
    });

    it('counts from the start again once it was read, though the run then failed', async () => {
      const { store, held, change, opens } = await replaced();
      expect(await opens(0)).toBe(false);
      expect(await opens(1)).toBe(false);
      // Read this time, but there is no room to move it.
      held.clear();
      const write = store.queue.write.bind(store.queue);
      store.queue.write = async () => {
        throw new Error('No room');
      };
      expect(await opens(2)).toBe(false);
      store.queue.write = write;
      held.add(change.name);
      expect(await opens(24)).toBe(false);
      expect(await opens(25)).toBe(false);
      expect(await opens(48)).toBe(true);
    });

    /** The note of the failures, and ways another program or the disk fails it. */
    function noteOf(store: KeptStore, second: PrivateIdentity) {
      const name = `u${keptSealer({ identity: second, installationId }).name('unread')}`;
      const { read, write, remove } = { ...store.queue };
      const failing = async () => {
        throw new Error('Held by another program');
      };
      return {
        name,
        there: async () => (await read(name)) !== null,
        /** Not to be removed or written over; what else is kept can be. */
        hold: () => {
          store.queue.remove = (names) => (names.includes(name) ? failing() : remove(names));
          store.queue.write = (item, sealed) => (item === name ? failing() : write(item, sealed));
        },
        failReads: () => {
          store.queue.read = (item) => (item === name ? failing() : read(item));
        },
        release: () => void Object.assign(store.queue, { read, write, remove }),
      };
    }

    it('starts the count again after a run that may have read it, though the note is held then (#1717)', async () => {
      const { store, second, held, change, opens } = await replaced();
      const note = noteOf(store, second);
      expect(await opens(0)).toBe(false);
      expect(await opens(1)).toBe(false);
      // It can be read this time, but there is no room to move it, and the note is held.
      held.clear();
      note.hold();
      const write = store.queue.write.bind(store.queue);
      let tried = false;
      store.queue.write = async () => {
        tried = true;
        throw new Error('No room');
      };
      expect(await opens(2)).toBe(false);
      expect(tried).toBe(true);
      store.queue.write = write;
      held.add(change.name);
      // Not the third, held still or not: the count is from here.
      expect(await opens(24)).toBe(false);
      note.release();
      expect(await opens(25)).toBe(false);
      expect(await opens(26)).toBe(false);
      expect(await opens(27)).toBe(false);
      expect(await opens(50)).toBe(true);
    });

    it('goes on though the note alone is held, once every change can be read', async () => {
      const { store, second, held, pageId, opens } = await replaced();
      const note = noteOf(store, second);
      expect(await opens(0)).toBe(false);
      note.hold();
      expect(await opens(1)).toBe(false);
      // Marked void by now, and that is held as well.
      const voided = `u${keptSealer({ identity: second, installationId }).name('unread void')}`;
      const { write, remove } = { ...store.queue };
      const failing = async () => {
        throw new Error('Held by another program');
      };
      store.queue.write = (item, sealed) => (item === voided ? failing() : write(item, sealed));
      store.queue.remove = (names) => (names.includes(voided) ? failing() : remove(names));
      held.clear();
      expect(await opens(2)).toBe(true);
      const after = await session(second, store);
      expect(await after.keptContent?.queue.entry(pageId)).toMatchObject({ kind: 'page' });
    });

    for (const how of ['damaged', 'unread'] as const) {
      it(`counts from the start again where the note is ${how}`, async () => {
        const { store, second, opens } = await replaced();
        const note = noteOf(store, second);
        expect(await opens(0)).toBe(false);
        expect(await opens(1)).toBe(false);
        if (how === 'damaged') await store.queue.write(note.name, new Uint8Array(40));
        else note.failReads();
        expect(await opens(24)).toBe(false);
        note.release();
        expect(await opens(25)).toBe(false);
      });
    }

    it('goes on once this device’s storage can be written again', async () => {
      const { store, second, held, pageId, opens } = await replaced();
      expect(await opens(0)).toBe(false);
      expect(await opens(1)).toBe(false);
      const items = { ...store.queue };
      const failing = async () => {
        throw new Error('Read only');
      };
      Object.assign(store.queue, { write: failing, remove: failing });
      expect(await opens(24)).toBe(false);
      held.clear();
      expect(await opens(25)).toBe(false);
      Object.assign(store.queue, items);
      expect(await opens(26)).toBe(true);
      const after = await session(second, store);
      expect(await after.keptContent?.queue.entry(pageId)).toMatchObject({ kind: 'page' });
    });

    it('takes the note away before it reads the queue, so a run cut short leaves no count', async () => {
      const { store, second, change, opens } = await replaced();
      const note = noteOf(store, second);
      expect(await opens(0)).toBe(false);
      expect(await note.there()).toBe(true);
      const read = store.queue.read.bind(store.queue);
      const there: boolean[] = [];
      store.queue.read = async (name) => {
        if (name === change.name) there.push(await note.there());
        return read(name);
      };
      expect(await opens(1)).toBe(false);
      expect(there[0]).toBe(false);
      // Kept again, with this run's failure.
      expect(await note.there()).toBe(true);
    });

    it('counts from the start again once a pass for either of two earlier keys read it', async () => {
      const { store, held, change, opens } = await replaced(person());
      expect(await opens(0)).toBe(false);
      expect(await opens(1)).toBe(false);
      const read = store.queue.read.bind(store.queue);
      let reads = 0;
      store.queue.read = async (name) => {
        // Held as the first pass reads it, and read by the second.
        if (name === change.name && ++reads === 2) held.clear();
        return read(name);
      };
      expect(await opens(24)).toBe(false);
      expect(reads).toBeGreaterThan(1);
      store.queue.read = read;
      held.add(change.name);
      expect(await opens(25)).toBe(false);
      expect(await opens(26)).toBe(false);
      expect(await opens(49)).toBe(true);
    });

    it('stops while the earlier index is listed but reads as missing', async () => {
      const { store, first, opens } = await replaced();
      const name = keptSealer({ identity: first, installationId }).name('index');
      const read = store.items.read.bind(store.items);
      let missing = true;
      store.items.read = async (item) => {
        // Missing once, and there as the pages would move.
        if (item === name && missing) {
          missing = false;
          return null;
        }
        return read(item);
      };
      expect(await opens(0)).toBe(false);
      expect(missing).toBe(false);
    });

    it('stops while the kept pages can’t be listed, or their index read, for a moment', async () => {
      const { store, first, second, draft } = await replaced();
      const items = { ...store.items };
      const held = async () => {
        throw new Error('The folder is held');
      };
      // As the desktop app's `list` answers then.
      Object.assign(store.items, { list: async () => [], listOrFail: held, read: held });
      const who = { identity: second, installationId, retired: [first] };
      // Told by the run itself: whose key they are under can't be read either.
      await expect(keptOperations.sealKeptAgain(store, who)).rejects.toThrow('The folder is held');
      Object.assign(store.items, items, { listOrFail: undefined });
      const before = await session(first, store);
      expect(before.keptContent?.hasVersion(draft.revisionId)).toBe(true);
    });

    it('counts each change apart', async () => {
      const { store, server, spaceId, change, held, queue, opens } = await replaced();
      expect(await opens(0)).toBe(false);
      expect(await opens(1)).toBe(false);
      // Another, held for the first time a day later, is held for now.
      const other = server.addPage(spaceId, 'Notes');
      await queue('Mine too', other.pageId, other.draft.revisionId);
      const another = (await store.queue.list()).find(
        (item) => item.name.startsWith('e') && item.name !== change.name,
      );
      held.add(another!.name);
      expect(await opens(24)).toBe(false);
      expect(await opens(25)).toBe(false);
      expect(await opens(48)).toBe(true);
    });

    it('goes on in the end though the queue can be neither listed nor written', async () => {
      const { store, opens } = await replaced();
      store.queue.listOrFail = async () => {
        throw new Error('No permission');
      };
      store.queue.write = async () => {
        throw new Error('No permission');
      };
      expect(await opens(0)).toBe(false);
      expect(await opens(1)).toBe(false);
      expect(await opens(24)).toBe(true);
    });

    it('stops nothing where no page is kept under an earlier key', async () => {
      const { store, first, second, draft } = await replaced();
      // As a desktop app without a keyring starts: its queue on disk, no page kept.
      await store.items.remove((await store.items.list()).map((item) => item.name));
      await keptOperations.sealKeptAgain(store, {
        identity: second,
        installationId,
        retired: [first],
      });
      const after = await session(second, store);
      expect(after.keptContent?.hasVersion(draft.revisionId)).toBe(false);
      // Nor is anything noted.
      expect(await store.items.list()).toEqual([]);
    });

    it('stops too while the queue can’t be listed, as the desktop app says apart', async () => {
      const { store, second, pageId, held, opens } = await replaced();
      held.clear();
      const list = store.queue.list.bind(store.queue);
      store.queue.list = async () => [];
      store.queue.listOrFail = async () => {
        throw new Error('The folder is held');
      };
      expect(await opens(0)).toBe(false);
      store.queue.list = list;
      delete store.queue.listOrFail;
      expect(await opens(1)).toBe(true);
      const after = await session(second, store);
      expect(await after.keptContent?.queue.entry(pageId)).toMatchObject({ kind: 'page' });
    });
  });

  describe('an index under an earlier key that can’t be read (#1626)', () => {
    /** A page kept under a first key, since replaced, its index to be held by another program. */
    async function heldIndex() {
      const first = person();
      const second = generateIdentity({ kind: 'human', id: first.public.id, keyVersion: 2 });
      const store = memoryKeptStore();
      await keptUnlock(store).keepInstallationId(installationId);
      const server = fakeServer(first);
      const { draft } = server.addPage(newId(SpaceId), 'Recipes');
      const ctx = await session(first, store);
      await keptOperations.keep(ctx, { scope: 'every', source: server.source });
      const index = keptSealer({ identity: first, installationId }).name('index');
      const items = { ...store.items };
      const who = { identity: second, installationId, retired: [first] };
      const vault: UnlockedVault = {
        accountId: AccountId.parse('kept-account'),
        identity: second,
        retired: [first],
        vaultKey: new Uint8Array(32),
      };
      const noServer = createApiClient({ fetch: () => Promise.reject(new TypeError('Offline')) });
      return {
        store,
        /** The index is listed but can't be read: the read fails, or finds nothing. */
        hold: (how: 'fails' | 'missing' = 'fails') => {
          store.items.read = async (name) => {
            if (name !== index) return items.read(name);
            if (how === 'missing') return null;
            throw new Error('Held by another program');
          };
        },
        release: () => void Object.assign(store.items, items, { listOrFail: undefined }),
        /** An online session's run, which moves the pages if it can. */
        online: () => keptOperations.sealKeptAgain(store, who).catch(() => {}),
        /** Whether a session opened offline has the page, or null if none opens. */
        offline: async () => {
          const ctx = await openKeptSession(noServer, vault, {
            kept: { read: async () => null, write: async () => {} },
            content: store,
            vaultVersion: 2,
          });
          return ctx && (ctx.keptContent?.hasVersion(draft.revisionId) ?? false);
        },
      };
    }

    for (const how of ['fails', 'missing'] as const) {
      it(`doesn’t open offline until the pages could be moved (${how})`, async () => {
        const { hold, release, offline, online } = await heldIndex();
        hold(how);
        await online();
        expect(await offline()).toBeNull();
        release();
        // Read, and still under the earlier key.
        expect(await offline()).toBeNull();
        await online();
        expect(await offline()).toBe(true);
      });
    }

    it('doesn’t open offline while what’s kept can’t be listed', async () => {
      const { store, hold, release, offline } = await heldIndex();
      hold();
      Object.assign(store.items, {
        list: async () => [],
        listOrFail: async () => {
          throw new Error('The folder is held');
        },
      });
      expect(await offline()).toBeNull();
      // Listed, with nothing kept: it opens.
      release();
      await store.items.remove((await store.items.list()).map((item) => item.name));
      expect(await offline()).toBe(false);
    });
  });

  describe('a kept page or image that can’t be read (#1819)', () => {
    const HOUR = 60 * 60 * 1000;
    const START = Date.parse('2026-12-30T08:00:00.000Z');

    /** Two spaces kept under the first key, of two pages and one, and the keys replaced since. */
    async function replaced() {
      const first = person();
      const second = generateIdentity({ kind: 'human', id: first.public.id, keyVersion: 2 });
      const server = fakeServer(first);
      const [one, two] = [newId(SpaceId), newId(SpaceId)];
      const pages = {
        a: server.addPage(one, 'a'),
        b: server.addPage(one, 'b'),
        c: server.addPage(two, 'c'),
      };
      const store = memoryKeptStore();
      const before = await session(first, store);
      await keptOperations.keep(before, { scope: 'every', source: server.source });
      const from = keptSealer({ identity: first, installationId });
      const bad = new Set<string>();
      const read = store.items.read.bind(store.items);
      const reads: string[] = [];
      store.items.read = async (name) => {
        reads.push(name);
        if (bad.has(name)) throw new Error('Input/output error');
        return read(name);
      };
      const write = store.items.write.bind(store.items);
      // One written over reads again.
      store.items.write = async (name, sealed) => {
        await write(name, sealed);
        bad.delete(name);
      };
      const who = { identity: second, installationId, retired: [first] };
      /** An unlock `hours` after the first: whether the session keeps things here then. */
      const unlock = (hours: number | null, on = store) =>
        keptOperations
          .sealKeptAgain(on, { ...who, now: hours === null ? null : START + hours * HOUR })
          .then(
            () => true,
            () => false,
          );
      return {
        first,
        second,
        server,
        store,
        before,
        spaces: { one, two },
        pages,
        reads,
        unlock,
        /** The item kept as `what` can't be read from now on. */
        damage: (what: string) => void bad.add(from.name(what)),
        mend: () => bad.clear(),
        items: async () => (await store.items.list()).map((item) => item.name).sort(),
        name: (what: string) => from.name(what),
      };
    }
    type Replaced = Awaited<ReturnType<typeof replaced>>;
    const versionOf = (page: Replaced['pages']['a'], spaceId: SpaceId) => ({
      spaceId,
      pageId: page.pageId,
      audience: 'draft' as const,
      revisionId: page.draft.revisionId,
    });
    const keepAll = async (d: Replaced, scope: 'every' | 'opened' = 'every') => {
      const ctx = await session(d.second, d.store);
      d.server.asked.versions = 0;
      d.server.asked.blobs = 0;
      await keptOperations.keep(ctx, { scope, source: d.server.source });
      return ctx.keptContent!;
    };
    /** A change typed offline to page `a`, with the picture it had, on top of its draft. */
    const typeInto = async (d: Replaced) => {
      const { a } = d.pages;
      const page = { spaceId: d.spaces.one, pageId: a.pageId };
      const base = await d.before.keptContent!.version(versionOf(a, page.spaceId));
      if (base?.opened.kind !== 'current') throw new Error('expected the base');
      const { payload } = base.opened;
      await d.before.keptContent!.queue.saveDraft({
        page,
        basedOn: a.draft.revisionId,
        region: { kind: 'owner' },
        payload: { ...payload, markdown: `${payload.markdown} Typed offline` },
        seen: null,
      });
      return page;
    };

    it('is given up with every other such one, and kept afresh', async () => {
      const d = await replaced();
      const { a, b, c } = d.pages;
      d.damage(`version ${a.draft.revisionId}`);
      d.damage(`blob ${b.published.blobHash}`);
      d.damage(`space ${d.spaces.two}`);
      expect(await d.unlock(0)).toBe(false);
      expect(await d.unlock(1)).toBe(false);
      expect(await d.unlock(23)).toBe(false);
      expect(await d.unlock(24)).toBe(true);
      const kept = await keptOperations.KeptContent.open(d.store, {
        identity: d.second,
        installationId,
      });
      // The rest came along, and what didn't isn't taken for kept.
      expect(kept.spaceIds()).toEqual([d.spaces.one]);
      expect(kept.hasVersion(a.draft.revisionId)).toBe(false);
      expect(kept.hasBlob(b.published.blobHash)).toBe(false);
      expect(await kept.version(versionOf(b, d.spaces.one))).toBeDefined();
      expect(await kept.queue.lostItems()).toEqual([]);
      kept.close();
      // Only what is lost is asked for again: a version with its image, an image, and a space
      // of one page, whose two versions have one each.
      const after = await keepAll(d);
      expect(d.server.asked).toEqual({ versions: 3, blobs: 4 });
      for (const [page, spaceId] of [
        [a, d.spaces.one],
        [b, d.spaces.one],
        [c, d.spaces.two],
      ] as const) {
        expect(await after.version(versionOf(page, spaceId))).toBeDefined();
        for (const { blobHash } of [page.draft, page.published])
          expect(await after.blob(blobHash)).not.toBeNull();
      }
      // Nothing is left under the earlier key.
      const names = await d.items();
      expect(names).not.toContain(d.name(`version ${a.draft.revisionId}`));
      expect(names).toHaveLength(1 + 2 + 6 + 6);
    });

    it('is waited for while it may be held for a moment', async () => {
      const d = await replaced();
      const what = `version ${d.pages.a.draft.revisionId}`;
      d.damage(what);
      expect(await d.unlock(0)).toBe(false);
      expect(await d.unlock(12)).toBe(false);
      // Read at an unlock another item stopped: counted from the start again.
      d.mend();
      d.damage(`blob ${d.pages.b.draft.blobHash}`);
      expect(await d.unlock(24)).toBe(false);
      d.mend();
      d.damage(what);
      expect(await d.unlock(25)).toBe(false);
      expect(await d.unlock(48)).toBe(false);
      d.mend();
      expect(await d.unlock(50)).toBe(true);
      const after = await keepAll(d);
      expect(d.server.asked).toEqual({ versions: 0, blobs: 0 });
      expect(after.hasVersion(d.pages.a.draft.revisionId)).toBe(true);
    });

    it('is waited for while the server doesn’t say its time', async () => {
      const d = await replaced();
      d.damage(`space ${d.spaces.one}`);
      for (const _ of [0, 1, 2, 3]) expect(await d.unlock(null)).toBe(false);
      for (const hours of [0, 1]) expect(await d.unlock(hours)).toBe(false);
      expect(await d.unlock(null)).toBe(false);
      expect(await d.unlock(24)).toBe(true);
    });

    it.each(['opens', 'keeps its pages current'])(
      'counts from the start again once a tab under the earlier key %s',
      async (how) => {
        const d = await replaced();
        d.damage(`version ${d.pages.a.draft.revisionId}`);
        expect(await d.unlock(0)).toBe(false);
        expect(await d.unlock(12)).toBe(false);
        if (how === 'opens') await session(d.first, d.store);
        else await d.before.keptContent!.reload();
        expect(await d.unlock(24)).toBe(false);
        expect(await d.unlock(36)).toBe(false);
        expect(await d.unlock(48)).toBe(true);
      },
    );

    it('writes nothing again after the first it can’t read, until it goes on without it', async () => {
      const d = await replaced();
      d.damage(`space ${d.spaces.one}`);
      const before = await d.items();
      expect(await d.unlock(0)).toBe(false);
      // Only the note of what it counts, though every item was read.
      expect(await d.items()).toHaveLength(before.length + 1);
      expect(d.reads).toContain(d.name(`blob ${d.pages.c.published.blobHash}`));
    });

    it('is kept afresh where it is damaged or gone, too', async () => {
      const d = await replaced();
      const { a, b } = d.pages;
      await d.store.items.write(d.name(`version ${a.draft.revisionId}`), utf8('damaged'));
      await d.store.items.remove([d.name(`blob ${b.draft.blobHash}`)]);
      expect(await d.unlock(0)).toBe(true);
      const after = await keepAll(d);
      // The version with its image, and the image.
      expect(d.server.asked).toEqual({ versions: 1, blobs: 2 });
      expect(await after.version(versionOf(a, d.spaces.one))).toBeDefined();
      expect(await after.blob(b.draft.blobHash)).not.toBeNull();
    });

    it.each([true, false])(
      'is kept afresh as the version a queued change is based on, though someone saved since: %s',
      async (savedSince) => {
        const d = await replaced();
        const { a } = d.pages;
        const page = { spaceId: d.spaces.one, pageId: a.pageId };
        await d.before.keptContent!.queue.saveDraft({
          page,
          basedOn: a.draft.revisionId,
          region: { kind: 'owner' },
          payload: newPayload({ title: 'Mine', markdown: 'Typed offline' }),
          seen: null,
        });
        if (savedSince) d.server.saveDraft(page.spaceId, a.pageId, 'theirs');
        d.damage(`version ${a.draft.revisionId}`);
        for (const hours of [0, 1]) expect(await d.unlock(hours)).toBe(false);
        expect(await d.unlock(24)).toBe(true);
        const after = await keepAll(d);
        // The change is there as typed, with what a merge needs.
        expect(await after.queue.entry(a.pageId)).toMatchObject({
          basedOn: a.draft.revisionId,
          payload: { markdown: 'Typed offline' },
        });
        expect(await after.version(versionOf(a, page.spaceId))).toBeDefined();
        expect(await after.blob(a.draft.blobHash)).not.toBeNull();
        // It stays for as long as the change does.
        const again = await keepAll(d);
        expect(d.server.asked).toEqual({ versions: 0, blobs: 0 });
        await again.queue.discard({ kind: 'page', id: a.pageId });
        const done = await keepAll(d);
        expect(done.hasVersion(a.draft.revisionId)).toBe(!savedSince);
      },
    );

    it.each(['given up', 'damaged'])(
      'brings along what a queued change needs where the space’s tree is %s (#1819)',
      async (how) => {
        const d = await replaced();
        const { a } = d.pages;
        const page = await typeInto(d);
        const tree = `space ${page.spaceId}`;
        if (how === 'damaged') await d.store.items.write(d.name(tree), utf8('damaged'));
        else d.damage(tree);
        const unlocks = [];
        for (const hours of [0, 1, 24]) unlocks.push(await d.unlock(hours));
        expect(unlocks.at(-1)).toBe(true);
        // Someone saved since, and the server let go of the draft it is based on.
        d.server.saveDraft(page.spaceId, a.pageId, 'theirs');
        d.server.forget(a.draft);
        // With only the pages opened here, too.
        for (const scope of ['opened', 'every'] as const) {
          const after = await keepAll(d, scope);
          expect(await after.version(versionOf(a, page.spaceId))).toBeDefined();
          expect(await after.blob(a.draft.blobHash)).not.toBeNull();
        }
      },
    );

    it.each(['given up', 'damaged'])(
      'keeps the pictures of a queued change whose base is %s (#1819)',
      async (how) => {
        const d = await replaced();
        const { a } = d.pages;
        const page = await typeInto(d);
        const base = `version ${a.draft.revisionId}`;
        if (how === 'damaged') await d.store.items.write(d.name(base), utf8('damaged'));
        else d.damage(base);
        for (const hours of [0, 1, 24]) await d.unlock(hours);
        d.server.saveDraft(page.spaceId, a.pageId, 'theirs');
        d.server.forget(a.draft);
        const after = await keepAll(d);
        const asked = d.server.asked.versions;
        const { here, missing } = await after.queue.filesHere(
          { keptContent: after } as ClientContext,
          (await after.queue.entry(a.pageId)) as Parameters<typeof after.queue.filesHere>[1],
        );
        expect([...here.keys()]).toEqual([a.draft.blobHash]);
        expect(missing).toEqual([]);
        // The server doesn't have the base: it is asked for once in a session.
        const ctx = await session(d.second, d.store);
        d.server.asked.versions = 0;
        for (const _ of [1, 2])
          await keptOperations.keep(ctx, { scope: 'every', source: d.server.source });
        expect([asked, d.server.asked.versions]).toEqual([2, 1]);
        // The picture goes with the change.
        await after.queue.discard({ kind: 'page', id: a.pageId });
        expect(await after.queue.blob(a.draft.blobHash)).toBeNull();
      },
    );

    describe('a change based on what is kept only as the last save (#1975)', () => {
      /** A save of page `a` that landed, not followed by the keeper, and a change typed on it offline. */
      async function onLastSave() {
        const d = await replaced();
        const { a } = d.pages;
        const spaceId = d.spaces.one;
        const kept = d.before.keptContent!;
        const save = async (text: string, basedOn: RevisionId) => {
          const id = d.server.saveDraft(spaceId, a.pageId, text);
          const wanted = new Map([[id, { pageId: a.pageId, audience: 'draft' as const }]]);
          const found = (await d.server.source.versions(spaceId, wanted)).get(id)!();
          if (found.opened.kind !== 'current') throw new Error('expected the save');
          const opened = { ...found, opened: found.opened };
          await kept.draftLanded(opened, basedOn);
          return { id, opened };
        };
        const first = await save('mine', a.draft.revisionId);
        const { id: saved, opened } = await save('mine too', first.id);
        await kept.queue.saveDraft({
          page: { spaceId, pageId: a.pageId },
          basedOn: saved,
          region: { kind: 'owner' },
          payload: { ...opened.opened.payload, attachments: [], markdown: 'Typed offline' },
          seen: null,
        });
        const wanted = { ...versionOf(a, spaceId), revisionId: saved };
        const page = { spaceId, pageId: a.pageId };
        /** Someone saved on top since, and the server let go of the save. */
        const gone = () => {
          d.server.forget({ revisionId: saved, blobHash: '' });
          return d.server.saveDraft(spaceId, a.pageId, 'theirs');
        };
        return { ...d, land: save, earlier: first.id, saved, wanted, page, gone };
      }

      it.each(['whole', 'damaged', 'given up'])(
        'brings it along, with the drafts before it, the index %s',
        async (how) => {
          const d = await onLastSave();
          if (how === 'damaged') await d.store.items.write(d.name('index'), utf8('damaged'));
          if (how === 'given up') d.damage('index');
          for (const hours of how === 'given up' ? [0, 1, 24] : [0]) await d.unlock(hours);
          const ctx = await session(d.second, d.store);
          const kept = ctx.keptContent!;
          // At once, before the keeper has run: an offline merge needs both.
          expect(await kept.version(d.wanted)).toBeDefined();
          expect(await kept.landedOn(d.page, d.earlier)).toBe(d.pages.a.draft.revisionId);
          const theirs = d.gone();
          // The tree's answer comes first.
          kept.headNamed(d.page.pageId, theirs);
          for (const scope of ['opened', 'every'] as const) {
            await keptOperations.keep(ctx, { scope, source: d.server.source });
            const next = await session(d.second, d.store);
            expect(await next.keptContent!.version(d.wanted)).toBeDefined();
          }
          // Nothing of it is left once the change is resolved.
          await kept.queue.discard({ kind: 'page', id: d.page.pageId });
          const after = await keepAll(d);
          expect(after.holds(d.saved)).toBe(false);
          expect((await d.items()).filter((name) => name.startsWith('landed-'))).toEqual([]);
          expect(await d.items()).toHaveLength(1 + 2 + 6 + 6);
        },
      );

      it('waits for it while it can’t be read, and gives it up like any other', async () => {
        const d = await onLastSave();
        const { read } = d.store.items;
        d.store.items.read = async (name) => {
          if (name.startsWith('landed-')) throw new Error('Input/output error');
          return read(name);
        };
        expect(await d.unlock(0)).toBe(false);
        expect(await d.unlock(1)).toBe(false);
        d.store.items.read = read;
        expect(await d.unlock(2)).toBe(true);
        const kept = (await session(d.second, d.store)).keptContent!;
        expect(await kept.version(d.wanted)).toBeDefined();
        const lost = await onLastSave();
        const plain = lost.store.items.read;
        lost.store.items.read = async (name) => {
          if (name.startsWith('landed-')) throw new Error('Input/output error');
          return plain(name);
        };
        const unlocks = [];
        for (const hours of [0, 1, 24]) unlocks.push(await lost.unlock(hours));
        expect(unlocks).toEqual([false, false, true]);
      });

      it.each(['a tree’s answer', 'the keeper'])(
        'keeps it with no keys replaced too, once %s names a newer draft',
        async (who) => {
          const d = await onLastSave();
          const kept = d.before.keptContent!;
          const theirs = d.gone();
          if (who === 'a tree’s answer') kept.headNamed(d.page.pageId, theirs);
          for (const _ of [1, 2]) {
            await keptOperations.keep(d.before, { scope: 'every', source: d.server.source });
            const next = await session(d.first, d.store);
            expect(await next.keptContent!.version(d.wanted)).toBeDefined();
          }
        },
      );

      it.each(['a tree’s answer', 'the keeper'])(
        'loses nothing where the vault locks at any read as %s names a newer draft',
        async (who) => {
          for (let step = 1; ; step += 1) {
            const d = await onLastSave();
            const key = { ...d.first, boxSecretKey: d.first.boxSecretKey.slice() };
            const ctx = await session(key, d.store);
            const kept = ctx.keptContent!;
            const theirs = d.gone();
            const plain = { items: d.store.items.read, queue: d.store.queue.read };
            let reads = 0;
            const at = (read: typeof plain.items) => async (name: string) => {
              const sealed = await read(name);
              reads += 1;
              if (reads === step) {
                kept.close();
                key.boxSecretKey.fill(0);
              }
              return sealed;
            };
            d.store.items.read = at(plain.items);
            d.store.queue.read = at(plain.queue);
            if (who === 'a tree’s answer') {
              kept.headNamed(d.page.pageId, theirs);
              // In turn after it.
              await kept.landedOn(d.page, d.earlier);
            } else {
              await keptOperations
                .keep(ctx, { scope: 'every', source: d.server.source })
                .catch(() => {});
            }
            d.store.items.read = plain.items;
            d.store.queue.read = plain.queue;
            const again = await session(d.first, d.store);
            await keptOperations.keep(again, { scope: 'every', source: d.server.source });
            expect(await again.keptContent!.version(d.wanted), `locked at ${step}`).toBeDefined();
            if (reads < step) return expect(step).toBeGreaterThan(2);
          }
        },
      );

      it.each([false, true])(
        'stays as the server is restored from a backup before it, the keys replaced: %s',
        async (keysReplaced) => {
          const d = await onLastSave();
          if (keysReplaced) expect(await d.unlock(0)).toBe(true);
          const identity = keysReplaced ? d.second : d.first;
          const ctx = await session(identity, d.store);
          await ctx.keptContent!.forgetLanded();
          expect(ctx.keptContent!.holds(d.saved)).toBe(false);
          d.gone();
          await keptOperations.keep(ctx, { scope: 'every', source: d.server.source });
          const next = await session(identity, d.store);
          expect(await next.keptContent!.version(d.wanted)).toBeDefined();
          expect((await d.items()).filter((name) => name.startsWith('landed-'))).toEqual([]);
        },
      );

      it('stays for the new keys as an old window hears of a newer draft in the middle of the move', async () => {
        const d = await onLastSave();
        // The changes move, and then the run stops.
        d.damage(`version ${d.pages.b.draft.revisionId}`);
        expect(await d.unlock(0)).toBe(false);
        const old = d.before.keptContent!;
        old.headNamed(d.page.pageId, d.gone());
        // In turn after it.
        await old.landedOn(d.page, d.earlier);
        d.mend();
        expect(await d.unlock(1)).toBe(true);
        const after = await keepAll(d);
        expect(after.hasVersion(d.saved)).toBe(true);
      });

      it('stays for the new keys as the move begins while an old window lets go of it', async () => {
        const d = await onLastSave();
        d.damage(`version ${d.pages.b.draft.revisionId}`);
        const old = d.before.keptContent!;
        const { list } = d.store.queue;
        // The queue moves as the old window is about to look for the change there.
        d.store.queue.list = async () => {
          d.store.queue.list = list;
          expect(await d.unlock(0)).toBe(false);
          return list();
        };
        old.headNamed(d.page.pageId, d.gone());
        await old.landedOn(d.page, d.earlier);
        d.mend();
        expect(await d.unlock(1)).toBe(true);
        expect((await keepAll(d)).hasVersion(d.saved)).toBe(true);
      });

      it('leaves none shown as the newest where the vault locks as a restore is heard of', async () => {
        for (let step = 1; ; step += 1) {
          const d = await onLastSave();
          const key = { ...d.first, boxSecretKey: d.first.boxSecretKey.slice() };
          const kept = (await session(key, d.store)).keptContent!;
          const plain = { items: d.store.items.read, queue: d.store.queue.read };
          let reads = 0;
          const at = (read: typeof plain.items) => async (name: string) => {
            const sealed = await read(name);
            reads += 1;
            if (reads === step) {
              kept.close();
              key.boxSecretKey.fill(0);
            }
            return sealed;
          };
          d.store.items.read = at(plain.items);
          d.store.queue.read = at(plain.queue);
          await kept.forgetLanded();
          d.store.items.read = plain.items;
          d.store.queue.read = plain.queue;
          const next = (await session(d.first, d.store)).keptContent!;
          expect(next.holds(d.saved), `locked at ${step}`).toBe(false);
          if (reads < step) return expect(step).toBeGreaterThan(1);
        }
      });

      it('gives way to a later save where the device has no room for both', async () => {
        const d = await onLastSave();
        const { write } = d.store.items;
        const there = new Set(await d.items());
        d.store.items.write = async (name, sealed) => {
          if (!there.has(name)) throw new Error('No room');
          return write(name, sealed);
        };
        const later = await d.land('later', d.saved);
        d.store.items.write = write;
        const next = (await session(d.first, d.store)).keptContent!;
        expect(next.holds(later.id)).toBe(true);
      });

      it('stays as a later save takes its place once it couldn’t be let go of', async () => {
        const d = await onLastSave();
        const kept = d.before.keptContent!;
        const { write } = d.store.items;
        d.store.items.write = async () => {
          throw new Error('No room');
        };
        kept.headNamed(d.page.pageId, d.gone());
        await kept.landedOn(d.page, d.earlier);
        d.store.items.write = write;
        await d.land('later', d.saved);
        await keptOperations.keep(d.before, { scope: 'every', source: d.server.source });
        const next = await session(d.first, d.store);
        expect(await next.keptContent!.version(d.wanted)).toBeDefined();
      });

      it('stays as a later save takes its place', async () => {
        const d = await onLastSave();
        await d.land('by another window', d.saved);
        d.gone();
        await keptOperations.keep(d.before, { scope: 'every', source: d.server.source });
        const next = await session(d.first, d.store);
        expect(await next.keptContent!.version(d.wanted)).toBeDefined();
      });
    });

    describe('with no index under an earlier key that opens (#1851)', () => {
      const lose = async (d: Replaced, how: string) => {
        if (how === 'damaged') await d.store.items.write(d.name('index'), utf8('damaged'));
        else d.damage('index');
      };
      /** The change is there with its base and picture, though the server let go of both. */
      const whole = async (d: Replaced, page: { spaceId: SpaceId; pageId: PageId }) => {
        const { a } = d.pages;
        d.server.saveDraft(page.spaceId, a.pageId, 'theirs');
        d.server.forget(a.draft);
        // With only the pages opened here, too.
        for (const scope of ['opened', 'every'] as const) {
          const after = await keepAll(d, scope);
          expect(await after.queue.entry(a.pageId)).toMatchObject({ failure: null });
          expect(await after.version(versionOf(a, page.spaceId))).toBeDefined();
          expect(await after.blob(a.draft.blobHash)).not.toBeNull();
        }
      };

      it.each([
        ['given up', [false, false, true]],
        ['damaged', [true]],
      ])('brings along what a queued change needs where it is %s', async (how, went) => {
        const d = await replaced();
        const page = await typeInto(d);
        await lose(d, how);
        const unlocks = [];
        for (const hours of [0, 1, 24].slice(0, went.length)) unlocks.push(await d.unlock(hours));
        expect(unlocks).toEqual(went);
        await whole(d, page);
      });

      it('keeps the picture of a change whose base is damaged too', async () => {
        const d = await replaced();
        await typeInto(d);
        await lose(d, 'damaged');
        await d.store.items.write(d.name(`version ${d.pages.a.draft.revisionId}`), utf8('damaged'));
        expect(await d.unlock(0)).toBe(true);
        const after = await keepAll(d);
        expect(await after.queue.blob(d.pages.a.draft.blobHash)).not.toBeNull();
      });

      it('waits for a base that can’t be read for now, offline too, and gives it up like any other', async () => {
        const d = await replaced();
        const page = await typeInto(d);
        await lose(d, 'damaged');
        d.damage(`version ${d.pages.a.draft.revisionId}`);
        const under = () =>
          keptOperations.keptUnderEarlierKeys(d.store, {
            identity: d.second,
            installationId,
            retired: [d.first],
          });
        for (const hours of [0, 1]) expect(await d.unlock(hours)).toBe(false);
        // No session opens over it, whose keeper would delete the base.
        expect(await under()).toBe(true);
        d.mend();
        expect(await d.unlock(2)).toBe(true);
        expect(await under()).toBe(false);
        await whole(d, page);
        const gone = await replaced();
        await typeInto(gone);
        await lose(gone, 'damaged');
        gone.damage(`version ${gone.pages.a.draft.revisionId}`);
        const unlocks = [];
        for (const hours of [0, 1, 24]) unlocks.push(await gone.unlock(hours));
        expect(unlocks).toEqual([false, false, true]);
      });

      it('waits for a change that can’t be read for now, as it may be based on one', async () => {
        const d = await replaced();
        const page = await typeInto(d);
        await lose(d, 'damaged');
        const { read } = d.store.queue;
        d.store.queue.read = async (name) => {
          if (name.startsWith('e')) throw new Error('Input/output error');
          return read(name);
        };
        expect(await d.unlock(0)).toBe(false);
        d.store.queue.read = read;
        expect(await d.unlock(1)).toBe(true);
        await whole(d, page);
      });

      it.each(['its base', 'the change'])(
        'loses nothing where the run that gives the index up can’t read %s',
        async (what) => {
          const d = await replaced();
          const page = await typeInto(d);
          await lose(d, 'given up');
          for (const hours of [0, 1]) expect(await d.unlock(hours)).toBe(false);
          const { read } = d.store.queue;
          if (what === 'its base') d.damage(`version ${d.pages.a.draft.revisionId}`);
          else
            d.store.queue.read = async (name) => {
              if (name.startsWith('e')) throw new Error('Input/output error');
              return read(name);
            };
          expect(await d.unlock(24)).toBe(false);
          // Nor does a session open meanwhile, offline or online, whose keeper would delete the base.
          const who = { identity: d.second, installationId, retired: [d.first] };
          expect(await keptOperations.keptUnderEarlierKeys(d.store, who)).toBe(true);
          expect(await d.unlock(25)).toBe(false);
          d.mend();
          d.store.queue.read = read;
          expect(await d.unlock(26)).toBe(true);
          await whole(d, page);
        },
      );

      it('loses nothing where the keys are wiped at any read', async () => {
        for (let step = 1; ; step += 1) {
          const d = await replaced();
          const page = await typeInto(d);
          await lose(d, 'damaged');
          const key = { ...d.second, boxSecretKey: d.second.boxSecretKey.slice() };
          const old = { ...d.first, boxSecretKey: d.first.boxSecretKey.slice() };
          let reads = 0;
          const { read } = d.store.items;
          d.store.items.read = async (name) => {
            const sealed = await read(name);
            reads += 1;
            if (reads === step) for (const each of [key, old]) each.boxSecretKey.fill(0);
            return sealed;
          };
          await keptOperations
            .sealKeptAgain(d.store, { identity: key, installationId, retired: [old], now: START })
            .catch(() => {});
          d.store.items.read = read;
          expect(await d.unlock(1), `wiped at ${step}`).toBe(true);
          await whole(d, page);
          if (reads < step) return expect(step).toBeGreaterThan(4);
        }
      });

      it('holds up no later session where the damaged index can’t be removed', async () => {
        const d = await replaced();
        await lose(d, 'damaged');
        const { remove } = d.store.items;
        d.store.items.remove = async (names) => {
          if (names.includes(d.name('index'))) throw new Error('Not allowed');
          return remove(names);
        };
        await d.unlock(0);
        expect(await d.unlock(1)).toBe(true);
      });

      it('finds it under an older key than the last', async () => {
        const d = await replaced();
        const page = await typeInto(d);
        await lose(d, 'damaged');
        const third = generateIdentity({ kind: 'human', id: d.first.public.id, keyVersion: 3 });
        await keptOperations.sealKeptAgain(d.store, {
          identity: third,
          installationId,
          retired: [d.first, d.second],
          now: START,
        });
        await whole({ ...d, second: third }, page);
      });

      it('loses nothing where the app closes at any write', async () => {
        for (let step = 1; ; step += 1) {
          const d = await replaced();
          const page = await typeInto(d);
          await lose(d, 'damaged');
          let steps = 0;
          const plain = { items: { ...d.store.items }, queue: { ...d.store.queue } };
          for (const kind of ['items', 'queue'] as const) {
            for (const call of ['write', 'remove'] as const) {
              const real = plain[kind][call] as (...args: unknown[]) => Promise<unknown>;
              const until = async (...args: unknown[]) => {
                steps += 1;
                if (steps >= step) throw new Error('Closed');
                return real(...args);
              };
              Object.assign(d.store[kind], { [call]: until });
            }
          }
          await d.unlock(0);
          for (const kind of ['items', 'queue'] as const) Object.assign(d.store[kind], plain[kind]);
          expect(await d.unlock(1), `cut at ${step}`).toBe(true);
          await whole(d, page);
          if (steps < step) return expect(step).toBeGreaterThan(5);
        }
      });

      it.each(['given up', 'damaged', 'whole'])(
        'an old window’s keeper deletes nothing once the move began, its index %s (#1967)',
        async (how) => {
          const d = await replaced();
          const page = await typeInto(d);
          if (how !== 'whole') await lose(d, how);
          const hours = how === 'given up' ? [0, 1, 24] : [0];
          for (const each of hours) {
            d.damage(`version ${d.pages.a.draft.revisionId}`);
            expect(await d.unlock(each)).toBe(false);
          }
          d.mend();
          d.server.saveDraft(page.spaceId, d.pages.a.pageId, 'theirs');
          const before = await d.items();
          const keepOld = () =>
            keptOperations.keep(d.before, { scope: 'every', source: d.server.source });
          await expect(keepOld()).rejects.toBeInstanceOf(keptOperations.KeepingStopped);
          expect(await d.items()).toEqual(before);
          expect(await d.unlock(25)).toBe(true);
          await whole(d, page);
          // Nor once it is done, when all of it is under the new keys.
          const after = await d.items();
          await expect(keepOld()).rejects.toBeInstanceOf(keptOperations.KeepingStopped);
          expect(await d.items()).toEqual(after);
        },
      );

      it('names nothing where no change waits, and lets go of the index', async () => {
        const d = await replaced();
        await lose(d, 'damaged');
        expect(await d.unlock(0)).toBe(true);
        expect(await d.items()).not.toContain(d.name('index'));
        const after = await keptOperations.KeptContent.open(d.store, {
          identity: d.second,
          installationId,
        });
        expect(after.spaceIds()).toEqual([]);
      });
    });

    it('keeps a queued change’s picture though a later draft kept has it too (#1819)', async () => {
      const d = await replaced();
      const { a } = d.pages;
      const page = await typeInto(d);
      // Someone saved since, keeping the picture, and this device kept that beside the base.
      d.server.saveDraft(page.spaceId, a.pageId, 'theirs', a.draft.blobHash);
      await keptOperations.keep(d.before, { scope: 'every', source: d.server.source });
      await d.store.items.write(d.name(`version ${a.draft.revisionId}`), utf8('damaged'));
      expect(await d.unlock(0)).toBe(true);
      // They took it out, and the server let go of the version the change is based on.
      d.server.saveDraft(page.spaceId, a.pageId, 'theirs again');
      d.server.forget(a.draft);
      const after = await keepAll(d);
      expect(await after.blob(a.draft.blobHash)).not.toBeNull();
    });

    it.each(['the base with it', 'only the picture'])(
      'asks again for a picture of a queued change’s base that didn’t come: %s lost (#1819)',
      async (lost) => {
        const d = await replaced();
        const { a } = d.pages;
        const page = await typeInto(d);
        d.server.saveDraft(page.spaceId, a.pageId, 'theirs');
        const gone = [`blob ${a.draft.blobHash}`];
        if (lost === 'the base with it') gone.push(`version ${a.draft.revisionId}`);
        await d.store.items.remove(gone.map(d.name));
        expect(await d.unlock(0)).toBe(true);
        const ctx = await session(d.second, d.store);
        let answers = false;
        const source = {
          ...d.server.source,
          blob: async (blobHash: string) => {
            if (blobHash === a.draft.blobHash && !answers) throw new Error('No answer');
            return d.server.source.blob(blobHash);
          },
        };
        await keptOperations.keep(ctx, { scope: 'every', source });
        expect(await ctx.keptContent!.blob(a.draft.blobHash)).toBeNull();
        answers = true;
        await keptOperations.keep(ctx, { scope: 'every', source });
        expect(await ctx.keptContent!.blob(a.draft.blobHash)).not.toBeNull();
        expect(await ctx.keptContent!.version(versionOf(a, page.spaceId))).toBeDefined();
      },
    );

    it('asks again for a base that didn’t open for the moment (#1819)', async () => {
      const d = await replaced();
      const { a } = d.pages;
      const page = await typeInto(d);
      d.server.saveDraft(page.spaceId, a.pageId, 'theirs');
      await d.store.items.remove([d.name(`version ${a.draft.revisionId}`)]);
      await d.unlock(0);
      const ctx = await session(d.second, d.store);
      const closed: Parameters<typeof keptOperations.keep>[1]['source'] = {
        ...d.server.source,
        versions: async (spaceId, wanted) => {
          const found = await d.server.source.versions(spaceId, wanted);
          return new Map(
            [...found].map(([id, open]) => [
              id,
              id === a.draft.revisionId
                ? () => {
                    throw new Error('Not for now');
                  }
                : open,
            ]),
          );
        },
      };
      await keptOperations.keep(ctx, { scope: 'every', source: closed });
      await keptOperations.keep(ctx, { scope: 'every', source: d.server.source });
      expect(await ctx.keptContent!.version(versionOf(a, page.spaceId))).toBeDefined();
    });

    it('copies no picture of a waiting publish that its change’s base holds (#1819)', async () => {
      const d = await replaced();
      const { a } = d.pages;
      const page = await typeInto(d);
      const { queue } = d.before.keptContent!;
      const change = await queue.entry(a.pageId);
      if (change?.kind !== 'page') throw new Error('expected the change');
      await queue.publish({
        page,
        title: 'Mine',
        draftHead: a.draft.revisionId,
        version: change.version,
      });
      expect(await d.unlock(0)).toBe(true);
      const after = await keepAll(d);
      expect((await after.queue.entries()).map((entry) => entry.kind).sort()).toEqual([
        'page',
        'publish',
      ]);
      expect(await after.queue.held(change.payload.attachments)).toEqual([]);
      expect(await after.blob(a.draft.blobHash)).not.toBeNull();
    });

    it('fetches the base of a queued change to a page not kept otherwise (#1819)', async () => {
      const d = await replaced();
      const { a, b } = d.pages;
      const page = await typeInto(d);
      // Its tree, base and picture all lost, and which pages were opened here with them.
      d.damage(`space ${page.spaceId}`);
      d.damage(`version ${a.draft.revisionId}`);
      for (const hours of [0, 1, 24]) await d.unlock(hours);
      const after = await keepAll(d, 'opened');
      expect(await after.version(versionOf(a, page.spaceId))).toBeDefined();
      expect(after.hasVersion(b.draft.revisionId)).toBe(false);
      expect(after.hasVersion(a.published.revisionId)).toBe(false);
    });

    it('ends the same wherever the run that goes on without it is cut short', async () => {
      let ended = false;
      // Well past the changes one run makes, so a run that never goes on ends the test.
      for (let at = 1; !ended && at < 100; at++) {
        const d = await replaced();
        const { a, b } = d.pages;
        d.damage(`version ${a.draft.revisionId}`);
        d.damage(`blob ${b.draft.blobHash}`);
        for (const hours of [0, 1]) await d.unlock(hours);
        let changes = 0;
        const cut =
          <T extends unknown[]>(work: (...args: T) => Promise<void>) =>
          async (...args: T) => {
            if (++changes >= at) throw new Error('The app closed');
            return work(...args);
          };
        const { write, remove } = d.store.items;
        d.store.items.write = cut(write.bind(d.store.items));
        d.store.items.remove = cut(remove.bind(d.store.items));
        const whole = await d.unlock(24);
        Object.assign(d.store.items, { write, remove });
        if (!whole) for (const hours of [26, 28, 52]) if (await d.unlock(hours)) break;
        const after = await keepAll(d);
        for (const page of [a, b]) {
          expect(await after.version(versionOf(page, d.spaces.one)), `cut at ${at}`).toBeDefined();
          expect(await after.blob(page.draft.blobHash), `cut at ${at}`).not.toBeNull();
        }
        ended = whole && changes < at;
      }
      expect(ended).toBe(true);
    });
  });

  it('loses nothing when the keys are wiped at any step of sealing it again (#1693)', async () => {
    const first = person();
    const second = generateIdentity({ kind: 'human', id: first.public.id, keyVersion: 2 });
    const copyOf = (key: PrivateIdentity): PrivateIdentity => ({
      public: key.public,
      boxSecretKey: key.boxSecretKey.slice(),
      signSecretKey: key.signSecretKey.slice(),
    });
    const spaceId = newId(SpaceId);
    // As a session under the first key left it: a page kept, a change to it
    // with a file, in doubt, a folder made offline, and a file's note.
    const before = memoryKeptStore();
    const server = fakeServer(first);
    const { pageId, draft } = server.addPage(spaceId, 'Recipes');
    const page = { spaceId, pageId };
    const ctx = await session(first, before);
    await keptOperations.keep(ctx, { scope: 'every', source: server.source });
    const queue = ctx.keptContent!.queue;
    const file = { name: 'a.txt', mediaType: 'text/plain', bytes: utf8('Added offline') };
    const ref = await queue.attach(page, file);
    await queue.attach(page, { ...file, bytes: utf8('Never saved') });
    await queue.reclaim();
    const payload = {
      ...newPayload({ title: 'Mine', markdown: 'Typed offline' }),
      attachments: [ref],
    };
    await queue.saveDraft({
      page,
      basedOn: draft.revisionId,
      region: { kind: 'owner' },
      payload,
      seen: null,
      live: {
        base: newPayload({ title: 'Mine', markdown: '' }),
        typed: payload,
        sessionId: LiveSessionId.parse('session-1'),
        joinId: JoinId.parse('join-1'),
        baseSeq: 0,
        seq: 1,
        putIn: null,
      },
      liveInDoubt: true,
    });
    const folder = await queue.newFolder({
      spaceId,
      parentId: null,
      metadata: newFolderMetadata('Made offline'),
    });

    /** The run on a copy of that, its keys wiped as the store's `step`th call begins, or once it has ended. */
    const wipedAt = async (step: number, when: 'before' | 'after') => {
      const store = memoryKeptStore();
      for (const kind of ['items', 'queue'] as const) {
        for (const { name } of await before[kind].list()) {
          await store[kind].write(name, (await before[kind].read(name))!);
        }
      }
      const keys = [copyOf(second), copyOf(first)] as const;
      const wipe = () => {
        for (const key of keys) {
          key.boxSecretKey.fill(0);
          key.signSecretKey.fill(0);
        }
      };
      let steps = 0;
      const stepped =
        <A extends unknown[], T>(call: (...args: A) => Promise<T>) =>
        async (...args: A): Promise<T> => {
          const now = ++steps === step;
          if (now && when === 'before') wipe();
          const done = await call(...args);
          if (now && when === 'after') wipe();
          return done;
        };
      const plain = { items: { ...store.items }, queue: { ...store.queue } };
      for (const kind of ['items', 'queue'] as const) {
        const { read, write, remove, list } = plain[kind];
        Object.assign(store[kind], {
          read: stepped(read),
          write: stepped(write),
          remove: stepped(remove),
          list: stepped(list),
        });
      }
      await keptOperations
        .sealKeptAgain(store, { identity: keys[0], installationId, retired: [keys[1]] })
        .catch(() => {});
      for (const kind of ['items', 'queue'] as const) Object.assign(store[kind], plain[kind]);
      return { store, ran: steps >= step };
    };

    let steps = 0;
    for (const when of ['before', 'after'] as const) {
      for (let step = 1; ; step += 1) {
        const { store, ran } = await wipedAt(step, when);
        if (!ran) break;
        steps += 1;
        const at = `wiped ${when} step ${step}`;
        // The next session, whose keys are good.
        await keptOperations.sealKeptAgain(store, {
          identity: second,
          installationId,
          retired: [first],
        });
        const { keptContent: after } = await session(second, store);
        const change = await after!.queue.entryNow(pageId);
        expect(change?.payload, at).toEqual(payload);
        expect(await after!.queue.inDoubt(change!), at).toBe(true);
        expect(await after!.queue.blob(ref.blobHash), at).not.toBeNull();
        expect(await after!.queue.entry(folder.id), at).toMatchObject({ kind: 'folder' });
        expect(after!.hasVersion(draft.revisionId), at).toBe(true);
        expect(await after!.blob(draft.blobHash), at).not.toBeNull();
        // And no item is left that neither key opens, as one sealed with wiped keys.
        const sealers = [first, second].map((identity) => keptSealer({ identity, installationId }));
        for (const items of [store.items, store.queue]) {
          for (const { name } of await items.list()) {
            const sealed = (await items.read(name))!;
            expect(
              sealers.some((sealer) => sealer.open(name, sealed) !== null),
              at,
            ).toBe(true);
          }
        }
      }
    }
    expect(steps).toBeGreaterThan(40);
  });

  it.each([
    ['one earlier key', false],
    ['two, the queue not listed again for the second', true],
  ])(
    'counts an unread change afresh once a run whose keys were wiped read it: %s (#1693)',
    async (_keys, two) => {
      const first = person();
      const older = two ? [person()] : [];
      const second = generateIdentity({ kind: 'human', id: first.public.id, keyVersion: 2 });
      const noted = keptSealer({ identity: second, installationId });
      /** What the note counts after a run that reads one change noted before, not the other, wiped at `step`. */
      const wipedAt = async (step: number) => {
        const store = memoryKeptStore();
        const ctx = await session(first, store);
        await ctx.keptContent!.keepList({
          spaces: [],
          order: { homeId: null, spaceIds: [] },
          shared: [],
        });
        for (const name of ['One', 'Another']) {
          await ctx.keptContent!.queue.newFolder({
            spaceId: newId(SpaceId),
            parentId: null,
            metadata: newFolderMetadata(name),
          });
        }
        const [readable, other] = (await store.queue.list()).map((item) => item.name);
        const held = new Set([readable, other]);
        const wiped = [...older, first, second].map((key) => ({
          ...key,
          boxSecretKey: key.boxSecretKey.slice(),
        }));
        const run = () =>
          keptOperations
            .sealKeptAgain(store, {
              identity: wiped.at(-1)!,
              installationId,
              retired: wiped.slice(0, -1),
              now: Date.now(),
            })
            .catch(() => {});
        const items = { ...store.items };
        const queue = { ...store.queue };
        let steps = -Infinity;
        const stepped =
          <A extends unknown[], T>(call: (...args: A) => Promise<T>) =>
          async (...args: A): Promise<T> => {
            if (++steps === step) for (const key of wiped) key.boxSecretKey.fill(0);
            return call(...args);
          };
        Object.assign(store.items, {
          read: stepped(items.read),
          write: stepped(items.write),
          remove: stepped(items.remove),
          list: stepped(items.list),
        });
        let lists = 0;
        let read = false;
        Object.assign(store.queue, {
          list: stepped(async () => {
            if (++lists === 2 && two && steps > 0) throw new Error('Held by another program');
            return queue.list();
          }),
          read: stepped(async (name: string) => {
            if (name === readable && !held.has(name)) read = true;
            if (held.has(name)) throw new Error('Held by another program');
            return queue.read(name);
          }),
        });
        const note = `u${noted.name('unread')}`;
        const counted = async () => {
          const sealed = await queue.read(note);
          const opened = sealed && noted.open(note, sealed);
          return opened ? Object.keys(JSON.parse(new TextDecoder().decode(opened))) : [];
        };
        await run();
        expect((await counted()).sort()).toEqual([readable, other].sort());
        held.delete(readable);
        steps = 0;
        lists = 0;
        await run();
        return { ran: steps >= step, counted: await counted(), readable, read };
      };
      let step = 1;
      for (; ; step += 1) {
        const { ran, counted, readable, read } = await wipedAt(step);
        if (read) expect(counted, `wiped before step ${step}`).not.toContain(readable);
        if (!ran) break;
      }
      expect(step).toBeGreaterThan(6);
    },
  );

  it('counts a queue that can’t be listed afresh once a run listed it, its keys wiped as it noted that (#1693)', async () => {
    const first = person();
    const second = generateIdentity({ kind: 'human', id: first.public.id, keyVersion: 2 });
    const store = memoryKeptStore();
    const ctx = await session(first, store);
    await ctx.keptContent!.keepList({
      spaces: [],
      order: { homeId: null, spaceIds: [] },
      shared: [],
    });
    await ctx.keptContent!.queue.newFolder({
      spaceId: newId(SpaceId),
      parentId: null,
      metadata: newFolderMetadata('Made offline'),
    });
    const wiped = { ...second, boxSecretKey: second.boxSecretKey.slice() };
    const run = () =>
      keptOperations.sealKeptAgain(store, {
        identity: wiped,
        installationId,
        retired: [first],
        now: Date.now(),
      });
    const fails = async () => {
      throw new Error('Held by another program');
    };
    const note = keptSealer({ identity: second, installationId }).name('unread changes');
    Object.assign(store.queue, { listOrFail: fails, read: fails });
    await expect(run()).rejects.toThrow('couldn’t be read');
    expect(await store.items.read(note)).not.toBeNull();
    // Listed this time, its change still unread.
    delete store.queue.listOrFail;
    const read = store.items.read.bind(store.items);
    store.items.read = async (name) => {
      if (name === note) wiped.boxSecretKey.fill(0);
      return read(name);
    };
    await expect(run()).rejects.toThrow('wiped');
    expect(await read(note)).toBeNull();
  });

  it('drops the earlier key’s notes of loose files, to note them afresh (#1049)', async () => {
    const store = memoryKeptStore();
    const id = IdentityId.parse('kept-person');
    const first = generateIdentity({ kind: 'human', id });
    const second = generateIdentity({ kind: 'human', id, keyVersion: 2 });
    const installationId = InstallationId.parse('kept-installation');
    const before = await keptOperations.KeptContent.open(store, {
      identity: first,
      installationId,
    });
    const page = { spaceId: newId(SpaceId), pageId: newId(PageId) };
    await before.queue.attach(page, { name: 'a.txt', mediaType: 'text/plain', bytes: utf8('a') });
    await before.queue.reclaim();
    const notes = async () =>
      (await store.queue.list()).filter((item) => item.name.startsWith('l')).length;
    expect(await notes()).toBe(1);
    // Failing to drop them stops nothing: the changes are what matters.
    const remove = store.queue.remove.bind(store.queue);
    store.queue.remove = async (names) => {
      if (names.some((name) => name.startsWith('l'))) throw new Error('Busy for now');
      return remove(names);
    };
    await keptOperations.sealKeptAgain(store, {
      identity: second,
      installationId,
      retired: [first],
    });
    store.queue.remove = remove;
    expect(await notes()).toBe(1);

    await keptOperations.sealKeptAgain(store, {
      identity: second,
      installationId,
      retired: [first],
    });

    expect(await notes()).toBe(0);
  });

  it('moves a file held for a share, named by no change, under the new key (#1049)', async () => {
    const store = memoryKeptStore();
    const id = IdentityId.parse('kept-person');
    const first = generateIdentity({ kind: 'human', id });
    const second = generateIdentity({ kind: 'human', id, keyVersion: 2 });
    const installationId = InstallationId.parse('kept-installation');
    const before = await keptOperations.KeptContent.open(store, {
      identity: first,
      installationId,
    });
    const page = { spaceId: newId(SpaceId), pageId: newId(PageId) };
    const share = {};
    const ref = await before.queue.attach(page, {
      name: 'a.txt',
      mediaType: 'text/plain',
      bytes: utf8('a'),
    });
    before.queue.hold(share, [ref]);
    // Failing to remove the old copy stops nothing.
    const remove = store.queue.remove.bind(store.queue);
    store.queue.remove = async (names) => {
      if (names.some((name) => name.startsWith('b'))) throw new Error('Busy for now');
      return remove(names);
    };

    await keptOperations.sealKeptAgain(store, {
      identity: second,
      installationId,
      retired: [first],
    });

    store.queue.remove = remove;
    const after = await keptOperations.KeptContent.open(store, {
      identity: second,
      installationId,
    });
    expect(await after.queue.held([ref])).toEqual([ref]);
    after.queue.release(share);
  });

  it('keeps a held file that failed to move under its old name, for its share (#1049)', async () => {
    const store = memoryKeptStore();
    const id = IdentityId.parse('kept-person');
    const first = generateIdentity({ kind: 'human', id });
    const second = generateIdentity({ kind: 'human', id, keyVersion: 2 });
    const installationId = InstallationId.parse('kept-installation');
    const before = await keptOperations.KeptContent.open(store, {
      identity: first,
      installationId,
    });
    const page = { spaceId: newId(SpaceId), pageId: newId(PageId) };
    const share = {};
    const ref = await before.queue.attach(page, {
      name: 'a.txt',
      mediaType: 'text/plain',
      bytes: utf8('a'),
    });
    // Held as a lock zeroed the keys: under a name that isn't the file's.
    const locked = await keptOperations.KeptContent.open(store, {
      identity: generateIdentity({ kind: 'human', id: IdentityId.parse('another') }),
      installationId,
    });
    locked.queue.hold(share, [ref]);
    const files = async () =>
      (await store.queue.list()).filter((item) => item.name.startsWith('b')).length;
    // Its copy under the new key can't be written.
    const write = store.queue.write.bind(store.queue);
    store.queue.write = async (name, bytes) => {
      if (name.startsWith('b')) throw new Error('Full');
      return write(name, bytes);
    };
    await keptOperations.sealKeptAgain(store, {
      identity: second,
      installationId,
      retired: [first],
    });
    store.queue.write = write;

    const after = await keptOperations.KeptContent.open(store, {
      identity: second,
      installationId,
    });
    const DAY = 24 * 60 * 60 * 1000;
    await after.queue.reclaim(Date.now());
    expect(await after.queue.reclaim(Date.now() + 8 * DAY)).toBe(0);
    expect(await files()).toBe(1);
    after.queue.release(share);
  });

  it('waits for the keeper’s run under way, which still needs what is queued (#1553)', async () => {
    const first = person();
    const second = generateIdentity({ kind: 'human', id: first.public.id, keyVersion: 2 });
    const store = memoryKeptStore();
    const server = fakeServer(first);
    const spaceId = newId(SpaceId);
    const { pageId, draft } = server.addPage(spaceId, 'Recipes');
    const ctx = await session(first, store);
    await keptOperations.keep(ctx, { scope: 'every', source: server.source });
    await ctx.keptContent?.queue.saveDraft({
      page: { spaceId, pageId },
      basedOn: draft.revisionId,
      region: { kind: 'owner' },
      payload: newPayload({ title: 'Mine', markdown: 'Mine' }),
      seen: null,
    });
    server.saveDraft(spaceId, pageId, 'Theirs');
    // The keys are replaced as the run asks the server for that draft.
    let sealing: Promise<void> | undefined;
    await keptOperations.keep(ctx, {
      scope: 'every',
      source: {
        ...server.source,
        versions: async (id, wanted) => {
          const retired = [first];
          sealing = keptOperations.sealKeptAgain(store, {
            identity: second,
            installationId,
            retired,
          });
          // Long enough to seal the queue again, were it not to wait.
          await new Promise((resolve) => setTimeout(resolve, 0));
          return server.source.versions(id, wanted);
        },
      },
    });
    expect(sealing).toBeDefined();
    await sealing;
    const after = await session(second, store);
    expect(await after.keptContent?.queue.entry(pageId)).toMatchObject({ kind: 'page' });
    expect(after.keptContent?.hasVersion(draft.revisionId)).toBe(true);
    expect(await after.keptContent?.blob(draft.blobHash)).not.toBeNull();
  });

  it('seals what was kept under an earlier key again under the new one, queued changes included', async () => {
    const store = memoryKeptStore();
    const id = IdentityId.parse('kept-person');
    const first = generateIdentity({ kind: 'human', id });
    const second = generateIdentity({ kind: 'human', id, keyVersion: 2 });
    const installationId = InstallationId.parse('kept-installation');
    const before = await keptOperations.KeptContent.open(store, {
      identity: first,
      installationId,
    });
    const list = { spaces: [], order: { homeId: null, spaceIds: [] }, shared: [] };
    await before.keepList(list);
    const folder = await before.queue.newFolder({
      spaceId: newId(SpaceId),
      parentId: null,
      metadata: newFolderMetadata('Typed offline'),
    });
    const items = async () => [
      ...(await store.items.list()).map((item) => item.name),
      ...(await store.queue.list()).map((item) => item.name),
    ];
    const old = await items();
    const [queued] = await store.queue.list();
    const oldCopy = queued && (await store.queue.read(queued.name));

    await keptOperations.sealKeptAgain(store, {
      identity: second,
      installationId,
      retired: [first],
    });
    // Opened at the new key alone, with nothing left under the old one.
    const after = await keptOperations.KeptContent.open(store, {
      identity: second,
      installationId,
    });
    expect(after.spaceList()).toEqual(list);
    expect(await after.queue.entry(folder.id)).toMatchObject({ kind: 'folder', id: folder.id });
    const now = await items();
    expect(now).toHaveLength(old.length);
    expect(now.filter((name) => old.includes(name))).toEqual([]);
    expect(
      await keptOperations.keptUnderEarlierKeys(store, {
        identity: second,
        installationId,
        retired: [first],
      }),
    ).toBe(false);
    // Running again changes nothing.
    await keptOperations.sealKeptAgain(store, {
      identity: second,
      installationId,
      retired: [first],
    });
    expect(await items()).toEqual(now);
    // A copy left under the old key by a run that stopped goes, and is never sent twice.
    if (!queued || !oldCopy) throw new Error('expected a queued change');
    await store.queue.write(queued.name, oldCopy);
    await keptOperations.sealKeptAgain(store, {
      identity: second,
      installationId,
      retired: [first],
    });
    expect(await items()).toEqual(now);
  });
});
