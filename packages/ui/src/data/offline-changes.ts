import {
  createPageWriter,
  FolderId,
  PageId,
  queueOperations,
  RevisionId,
  sendLaterDeadline,
  serverWrites,
  SpaceId,
  type ClientContext,
  type PageWriter,
} from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { followUnreadChanges, READ_AGAIN_MS } from '@wikistow/client/unread-changes';
import { queryOptions, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { z } from 'zod';
import { turnApi } from '../api';
import { desktop } from '../desktop';
import { readWikilinks } from '../page/page-reader';
import { livePageHeld, onLivePageReleased } from '../page/live/live-lock';
import { PLAIN } from '../vault/store';
import { connection, useConnection } from './connection';
import { contentChanged } from './content-changed';
import { keepChanged, pageOpened } from './keeper';
import {
  followLoad,
  invalidateAfresh,
  pageQuery,
  queued,
  queueOf,
  searchIndexChanged,
  trashQuery,
  treeQuery,
  type SpaceTree,
} from './queries';

// Changes made offline (ADR 0009, decision 7), as the app makes, follows and sends them.

/** This session's queue, for the person's choices about a change waiting there. */
export const queueChoices = (ctx: ClientContext): queueOperations.QueueChoices | null =>
  ctx.keptContent?.queue ?? null;

/**
 * How the app writes drafts, new pages and folders, files, folder renames,
 * deletes, moves and publishing for `ctx`'s session: to the server, or into
 * the queue while the app is offline (`connection`) or what's written on
 * has a change waiting.
 */
export const pageWriter = (ctx: ClientContext): PageWriter =>
  createPageWriter({
    queue: ctx.keptContent?.queue ?? null,
    server: serverWrites(ctx),
    isOnline: () => connection.get().online,
  });

/**
 * Every change waiting on this device, in the order made. One read that
 * fails, on the desktop too, leaves the last list (#1600): the queue is
 * never taken for empty, as what waits would then be deleted or published
 * over. It is read again until a read works, as the list left may show a
 * change sent or discarded since.
 */
export const queueQuery = (ctx: ClientContext) =>
  queryOptions({
    queryKey: [PLAIN, 'queue'],
    queryFn: async () => (await queueOf(ctx)?.entriesOrFail()) ?? [],
    // Loaded again whenever the queue changes, here or in another tab.
    staleTime: Infinity,
    refetchInterval: (query) => (query.state.status === 'error' ? READ_AGAIN_MS : false),
  });

/** What this device went on without, as it couldn't be read for good, until the person dismisses it (#1613). */
export const lostQuery = (ctx: ClientContext) =>
  queryOptions({
    queryKey: [PLAIN, 'lost'],
    // Found only as a session opens, before anything here asks.
    queryFn: async () => (await ctx.keptContent?.queue.lostItems()) ?? [],
    staleTime: Infinity,
    refetchInterval: (query) => (query.state.status === 'error' ? READ_AGAIN_MS : false),
  });

/**
 * Discard mine, for a draft view whose change waits here: only the version
 * the view last saved into or opened (`seen`), never one another window
 * saved since, or made while the view showed none (#1218). Whether that
 * change was kept, as another window's; `false` once discarded or gone.
 */
export async function discardSeen(
  choices: Pick<queueOperations.QueueChoices, 'discard'> | null,
  pageId: PageId,
  seen: number | null,
): Promise<boolean> {
  if (seen === null) return true;
  try {
    await choices?.discard({ kind: 'page', id: pageId }, { version: seen });
    return false;
  } catch (error) {
    if (error instanceof ApiError && error.code === 'stale-head') return true;
    throw error;
  }
}

/**
 * The ID a page's publish, stopped or not, saves its draft as it stood
 * under, if it holds one: a draft view counts it as its own, as that draft
 * may have landed, its answer lost (#1226). Not a publish's own request.
 */
export const publishTryOf = (
  entries: readonly queueOperations.QueueEntry[] | undefined,
  pageId: PageId,
): RevisionId | null => {
  const publish = entries?.find(
    (entry): entry is queueOperations.QueuedPublish =>
      entry.kind === 'publish' && entry.id === pageId,
  );
  return publish?.draft ? (publish.sending?.revisionId ?? null) : null;
};

/** The change waiting for a page, or null. */
export const pageChange = (
  entries: readonly queueOperations.QueueEntry[] | undefined,
  pageId: PageId,
): queueOperations.QueuedPage | null =>
  entries?.find(
    (entry): entry is queueOperations.QueuedPage => entry.kind === 'page' && entry.id === pageId,
  ) ?? null;

/**
 * What the queue tells the draft sessions with its pages, from this tab or
 * another: a version about to be sent, which they count as their own, and
 * one that landed, which they take as their base.
 */
export type SentVersion = { pageId: PageId; revisionId: RevisionId } &
  /** On which draft it goes; not said by an older app's tab. */
  (
    | { kind: 'recorded'; basedOn?: RevisionId | null | undefined }
    /** The version of the page's change that landed, and which change it was (its `at`); not said by an older app's tab. */
    | { kind: 'landed'; version?: number | undefined; at?: number | undefined }
  );

const sessions = new Set<(sent: SentVersion) => void>();

// What the queue said of each page's versions while the vault has been open,
// each once, in order: a draft view opened on what was read before some of it
// takes it in as it starts to listen (`sentBefore`, #1235). A change
// discarded takes its page's with it, as what lands for it after is no
// view's own (#1125).
const before = new Map<PageId, SentVersion[]>();

/** What the queue said of `pageId`'s versions so far, in this tab or another. */
export const sentBefore = (pageId: PageId): readonly SentVersion[] => before.get(pageId) ?? [];

function tellSessions(sent: SentVersion) {
  // The last said of each: an older app's tab, which says less, may have been first.
  const told = (before.get(sent.pageId) ?? []).filter(
    (each) => each.kind !== sent.kind || each.revisionId !== sent.revisionId,
  );
  before.set(sent.pageId, [...told, sent]);
  for (const session of sessions) session(sent);
}

const pageChanges = new Set<(pageId: string) => void>();

/** Hear of each page the queue changed for, from this tab or another, until the returned function is called. */
export function onQueueChanged(listener: (pageId: string) => void): () => void {
  pageChanges.add(listener);
  return () => void pageChanges.delete(listener);
}

/** Hear of versions the queue sends, until the returned function is called. */
export function onSent(listener: (sent: SentVersion) => void): () => void {
  sessions.add(listener);
  return () => void sessions.delete(listener);
}

// What tabs tell each other of their queue: the same events, without what was typed.
const CHANNEL = 'wikistow-kept-queue';
const Told = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('saved') }),
  z.object({
    kind: z.literal('changed'),
    spaceId: SpaceId,
    // The space, for the order of its top (#400).
    id: z.union([PageId, FolderId, SpaceId]),
  }),
  z.object({ kind: z.literal('sent'), spaceId: SpaceId }),
  z.object({ kind: z.literal('discarded'), spaceId: SpaceId, pageId: PageId }),
  z.object({
    kind: z.literal('recorded'),
    spaceId: SpaceId,
    pageId: PageId,
    revisionId: RevisionId,
    basedOn: RevisionId.nullable().optional(),
  }),
  z.object({
    kind: z.literal('landed'),
    spaceId: SpaceId,
    pageId: PageId,
    revisionId: RevisionId,
    version: z.number().optional(),
    at: z.number().optional(),
  }),
]);
type Told = z.output<typeof Told>;

const told = (event: queueOperations.QueueEvent): Told =>
  event.kind === 'saved' ? { kind: 'saved' } : event;

let persisting = false;

/**
 * The first change made offline in a browser asks it to keep the site's
 * storage (decision 1): unlike pages, a change it cleared can't come back.
 */
export function persist() {
  if (persisting || desktop || typeof navigator === 'undefined') return;
  persisting = true;
  void navigator.storage?.persist?.().catch(() => {});
}

/**
 * Load the tree again for a change queued. A load of a tree on screen, shown
 * already, starts over, reading the queue afresh. Any other load running, a
 * first one (#1592) or one of a tree off screen (#1657), goes on, as
 * cancelling it (`invalidateAfresh`) would fail whoever awaits it, as a copy
 * does (`fetchQuery`). It may have read the queue before the change, and its
 * answer clears the mark that the tree is out of date. So once it ends, the
 * tree is marked again: on screen by then, it loads again, once for all the
 * changes heard meanwhile, else as it is next shown (`followLoad`).
 */
async function treeQueued(
  queryClient: QueryClient,
  queryKey: ReturnType<typeof treeQuery>['queryKey'],
) {
  const tree = queryClient.getQueryCache().find({ queryKey, exact: true });
  const startsOver = tree?.state.data !== undefined && tree.isActive();
  const running = startsOver ? undefined : tree?.promise;
  void queryClient.invalidateQueries({ queryKey });
  if (running) await followLoad(queryClient, queryKey, running);
}

/** What the app does as it hears of `event` in the queue, from this tab or another. */
export function followQueue(queryClient: QueryClient, ctx: ClientContext, event: Told) {
  // Even during its first load, which may have listed the queue before this.
  void invalidateAfresh(queryClient, queueQuery(ctx).queryKey);
  if (event.kind === 'saved') return;
  if (event.kind === 'recorded') return tellSessions(event);
  if (event.kind === 'changed') {
    for (const listener of pageChanges) listener(event.id);
    void treeQueued(queryClient, treeQuery(ctx, event.spaceId).queryKey);
    void queryClient.invalidateQueries({
      queryKey: pageQuery(ctx, PageId.parse(event.id)).queryKey,
    });
    return;
  }
  if (event.kind === 'discarded') {
    before.delete(event.pageId);
    // What was typed in it is gone: the index, which held it over the
    // page's version (`WaitingText`), lists the space again. Its tree and
    // the page load again for `changed`, told first.
    searchIndexChanged(queryClient, { spaces: [event.spaceId] });
    return;
  }
  if (event.kind === 'sent') {
    void contentChanged(queryClient, ctx, { spaceId: event.spaceId });
    // A delete that landed while the trash loaded for the first time, read
    // before it, loads it again: an invalidation alone keeps a first load (#1497).
    void invalidateAfresh(queryClient, trashQuery(ctx).queryKey);
    // What went, as a draft that landed for a change discarded meanwhile
    // (#1125), is what the pages kept for offline show next. The draft
    // sessions hear nothing: none of them takes it as its base.
    keepChanged(ctx, { spaces: [event.spaceId] });
    return;
  }
  void contentChanged(queryClient, ctx, { spaceId: event.spaceId, pageId: event.pageId });
  tellSessions(event);
  // A change made here was opened here: kept from now on with Pages I open.
  pageOpened(ctx, { spaceId: event.spaceId, pageId: event.pageId });
  keepChanged(ctx, { spaces: [event.spaceId] });
}

/**
 * Note what the draft a page's change waits on goes on from, as this session
 * knows it (`KeptContent.noteBase`, #1844): opened offline from what was kept
 * before that draft, after loading again or in another window, the page's
 * older draft isn't taken for someone else's save. Best effort: without it,
 * the draft view asks, as for any draft it doesn't know.
 */
async function noteBase(ctx: ClientContext, event: queueOperations.QueueEvent) {
  const kept = ctx.keptContent;
  if (!kept) return;
  let entry: queueOperations.QueueEntry | null = null;
  if (event.kind === 'saved') entry = event.entry;
  // What was typed since goes on from what landed, and a publish's draft that landed only says `changed`.
  else if (event.kind === 'landed') entry = await kept.queue.entry(event.pageId);
  else if (event.kind === 'changed') entry = await kept.queue.entry(PageId.parse(event.id));
  if (entry?.kind !== 'page' || !entry.basedOn) return;
  const page = { spaceId: entry.spaceId, pageId: entry.id };
  await kept.noteBase(page, entry.basedOn, ctx.revisions);
}

/**
 * Until the returned function is called, lay the changes waiting on this
 * device over the trees on screen that loaded while those couldn't be
 * listed (`changesUnread`, #1625, `followUnreadChanges`).
 */
export const followUnreadTrees = (queryClient: QueryClient, ctx: ClientContext): (() => void) =>
  followUnreadChanges(
    () =>
      queryClient
        .getQueryCache()
        .findAll({ queryKey: [PLAIN, 'tree'], type: 'active', fetchStatus: 'idle' })
        .map((query) => {
          const { state } = query;
          const tree = state.data as SpaceTree;
          return {
            tree,
            state,
            lay: (entries) => {
              const shown = queueOperations.withQueued(tree, query.queryKey[2] as SpaceId, entries);
              query.setState({ data: { ...shown, changesUnread: false } });
            },
          };
        }),
    () => queued(ctx),
  );

/** How long the queue waits after a change before sending it, as typing goes on. */
const SEND_AFTER_MS = 1_000;

/**
 * How long a tab waits to try again while another tab or window sends the
 * queue, or is in the live session of a page whose change waits for it, or
 * after a send that got no answer while the app stayed online, or failed on
 * this device.
 */
const BUSY_MS = 30_000;

/**
 * While the vault is open: follow the queue, here and in the browser's
 * other tabs, and send it while the app is online and its session is
 * confirmed (`useSessionConfirmed`), as the steps an offline unlock skipped
 * come first (decision 4). Sending starts again after each change, and
 * when the server answers again.
 */
export function useOfflineChanges(ctx: ClientContext | null, confirmed: boolean) {
  const queryClient = useQueryClient();
  const { online } = useConnection();
  const queue = ctx?.keptContent?.queue ?? null;
  // Following, from the moment the vault opens, online or not.
  useEffect(() => {
    if (!ctx || !queue) return;
    const channel =
      !desktop && typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(CHANNEL) : null;
    if (channel) {
      channel.onmessage = (message: MessageEvent<unknown>) => {
        const event = Told.safeParse(message.data);
        if (event.success) followQueue(queryClient, ctx, event.data);
      };
    }
    const stop = queue.subscribe((event) => {
      if (event.kind === 'changed' || event.kind === 'saved') persist();
      void noteBase(ctx, event).catch(() => {});
      const sent = told(event);
      followQueue(queryClient, ctx, sent);
      channel?.postMessage(sent);
    });
    return () => {
      stop();
      channel?.close();
      before.clear();
    };
  }, [ctx, queue, queryClient]);
  useEffect(
    () => (ctx && queue ? followUnreadTrees(queryClient, ctx) : undefined),
    [ctx, queue, queryClient],
  );
  // Sending.
  const sending = online && confirmed;
  useEffect(() => {
    if (!ctx || !queue || !sending) return;
    let running = false;
    let again = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Past the server's limit, nothing is sent from here before then (#1111).
    // The queue keeps the deadline for every tab and window, answering each
    // send before it with how long is left, so a tab told so sends then (#1134).
    const deadline = sendLaterDeadline();
    // Ended: a send that ends after schedules nothing more.
    let ended = false;
    const send = async () => {
      if (running) {
        again = true;
        return;
      }
      running = true;
      try {
        do {
          again = false;
          // The queue answers a send before its deadline itself (#1134).
          deadline.clear();
          let heldBack = false;
          const held = async (pageId: PageId) => {
            const isHeld = await livePageHeld(pageId);
            heldBack ||= isHeld;
            return isHeld;
          };
          // Its files are given up once they stop moving, and its changes
          // once not answered in a long while (#1747), or as the vault
          // locks, so the browser's other tabs can send (#1700).
          const sent = await queue
            .send({ ...ctx, api: turnApi }, { read: readWikilinks, held })
            .catch(() => 'failed' as const);
          if (ended) return;
          // Another tab or window is sending: try again later, in case it closes.
          if (sent === 'busy') later(BUSY_MS);
          // A change held back for a page's live session: a tab in it that
          // closes tells nobody, so it is looked at again after a while
          // (#1573), or sooner, for a change saved meanwhile.
          if (sent === 'sent' && heldBack && !again && timer === undefined) later(BUSY_MS);
          // No answer. Going offline ends this effect, and coming back starts
          // it again; but the app stays online at a proxy's error in JSON, so
          // only this sends again (#1614). Or the send failed on this device,
          // as on a write its storage refused for a moment, which tells
          // nobody either (#1706).
          if ((sent === 'offline' || sent === 'failed') && !again && timer === undefined) {
            later(BUSY_MS);
          }
          // Past the server's limit: what is left goes once it has passed,
          // whatever was saved meanwhile.
          if (typeof sent === 'object') {
            deadline.set(sent.later);
            later(sent.later);
            break;
          }
        } while (again);
      } finally {
        running = false;
      }
    };
    const later = (wait = SEND_AFTER_MS) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        void send();
      }, deadline.wait(wait));
    };
    void send();
    const stop = queue.subscribe((event) => {
      // Not one put back as it was by a send that got no answer: `send` says when to try that again (#1644).
      if (event.kind === 'saved' || (event.kind === 'changed' && !event.putBack)) later();
    });
    // A page's change held back while this tab was in its live session.
    const stopHeld = onLivePageReleased(() => later());
    return () => {
      ended = true;
      stopHeld();
      stop();
      clearTimeout(timer);
    };
  }, [ctx, queue, sending]);
}
