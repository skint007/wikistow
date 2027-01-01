import {
  forgetTaskItems,
  pageOperations,
  revisePayload,
  RevisionId,
  type ClientContext,
  type PagePayload,
  type Region,
} from '@wikistow/client';
import { noAnswer } from '@wikistow/client/api';
import { ownPublications, ticksOnDevice } from '@wikistow/client/reading-changes';
import { useOffline } from '../data/connection';
import { queueQuery } from '../data/offline-changes';
import { useQueryClient } from '@tanstack/react-query';
import { useBlocker } from '@tanstack/react-router';
import { createContext, useCallback, useEffect, useMemo, useRef } from 'react';
import { contentChanged } from '../data/content-changed';
import { hasPublicLink, pageQuery, revisionQuery } from '../data/queries';
import { i18n } from '../i18n';
import { sendsNow } from '../vault/replaced';
import { vaultStore } from '../vault/store';
import { readWikilinks } from './page-reader';
import {
  flushChanges,
  flushesUnderway,
  holding,
  inTurn,
  leftOutcome,
  readingNotices,
  readingWords,
  ReadingQueue,
  showing,
  type Flushed,
  type FlushOperations,
  type MadeOn,
  type ReadingChange,
  type ReadingRights,
  type ReadingState,
} from './reading-changes-model';

export type { ReadingChange, ReadingRights };

/**
 * What the published view's body needs to change the page while it's read
 * (`ReadingQueue`): its Markdown as shown, every queued change made in it;
 * whether this person may change it, or why not; the queue's `change`; and
 * whether a body is one the page showed as this person's changes were
 * made (`ShownBodies`), so a body still drawn from it has the tasks shown,
 * where they are (#728).
 * Null where nothing may change, as in a publish preview.
 */
export type ReadingChangesHere = {
  markdown: string;
  rights: ReadingRights;
  change: (change: ReadingChange) => void;
  shownBefore: (body: string) => boolean;
};

/** Why a change made before another tab, window or person changed the page is left out (#700, #820). */
const changedElsewhere = () => i18n.t('reading.leftOut.elsewhere', { ns: 'page' });

/** Why a change made while another change to the page waits on this device is left out. */
const waitsOnDevice = () => i18n.t('reading.leftOut.waiting', { ns: 'page' });

export const ReadingChanges = createContext<ReadingChangesHere | null>(null);

// A flush outlives the page it was made on: leaving starts one, and its
// queue's guards go with the page. So closing the app or locking the vault
// waits for every page's, the pages left included.
export { publishedHere } from '@wikistow/client/reading-changes';

// The page text kept to find its tasks goes as the vault locks, or opens for another session.
let keptFor: ClientContext | null = null;
vaultStore.subscribe(() => {
  const now = vaultStore.get();
  const ctx = now.status === 'unlocked' ? now.ctx : null;
  if (!ctx || ctx !== keptFor) forgetTaskItems();
  keptFor = ctx;
});
vaultStore.guardLock(async () => {
  // Those of the session it ends: one before it may have left a save the
  // server never answers (#1654).
  const now = vaultStore.get();
  if (now.status === 'unlocked') await flushesUnderway(now.ctx);
  return true;
});
window.addEventListener('beforeunload', (event) => {
  if (flushesUnderway() === null) return;
  event.preventDefault();
  // Older browsers ask only when this is set.
  event.returnValue = '';
});

/**
 * The queue of changes made while reading `page`, kept across the
 * publications it makes. A flush, in turn with the page's others
 * (`inTurn`), saves them through the page's operations (`flushChanges`),
 * then shows the new version as publishing from the draft does: the search
 * index told, and the page and tree loaded again, the new publication
 * opened first so it shows at once. However it went, the page is loaded
 * again, so who may change it is worked out afresh. Leaving the page, for
 * another page or another app, saves what waits at once; closing or
 * reloading it with changes waiting asks first, as the browser lets it,
 * and so does locking the vault if they can't be saved.
 */
export function useReadingQueue(
  ctx: ClientContext,
  page: pageOperations.PageRef,
  title: string,
): ReadingQueue {
  const queryClient = useQueryClient();
  const named = useRef(title);
  named.current = title;
  const { spaceId, pageId } = page;
  const { queue, shownHere } = useMemo(() => {
    const page = { spaceId, pageId };
    // Once the page is left, how its flushes went is told to the page when it shows again.
    let left = false;
    // The drafts a flush opened, by revision, for saving on top of one.
    const opened = new Map<string, { payload: PagePayload; region: Region }>();
    let published: RevisionId | null = null;
    // Whether this flush sent a save or a publish, which may have landed without an answer.
    let wrote = false;
    const operations: FlushOperations = {
      heads: async () => (await pageOperations.loadPage(ctx, pageId)).heads,
      openDraft: async (revisionId) => {
        const draft = await pageOperations.openRevisionOf(
          ctx,
          page,
          'draft',
          RevisionId.parse(revisionId),
          { fresh: true },
        );
        const payload = revisePayload(draft.opened, {});
        opened.set(revisionId, { payload, region: draft.region });
        return payload.markdown;
      },
      saveDraft: async (basedOn, markdown) => {
        const draft = opened.get(basedOn);
        if (!draft) throw new Error(i18n.t('reading.error.notOpened', { ns: 'page' }));
        // Its publish would be refused, with the draft saved already.
        await ctx.heldChanges?.refuse([pageId]);
        wrote = true;
        const written = await pageOperations.saveDraft(ctx, {
          page,
          basedOn: RevisionId.parse(basedOn),
          basedOnRegion: draft.region,
          payload: { ...draft.payload, markdown },
          read: readWikilinks,
        });
        return written.revisionId;
      },
      publish: async ({ draftHead, publishedHead }, change) => {
        wrote = true;
        const written = await pageOperations.publishPage(ctx, page, {
          expected: {
            draftHead: RevisionId.parse(draftHead),
            publishedHead: publishedHead === null ? null : RevisionId.parse(publishedHead),
          },
          read: readWikilinks,
          change,
        });
        published = written.revisionId;
        ownPublished.set(publishedHead, written.revisionId);
        return written.revisionId;
      },
      publicLink: () => hasPublicLink(queryClient, ctx, page),
    };
    // Loaded again whether or not anything shows it: a page left before its
    // flush settled may next open straight to its draft, which mustn't open
    // on the heads from before the flush, and then find its own save as
    // someone else's. The page's flushes settle only once this is done, so
    // the draft waits for it (`pageFlushing`).
    const reload = () =>
      queryClient.invalidateQueries({
        queryKey: pageQuery(ctx, pageId).queryKey,
        refetchType: 'all',
      });
    // Offline, or while a change to the page waits on this device, they go
    // there as an ordinary offline draft of the page and its publish (#695):
    // made in the page's change waiting, or else the draft this device kept,
    // saved there, and published as just saved, over the publication they
    // were made on, a publish again taking the place of one waiting. A draft
    // with anything else in it takes them unpublished, as online, and so do
    // values set by plugin blocks, which change what a draft holds besides
    // its tasks. Sent with the rest, someone's edit meanwhile comes back as
    // the usual conflict, which Merge… settles.
    const ownPublished = ownPublications(pageId);
    const onDevice = (
      changes: readonly ReadingChange[],
      on: readonly (MadeOn | null)[],
      // The server didn't answer, though the app still took itself to be online.
      unanswered = false,
    ): Promise<Flushed | null> =>
      ticksOnDevice(
        {
          page,
          title: () => named.current,
          queue: ctx.keptContent?.queue,
          online: () => sendsNow(ctx),
          heads: () => queryClient.getQueryData(pageQuery(ctx, pageId).queryKey)?.heads,
          openDraft: (head) => pageOperations.openRevisionOf(ctx, page, 'draft', head),
          queueChanged: () => queryClient.refetchQueries({ queryKey: queueQuery(ctx).queryKey }),
          words: {
            ...readingWords,
            elsewhere: changedElsewhere,
            waiting: waitsOnDevice,
            noPublication: () => i18n.t('reading.error.noPublication', { ns: 'page' }),
          },
        },
        changes,
        on,
        unanswered,
      );
    const flush = async (changes: readonly ReadingChange[], on: readonly (MadeOn | null)[]) => {
      const device = await onDevice(changes, on);
      if (device) return device;
      published = null;
      wrote = false;
      opened.clear();
      let flushed: Flushed;
      try {
        flushed = await flushChanges(operations, changes);
      } catch (error) {
        // The first changes after the connection dropped, before the app knew:
        // kept on the device, as offline, if nothing was sent that may have
        // landed (#700). After a save or publish with no answer, they wait here for
        // the next flush, which keeps them on the device, a save that landed then
        // coming back as the conflict prompt.
        const device =
          noAnswer(error) && !wrote ? await onDevice(changes, on, true).catch(() => null) : null;
        if (device) return device;
        await reload();
        throw error;
      } finally {
        opened.clear();
      }
      if (flushed.outcome === 'unchanged') {
        await reload();
        return flushed;
      }
      if (published)
        await queryClient.prefetchQuery(revisionQuery(ctx, page, 'published', published));
      await contentChanged(queryClient, ctx, { spaceId, pageId }, { unshown: true });
      return flushed;
    };
    const queue = new ReadingQueue((changes, on) =>
      inTurn(ctx, pageId, () => flush(changes, on)).then(
        (last) => {
          if (left) leftOutcome(pageId, { last, error: null });
          return last;
        },
        (error: unknown) => {
          if (left) leftOutcome(pageId, { last: null, error });
          throw error;
        },
      ),
    );
    return {
      queue,
      shownHere: (shown: boolean) => {
        left = !shown;
      },
    };
    // `named` is read as each flush starts, so a rename doesn't make a new queue.
  }, [ctx, queryClient, spaceId, pageId]);
  useEffect(() => {
    shownHere(true);
    const shown = showing(pageId, queue);
    return () => {
      shown();
      shownHere(false);
    };
  }, [pageId, queue, shownHere]);
  useEffect(() => {
    // Held until every batch it chains is done, as the page's guards go with it.
    const leave = () => void holding(ctx, queue.flush());
    const hidden = () => {
      if (document.visibilityState === 'hidden') leave();
    };
    window.addEventListener('pagehide', leave);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('pagehide', leave);
      document.removeEventListener('visibilitychange', hidden);
      leave();
    };
  }, [ctx, queue]);

  // Locking saves what waits first, and asks if it can't be saved.
  useEffect(
    () =>
      vaultStore.guardLock(
        async (ask) => {
          await queue.flush();
          return !queue.busy() || ask(i18n.t('reading.lockAnyway', { ns: 'page' }));
        },
        () => queue.busy(),
      ),
    [queue],
  );
  // Closing or reloading can't wait for a flush, so the browser asks while one waits or runs.
  const shouldBlockFn = useCallback(() => false, []);
  const enableBeforeUnload = useCallback(() => queue.busy(), [queue]);
  useBlocker({ shouldBlockFn, enableBeforeUnload });
  return queue;
}

/** The queue's notices, said as they change, in the page's quiet note style. */
export function ReadingNotices({ state }: { state: ReadingState }) {
  const notices = readingNotices(state, useOffline());
  return (
    <div role="status" className="grid gap-1 text-sm text-muted-foreground empty:hidden">
      {notices.map((notice) => (
        <p key={notice}>{notice}</p>
      ))}
    </div>
  );
}
