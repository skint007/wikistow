import {
  createPageWriter,
  FolderId,
  PageId,
  RevisionId,
  serverWrites,
  SpaceId,
  type ClientContext,
  type PageWriter,
  type queueOperations,
} from '@wikistow/client';
import { queryOptions, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { z } from 'zod';
import { desktop } from '../desktop';
import { readWikilinks } from '../page/page-reader';
import { livePageHeld, onLivePageReleased } from '../page/live/live-lock';
import { PLAIN } from '../vault/store';
import { connection, useConnection } from './connection';
import { contentChanged } from './content-changed';
import { keepChanged, pageOpened } from './keeper';
import { pageQuery, queueOf, searchIndexChanged, trashQuery, treeQuery } from './queries';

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

/** Every change waiting on this device, in the order made. */
export const queueQuery = (ctx: ClientContext) =>
  queryOptions({
    queryKey: [PLAIN, 'queue'],
    queryFn: async () => (await queueOf(ctx)?.entries()) ?? [],
    // Loaded again whenever the queue changes, here or in another tab.
    staleTime: Infinity,
  });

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
export type SentVersion = { kind: 'recorded' | 'landed'; pageId: PageId; revisionId: RevisionId };

const sessions = new Set<(sent: SentVersion) => void>();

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
    kind: z.enum(['recorded', 'landed']),
    spaceId: SpaceId,
    pageId: PageId,
    revisionId: RevisionId,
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
function persist() {
  if (persisting || desktop || typeof navigator === 'undefined') return;
  persisting = true;
  void navigator.storage?.persist?.().catch(() => {});
}

/** What the app does as it hears of `event` in the queue, from this tab or another. */
export function followQueue(queryClient: QueryClient, ctx: ClientContext, event: Told) {
  void queryClient.invalidateQueries({ queryKey: queueQuery(ctx).queryKey });
  if (event.kind === 'saved') return;
  if (event.kind === 'recorded') {
    for (const session of sessions) session(event);
    return;
  }
  if (event.kind === 'changed') {
    void queryClient.invalidateQueries({ queryKey: treeQuery(ctx, event.spaceId).queryKey });
    void queryClient.invalidateQueries({
      queryKey: pageQuery(ctx, PageId.parse(event.id)).queryKey,
    });
    return;
  }
  if (event.kind === 'discarded') {
    // What was typed in it is gone: the index, which held it over the
    // page's version (`WaitingText`), lists the space again. Its tree and
    // the page load again for `changed`, told first.
    searchIndexChanged(queryClient, { spaces: [event.spaceId] });
    return;
  }
  if (event.kind === 'sent') {
    void contentChanged(queryClient, ctx, { spaceId: event.spaceId });
    void queryClient.invalidateQueries({ queryKey: trashQuery(ctx).queryKey });
    return;
  }
  void contentChanged(queryClient, ctx, { spaceId: event.spaceId, pageId: event.pageId });
  for (const session of sessions) session(event);
  // A change made here was opened here: kept from now on with Pages I open.
  pageOpened(ctx, { spaceId: event.spaceId, pageId: event.pageId });
  keepChanged(ctx, { spaces: [event.spaceId] });
}

/** How long the queue waits after a change before sending it, as typing goes on. */
const SEND_AFTER_MS = 1_000;

/** How long a tab waits to try again while another tab or window sends the queue. */
const BUSY_MS = 30_000;

// What tabs tell each other of a send past the server's limit (#1111): the
// time before which none sends, so one waiting for another tab's send to
// end doesn't start before it.
const LATER_CHANNEL = 'wikistow-send-later';
const LaterTold = z.object({ notBefore: z.number() });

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
      const sent = told(event);
      followQueue(queryClient, ctx, sent);
      channel?.postMessage(sent);
    });
    return () => {
      stop();
      channel?.close();
    };
  }, [ctx, queue, queryClient]);
  // Sending.
  const sending = online && confirmed;
  useEffect(() => {
    if (!ctx || !queue || !sending) return;
    let running = false;
    let again = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Past the server's limit, nothing is sent before then (#1111), here or,
    // as told, in another tab.
    let notBefore = 0;
    // Ended: a send that ends after schedules nothing more.
    let ended = false;
    const channel =
      !desktop && typeof BroadcastChannel !== 'undefined'
        ? new BroadcastChannel(LATER_CHANNEL)
        : null;
    if (channel) {
      channel.onmessage = (message: MessageEvent<unknown>) => {
        const told = LaterTold.safeParse(message.data);
        if (!told.success || told.data.notBefore <= notBefore) return;
        notBefore = told.data.notBefore;
        // A send waiting here waits for it too, and one goes from here then
        // in any case, should the tab that was told it close meanwhile.
        later(0);
      };
    }
    const send = async () => {
      if (running) {
        again = true;
        return;
      }
      running = true;
      try {
        do {
          // Told of the server's limit meanwhile: what is left goes once it has passed.
          if (Date.now() < notBefore) {
            later(0);
            break;
          }
          again = false;
          // `'offline'` waits for the connection, which this effect follows.
          const sent = await queue
            .send(ctx, { read: readWikilinks, held: livePageHeld })
            .catch(() => null);
          if (ended) return;
          // Another tab or window is sending: try again later, in case it closes.
          if (sent === 'busy') later(BUSY_MS);
          // Past the server's limit: what is left goes once it has passed,
          // whatever was saved meanwhile, and the other tabs wait for it too.
          if (typeof sent === 'object' && sent !== null) {
            notBefore = Date.now() + sent.later;
            channel?.postMessage({ notBefore });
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
      timer = setTimeout(
        () => {
          timer = undefined;
          void send();
        },
        Math.max(wait, notBefore - Date.now()),
      );
    };
    void send();
    const stop = queue.subscribe((event) => {
      if (event.kind === 'saved' || event.kind === 'changed') later();
    });
    // A page's change held back while a tab here was in its live session.
    const stopHeld = onLivePageReleased(() => later());
    return () => {
      ended = true;
      stopHeld();
      stop();
      clearTimeout(timer);
      channel?.close();
    };
  }, [ctx, queue, sending]);
}
