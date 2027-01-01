// Today's note (#1734): found in the folder the person chose, or made there.
// The one rule for the web, the desktop and the phone (`todaysNote`), which
// never makes a second note for a day by accident: it looks at the space as
// it is now, with what waits on this device, one press at a time across the
// app's tabs, and where it can't tell, it says so and makes nothing.
import type { FolderId, PageId, RevisionId, SpaceId } from '@wikistow/contracts';
import type { DailyNotes } from '../account-settings.ts';
import { ApiError, noAnswer, outcomeUnknown } from '../api/client.ts';
import { COVER_NAMESPACE, coverLeftBehind, reviseCover } from '../cover.ts';
import { canAddPages, dayTitle, notesFor } from '../daily-notes.ts';
import { CryptoError } from '../errors.ts';
import { newId, PageId as PageIdSchema, RevisionId as RevisionIdSchema } from '../ids.ts';
import { LINKS_NAMESPACE, linkTableOf, tableOf } from '../link-table.ts';
import { newPayload, type AttachmentRef, type PagePayload } from '../payload.ts';
import { OWNER_REGION, type Region } from '../regions.ts';
import { openAttachment } from '../revision.ts';
import { fillTemplate, templateFields, type TemplateField } from '../templates.ts';
import { accountSettings } from './account-settings.ts';
import { keptPageNow, keptTree, NotKept } from './kept.ts';
import { movedTo, type MovedPlace } from './moved.ts';
import {
  attachmentTarget,
  downloadBlob,
  loadPage,
  openRevisionOf,
  readAttachment,
} from './pages.ts';
import type { PageWriter } from './page-writer.ts';
import { asPicked, withQueued } from './queue.ts';
import { readNewerContacts, type ClientContext } from './session.ts';
import { loadTree } from './spaces.ts';

type Tree = Awaited<ReturnType<typeof loadTree>>;
/** A page of the folder, as the tree lists it. */
export type DailyPage = Pick<
  Tree['pages'][number],
  'id' | 'parentId' | 'draftHead' | 'publishedHead' | 'draftChanges'
> & { title: string | null };

/** Why the folder is asked for: never chosen, or what was chosen can't be used any more. */
export type SetUpWhy = 'first' | 'folder-gone' | 'read-only' | 'template-gone';

/**
 * Why it can't be told whether today's note is there: pages in the folder
 * that don't open here (`unreadable`), or that this device doesn't keep,
 * offline (`not-kept`), changes made offline that can't be read for now
 * (`waiting`), or a note this session had, which what this device keeps
 * doesn't list, as one sent just before going offline (`seen`).
 */
export type UnsureWhy = 'unreadable' | 'not-kept' | 'waiting' | 'seen';

export type TodaysNote =
  /** Today's: found, or made now. `filesLeft`: made, without all of its template's files. */
  | {
      kind: 'open';
      day: string;
      spaceId: SpaceId;
      pageId: PageId;
      made: boolean;
      filesLeft: boolean;
    }
  /** The day has more than one: the person picks. Nothing drops or merges one. */
  | { kind: 'choose'; day: string; spaceId: SpaceId; pages: DailyPage[] }
  /** Ask where daily notes go. */
  | { kind: 'set-up'; why: SetUpWhy }
  /** The template asks for values: ask, then call again with `asked`. */
  | { kind: 'fill'; day: string; fields: TemplateField[] }
  /** One may be there already: made only once the person says so (`anyway.unsure`). */
  | { kind: 'unsure'; day: string; why: UnsureWhy; count: number }
  /** The template can't be copied now: made without it only once the person says so (`anyway.empty`). */
  | { kind: 'no-template'; day: string; why: 'unread' | 'newer' | 'empty' }
  /** The folder couldn't be looked at: no answer, and not on this device. */
  | { kind: 'unread' };

/** The space with the folder in it, as looked at for one press. */
export type Looked =
  | {
      kind: 'tree';
      tree: Pick<Tree, 'space' | 'shares' | 'folders'> & { pages: DailyPage[] };
      /** From the server just now, not what this device last kept. */
      fromServer: boolean;
      /** The folder is on its way to the trash from this device. */
      trashedHere: boolean;
      /** The changes waiting on this device can't be read for now. */
      waitingUnread: boolean;
      /** This session had the day's note, and what this device keeps doesn't say where it is now. */
      seen: boolean;
    }
  /** The server has no such space for this person. */
  | { kind: 'gone' }
  | { kind: 'unread' };

/** The template as read, its files with it, so nothing is made that can't be finished for want of them. */
export type TemplateRead =
  | {
      kind: 'read';
      payload: PagePayload;
      /** The region its link table was worked out for. */
      region: Region;
      files: () => Promise<Map<string, Uint8Array> | null>;
    }
  | { kind: 'gone' }
  | { kind: 'no-template'; why: 'unread' | 'newer' | 'empty' };

/** What `todaysNote` reads and makes things through (`dailyNotesSource`). */
export type DailyNotesSource = {
  /**
   * `work` with no other press, in any tab of the app, looking or making
   * meanwhile. `still` says whether it holds the turn yet, where another tab
   * may take it from one that stalled, as in a browser without Web Locks.
   */
  turn<T>(work: (still?: () => Promise<boolean>) => Promise<T>): Promise<T>;
  /** The choice as the account has it now, or null for none; `'unread'` if that can't be told yet. */
  choice(): Promise<DailyNotes | null | 'unread'>;
  choose(dailyNotes: DailyNotes): Promise<void>;
  look(place: { spaceId: SpaceId; folderId: FolderId | null; day: string }): Promise<Looked>;
  /** Where a move took a page or folder: null for nowhere, `'unread'` with no answer. */
  moved(old: { spaceId: SpaceId; nodeId: string }): Promise<MovedPlace | null | 'unread'>;
  template(template: { spaceId: SpaceId; pageId: PageId }): Promise<TemplateRead>;
  make(note: NewNote): Promise<{ pageId: PageId; filesLeft: boolean }>;
  /** The person's name, for `{{me}}`. */
  me: string;
};

export type NewNote = {
  spaceId: SpaceId;
  folderId: FolderId | null;
  day: string;
  markdown: string;
  /**
   * The template's extensions and files, for one made from a template, and
   * the pages the space was seen to list, the only ones its links may name.
   */
  from: {
    payload: PagePayload;
    region: Region;
    files: ReadonlyMap<string, Uint8Array>;
    pages: ReadonlySet<string>;
  } | null;
};

export type TodaysNoteAsked = {
  /** When it was pressed: the note is that day's, however long a question stays open. */
  now: Date;
  /** The values of the template's fields, by key, once the person filled them in. */
  asked?: Readonly<Record<string, string>>;
  /** What the person said to go ahead with, once told. */
  anyway?: { unsure?: boolean; empty?: boolean };
};

// A folder moved time and again while this looks for it: given up as unread.
const MOVES = 4;

/**
 * Today's note, opened or made, or what to ask first (`TodaysNote`). A
 * question's answer comes back here, which looks again from the start: a
 * note made meanwhile, as in another tab, is opened, never made again.
 */
export function todaysNote(
  source: DailyNotesSource,
  { now, asked, anyway = {} }: TodaysNoteAsked,
): Promise<TodaysNote> {
  const day = dayTitle(now);
  return source.turn(async (still) => {
    for (let move = 0; move < MOVES; move++) {
      const choice = await source.choice();
      if (choice === 'unread') return { kind: 'unread' };
      if (!choice) return { kind: 'set-up', why: 'first' };
      const { spaceId, folderId } = choice;

      const looked = await source.look({ spaceId, folderId, day });
      if (looked.kind === 'unread') return looked;
      const there =
        looked.kind === 'tree' &&
        (folderId === null
          ? looked.tree.space !== null
          : looked.tree.folders.some((folder) => folder.id === folderId));
      if (looked.kind === 'gone' || !there) {
        if (looked.kind === 'tree' && looked.trashedHere) {
          return { kind: 'set-up', why: 'folder-gone' };
        }
        // What this device kept says nothing of a folder it doesn't list.
        if (looked.kind === 'tree' && !looked.fromServer) return { kind: 'unread' };
        const place = folderId === null ? null : await source.moved({ spaceId, nodeId: folderId });
        if (place === 'unread') return { kind: 'unread' };
        if (place?.kind !== 'folder') return { kind: 'set-up', why: 'folder-gone' };
        await source.choose({ ...choice, spaceId: place.spaceId, folderId: place.nodeId });
        continue;
      }

      const { tree } = looked;
      const [note, ...others] = notesFor(tree.pages, folderId, day);
      if (note && others.length > 0) {
        return { kind: 'choose', day, spaceId, pages: [note, ...others] };
      }
      if (note) {
        return { kind: 'open', day, spaceId, pageId: note.id, made: false, filesLeft: false };
      }
      if (!canAddPages(tree, folderId)) return { kind: 'set-up', why: 'read-only' };
      if (!anyway.unsure) {
        const unnamed = tree.pages.filter(
          (page) => page.parentId === folderId && page.title === null,
        ).length;
        if (looked.waitingUnread) return { kind: 'unsure', day, why: 'waiting', count: 0 };
        if (looked.seen) return { kind: 'unsure', day, why: 'seen', count: 0 };
        if (unnamed > 0) {
          const why = looked.fromServer ? 'unreadable' : 'not-kept';
          return { kind: 'unsure', day, why, count: unnamed };
        }
      }

      let markdown = '';
      let from: NewNote['from'] = null;
      if (choice.template && !anyway.empty) {
        const template = await source.template(choice.template);
        if (template.kind === 'gone') {
          const { spaceId: was, pageId } = choice.template;
          const place = await source.moved({ spaceId: was, nodeId: pageId });
          if (place === 'unread') return { kind: 'no-template', day, why: 'unread' };
          if (place?.kind !== 'page') return { kind: 'set-up', why: 'template-gone' };
          const moved = { spaceId: place.spaceId, pageId: place.nodeId };
          await source.choose({ ...choice, template: moved });
          continue;
        }
        if (template.kind === 'no-template') return { ...template, day };
        const { payload, region } = template;
        const fields = templateFields(payload.markdown);
        if (fields.length > 0 && !asked) return { kind: 'fill', day, fields };
        const files = await template.files();
        if (!files) return { kind: 'no-template', day, why: 'unread' };
        const values = { title: day, me: source.me, now, asked: asked ?? {} };
        markdown = fillTemplate(payload.markdown, values);
        from = { payload, region, files, pages: new Set(tree.pages.map((page) => page.id)) };
      }
      // Stalled meanwhile, as in a frozen tab: another may have made it since.
      if (still && !(await still())) return { kind: 'unread' };
      const made = await source.make({ spaceId, folderId, day, markdown, from });
      return { kind: 'open', day, spaceId, made: true, ...made };
    }
    return { kind: 'unread' };
  });
}

/** What a session remembers of the notes it made and found, by where and day (`noteKey`). */
type Remembered = {
  /** The IDs a note was asked for under by a request that may have made it. */
  unanswered: Map<string, { pageId: PageId; revisionId: RevisionId }>;
  /**
   * The note as last found or made. Sent, it is no longer in the queue, and
   * for a moment not in what this device keeps of the space either.
   */
  seen: Map<string, PageId>;
};
const remembered = new WeakMap<ClientContext['contacts'], Remembered>();
const rememberedBy = ({ contacts }: ClientContext): Remembered => {
  const found = remembered.get(contacts) ?? { unanswered: new Map(), seen: new Map() };
  remembered.set(contacts, found);
  return found;
};
const noteKey = (spaceId: SpaceId, folderId: FolderId | null, day: string) =>
  `${spaceId}/${folderId ?? ''}/${day}`;

/** Whether the server says there is no such thing for this person. */
const refused = (error: unknown) =>
  error instanceof ApiError && (error.code === 'not-found' || error.code === 'forbidden');

/** How long to wait for what waits on this device to be read, as just after an unlock. */
const READY_MS = 5_000;

/** `todaysNote`'s source for a person's own session. */
export function dailyNotesSource(
  ctx: ClientContext,
  {
    writer,
    isOnline,
    turn,
    me,
  }: Pick<DailyNotesSource, 'turn' | 'me'> & { writer: PageWriter; isOnline: () => boolean },
): DailyNotesSource {
  const queue = ctx.keptContent?.queue ?? null;
  const { unanswered, seen } = rememberedBy(ctx);

  return {
    turn,
    me,

    async choice() {
      const settings = accountSettings(ctx);
      const ready = await new Promise<boolean>((resolve) => {
        if (settings.get().ready) return resolve(true);
        const done = (answer: boolean) => {
          clearTimeout(timer);
          stop();
          resolve(answer);
        };
        const stop = settings.subscribe(() => settings.get().ready && done(true));
        const timer = setTimeout(() => done(false), READY_MS);
      });
      if (!ready) return 'unread';
      // Chosen on another device since this session read the record: never
      // asked for again, nor made in the folder before it.
      let asked = false;
      if (isOnline()) {
        try {
          const newer = await readNewerContacts(ctx);
          if (newer) settings.observe(newer);
          asked = true;
        } catch (error) {
          if (!noAnswer(error)) throw error;
        }
      }
      // From a record this device knows is out of date (#1560): the folder
      // may have been chosen again since, and hold the day's note.
      if (!asked && ctx.trust.byOwnOnly) return 'unread';
      return settings.get().dailyNotes;
    },

    choose: (dailyNotes) => accountSettings(ctx).change({ kind: 'daily-notes', dailyNotes }),

    async look({ spaceId, folderId, day }) {
      const key = noteKey(spaceId, folderId, day);
      // The queue first, and strictly: a note that lands meanwhile is then
      // in it, in the tree, or in both, never in neither.
      const entries = queue ? await queue.entriesNow() : [];
      const waitingUnread = ctx.heldChanges !== undefined && (await ctx.heldChanges.count()) > 0;
      let tree: Tree | null = null;
      if (isOnline()) {
        try {
          tree = await loadTree(ctx, spaceId);
        } catch (error) {
          if (refused(error)) return { kind: 'gone' };
          if (!noAnswer(error)) throw error;
        }
      }
      const fromServer = tree !== null;
      try {
        tree ??= await wholeKeptTree(ctx, spaceId);
      } catch (error) {
        if (error instanceof NotKept) return { kind: 'unread' };
        throw error;
      }
      const lists = ({ folders }: Tree) => folders.some((folder) => folder.id === folderId);
      const shown = withQueued((await ctx.heldChanges?.shown(tree)) ?? tree, spaceId, entries);
      const drafts = new Map(
        entries.flatMap((entry) =>
          entry.kind === 'page' ? [[entry.id, entry.payload.title]] : [],
        ),
      );
      // A draft waiting here names its page, also where its version isn't kept.
      const pages = shown.pages.map((page): DailyPage => ({
        ...page,
        title: page.title ?? drafts.get(page.id) ?? null,
      }));
      const [note] = notesFor(pages, folderId, day);
      if (note) {
        seen.set(key, note.id);
        // It landed: gone later, the day's next note is another.
        unanswered.delete(key);
      }
      // The server's word: it is gone, renamed or somewhere else.
      else if (fromServer) seen.delete(key);
      const before = seen.get(key);
      const known = new Set<string | undefined>([
        ...tree.pages.map((page) => page.id),
        ...entries.flatMap((entry) => (entry.kind === 'delete' ? [entry.id] : [])),
      ]);
      return {
        kind: 'tree',
        tree: { ...shown, pages },
        seen: !note && before !== undefined && !known.has(before),
        fromServer,
        trashedHere: lists(tree) && !lists(shown),
        waitingUnread,
      };
    },

    async moved(old) {
      if (!isOnline()) return 'unread';
      try {
        return await movedTo(ctx, old);
      } catch (error) {
        if (noAnswer(error)) return 'unread';
        throw error;
      }
    },

    template: (template) => readTemplate(ctx, template, isOnline),

    async make({ spaceId, folderId, day, markdown, from }) {
      const key = noteKey(spaceId, folderId, day);
      // One whose request got no answer goes again under its IDs, so it is
      // refused as `duplicate` if it was made after all.
      const before = unanswered.get(key);
      const ids = before ?? { pageId: newId(PageIdSchema), revisionId: newId(RevisionIdSchema) };
      const cover = from?.payload.extensions[COVER_NAMESPACE];
      const covered = cover === undefined ? {} : { [COVER_NAMESPACE]: cover };
      // The template's link table, so a link still names a page renamed since,
      // but only pages seen here: a save keeps an entry for one that isn't
      // where it takes the table for the page's own (`writeLinks`). Each save
      // then lets go of what the note's readers can't open.
      const table = from ? [...linkTableOf(from.payload)] : [];
      const seenHere = table.filter(([, id]) => from?.pages.has(id));
      const linked = seenHere.length === 0 ? {} : { [LINKS_NAMESPACE]: tableOf(seenHere) };
      const files = from?.payload.attachments ?? [];
      // Its files need the page, so it is made without them first.
      const bare =
        files.length > 0 && cover !== undefined
          ? reviseCover(covered, coverLeftBehind(covered, new Set()))
          : covered;
      let made: Awaited<ReturnType<PageWriter['newPageDraft']>>;
      try {
        made = await writer.newPageDraft({
          spaceId,
          parentId: folderId,
          title: day,
          markdown,
          extensions: { ...linked, ...bare },
          ids: { ...ids, sent: before !== undefined },
        });
        unanswered.delete(key);
        seen.set(key, made.pageId);
      } catch (error) {
        if (before && error instanceof ApiError && error.code === 'duplicate') {
          unanswered.delete(key);
          seen.set(key, ids.pageId);
          return { pageId: ids.pageId, filesLeft: files.length > 0 };
        }
        if (outcomeUnknown(error)) unanswered.set(key, ids);
        else if (!before) unanswered.delete(key);
        throw error;
      }
      const { pageId, revisionId, version } = made;
      if (!from || files.length === 0) return { pageId, filesLeft: false };
      const page = { spaceId, pageId };
      const attached: AttachmentRef[] = [];
      try {
        // Each file gets an ID of its own here, which takes the place of the
        // template's wherever the text and the cover name it.
        let text = JSON.stringify({ markdown, covered });
        for (const { id, name, mediaType } of files) {
          const bytes = from.files.get(id);
          if (!bytes) throw new Error('A file of the template is missing');
          const ref = await writer.attach(page, { name, mediaType, bytes });
          attached.push(ref);
          text = text.replaceAll(id, ref.id);
        }
        const own = JSON.parse(text) as { markdown: string; covered: PagePayload['extensions'] };
        const payload = newPayload({
          title: day,
          markdown: own.markdown,
          extensions: { ...linked, ...own.covered },
        });
        await writer.draft(page, { seen: version }).save({
          basedOn: revisionId,
          payload: { ...payload, attachments: attached },
          tableRegion: from.region,
          asBased: true,
        });
        return { pageId, filesLeft: false };
      } catch {
        // The note is made, and stays: said, not made again.
        await writer.letGo(attached).catch(() => {});
        return { pageId, filesLeft: true };
      }
    },
  };
}

/**
 * A space's tree as last kept (`keptTree`), with the pages whose version
 * this device doesn't keep listed too: named where this session opened that
 * version, else with no title, as one of them may be the note looked for.
 */
async function wholeKeptTree(ctx: ClientContext, spaceId: SpaceId): Promise<Tree> {
  const tree = await keptTree(ctx, spaceId);
  const named = new Set(tree.pages.map((page) => page.id));
  const listed = ctx.keptContent?.space(spaceId)?.tree.pages ?? [];
  const unlabelled = { title: null, emoji: null, icon: null, symbol: null, region: null };
  const others: Tree['pages'] = listed
    .filter((page) => !named.has(page.id))
    .map((page) => {
      const revisionId = page.draftHead ?? page.publishedHead;
      const audience = page.draftHead === null ? 'published' : 'draft';
      const held =
        revisionId && ctx.revisions.get({ spaceId, pageId: page.id, audience, revisionId });
      return held?.opened.kind === 'current'
        ? { ...page, ...unlabelled, title: held.opened.payload.title, region: held.region }
        : { ...page, ...unlabelled };
    });
  return { ...tree, pages: [...tree.pages, ...others] };
}

/** Not kept, no answer, not there, or one this app won't open. */
const cantRead = (error: unknown) =>
  error instanceof NotKept || error instanceof CryptoError || noAnswer(error) || refused(error);

/** The template as this person sees it now: as changed on this device, its draft, or its publication. */
async function readTemplate(
  ctx: ClientContext,
  page: { spaceId: SpaceId; pageId: PageId },
  isOnline: () => boolean,
): Promise<TemplateRead> {
  const { spaceId, pageId } = page;
  const queue = ctx.keptContent?.queue ?? null;
  const waiting = (await queue?.waitingNow(pageId)) ?? [];
  if (waiting.some((entry) => entry.kind === 'delete' && !entry.failure)) return { kind: 'gone' };
  const readAll =
    (payload: PagePayload, read: (ref: AttachmentRef) => Promise<Uint8Array>) => async () => {
      try {
        const files = new Map<string, Uint8Array>();
        for (const ref of payload.attachments) files.set(ref.id, await read(ref));
        return files;
      } catch (error) {
        if (cantRead(error)) return null;
        throw error;
      }
    };
  const change = waiting.find((entry) => entry.kind === 'page');
  if (change?.kind === 'page') {
    // With the pages picked for its links, so the note's name the same (#1301).
    const payload = asPicked(change);
    const target = attachmentTarget(ctx, page, 'draft');
    const files = readAll(payload, async (ref) => {
      const blob = (await queue?.blob(ref.blobHash)) ?? (await downloadBlob(ctx, ref.blobHash));
      return openAttachment({ target, ref, blob });
    });
    return { kind: 'read', payload, region: change.region ?? OWNER_REGION, files };
  }
  try {
    let info: Awaited<ReturnType<typeof loadPage>> | null = null;
    if (isOnline()) {
      try {
        info = await loadPage(ctx, pageId);
      } catch (error) {
        if (refused(error)) return { kind: 'gone' };
        if (!noAnswer(error)) throw error;
      }
    }
    const { heads } = info ?? (await keptPageNow(ctx, pageId));
    const head = heads.draftHead ?? heads.publishedHead;
    if (!head) return { kind: 'no-template', why: 'empty' };
    const audience = heads.draftHead ? 'draft' : 'published';
    const { opened, region } = await openRevisionOf(ctx, page, audience, head);
    if (opened.kind !== 'current') return { kind: 'no-template', why: 'newer' };
    const { payload } = opened;
    const files = readAll(payload, (ref) => readAttachment(ctx, page, audience, ref));
    return { kind: 'read', payload, region, files };
  } catch (error) {
    if (cantRead(error)) return { kind: 'no-template', why: 'unread' };
    throw error;
  }
}
