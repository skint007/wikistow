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
type Queue = queueOperations.OfflineQueue;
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
export type Tapped = {
  read: string;
  offset: number;
  checked: boolean;
  /** The load of the page the boxes shown were sent from (`asked`), 0 if unsaid. */
  at?: number;
};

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

/** The texts kept for ticks gone, as the session ends: what each page showed, and the parsed tasks. */
export function forgetReading(reading: Pick<ReadingLibrary, 'forgetTaskItems'>): void {
  shownTexts.clear();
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
 * didn't answer: a save, or a publish, sent waits there under the ID it was
 * sent with, so one that landed is taken as saved or published, never as
 * someone else's, and ticks made since go on top (#1910, #1913).
 * However it went, the page is loaded again before it settles.
 */
export function flushOf(steps: FlushSteps) {
  const { ctx, page, library, reading, words } = steps;
  const said = readingWords(words);
  // The drafts a flush opened, by revision, for saving on top of one.
  const opened = new Map<string, { payload: PagePayload; region: Region }>();
  // Whether this flush sent a save or a publish, which may have landed without an answer.
  let wrote = false;
  // The page's heads and the changes' own text, as this flush read them.
  let found: Awaited<ReturnType<FlushOperations['heads']>> | null = null;
  // Keeps on the phone what is left of the flush, given no answer from here
  // on: its save under the ID it was sent with, landed or not, and its
  // publish to follow, so ticks made since go on top; or, once that was sent
  // too, the publish alone, under its own.
  let keep: ((queue: Queue) => Promise<void>) | null = null;
  const operations: FlushOperations = {
    heads: async () => {
      // Read again only where what was sent was refused: nothing of it landed.
      keep = null;
      wrote = false;
      return (found = (await library.loadPage(ctx, page.pageId)).heads);
    },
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
      // Its publish would be refused, with the draft saved already.
      await ctx.heldChanges?.refuse([page.pageId]);
      wrote = true;
      const payload = { ...draft.payload, markdown };
      const revisionId = library.editing.newRevisionId();
      // Published after only where the draft had no changes of its own
      // (`flushChanges`): nothing is kept of one that had, which someone
      // changed since the page was shown.
      const publishedOn = found?.draftChanges ? null : (found?.publishedHead as RevisionId | null);
      keep = publishedOn
        ? async (queue) => {
            const saved = await queue.saveTicked(
              {
                page,
                basedOn: basedOn as RevisionId,
                region: draft.region,
                payload,
                seen: null,
                revisionId,
              },
              {
                page,
                title: steps.title(),
                draftHead: basedOn as RevisionId,
                publishedOn,
                change: reading.summarizeChange(draft.payload.markdown, markdown),
              },
            );
            // Ticks made before the page shows it go on top of it.
            reading.ownSaves(page.pageId).set(null, saved);
          }
        : null;
      const written = await library.saveDraft(ctx, {
        page,
        basedOn: basedOn as RevisionId,
        basedOnRegion: draft.region,
        payload,
        revisionId,
      });
      return written.revisionId;
    },
    publish: async ({ draftHead, publishedHead }, change) => {
      wrote = true;
      const revisionId = library.editing.newRevisionId();
      const written = await library.publishPage(ctx, page, {
        expected: {
          draftHead: draftHead as RevisionId,
          publishedHead: publishedHead as RevisionId | null,
        },
        change,
        revisionId,
        sending: async () => {
          keep = publishedHead
            ? async (queue) => {
                await queue.publish({
                  page,
                  title: steps.title(),
                  draftHead: draftHead as RevisionId,
                  publishedOn: publishedHead as RevisionId,
                  change,
                  revisionId,
                });
                // Landed, it is what the page's ticks made of the one before.
                reading.ownPublications(page.pageId).set(publishedHead, revisionId);
              }
            : null;
        },
      });
      reading.ownPublications(page.pageId).set(publishedHead, written.revisionId);
      return written.revisionId;
    },
    publicLink: async () =>
      (await library.publicLinks(ctx, page.spaceId)).some((link) => link.pageId === page.pageId),
  };
  const queue = ctx.keptContent?.queue as Queue | undefined;
  const device = (
    changes: readonly ReadingChange[],
    on: readonly (MadeOn | null)[],
    unanswered = false,
  ) =>
    reading.ticksOnDevice(
      {
        page,
        title: steps.title,
        queue,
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
  /** What this flush sent and got no answer to, kept on the phone; null where it can't be. */
  const asSent = async (changes: readonly ReadingChange[]): Promise<Flushed | null> => {
    if (!queue || !keep) return null;
    await keep(queue);
    const before = [...opened.values()].at(-1)?.payload.markdown ?? '';
    return { outcome: 'on-device', dropped: reading.applyChanges(before, changes, said).dropped };
  };
  return async (given: readonly ReadingChange[], madeOn: readonly (MadeOn | null)[]) => {
    try {
      const changes = given;
      const on = madeOn;
      const here = await device(changes, on);
      if (here) return here;
      wrote = false;
      opened.clear();
      try {
        return await reading.flushChanges(operations, changes, said);
      } catch (error) {
        // The first changes after the connection dropped, before the app
        // knew: kept on the phone, as offline, if nothing was sent that may
        // have landed (#700); else what was sent, as it was (`keep`).
        if (noAnswer(error)) {
          const kept = wrote
            ? await asSent(changes).catch(() => null)
            : await device(changes, on, true).catch(() => null);
          if (kept) return kept;
        }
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
 * web's page reads it (`ticksOnly`). Its publish waiting alone, sent with
 * no answer, or once its draft was saved, shows the draft it publishes, with
 * no version of the queue's, over the publications it goes on (#1913):
 * `revision`, the one shown. `own` is the draft of a publish without an
 * answer, whose changes are the ticks' alone, though the page says it has some.
 */
export async function ticksWaiting(
  ctx: ClientContext,
  page: PageRef,
  library: Pick<PagesLibrary, 'openRevisionOf' | 'editing'>,
  reading: Pick<ReadingLibrary, 'onlyTicked' | 'publishAlone'>,
  revision: string | null = null,
): Promise<{ markdown: string; version: number | null; own: RevisionId | null } | null> {
  const queue = ctx.keptContent?.queue;
  if (!queue) return null;
  const waiting = await queue.waiting(page.pageId).catch(() => null);
  const alone = waiting?.length === 1 ? reading.publishAlone(waiting) : null;
  if (alone) {
    if (!alone.over.includes(revision as RevisionId)) return null;
    const draft = await library
      .openRevisionOf(ctx, page, 'draft', alone.draftHead)
      .catch(() => null);
    return draft?.opened.kind === 'current'
      ? { markdown: draft.opened.payload.markdown, version: null, own: alone.draftHead }
      : null;
  }
  const queued = waiting ? ticksQueued(waiting) : null;
  if (!queued) return null;
  const { change, publish } = queued;
  if (!change.basedOn) return null;
  const base = await library.openRevisionOf(ctx, page, 'draft', change.basedOn).catch(() => null);
  if (base?.opened.kind !== 'current') return null;
  const based = library.editing.revisePayload(base.opened, {});
  return reading.onlyTicked(based, change.payload)
    ? {
        markdown: change.payload.markdown,
        version: change.version,
        own: publish.orOn ? change.basedOn : null,
      }
    : null;
}

/**
 * What the page's entries in the phone's queue hold, as ticks waiting
 * offline leave them: the draft, saved over one of the server's and not
 * stopped, and the Publish its ticks queued, over the publication, of the
 * draft as it is (#700), with nothing else of the page's beside them, as
 * the web's `ticksOnly` asks. Null for anything else. Whether the draft
 * holds only ticks is for its text to say (`ticksWaiting`). Undo is
 * offered only where this holds, as it reads the draft by the same rule.
 */
export function ticksQueued(waiting: readonly queueOperations.QueueEntry[]): {
  change: queueOperations.QueuedPage;
  publish: queueOperations.QueuedPublish;
} | null {
  const change = waiting.find((each) => each.kind === 'page');
  const publish = waiting.find((each) => each.kind === 'publish');
  if (change?.kind !== 'page' || publish?.kind !== 'publish') return null;
  if (!change.basedOn || change.newPage || change.failure) return null;
  // Queued by ticks, not by the person's own Publish, of the draft as it is (#700).
  if (!publish.publishedOn || publish.draft?.version !== change.version || publish.failure)
    return null;
  if (waiting.some((each) => each !== change && each !== publish)) return null;
  return { change, publish };
}

/**
 * The Publish the person's ticks queued with their draft, as the phone's
 * queue holds them now, which the page says is what was ticked waiting to
 * be sent, and which more ticks go into (#695); false for any other. Told
 * from the queue's own entries alone. Only ticks queue a Publish over the
 * publication they were made on (`publishedOn`) of the draft as it is,
 * saying what they changed (`change`); an offline rename's says nothing of
 * it. Cancel isn't offered for it on the publication, where a tick's flush
 * under way may queue it again: from the draft, once ticks are saved.
 */
export function tickedPublishOf({
  waiting,
  change,
}: {
  waiting: queueOperations.QueuedPublish | null;
  change: queueOperations.QueuedPage | null;
}): boolean {
  if (!waiting?.publishedOn || !waiting.change) return false;
  // Alone, its draft is on the server (`publishAlone`).
  if (!change) return waiting.draft === null;
  return !change.newPage && waiting.draft?.version === change.version;
}

/**
 * Whether Undo is offered for what was ticked offline (#1385): only where
 * the page's own load found it waiting (`ticked`, from `ticksWaiting`,
 * which Undo reads by again), of the draft the queue holds now, with
 * nothing else of the page's beside it (`undoable`, from `ticksQueued`).
 */
export function undoOffered(
  queued: { undoable: boolean; change: queueOperations.QueuedPage | null },
  ticked: { version: number | null } | null,
): boolean {
  const { change } = queued;
  // Not while it may have landed: nothing takes it back then (`undoTicked`).
  if (!change || change.sending) return false;
  return queued.undoable && ticked !== null && ticked.version === change.version;
}

/**
 * Whether what was ticked on the draft at `version`, which Undo was pressed
 * on, is taken back already: this app's own flush took it back, its ticks
 * unticked again (`ticksOnDevice`, through `ownSaves`), and nothing of the
 * page's waits in the queue (`waiting`, read strictly). Not where another
 * window or the sender took it: Undo is then refused, as it can't say
 * what became of the ticks.
 */
export function undoneAlready(
  reading: Pick<ReadingLibrary, 'ownSaves' | 'reaches'>,
  pageId: string,
  version: number | null,
  waiting: readonly unknown[],
): boolean {
  if (version === null || waiting.length > 0) return false;
  return reading.reaches(reading.ownSaves(pageId), version, null);
}
