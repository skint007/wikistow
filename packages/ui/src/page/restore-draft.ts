import { pageOperations, type ClientContext, type RevisionId } from '@wikistow/client';
import { useQueryClient } from '@tanstack/react-query';
import { contentChanged } from '../data/content-changed';
import { readWikilinks } from './page-reader';

/** How the draft view in front of the person takes part in a restore, where there is one. */
export type RestoreSteps = {
  /** Runs first when the restore goes from outside a live session; throwing stops it. */
  beforeRestore?: (() => Promise<void> | undefined) | undefined;
  /**
   * Restores through the page's live session first, as the person's change
   * (ADR 0015 decision 8); false when it can't, and the restore goes as
   * from outside the session.
   */
  restoreLive?: ((revisionId: RevisionId) => Promise<boolean>) | undefined;
  /** Runs once a restore from outside the session is the draft. */
  onRestored?: (() => Promise<void>) | undefined;
};

/**
 * Make a published version of `page` the draft, as History's **Restore as
 * draft** and **Discard changes** (#945) do: an ordinary draft revision
 * naming it `restoredFrom`. Resolves once the page's info and history
 * load again; the caller shows the draft.
 */
export function useRestoreAsDraft(
  ctx: ClientContext,
  page: pageOperations.PageRef,
  { beforeRestore, restoreLive, onRestored }: RestoreSteps,
) {
  const queryClient = useQueryClient();
  return async (revisionId: RevisionId) => {
    // In the session already: the draft view goes on, everyone seeing it.
    if (!(await restoreLive?.(revisionId))) {
      await beforeRestore?.();
      await pageOperations.restorePublished(ctx, page, revisionId, { read: readWikilinks });
      await onRestored?.();
    }
    await contentChanged(queryClient, ctx, page);
  };
}
