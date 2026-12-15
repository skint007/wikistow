// Ticking a task while reading on the phone (#1251), as the web's reader
// does (`packages/ui/src/page/reading-changes.tsx`): the queue, the flush,
// the offline path and who may tick are the client's
// (`@wikistow/client/reading-changes`); this is the phone's side of them,
// with no screen, so it runs in Node's tests. Values a plugin block sets
// while reading come with the plugin runtime (#1270).
import type { ClientContext, PagePayload, queueOperations, Region } from '@wikistow/client';
import { noAnswer } from '@wikistow/client/api';
import type { pageOperations } from '@wikistow/client';

type PageRef = pageOperations.PageRef;
import type {
  DeviceTicks,
  Flushed,
  FlushOperations,
  MadeOn,
  ReadingChange,
  ReadingRights,
  ReadingState,
  ReadingWords,
} from '@wikistow/client/reading-changes';
import type { RevisionId } from '@wikistow/contracts';
import type { PagesLibrary } from './pages';
import { filled, type Words } from './words';

/** The client's reading changes, as the library hands them (`device.ts`). */
export type ReadingLibrary = PagesLibrary['reading'];

/** A task's box tapped in the reader, as its script says (`wikistowTasks`). */
export type Tapped = { read: string; offset: number; checked: boolean };

/** What the page shows ticks from: the read it was drawn from, its text, and that text as shown, the changes queued made. */
export type ShownTasks = { mark: string; read: string; shown: string };

/**
 * What a tap on a box comes to: the change it makes, made in the text shown
 * (`madeIn`); refused, with the hint to say; or nothing, for a tap on a page
 * drawn from another read (one drawn again since), whose boxes are sent anew.
 */
export function tapped(
  tap: Tapped,
  tasks: ShownTasks,
  rights: ReadingRights,
  lib: Pick<ReadingLibrary, 'taskAt' | 'taskIndex' | 'madeIn'>,
):
  | { kind: 'change'; change: ReadingChange }
  | { kind: 'refused'; hint: string | null }
  | { kind: 'none' } {
  if (tap.read !== tasks.mark || !Number.isInteger(tap.offset)) return { kind: 'none' };
  // Never the box's word alone: only a task the text read has there, as
  // its items parse it (not a task-shaped line in code a box of the page's
  // own HTML names), as the text shown has it now.
  if (!lib.taskIndex(tasks.read).has(tap.offset)) return { kind: 'none' };
  const task = lib.taskAt(tasks.shown, tap.offset);
  if (!task) return { kind: 'none' };
  if (!rights.allowed) return { kind: 'refused', hint: rights.hint };
  const change: ReadingChange = {
    kind: 'task',
    offset: tap.offset,
    line: task.line,
    checked: tap.checked,
  };
  return { kind: 'change', change: lib.madeIn(change, tasks.shown, tasks.read) };
}

/**
 * Each task's box as `shown` has it, by where its item starts: the items
 * of `read`, the text the page was drawn from, parsed once (`taskIndex`),
 * as ticks move none.
 */
export function boxesOf(
  read: string,
  shown: string,
  lib: Pick<ReadingLibrary, 'taskIndex'>,
): Record<string, boolean> {
  const boxes: Record<string, boolean> = {};
  if (read.length !== shown.length) return boxes;
  for (const item of lib.taskIndex(read).values()) {
    boxes[String(item.offset)] = shown[item.mark] !== ' ';
  }
  return boxes;
}

/**
 * The texts each page showed on this phone as its own ticks were made in
 * it, the last few: a version of the page that is one of them came from
 * those ticks, and keeps the page as drawn (`onlyBoxesDiffer`); one that
 * differs only in its boxes otherwise, as two same-named sections someone
 * swapped, is drawn afresh. Page text, in memory only, and gone with the
 * session (`forgetReading`).
 */
const shownTexts = new Map<string, string[]>();
const SHOWN_KEPT = 8;

/** `text` shown on the page `pageId` as this phone's ticks were made in it. */
export function shownByTicks(pageId: string, text: string): void {
  const texts = (shownTexts.get(pageId) ?? []).filter((each) => each !== text);
  texts.push(text);
  shownTexts.set(pageId, texts.slice(-SHOWN_KEPT));
}

/** Whether the page `pageId` showed `text` as this phone's ticks were made in it. */
export const shownWithTicks = (pageId: string, text: string): boolean =>
  shownTexts.get(pageId)?.includes(text) ?? false;

/** A page's reading queue, as the editor and Cancel need it (`ReadingQueue`). */
export type ShownQueue = Pick<
  InstanceType<ReadingLibrary['ReadingQueue']>,
  'flush' | 'discard' | 'get' | 'subscribe'
>;

/** Every reading queue of each page mounted now, a visit under another included, so the editor saves what waits first. */
const queues = new Map<string, Set<ShownQueue>>();

/** `queue` is one of the page's, mounted; returns its end. */
export function queueShown(pageId: string, queue: ShownQueue): () => void {
  let all = queues.get(pageId);
  if (!all) queues.set(pageId, (all = new Set()));
  all.add(queue);
  return () => {
    all.delete(queue);
    if (all.size === 0 && queues.get(pageId) === all) queues.delete(pageId);
  };
}

/**
 * Once what was ticked on the page `pageId` is saved, or failed to: what
 * waits saved at once, and every flush of the page under way settled, as
 * the editor opens the draft on top of them (#1251).
 */
export async function readingSettled(
  pageId: string,
  reading: Pick<ReadingLibrary, 'pageFlushing'>,
): Promise<void> {
  // What was tried before is never tried again, under the draft the person
  // now edits (`publicationLeft`); what wasn't is tried once, now.
  publicationLeft(pageId);
  await Promise.allSettled([...(queues.get(pageId) ?? [])].map((queue) => queue.flush()));
  for (let flushing = reading.pageFlushing(pageId); flushing;) {
    await flushing;
    const next = reading.pageFlushing(pageId);
    flushing = next === flushing ? undefined : next;
  }
}

// When each change was made, by what it was made on (the object the
// queue keeps with it), and when each page's Publish its ticks queued was
// cancelled: a change made before that Cancel is never saved after it, by
// any queue of the page, so the Publish can't come back (#695).
let clock = 0;
const madeAt = new WeakMap<object, number>();
const cancelledAt = new Map<string, number>();

/** `on`, what a change is made on now, marked with when. */
export function madeNow(on: MadeOn): MadeOn {
  madeAt.set(on, ++clock);
  return on;
}

/** The Publish ticks queued for `pageId` is cancelled: what was ticked before is not saved. */
export function ticksCancelled(pageId: string): void {
  cancelledAt.set(pageId, ++clock);
}

/** Whether a change made on `on` was made before the page's Publish was cancelled. */
const beforeCancel = (pageId: string, on: MadeOn | null) =>
  on !== null && (madeAt.get(on) ?? 0) <= (cancelledAt.get(pageId) ?? 0);

// When each page last left the publication for its draft or editor, and
// the changes a flush has tried: one tried before that, as one whose save
// failed, is never tried again after it, by any queue of the page, so it
// can't go in under the draft the person edits since (the web's
// `failedBeforeDraft`). One not tried yet is tried once, as the page is
// left. Nothing is discarded from a queue, so a tick made after is never
// lost with it.
const leftAt = new Map<string, number>();
const tried = new WeakSet<object>();

/** The page `pageId` left the publication, for its draft or editor. */
export function publicationLeft(pageId: string): void {
  leftAt.set(pageId, ++clock);
}

/** Whether a change made on `on` was tried before the page last left the publication. */
const triedBeforeLeaving = (pageId: string, on: MadeOn | null) =>
  on !== null && tried.has(on) && (madeAt.get(on) ?? 0) <= (leftAt.get(pageId) ?? 0);

/** The texts kept for ticks gone, as the session ends: what each page showed, and the parsed tasks. */
export function forgetReading(reading: Pick<ReadingLibrary, 'forgetTaskItems'>): void {
  shownTexts.clear();
  cancelledAt.clear();
  leftAt.clear();
  reading.forgetTaskItems();
}

/** What a tick can wait for: offline it waits on the phone, but not behind another change waiting there (#695). */
export function tickAvailable(waiting: boolean, words: Words): ReadingRights {
  return waiting ? { allowed: false, hint: words.reading.sendsFirst } : { allowed: true };
}

/** Each reason a tick can't be made, in the phone's words. */
export const rightsHint =
  (words: Words) =>
  (key: Parameters<Parameters<ReadingLibrary['readingRights']>[0]['hint']>[0]): string =>
    ({
      copy: words.reading.hintCopy,
      older: words.reading.hintOlder,
      pinned: words.reading.hintPinned,
      cantPublish: words.reading.hintCantPublish,
      publicLink: words.reading.hintPublicLink,
      draftChanges: words.reading.hintDraftChanges,
      draftRestored: words.reading.hintDraftRestored,
    })[key];

/** What the changes say, in the phone's words. */
export const readingWords = (words: Words): ReadingWords => ({
  cantChange: (key, reason) => filled(words.reading.cantChange, { key, reason }),
  noDraft: () => words.reading.noDraft,
});

/** What the queue says on the page, as the web's (`readingNotices`) says it. */
export function readingNotices(
  { changes, saving, last, error, before }: ReadingState,
  offline: boolean,
  words: Words,
  reason: (error: unknown) => string,
): string[] {
  const said = words.reading;
  const failed = (error: unknown) => filled(said.failed, { reason: reason(error) });
  const settled = (flushed: Flushed | null) => [
    ...(flushed?.outcome === 'in-draft'
      ? [flushed.publicLink ? said.inDraftPublicLink : said.inDraft]
      : []),
    ...(flushed?.dropped ?? []).map(({ reason }) => filled(said.leftOut, { reason })),
  ];
  const notices: string[] = [];
  if (error !== null) notices.push(failed(error));
  else if (saving || changes.length > 0) notices.push(offline ? said.savingHere : said.publishing);
  else if (last?.outcome === 'published') notices.push(said.published);
  if (!saving) notices.push(...settled(last));
  // A flush from before this visit's, after what this visit's says, each thing once.
  if (before) {
    if (before.error !== null) notices.push(failed(before.error));
    else if (before.last?.outcome === 'published') notices.push(said.published);
    notices.push(...settled(before.last));
  }
  return [...new Set(notices)];
}

/** What a flush of the page goes through: the server, the phone's queue, and the page shown again. */
export type FlushSteps = {
  ctx: ClientContext;
  page: PageRef;
  /** The page's name, for the publish of what was ticked offline. */
  title: () => string;
  library: Pick<
    PagesLibrary,
    'loadPage' | 'openRevisionOf' | 'saveDraft' | 'publishPage' | 'publicLinks' | 'editing'
  >;
  reading: ReadingLibrary;
  /** Online, and the session confirmed (`live`). */
  online: () => boolean;
  /** The page's heads as the screen last loaded them. */
  heads: DeviceTicks['heads'];
  words: Words;
  /** The page loaded again, its new version shown: a flush settles only once it has, so its changes never leave the page meanwhile. */
  refreshed: () => Promise<unknown>;
};

/**
 * The page's flush, as the web's (`useReadingQueue`): on the phone where it
 * goes there (offline, or while a change waits; `ticksOnDevice`), else to
 * the server (`flushChanges`), and on the phone after all where the server
 * didn't answer before anything was sent. However it went, the page is
 * loaded again before it settles.
 */
export function flushOf(steps: FlushSteps) {
  const { ctx, page, library, reading, words } = steps;
  const said = readingWords(words);
  // The drafts a flush opened, by revision, for saving on top of one.
  const opened = new Map<string, { payload: PagePayload; region: Region }>();
  // Whether this flush sent a save or a publish, which may have landed without an answer.
  let wrote = false;
  const operations: FlushOperations = {
    heads: async () => (await library.loadPage(ctx, page.pageId)).heads,
    openDraft: async (revisionId) => {
      const draft = await library.openRevisionOf(ctx, page, 'draft', revisionId as RevisionId, {
        fresh: true,
      });
      if (draft.opened.kind !== 'current') throw new Error(words.reading.noDraft);
      const payload = library.editing.revisePayload(draft.opened, {});
      opened.set(revisionId, { payload, region: draft.region });
      return payload.markdown;
    },
    saveDraft: async (basedOn, markdown) => {
      const draft = opened.get(basedOn);
      if (!draft) throw new Error(words.reading.noDraft);
      wrote = true;
      const written = await library.saveDraft(ctx, {
        page,
        basedOn: basedOn as RevisionId,
        basedOnRegion: draft.region,
        payload: { ...draft.payload, markdown },
      });
      return written.revisionId;
    },
    publish: async ({ draftHead, publishedHead }, change) => {
      wrote = true;
      const written = await library.publishPage(ctx, page, {
        expected: {
          draftHead: draftHead as RevisionId,
          publishedHead: publishedHead as RevisionId | null,
        },
        change,
      });
      reading.ownPublications(page.pageId).set(publishedHead, written.revisionId);
      return written.revisionId;
    },
    publicLink: async () =>
      (await library.publicLinks(ctx, page.spaceId)).some((link) => link.pageId === page.pageId),
  };
  const device = (
    changes: readonly ReadingChange[],
    on: readonly (MadeOn | null)[],
    unanswered = false,
  ) =>
    reading.ticksOnDevice(
      {
        page,
        title: steps.title,
        queue: ctx.keptContent?.queue as queueOperations.OfflineQueue | undefined,
        online: steps.online,
        heads: steps.heads,
        openDraft: (head) => library.openRevisionOf(ctx, page, 'draft', head),
        // The page loads again once the flush settles, from the queue as it is then.
        queueChanged: async () => {},
        words: {
          ...said,
          elsewhere: () => words.reading.leftOutElsewhere,
          waiting: () => words.reading.leftOutWaiting,
          noPublication: () => words.reading.noPublication,
        },
      },
      changes,
      on,
      unanswered,
    );
  return async (given: readonly ReadingChange[], madeOn: readonly (MadeOn | null)[]) => {
    try {
      // Those made before the page's Publish was cancelled go, unsaved.
      // Those tried already before the page was left for its draft too.
      const kept = given.flatMap((change, at) => {
        const made = madeOn[at] ?? null;
        return beforeCancel(page.pageId, made) || triedBeforeLeaving(page.pageId, made)
          ? []
          : [{ change, on: made }];
      });
      for (const { on } of kept) if (on) tried.add(on);
      if (kept.length === 0) return { outcome: 'unchanged' as const, dropped: [] };
      const changes = kept.map((each) => each.change);
      const on = kept.map((each) => each.on);
      const here = await device(changes, on);
      if (here) return here;
      wrote = false;
      opened.clear();
      try {
        return await reading.flushChanges(operations, changes, said);
      } catch (error) {
        // The first changes after the connection dropped, before the app
        // knew: kept on the phone, as offline, if nothing was sent that may
        // have landed (#700).
        const kept =
          noAnswer(error) && !wrote ? await device(changes, on, true).catch(() => null) : null;
        if (kept) return kept;
        throw error;
      } finally {
        opened.clear();
      }
    } finally {
      await steps.refreshed().catch(() => {});
    }
  };
}

/**
 * What was ticked offline, waiting on the phone as the page's draft with
 * the publish its ticks queued (#695): its text, shown over the publication
 * it was ticked on, and its version, which more ticks go on top of; null
 * where anything else waits, or the draft holds more than ticks. As the
 * web's page reads it (`ticksOnly`).
 */
export async function ticksWaiting(
  ctx: ClientContext,
  page: PageRef,
  library: Pick<PagesLibrary, 'openRevisionOf' | 'editing'>,
  reading: Pick<ReadingLibrary, 'onlyTicked'>,
): Promise<{ markdown: string; version: number } | null> {
  const queue = ctx.keptContent?.queue;
  if (!queue) return null;
  const waiting = await queue.waiting(page.pageId).catch(() => null);
  if (!waiting) return null;
  const change = waiting.find((each) => each.kind === 'page');
  const publish = waiting.find((each) => each.kind === 'publish');
  if (change?.kind !== 'page' || publish?.kind !== 'publish') return null;
  if (!change.basedOn || change.newPage || change.failure) return null;
  // Queued by ticks, not by the person's own Publish, of the draft as it is (#700).
  if (!publish.publishedOn || publish.draft?.version !== change.version || publish.failure)
    return null;
  if (waiting.some((each) => each !== change && each !== publish)) return null;
  const base = await library.openRevisionOf(ctx, page, 'draft', change.basedOn).catch(() => null);
  if (base?.opened.kind !== 'current') return null;
  const based = library.editing.revisePayload(base.opened, {});
  return reading.onlyTicked(based, change.payload)
    ? { markdown: change.payload.markdown, version: change.version }
    : null;
}
