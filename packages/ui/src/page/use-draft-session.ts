import {
  ChangesHeld,
  draftLinkTargets,
  keptOperations,
  pageOperations,
  PublishSending,
  type ClientContext,
  type DraftWriter,
  type KeptLive,
  type PageId,
  type PagePayload,
  type QueuedPage,
  type Region,
  type RevisionId,
} from '@wikistow/client';
import { noAnswer, refusedForNow } from '@wikistow/client/api';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useBlocker } from '@tanstack/react-router';
import { useCallback, useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { contentChanged } from '../data/content-changed';
import {
  onQueueChanged,
  onQueueSaved,
  onSent,
  pageWriter,
  queueChoices,
  sentBefore,
} from '../data/offline-changes';
import { pageQuery, queueOf, revisionQuery, treeQuery } from '../data/queries';
import { errorMessage } from '../errors';
import { vaultStore } from '../vault/store';
import { connection, worthAsking } from '../data/connection';
import { availability, needsConnection, waitingOf } from '../shell/availability';
import { useAppPlugins } from '../plugins/app-plugins';
import { DraftSession, type DraftPorts } from './draft-session';
import type { EditorSurfaceHandle } from './editor/surface';
import { leaveDraft, leftDraft, showLeft, type OpenedDraft } from './left-drafts';
import { readOpeningLinks, readWikilinks } from './page-reader';
import { livePorts } from './live/live-ports';
import { said } from './editor/said';

/**
 * A `DraftSession` for the draft on screen, and what it shows. Locking the
 * vault or leaving the page saves first, and asks before losing anything.
 */
export function useDraftSession({
  ctx,
  page,
  base,
  head,
  payload,
  region,
  queued,
  own = [],
  surface,
}: {
  ctx: ClientContext;
  page: pageOperations.PageRef;
  /** The draft revision `payload` came from. */
  base: RevisionId;
  /** The page's draft head as last loaded, to notice saves made elsewhere. */
  head: RevisionId | null;
  payload: PagePayload;
  /** The region `payload` was opened in, which its link table was worked out for. */
  region: Region;
  /**
   * The change waiting on this device that `payload` is, if any (ADR 0009,
   * decision 7): its version, the draft someone else saved since, when it
   * came back as a conflict, and the ID it is being sent under, if any,
   * which is this session's own.
   */
  queued?: Queued | null;
  /**
   * Tries the queue holds for the page's draft as the view opened, the
   * change's and its publish's, stopped or not: this session's own, as
   * either may land, its answer lost (#1226).
   */
  own?: readonly RevisionId[];
  surface: { readonly current: EditorSurfaceHandle | null };
}) {
  const queryClient = useQueryClient();
  const { editorSaved } = useAppPlugins().runtime;
  const [opened] = useState((): Opened => {
    // Left offline, its session goes on still: the page shows that one (#1906).
    const going = leftDraft(page.pageId) as Opened | null;
    if (going?.ctx === ctx) return going;
    const drafts = pageWriter(ctx).draft(page, {
      seen: queued?.version ?? null,
      at: queued?.at ?? null,
    });
    const session = new DraftSession(
      {
        base,
        payload,
        region,
        theirs: queued?.theirs ?? null,
        live: queued?.live ?? null,
        picks: queued?.picks ?? {},
      },
      appPorts(ctx, page, queryClient, drafts, editorSaved),
      surface,
    );
    if (queued?.sending) session.own(queued.sending);
    for (const revisionId of own) session.own(revisionId);
    return { ctx, session, drafts, openedAt: queued?.at ?? null, following: null, stop: () => {} };
  });
  const { session, drafts } = opened;
  const snapshot = useSyncExternalStore(session.subscribe, session.snapshot);

  // Before the editor writes into it.
  useLayoutEffect(() => {
    showLeft(page.pageId, opened);
    session.showIn(surface);
  }, [opened, session, page.pageId, surface]);

  useEffect(() => {
    follow(opened, page.pageId);
    session.open();
    openDrafts.set(page.pageId, session);
    return () => {
      if (openDrafts.get(page.pageId) === session) openDrafts.delete(page.pageId);
      // Not past a lock, nor a change of keys, which opens another session.
      const vault = vaultStore.get();
      const open = vault.status === 'unlocked' && vault.ctx === opened.ctx;
      if (open && session.unfinished()) return goOnLeft(opened, page.pageId);
      opened.stop();
      session.close();
    };
  }, [opened, session, page.pageId]);

  // Locking (or signing out) saves what's typed first, and asks if it can't.
  // A file still uploading may take long or never finish, so the lock asks
  // instead of waiting for it; the file is left out if the person goes on.
  // An idle lock's `ask` always says no, so it never loses either.
  useEffect(
    () =>
      vaultStore.guardLock(
        async (ask) => {
          if (session.isUploading() && !ask(said('draft.lockUploading'))) return false;
          // In a live session, what can't be saved now is kept on this device, put back on the next join.
          await session.saveOrKeep();
          return !session.hasUnsaved() || ask(said('draft.lockUnsaved'));
        },
        () => session.hasUnsaved() || session.isBusy(),
      ),
    [session],
  );

  // A lock wipes the live session's key: the session is left at once.
  useEffect(
    () =>
      vaultStore.subscribe(() => {
        if (vaultStore.get().status !== 'unlocked') session.lock();
      }),
    [session],
  );

  // Leaving the page saves first too, or in a live session keeps what it
  // can't save on this device, at once offline (#1906). Text that is neither
  // (a conflict, or no connection) is only left behind if the person says so.
  // Closing or reloading the tab can't wait for a save, so the browser asks
  // whenever anything is unsaved, including the moment before autosave, a
  // save still waiting for its answer, and a file still uploading.
  const shouldBlockFn = useCallback(async () => {
    // A lock already saved or asked; the vault's pages are closing.
    if (vaultStore.get().status !== 'unlocked') return false;
    await session.flushOrKeep();
    return session.hasUnsaved() && !window.confirm(said('draft.leaveUnsaved'));
  }, [session]);
  const enableBeforeUnload = useCallback(() => session.hasUnsaved() || session.isBusy(), [session]);
  useBlocker({ shouldBlockFn, enableBeforeUnload });

  // A draft head this session didn't make means someone else saved. A save
  // in flight may already be the head, so look again once it's answered.
  useEffect(() => session.noticeHead(head), [session, head, snapshot.status]);

  /**
   * Whether the conflict on screen is with a change another tab or window
   * saved into this device's queue: then theirs is that change, which
   * Discard mine keeps.
   */
  const conflictWithDevice = useCallback(() => drafts.conflictWithDevice(), [drafts]);

  /**
   * The version of the page's change waiting here this view last saved
   * into, opened or merged with, if any: Discard mine discards only that
   * one, never one another window saved since, which this view never
   * showed (#1218). Not `seen`, which a head lookup moves on.
   */
  const shown = useCallback(() => drafts.shown(), [drafts]);

  /**
   * Whether it is with another window's text either way: waiting here still,
   * or landed since, which the prompt and Merge… take alike (#1784).
   */
  const conflictWithWindow = useCallback(
    () => drafts.conflictWithDevice() || session.lacksLanded(),
    [drafts, session],
  );

  return { session, snapshot, conflictWithDevice, conflictWithWindow, shown };
}

/** The change waiting on this device that a draft view opens with (`useDraftSession`). */
export type Queued = {
  version: number;
  /** When it was made, which tells it from one made after it went (`QueuedPage.at`). */
  at: number;
  theirs: RevisionId | null;
  sending: RevisionId | null;
  /** The pages picked for its links, by key, which no saved table holds yet (`QueuedPage.picks`). */
  picks: QueuedPage['picks'];
  /** Made from a live session's document: its base's text, which Merge… starts from. */
  live?: KeptLive | null;
};

/** A view's session, and what goes with it if the page is left and opened again. */
type Opened = OpenedDraft & {
  ctx: ClientContext;
  session: DraftSession;
  drafts: DraftWriter;
  /** Which change waiting here the view opened on (its `at`), if one. */
  openedAt: number | null;
  /** Stops telling the session what the queue says of its page; null while nothing does. */
  following: (() => void) | null;
};

// What this device's queue sends of the page is its session's own: from now
// on, and since what the view opened on was read (#1235).
function follow(opened: Opened, pageId: PageId) {
  if (opened.following) return;
  const { session, openedAt } = opened;
  const stops = [
    onSent((sent) => {
      if (sent.pageId !== pageId) return;
      if (sent.kind === 'recorded') session.own(sent.revisionId, sent.basedOn);
      else session.landed(sent.revisionId, sent.version, sent.at);
    }),
    onQueueChanged((id) => {
      if (id === pageId) session.queueChanged();
    }),
  ];
  session.sentBefore(sentBefore(pageId), openedAt);
  opened.following = () => {
    for (const stop of stops) stop();
  };
  opened.stop = () => {
    opened.following?.();
    opened.following = null;
  };
}

// The page was left with its session unfinished: it goes on, heard by nobody (`leaveDraft`).
function goOnLeft(opened: Opened, pageId: PageId) {
  const { ctx, session } = opened;
  leaveDraft(pageId, opened, {
    onQueueChanged(listener) {
      const stops = [onQueueChanged((id) => id === pageId && listener()), onQueueSaved(listener)];
      return () => {
        for (const stop of stops) stop();
      };
    },
    async asKept() {
      // One that can't be read for now is looked at again as the queue next changes.
      const entries = await queueOf(ctx)
        ?.waiting(pageId)
        .catch(() => []);
      if (entries?.some((entry) => entry.kind === 'publish')) return false;
      return session.asKept().catch(() => true);
    },
    onLock: (listener) =>
      vaultStore.subscribe(() => {
        const vault = vaultStore.get();
        if (vault.status !== 'unlocked' || vault.ctx !== ctx) listener();
      }),
  });
}

// The draft on screen for each page, for work from outside the editor.
const openDrafts = new Map<PageId, DraftSession>();

/**
 * Before someone else's change to `pageId` (the page chat's agent): save
 * what the person typed there first, so it lands before the change and the
 * change, based on an older draft, is refused as stale rather than written
 * over it. Answers why it can't go ahead if their edit still can't be
 * saved, such as a conflict they haven't resolved, or the page has a change
 * saved on this device only, or the app is offline (ADR 0009, decision 8);
 * null otherwise.
 */
export async function saveOpenDraft(pageId: PageId): Promise<string | null> {
  const session = openDrafts.get(pageId);
  if (session) {
    // Offline, a live session has no answer to wait for (#1906).
    if (!(await session.flushOnline())) return needsConnection();
    if (session.hasUnsaved()) return said('draft.ownEditUnsaved');
  }
  // Not offline, nor with the page's change saved on this device only,
  // which would come back as a conflict with this change.
  const vault = vaultStore.get();
  const entries =
    vault.status === 'unlocked'
      ? await queueOf(vault.ctx)
          ?.waiting(pageId)
          .catch(() => null)
      : null;
  const now = availability('chat-edit', {
    offline: !connection.get().online,
    waiting: waitingOf(entries ?? []),
  });
  if (!now.allowed) return now.hint;
  const held = vault.status === 'unlocked' && (await vault.ctx.heldChanges?.holds([pageId]));
  return held ? errorMessage(new ChangesHeld()) : null;
}

export function appPorts(
  ctx: ClientContext,
  page: pageOperations.PageRef,
  queryClient: QueryClient,
  /** Where the session's saves and files go: the server, or this device's queue (ADR 0009, decision 7). */
  drafts: DraftWriter,
  /** Tells the app's plugins of each save. */
  editorSaved: (page: pageOperations.PageRef, revision: string) => void,
): DraftPorts {
  const tree = treeQuery(ctx, page.spaceId);
  const info = pageQuery(ctx, page.pageId);
  const opened = vaultStore.epoch();
  return {
    saveDraft: (input) => drafts.save({ read: readWikilinks, ...input }),
    live: livePorts(ctx, page, queryClient, ({ revisionId, basedOn, payload: written, region }) => {
      // Locked since: what the app holds now may be another person's (#1621).
      if (vaultStore.epoch() !== opened) return;
      editorSaved(page, revisionId);
      void contentChanged(queryClient, ctx, {
        saved: { ...page, basedOn, revisionId, payload: written, region },
      });
    }),
    onTopOf: (revisionId) => drafts.onTopOf(revisionId),
    waitingChange: () => drafts.waitingChange(),
    keep: (input) => drafts.keep(input),
    entryNow: () => drafts.entryNow(),
    joinEntry: () => drafts.joinEntry(),
    lacksFirst: (basedOn) => drafts.lacksFirst(basedOn),
    inDoubt: (entry) => drafts.inDoubt(entry),
    servedOf: (entry) => drafts.servedOf(entry),
    markPutIn: (version, live) => drafts.markPutIn(version, live),
    seen: () => drafts.seen(),
    shown: () => drafts.shown(),
    showed: (change) => drafts.showed(change),
    withdraw: (version) => drafts.withdraw(version),
    // Straight from the server: never the waiting change's base, nor a kept copy (#1155).
    serverHead: async () => (await pageOperations.loadPage(ctx, page.pageId)).heads.draftHead,
    async queueHolds(revisionId) {
      return (await queueOf(ctx)?.holdsTry(page.pageId, revisionId)) ?? true;
    },
    async dropPublish() {
      const choices = queueChoices(ctx);
      const entries = (await queueOf(ctx)?.waiting(page.pageId)) ?? [];
      const publish = entries.find((entry) => entry.kind === 'publish');
      // One on its way is the server's to take or refuse.
      if (!publish || publish.sending || !choices) return false;
      try {
        await choices.cancelPublish(page.pageId);
      } catch (error) {
        // On its way, or sent, since it was read.
        if (error instanceof PublishSending) return false;
        throw error;
      }
      return true;
    },
    async openDraft(revisionId) {
      const opened = await queryClient.fetchQuery(revisionQuery(ctx, page, 'draft', revisionId));
      return opened.opened.kind === 'current' ? opened.opened.payload : null;
    },
    async landedDraft(revisionId) {
      const since = connection.returns();
      try {
        const { opened, region } = await queryClient.fetchQuery(
          revisionQuery(ctx, page, 'draft', revisionId),
        );
        return opened.kind === 'current' ? { payload: opened.payload, region } : null;
      } catch (error) {
        const forNow =
          error instanceof keptOperations.NotKept || noAnswer(error) || refusedForNow(error);
        return forNow ? { again: worthAsking(since) } : null;
      }
    },
    mergedWith: (version, at) => drafts.mergedWith(version, at),
    async basedOn(revisionId) {
      try {
        const { record } = await queryClient.fetchQuery(
          revisionQuery(ctx, page, 'draft', revisionId),
        );
        return record.basedOn as RevisionId | null;
      } catch (error) {
        // Between two saves from here, the device keeps its ID alone (#1903).
        const before = await ctx.keptContent?.landedOn(page, revisionId);
        if (before) return before;
        throw error;
      }
    },
    readLinks: readOpeningLinks,
    uploadAttachment: (file, options) => drafts.attach(file, options),
    letGo: (refs) => void ctx.keptContent?.queue.sent(refs).catch(() => {}),
    isOlder: (head, base) => ctx.draftOrder?.isOlder(page.pageId, head, base) ?? false,
    // After a conflict with a change another window saved, this one's goes on top of it.
    draftHead: async () =>
      (await drafts.waitingHead()) ??
      (await queryClient.fetchQuery({ ...info, staleTime: 0 })).heads.draftHead,
    generation: () => ctx.revisions.generation,
    epoch: vaultStore.epoch,
    tree: () => queryClient.getQueryData(tree.queryKey),
    linkTargets(title) {
      const loaded = queryClient.getQueryData(tree.queryKey);
      return loaded ? draftLinkTargets(loaded, { id: page.pageId }, title) : null;
    },
    async saved({ revisionId, basedOn, written, region }) {
      editorSaved(page, revisionId);
      await contentChanged(queryClient, ctx, {
        saved: { ...page, basedOn, revisionId, payload: written, region },
      });
    },
    overtaken: () => void queryClient.invalidateQueries({ queryKey: info.queryKey }),
  };
}
