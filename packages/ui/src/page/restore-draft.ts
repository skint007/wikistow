import { newId, pageOperations, RevisionId, type ClientContext } from '@wikistow/client';
import { ApiError, outcomeUnknown } from '@wikistow/client/api';
import { pageRoutes } from '@wikistow/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { contentChanged } from '../data/content-changed';
import { readWikilinks } from './page-reader';

/**
 * Runs just before a restore is written, given the draft it goes on top
 * of and the ID the restore is written under; throwing stops it, with
 * nothing written.
 */
export type RestoreGuard = (basedOn: RevisionId, revisionId: RevisionId) => Promise<void>;

/**
 * How a restore through the page's live session is watched: `guard` runs
 * just before it is written, and `onSend` goes to `restorePublished`, which
 * hands it a way to send the save again exactly.
 */
export type ThroughSession = {
  guard: RestoreGuard;
  onSend: (sendAgain: () => Promise<unknown>) => void;
};

/**
 * A guard told where the restore goes: through the page's live session
 * this app is in, or from outside any it is in.
 */
export type PlacedGuard = (basedOn: RevisionId, where: 'live' | 'outside') => Promise<void>;

/** How the draft view in front of the person takes part in a restore, where there is one. */
export type RestoreSteps = {
  /** Runs first when the restore goes from outside a live session; throwing stops it. */
  beforeRestore?: (() => Promise<void> | undefined) | undefined;
  /**
   * Restores through the page's live session first, as the person's change
   * (ADR 0015 decision 8), calling `through.guard` before it writes and
   * passing `through.onSend` to `restorePublished`; false when it didn't
   * go, as the session couldn't, `guard` threw, or the save failed.
   */
  restoreLive?:
    | ((revisionId: RevisionId, through?: ThroughSession) => Promise<boolean>)
    | undefined;
  /** Runs once a restore from outside the session is the draft. */
  onRestored?: (() => Promise<void>) | undefined;
};

/**
 * A restore that may have landed with its answer lost, through the session
 * once its guard let it go or from outside it, when this app couldn't then
 * learn whether it was saved.
 */
export class RestoreUnknown extends Error {}

/** Whether the revision `revisionId` was saved, as the server lists it; `RestoreUnknown` if it can't say. */
async function wasSaved(ctx: ClientContext, revisionId: RevisionId): Promise<boolean> {
  try {
    const { revisions, deferred } = await ctx.api.call(pageRoutes.fetchRevisions, {
      body: { ids: [revisionId] },
    });
    return (
      deferred.includes(revisionId) ||
      revisions.some(({ revision }) => revision.record.revisionId === revisionId)
    );
  } catch {
    throw new RestoreUnknown();
  }
}

/** A save sent under `id`, and the way to send it again exactly (`restorePublished`'s `onSend`). */
type Sent = { id: RevisionId; sendAgain: () => Promise<unknown> };

/** A write through the session its guard let go: the draft it goes on top of, its ID, and its save once sent. */
type Tried = { basedOn: RevisionId; id: RevisionId; sent: Sent | null };

/** How long to wait before each resend the server says is busy, as the first is still being saved. */
const BUSY_WAITS_MS = [500, 1000, 2000];

/**
 * Settle a restore's save that may have landed with its answer lost
 * (#971). Looked for by its ID first. Not found, it may still be on its
 * way: a proxy can give up (504) while the server is still saving. So once
 * `check` lets it go again, the exact save is sent again, under the same
 * revision ID and `Idempotency-Key`: the server answers as it did the
 * first time if that saved it, saves it now if not, and is busy while the
 * first is still being saved. `saved` once it is saved; otherwise the
 * server's refusal of it, as it refused the first, with nothing written.
 * Throws `RestoreUnknown` when that can't be learned: the server can't be
 * asked, the resend's answer is lost too, it stays busy, or `check`
 * refuses it while the first may still land.
 */
async function settle(
  ctx: ClientContext,
  sent: Sent,
  check: () => Promise<void>,
): Promise<{ saved: true } | { saved: false; refusal: unknown }> {
  if (await wasSaved(ctx, sent.id)) return { saved: true };
  try {
    await check();
  } catch {
    // Refused now, though the first may yet land: it may have meanwhile.
    if (await wasSaved(ctx, sent.id)) return { saved: true };
    throw new RestoreUnknown();
  }
  for (const wait of [...BUSY_WAITS_MS, null]) {
    try {
      await sent.sendAgain();
      return { saved: true };
    } catch (error) {
      if (outcomeUnknown(error)) throw new RestoreUnknown();
      // The first still being saved holds the key (`busy`), which the server
      // answers as `rate-limited`; so does a rate limit. Either way, wait.
      if (!(error instanceof ApiError && error.code === 'rate-limited'))
        return { saved: false, refusal: error };
      if (wait === null) throw new RestoreUnknown();
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  throw new RestoreUnknown();
}

/** What a restore must hold to: the draft it goes on top of, checked as it is written (`guard`). */
export type RestoreOn = { basedOn: RevisionId; guard: PlacedGuard };

/**
 * Make a published version of `page` the draft, as History's **Restore as
 * draft** and **Discard changes** (#945) do: an ordinary draft revision
 * naming it `restoredFrom`. Resolves once the page's info and history
 * load again; the caller shows the draft.
 *
 * With `on`, the restore goes only on top of `on.basedOn`, the draft the
 * person was shown, and `on.guard` runs as it is written, in the live
 * session or outside it: if it throws, nothing is written and the restore
 * throws that, never trying the other way. Outside the session it runs
 * before and after `beforeRestore`, which may take a while.
 *
 * A save whose answer is lost, either way, is settled (`settle`): looked
 * for by its revision ID, and if not found, sent again exactly once the
 * guard lets it go again. Saved, it went; refused, it didn't. When that
 * can't be learned, it throws `RestoreUnknown`.
 *
 * Resolves to where it went: `live`, through the session, whose draft view
 * goes on, or `outside` it, after `onRestored`.
 */
export function useRestoreAsDraft(
  ctx: ClientContext,
  page: pageOperations.PageRef,
  { beforeRestore, restoreLive, onRestored }: RestoreSteps,
) {
  const queryClient = useQueryClient();
  return async (revisionId: RevisionId, on?: RestoreOn): Promise<'live' | 'outside'> => {
    // What the guard threw in the session, which tells the session only that it didn't go.
    let refused: { error: unknown } | null = null;
    // A write through the session the guard let go: the draft it goes on
    // top of, its ID, and once its save was sent, that save.
    let tried: Tried | null = null;
    const through: ThroughSession = {
      guard: async (basedOn, id) => {
        try {
          await on?.guard(basedOn, 'live');
        } catch (error) {
          refused = { error };
          throw error;
        }
        tried = { basedOn, id, sent: null };
      },
      // Sealed again with fresh keys, it is sent again: the last one counts.
      onSend: (sendAgain) => {
        const going = tried as Tried | null;
        if (going) going.sent = { id: going.id, sendAgain };
      },
    };
    // In the session already: the draft view goes on, everyone seeing it.
    let live = (await restoreLive?.(revisionId, through)) ?? false;
    if (refused) throw (refused as { error: unknown }).error;
    // Let go, and its save sent, but said to have failed: it may have landed
    // with its answer lost. Saved, it went through the session; refused,
    // nothing did, and it goes on from outside, which the server refuses if
    // the draft moved on meanwhile. Never sent, nothing went either.
    const went = tried as Tried | null;
    if (!live && went?.sent) {
      const { basedOn } = went;
      live = (await settle(ctx, went.sent, async () => on?.guard(basedOn, 'live'))).saved;
    }
    if (!live) {
      // Its own ID, which an answer lost on the way back is settled by.
      const outside = newId(RevisionId);
      let sent: Sent | null = null;
      // Checked while the draft view still knows who is in the session, and
      // again once it has left and saved, for a change waiting on this
      // device meanwhile; the server then refuses the write if anything was
      // saved on top since.
      const check = async () => on?.guard(on.basedOn, 'outside');
      await check();
      await beforeRestore?.();
      await check();
      try {
        await pageOperations.restorePublished(ctx, page, revisionId, {
          read: readWikilinks,
          revisionId: outside,
          ...(on && { basedOn: on.basedOn }),
          onSend: (sendAgain) => (sent = { id: outside, sendAgain }),
        });
      } catch (error) {
        // Refused, or failed before its save was sent: nothing was written.
        const lost = sent as Sent | null;
        if (!outcomeUnknown(error) || !lost) throw error;
        const settled = await settle(ctx, lost, check);
        if (!settled.saved) throw settled.refusal;
      }
      await onRestored?.();
    }
    await contentChanged(queryClient, ctx, page);
    return live ? 'live' : 'outside';
  };
}
