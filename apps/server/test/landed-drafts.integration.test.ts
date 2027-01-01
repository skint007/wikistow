// The draft this device saved last, shown offline though the keeper hasn't
// followed it (#1868): what a session opened on the same store afterwards
// gets, as after loading the app again, and what lets go of it.
import {
  ApiError,
  createApiClient,
  createPageWriter,
  keptOperations,
  memoryKeptStore,
  newPayload,
  openSession,
  pageOperations as pages,
  serverWrites,
  spaceOperations as spaces,
  type ClientContext,
  type KeptStore,
  type RevisionId,
} from '@wikistow/client';
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';
import { personWithVault } from './support/content.ts';
import { createTestApp, type TestApp } from './support/harness.ts';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.drop());

/** A page this device keeps with 'first words', and another device of the same person's. */
async function keptPage() {
  const person = await personWithVault(t);
  const store = memoryKeptStore();
  const session = (content: KeptStore = store) =>
    openSession(person.api, person.vault, { content });
  const ctx = await session();
  const spaceId = await spaces.createSpace(ctx, { name: 'Notes' });
  const pageId = await pages.createPage(ctx, {
    spaceId,
    parentId: null,
    title: 'Plan',
    markdown: 'first words',
  });
  const page: pages.PageRef = { spaceId, pageId };
  await keptOperations.keep(ctx, { scope: 'every' });
  const head = async () => (await pages.loadPage(ctx, pageId)).heads.draftHead!;
  const first = await head();
  const payload = (markdown: string) => newPayload({ title: `Plan: ${markdown}`, markdown });
  const save = async (markdown: string, basedOn: RevisionId, by: ClientContext = ctx) =>
    (await pages.saveDraft(by, { page, basedOn, payload: payload(markdown) })).revisionId;
  const other = await session(memoryKeptStore());
  /** What the app loaded again offline shows of the page, its text opened from the device alone. */
  const again = async () => {
    const opened = await session();
    const offline: ClientContext = {
      ...opened,
      api: createApiClient({ fetch: () => Promise.reject(new TypeError('Offline')) }),
    };
    const { heads } = await keptOperations.keptPageNow(offline, pageId);
    const draft = await pages.openRevisionOf(offline, page, 'draft', heads.draftHead!);
    const tree = await keptOperations.keptTree(offline, spaceId);
    if (draft.opened.kind !== 'current') throw new Error('Not readable');
    return {
      ctx: offline,
      head: heads.draftHead,
      text: draft.opened.payload.markdown,
      changes: heads.draftChanges,
      title: tree.pages.find((listed) => listed.id === pageId)?.title,
    };
  };
  const landed = async () =>
    (await store.items.list()).filter((item) => item.name.startsWith('landed-')).length;
  return { person, store, ctx, page, first, head, payload, save, other, again, landed };
}

describe('a draft saved before the keeper followed it (#1868)', () => {
  it('is what the app shows offline, loaded again, until the keeper follows', async () => {
    const { ctx, first, save, again, landed } = await keptPage();
    const one = await save('one', first);
    expect(await again()).toMatchObject({ head: one, text: 'one', title: 'Plan: one' });
    // However many the keeper missed, in a session opened since too.
    const two = await save('two', one);
    const later = await again();
    expect(later).toMatchObject({ head: two, text: 'two', changes: true });
    expect(await landed()).toBe(1);
    await keptOperations.keep(ctx, { scope: 'every' });
    expect(await landed()).toBe(0);
    expect(await again()).toMatchObject({ head: two, text: 'two' });
  });

  it('tells which draft each save it goes on from was on, loaded again, until it is let go of (#1903)', async () => {
    const { ctx, page, first, save, other, again } = await keptPage();
    const one = await save('one', first);
    const two = await save('two', one);
    const three = await save('three', two);
    const { keptContent } = (await again()).ctx;
    expect(await keptContent!.landedOn(page, two)).toBe(one);
    expect(await keptContent!.landedOn(page, one)).toBe(first);
    // Not known from it: what the first was on, nor of any other draft.
    expect(await keptContent!.landedOn(page, first)).toBeUndefined();
    const theirs = await save('theirs', three, other);
    expect(await keptContent!.landedOn(page, theirs)).toBeUndefined();
    await pages.loadPage(ctx, page.pageId);
    expect(await ctx.keptContent!.landedOn(page, two)).toBeUndefined();
  });

  it('stays when a keeper’s run listed the page before it landed', async () => {
    const { ctx, page, first, save, again } = await keptPage();
    const source = keptOperations.serverSource(ctx);
    await keptOperations.keep(ctx, {
      scope: 'every',
      source: {
        ...source,
        tree: async (spaceId) => {
          const listed = await source.tree(spaceId);
          if (spaceId === page.spaceId) await save('one', first);
          return listed;
        },
      },
    });
    expect((await again()).text).toBe('one');
  });

  for (const how of ['load', 'list', 'refusal'] as const) {
    it(`gives way once the server named someone else’s newer draft (${how})`, async () => {
      const { ctx, page, first, save, other, again } = await keptPage();
      const one = await save('one', first);
      const theirs = await save('theirs', one, other);
      if (how === 'load') await pages.loadPage(ctx, page.pageId);
      else if (how === 'list') await spaces.loadTree(ctx, page.spaceId);
      else await expect(save('mine', one)).rejects.toBeInstanceOf(ApiError);
      // As the keeper kept it: what is waiting on `one` is told of a conflict by that.
      expect(await again()).toMatchObject({ head: first, text: 'first words' });
      // Saved on top of theirs, it isn't known to go on from what is kept.
      await save('merged', theirs);
      expect((await again()).head).toBe(first);
    });
  }

  it('gives way to a draft the app’s own agent saved on top', async () => {
    const { ctx, person, first, save, again } = await keptPage();
    const one = await save('one', first);
    // The agent asks through the person's order of drafts, with a session of its own.
    const { keptContent: _none, draftOrder, ...agent } = ctx;
    await save('its own', one, {
      ...agent,
      api: draftOrder!.following(person.api, { others: true }),
    });
    expect((await again()).head).toBe(first);
  });

  it('is known from a tree though it landed as what is kept was read again', async () => {
    const { ctx, store, page, first, save, other, again } = await keptPage();
    const list = store.items.list.bind(store.items);
    let one: RevisionId | null = null;
    store.items.list = async () => {
      const listed = await list();
      store.items.list = list;
      one = await save('one', first);
      return listed;
    };
    await ctx.keptContent!.reload();
    await save('theirs', one!, other);
    await spaces.loadTree(ctx, page.spaceId);
    expect((await again()).head).toBe(first);
  });

  it('is never put back by a slower answer to an older save', async () => {
    const { ctx, page, first, save, again } = await keptPage();
    const one = await save('one', first);
    const older = await pages.openRevisionOf(ctx, page, 'draft', one);
    const two = await save('two', one);
    if (older.opened.kind !== 'current') throw new Error('Not readable');
    await ctx.keptContent!.draftLanded({ ...older, opened: older.opened }, first);
    expect((await again()).head).toBe(two);
  });

  for (const fails of ['read', 'reads as missing', 'remove'] as const) {
    it(`counts as none once a newer draft was named, though letting go of it fails for now (${fails})`, async () => {
      const { ctx, store, page, first, save, other, landed } = await keptPage();
      const one = await save('one', first);
      const theirs = await save('theirs', one, other);
      const { read, remove } = store.items;
      const failing = async () => {
        if (fails === 'reads as missing') return null;
        throw new Error('EBUSY');
      };
      Object.assign(store.items, fails === 'remove' ? { remove: failing } : { read: failing });
      await pages.loadPage(ctx, page.pageId);
      const shown = async () =>
        (await keptOperations.keptPageNow(ctx, page.pageId)).heads.draftHead;
      expect(await shown()).toBe(first);
      // Named again while it still fails.
      await pages.loadPage(ctx, page.pageId);
      expect(await shown()).toBe(first);
      Object.assign(store.items, { read, remove });
      expect(await shown()).toBe(first);
      // Named again, it goes.
      await pages.loadPage(ctx, page.pageId);
      await expect.poll(landed).toBe(0);
      expect(await shown()).toBe(first);
      expect(theirs).not.toBe(one);
    });
  }

  it('takes another tab’s newer save, once that tab let go of the one before', async () => {
    const { person, store, ctx, page, first, save, other, again } = await keptPage();
    const tab = await openSession(person.api, person.vault, { content: store });
    const one = await save('one', first);
    const theirs = await save('theirs', one, other);
    await pages.loadPage(tab, page.pageId);
    expect((await again()).head).toBe(first);
    // This one hears of it only now, with nothing left to let go of.
    await pages.loadPage(ctx, page.pageId);
    expect((await again()).head).toBe(first);
    // Followed as far as theirs, before the other tab saves on top of it.
    await keptOperations.keep(ctx, { scope: 'every' });
    const mine = await save('mine', theirs, tab);
    await pages.loadPage(ctx, page.pageId);
    const here = await keptOperations.keptPageNow(ctx, page.pageId);
    expect(here.heads.draftHead).toBe(mine);
    expect((await again()).head).toBe(mine);
  });

  it('stands under a change waiting on it, but not one refused', async () => {
    const { person, ctx, page, first, save, other, again, payload } = await keptPage();
    const one = await save('one', first);
    const queue = ctx.keptContent!.queue;
    const waits = (basedOn: RevisionId) =>
      queue.saveDraft({ page, basedOn, region: null, payload: payload('typed'), seen: null });
    await waits(one);
    expect((await again()).head).toBe(one);
    await save('theirs', one, other);
    // Refused as another tab sent it: this session hears no head of it, and the change says so.
    expect(await queue.send({ ...ctx, api: person.api })).toBe('sent');
    expect((await queue.entry(page.pageId))?.failure).toMatchObject({ kind: 'conflict' });
    expect((await again()).head).toBe(first);
  });

  it('gives way to a change waiting on a draft from before it', async () => {
    const { ctx, page, first, save, again, payload } = await keptPage();
    await save('one', first);
    await ctx.keptContent!.queue.saveDraft({
      page,
      basedOn: first,
      region: null,
      payload: payload('typed'),
      seen: null,
    });
    expect((await again()).head).toBe(first);
  });

  it('gives way to a discard, and goes on with what the queue sends', async () => {
    const { ctx, page, first, save, again, payload } = await keptPage();
    await pages.publishPage(ctx, page, { expected: { draftHead: first, publishedHead: null } });
    const one = await save('one', first);
    await ctx.keptContent!.queue.saveDraft({
      page,
      basedOn: one,
      region: null,
      payload: payload('sent'),
      seen: null,
    });
    expect(await ctx.keptContent!.queue.send(ctx)).toBe('sent');
    expect((await again()).text).toBe('sent');
    const { heads } = await pages.loadPage(ctx, page.pageId);
    await pages.restorePublished(ctx, page, heads.publishedHead!);
    expect((await again()).head).toBe(first);
  });

  it('is let go of when the server was restored from a backup', async () => {
    const { ctx, first, save, again, landed } = await keptPage();
    await save('one', first);
    await ctx.keptContent!.forgetLanded();
    expect(await landed()).toBe(0);
    expect((await again()).text).toBe('first words');
  });

  it('never fails a save the device can’t keep', async () => {
    const { ctx, store, page, first, payload, again, head } = await keptPage();
    const write = store.items.write.bind(store.items);
    store.items.write = async (name, sealed) => {
      if (name.startsWith('landed-')) throw new Error('No room');
      return write(name, sealed);
    };
    const writer = createPageWriter({
      queue: ctx.keptContent!.queue,
      server: serverWrites(ctx),
      isOnline: () => true,
    });
    const written = await writer
      .draft(page, { seen: null })
      .save({ basedOn: first, payload: payload('one') });
    expect(await head()).toBe(written.revisionId);
    expect((await again()).head).toBe(first);
  });
});
