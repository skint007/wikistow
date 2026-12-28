// Today's note (#1734) over a real server, this device's queue and the
// space it keeps: made once, online and offline, whatever became of a
// request's answer. The rule alone is in `packages/client/test/daily-notes.test.ts`.
import {
  accountSettings,
  copyOperations as copies,
  coverOf,
  createApiClient,
  createPageWriter,
  dailyNotesSource,
  dayTitle,
  inTurn,
  keptOperations,
  linkTableOf,
  memoryKeptStore,
  openSession,
  reviseCover,
  pageOperations as pages,
  serverWrites,
  spaceOperations as spaces,
  todaysNote,
  utf8,
  type ClientContext,
  type FolderId,
  type KeptStore,
  type SpaceId,
  type TodaysNote,
  type TodaysNoteAsked,
} from '@wikistow/client';
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';
import { draftOf, personWithVault } from './support/content.ts';
import { createTestApp, type TestApp } from './support/harness.ts';
import { invite, shareFolder } from './support/sharing.ts';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.drop());

const now = new Date(2026, 11, 27, 9, 30);
const today = dayTitle(now);

type Cut = null | 'before' | 'after';

/**
 * A person with a daily notes folder, and a way to open devices of theirs:
 * each a store of its own and a connection a test can cut, before a request
 * or after it landed.
 */
async function person() {
  const who = await personWithVault(t);
  const spaceId = await spaces.createSpace(who.ctx, { name: 'Notes' });
  const folderId = await spaces.createFolder(who.ctx, { spaceId, parentId: null, name: 'Daily' });

  async function device(content: KeptStore | null = memoryKeptStore()) {
    // `tree`: a space's listing as it was, answered again in place of the one now.
    const net = {
      cut: null as Cut,
      writes: 'all' as 'all' | 'only',
      tree: null as string | null,
    };
    const api = createApiClient({
      fetch: async (url, init) => {
        const write = (init?.method ?? 'GET') !== 'GET' && String(url).endsWith('/pages');
        const cut = net.writes === 'all' || write ? net.cut : null;
        if (cut === 'before') throw new TypeError('Offline');
        if (net.tree !== null && new URL(url, 'http://app').pathname.endsWith('/tree')) {
          return new Response(net.tree, { headers: { 'content-type': 'application/json' } });
        }
        const answer = await who.browser.fetch(url, init);
        if (cut === 'after') throw new TypeError('Lost');
        return answer;
      },
    });
    const ctx = await openSession(api, who.vault, content ? { content } : {});
    const isOnline = () => net.cut === null || net.writes === 'only';
    const writer = createPageWriter({
      queue: ctx.keptContent?.queue ?? null,
      server: serverWrites(ctx),
      isOnline,
    });
    const source = dailyNotesSource(ctx, { writer, isOnline, turn: inTurn(), me: 'Jo' });
    const press = (asked: Partial<TodaysNoteAsked> = {}) => todaysNote(source, { now, ...asked });
    const keep = () => keptOperations.keep(ctx, { scope: 'every' });
    return { ctx, net, writer, source, press, keep, content };
  }

  const choose = (ctx: ClientContext, template: Awaited<ReturnType<typeof page>> | null = null) =>
    accountSettings(ctx).change({
      kind: 'daily-notes',
      dailyNotes: { spaceId, folderId, template },
    });
  const page = async (title: string, markdown = '', parentId: FolderId | null = null) => ({
    spaceId,
    pageId: await pages.createPage(who.ctx, { spaceId, parentId, title, markdown }),
  });
  /** The notes for today the server has. */
  const onServer = async (at: SpaceId = spaceId) =>
    (await spaces.loadTree(who.ctx, at)).pages.filter(({ title }) => title === today);
  return { who, spaceId, folderId, device, choose, page, onServer };
}

const opened = (note: TodaysNote) => {
  if (note.kind !== 'open') throw new Error(`Not opened: ${JSON.stringify(note)}`);
  return note;
};

describe('today’s note online', () => {
  it('is made once, in the folder, as a draft, and then opened, on another device too', async () => {
    const { device, choose, folderId, onServer } = await person();
    const laptop = await device();
    await choose(laptop.ctx);
    const made = opened(await laptop.press());
    expect(made.made).toBe(true);
    expect(opened(await laptop.press())).toMatchObject({ pageId: made.pageId, made: false });
    expect(await onServer()).toMatchObject([{ parentId: folderId, publishedHead: null }]);
    // A session open since before the folder was chosen reads the choice
    // before it asks for one.
    const phone = await device();
    await accountSettings(laptop.ctx).send();
    expect(opened(await phone.press())).toMatchObject({ pageId: made.pageId, made: false });
  });

  it('is copied from a template with its files, cover and links', async () => {
    const { who, device, choose, page, spaceId, onServer } = await person();
    const plan = await page('Plan');
    const template = await page('{{date}}');
    const file = { name: 'sun.png', mediaType: 'image/png', bytes: utf8('sun') };
    const ref = await pages.uploadAttachment(who.ctx, template, file);
    await pages.editDraft(who.ctx, template, {
      markdown: `# {{title}}\n\n![sun](attachment:${ref.id})\n\n[[Plan]]`,
      attachments: [ref],
      extensions: reviseCover({}, { icon: { attachmentId: ref.id } }),
    });
    const { ctx, press } = await device();
    await choose(ctx, template);
    const note = opened(await press());
    expect(note.filesLeft).toBe(false);
    const { payload } = await draftOf(who.ctx, { spaceId, pageId: note.pageId });
    const [copied] = payload.attachments;
    if (!copied) throw new Error('No file');
    expect(payload.markdown).toBe(`# ${today}\n\n![sun](attachment:${copied.id})\n\n[[Plan]]`);
    expect(coverOf(payload).icon?.attachmentId).toBe(copied.id);
    expect(linkTableOf(payload).get('plan')).toBe(plan.pageId);
    const at = { spaceId, pageId: note.pageId };
    expect(await pages.readAttachment(who.ctx, at, 'draft', copied)).toEqual(file.bytes);
    expect(await onServer()).toHaveLength(1);
  });

  it('names no page its readers can’t open, though the template’s table does', async () => {
    const { who, device, choose, page, folderId, spaceId } = await person();
    const secret = await page('Diary');
    const template = await page('{{date}}');
    const file = { name: 'sun.png', mediaType: 'image/png', bytes: utf8('sun') };
    const ref = await pages.uploadAttachment(who.ctx, template, file);
    await pages.editDraft(who.ctx, template, {
      markdown: `![sun](attachment:${ref.id}) [[Diary]]`,
      attachments: [ref],
    });
    // Out of the tree since, so the writer sees it no more, and only the table names it.
    await pages.deleteNode(who.ctx, { spaceId, nodeId: secret.pageId });
    const friend = await personWithVault(t);
    const people = [await invite(who, friend, 'reader')];
    await shareFolder(who.ctx, { spaceId, rootId: folderId, people });
    const { ctx, press } = await device();
    await choose(ctx, template);
    const note = opened(await press());
    expect(note.filesLeft).toBe(false);
    const { payload } = await draftOf(who.ctx, { spaceId, pageId: note.pageId });
    expect(payload.attachments).toHaveLength(1);
    expect(JSON.stringify(payload.extensions)).not.toContain(secret.pageId);
  });

  it('is asked for again once its folder is in the trash, and followed to another space', async () => {
    const { who, device, choose, folderId, spaceId, onServer } = await person();
    const { ctx, press } = await device();
    await choose(ctx);
    const there = await spaces.createSpace(who.ctx, { name: 'Family' });
    const preview = await copies.previewCopy(who.ctx, {
      kind: 'move',
      source: { spaceId, nodeId: folderId },
      destination: { spaceId: there, parentId: null },
    } as never);
    await copies.makeCopy(who.ctx, preview);
    const note = opened(await press());
    expect(note.spaceId).toBe(there);
    expect(await onServer(there)).toHaveLength(1);
    const chosen = accountSettings(ctx).get().dailyNotes;
    if (!chosen?.folderId) throw new Error('Nothing chosen');
    const { folders } = await spaces.loadTree(who.ctx, there);
    const folder = folders.find(({ id }) => id === chosen.folderId);
    await pages.deleteNode(who.ctx, {
      spaceId: there,
      nodeId: chosen.folderId,
      permissionVersion: folder?.permissionVersion ?? 0,
    } as never);
    expect(await press()).toEqual({ kind: 'set-up', why: 'folder-gone' });
  });
});

describe('a note whose request got no answer', () => {
  it.each(['before', 'after'] as const)(
    'is made once when it was lost %s it landed',
    async (cut) => {
      const { device, choose, onServer } = await person();
      const { ctx, net, press } = await device();
      await choose(ctx);
      Object.assign(net, { cut, writes: 'only' });
      const made = opened(await press());
      expect(opened(await press())).toMatchObject({ pageId: made.pageId, made: false });
      net.cut = null;
      expect(await ctx.keptContent?.queue.send(ctx)).toBe('sent');
      expect(opened(await press())).toMatchObject({ pageId: made.pageId, made: false });
      expect(await onServer()).toMatchObject([{ id: made.pageId }]);
    },
  );

  it('is asked for again under its IDs on a device that keeps nothing', async () => {
    const { who, spaceId, device, choose, onServer } = await person();
    const { ctx, net, press } = await device(null);
    await choose(ctx);
    const listing = `/api/spaces/${spaceId}/tree?order=1&restored=1`;
    const before = await (await who.browser.fetch(listing, {})).text();
    Object.assign(net, { cut: 'after', writes: 'only' });
    await expect(press()).rejects.toMatchObject({ code: 'network' });
    net.cut = null;
    // As when the space was listed just before it landed.
    net.tree = before;
    const [listed] = await onServer();
    expect(opened(await press()).pageId).toBe(listed?.id);
    expect(await onServer()).toHaveLength(1);
    // Deleted later, the day's next note is a new one, not that one again.
    net.tree = null;
    expect(opened(await press()).made).toBe(false);
    await pages.deleteNode(who.ctx, { spaceId, nodeId: opened(await press()).pageId });
    const next = opened(await press());
    expect(next.made).toBe(true);
    expect(next.pageId).not.toBe(listed?.id);
  });
});

describe('today’s note offline', () => {
  it('is made here and found again, after an unlock too, and once it was sent', async () => {
    const { device, choose, onServer } = await person();
    const { ctx, net, press, keep, content } = await device();
    await choose(ctx);
    await keep();
    net.cut = 'before';
    const made = opened(await press());
    expect(made.made).toBe(true);
    expect(opened(await press())).toMatchObject({ pageId: made.pageId, made: false });
    expect(await onServer()).toEqual([]);
    // Another tab, or the next unlock, reads the same queue.
    const again = await device(content);
    again.net.cut = 'before';
    expect(opened(await again.press())).toMatchObject({ pageId: made.pageId, made: false });
    net.cut = null;
    expect(await ctx.keptContent?.queue.send(ctx)).toBe('sent');
    // Sent, but not yet in what this device keeps: it says so, making none.
    net.cut = 'before';
    expect(await again.press()).toMatchObject({ kind: 'unsure', why: 'seen' });
    net.cut = null;
    expect(opened(await press())).toMatchObject({ pageId: made.pageId, made: false });
    expect(await onServer()).toHaveLength(1);
  });

  it('isn’t guessed at where a page there isn’t kept, or the server had it just now', async () => {
    const { who, device, choose, page, folderId } = await person();
    const { ctx, net, press, keep } = await device();
    await choose(ctx);
    await keep();
    const made = opened(await press());
    net.cut = 'before';
    // The server had it after this device kept the space.
    expect(await press()).toMatchObject({ kind: 'unsure', why: 'seen' });
    net.cut = null;
    await pages.deleteNode(who.ctx, { spaceId: made.spaceId, nodeId: made.pageId } as never);
    await page('Untitled thoughts', '', folderId);
    await accountSettings(ctx).send();
    const opens = await device();
    await keptOperations.keep(opens.ctx, { scope: 'opened' });
    opens.net.cut = 'before';
    // Opened by nobody here since: it may be today's.
    expect(await opens.press()).toMatchObject({ kind: 'unsure', why: 'not-kept', count: 1 });
    expect(opened(await opens.press({ anyway: { unsure: true } })).made).toBe(true);
  });

  it('is copied from a template this device keeps, with its files and links', async () => {
    const { who, device, choose, page, folderId, spaceId } = await person();
    // In the folder, so whoever opens the note can open it.
    const plan = await page('Plan', '', folderId);
    const gone = await page('Diary');
    const template = await page('{{date}}');
    const file = { name: 'sun.png', mediaType: 'image/png', bytes: utf8('sun') };
    const ref = await pages.uploadAttachment(who.ctx, template, file);
    await pages.editDraft(who.ctx, template, {
      markdown: `{{Mood}} ![sun](attachment:${ref.id}) [[Plan]] [[Diary]]`,
      attachments: [ref],
    });
    // Renamed since, so only the template's table says which page it is.
    await pages.editDraft(who.ctx, plan, { title: 'Roadmap' });
    await pages.deleteNode(who.ctx, { spaceId, nodeId: gone.pageId });
    const friend = await personWithVault(t);
    const people = [await invite(who, friend, 'reader')];
    await shareFolder(who.ctx, { spaceId, rootId: folderId, people });
    const { ctx, net, press, keep } = await device();
    await choose(ctx, template);
    await keep();
    net.cut = 'before';
    expect(await press()).toMatchObject({ kind: 'fill', fields: [{ key: 'mood' }] });
    const note = opened(await press({ asked: { mood: 'Good' } }));
    expect(note).toMatchObject({ made: true, filesLeft: false });
    net.cut = null;
    expect(await ctx.keptContent?.queue.send(ctx)).toBe('sent');
    const at = { spaceId, pageId: note.pageId };
    const { payload } = await draftOf(who.ctx, at);
    const [copied] = payload.attachments;
    if (!copied) throw new Error('No file');
    expect(payload.markdown).toMatch(`Good ![sun](attachment:${copied.id}) `);
    expect([...linkTableOf(payload).values()]).toContain(plan.pageId);
    expect(JSON.stringify(payload.extensions)).not.toContain(gone.pageId);
    expect(await pages.readAttachment(who.ctx, at, 'draft', copied)).toEqual(file.bytes);
  });

  it('names the page picked for a link in a template changed here', async () => {
    const { who, device, choose, page, folderId, spaceId } = await person();
    // Two of one title, in the folder, so whoever opens the note can open them.
    await page('Plan', '', folderId);
    const picked = await page('Plan', '', folderId);
    const template = await page('{{date}}');
    const { ctx, net, writer, press, keep } = await device();
    await choose(ctx, template);
    await keep();
    const { payload, revisionId } = await draftOf(ctx, template);
    net.cut = 'before';
    await writer.draft(template, { seen: null }).save({
      basedOn: revisionId,
      payload: { ...payload, markdown: '[[Plan]]' },
      linkChoices: new Map([['plan', picked.pageId]]),
    });
    const note = opened(await press());
    net.cut = null;
    expect(await ctx.keptContent?.queue.send(ctx)).toBe('sent');
    const made = await draftOf(who.ctx, { spaceId, pageId: note.pageId });
    expect(linkTableOf(made.payload).get('plan')).toBe(picked.pageId);
  });

  it('isn’t made by a choice this device knows is out of date (#1560)', async () => {
    const { device, choose } = await person();
    const { ctx, net, press, keep } = await device();
    await choose(ctx);
    await keep();
    ctx.trust.goByOwn([ctx.identity.public.id]);
    net.cut = 'before';
    // The folder may have been chosen again since, on a full device too.
    expect(await press()).toEqual({ kind: 'unread' });
    expect(await press({ anyway: { unsure: true } })).toEqual({ kind: 'unread' });
    expect(await ctx.keptContent?.queue.entriesNow()).toEqual([]);
    // The server has the choice as it is now.
    net.cut = null;
    expect(opened(await press()).made).toBe(true);
  });

  it('made on two devices that were both offline is offered as two, on both', async () => {
    const { device, choose, onServer } = await person();
    const laptop = await device();
    await choose(laptop.ctx);
    await accountSettings(laptop.ctx).send();
    const phone = await device();
    for (const { net, press, keep } of [laptop, phone]) {
      await keep();
      net.cut = 'before';
      expect(opened(await press()).made).toBe(true);
      net.cut = null;
    }
    for (const { ctx } of [laptop, phone]) {
      expect(await ctx.keptContent?.queue.send(ctx)).toBe('sent');
    }
    const both = await onServer();
    expect(both).toHaveLength(2);
    for (const { press } of [laptop, phone]) {
      const found = await press();
      if (found.kind !== 'choose') throw new Error(found.kind);
      expect(found.pages.map(({ id }) => id).sort()).toEqual(both.map(({ id }) => id).sort());
    }
  });
});
