import { pageOperations, type ClientContext, type RevisionId } from '@wikistow/client';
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
   * (ADR 0015 decision 8), calling `guard` before it writes; false when it
   * can't, or `guard` threw, and nothing was written.
   */
  restoreLive?: ((revisionId: RevisionId, guard?: RestoreGuard) => Promise<boolean>) | undefined;
  /** Runs once a restore from outside the session is the draft. */
  onRestored?: (() => Promise<void>) | undefined;
};

/**
 * A restore through the session that failed once its guard let it go, and
 * this app couldn't then learn whether it was saved: it may have landed,
 * its answer lost.
 */
export class RestoreUnknown extends Error {}

/** Whether the revision `revisionId` was saved, as the server lists it; throws if it can't say. */
async function wasSaved(ctx: ClientContext, revisionId: RevisionId): Promise<boolean> {
  const { revisions, deferred } = await ctx.api.call(pageRoutes.fetchRevisions, {
    body: { ids: [revisionId] },
  });
  return (
    deferred.includes(revisionId) ||
    revisions.some(({ revision }) => revision.record.revisionId === revisionId)
  );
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
    // The ID a write through the session went under, once the guard let it go.
    let tried: RevisionId | null = null;
    const guard =
      on &&
      (async (basedOn: RevisionId, id: RevisionId) => {
        try {
          await on.guard(basedOn, 'live');
        } catch (error) {
          refused = { error };
          throw error;
        }
        tried = id;
      });
    // In the session already: the draft view goes on, everyone seeing it.
    let live = (await restoreLive?.(revisionId, guard)) ?? false;
    if (refused) throw (refused as { error: unknown }).error;
    // Let go, and said to have failed: it may have landed with its answer
    // lost, or failed before it was sent. Its ID says which: saved, it went
    // through the session; never saved, nothing did, and it goes on from
    // outside, which the server refuses if the draft moved on meanwhile.
    const landed = async (id: RevisionId) => {
      try {
        return await wasSaved(ctx, id);
      } catch {
        throw new RestoreUnknown();
      }
    };
    if (!live && tried !== null) live = await landed(tried);
    if (!live) {
      try {
        // Checked while the draft view still knows who is in the session, and
        // again once it has left and saved, for a change waiting on this
        // device meanwhile; the server then refuses the write if anything was
        // saved on top since.
        if (on) await on.guard(on.basedOn, 'outside');
        await beforeRestore?.();
        if (on) await on.guard(on.basedOn, 'outside');
        await pageOperations.restorePublished(ctx, page, revisionId, {
          read: readWikilinks,
          ...(on && { basedOn: on.basedOn }),
        });
        await onRestored?.();
      } catch (error) {
        // The write through the session may have landed late, after it was
        // looked for, and moved the draft on: then it went that way. If
        // that can't be learned, it may have, so this can't tell either.
        if (tried === null || !(await landed(tried))) throw error;
        live = true;
      }
    }
    await contentChanged(queryClient, ctx, page);
    return live ? 'live' : 'outside';
  };
}
