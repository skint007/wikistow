import {
  newId,
  pageOperations,
  RestoreStopped as Stopped,
  RestoreUnknown,
  RevisionId,
  settledRestore,
  type ClientContext,
  type PagePayload,
} from '@wikistow/client';
import { useQueryClient } from '@tanstack/react-query';
import { contentChanged } from '../data/content-changed';
import { connection } from '../data/connection';
import { vaultStore } from '../vault/store';
import { readWikilinks } from './page-reader';

/**
 * A restore's save through the page's live session, as the session asks
 * for it (`restoreThrough`): on top of `basedOn`, under `revisionId`, its
 * payload made by `shape`. Resolves to what was saved; throwing means it
 * didn't go, as far as this app could tell.
 */
export type LiveWrite = (input: {
  basedOn: RevisionId;
  revisionId: RevisionId;
  shape: (restored: PagePayload) => PagePayload;
  /** Whether this app is still in the session. */
  stillJoined: () => boolean;
}) => Promise<{ revisionId: RevisionId; payload: PagePayload }>;

/**
 * A guard told where the restore goes: through the page's live session
 * this app is in, or from outside any it is in.
 */
export type PlacedGuard = (basedOn: RevisionId, where: 'live' | 'outside') => Promise<void>;

export { RestoreUnknown };

/** A restore's save, settled if its answer is lost (`settledRestore`), as the web's connection follows the server. */
const settledSave: (
  ctx: ClientContext,
  save: Parameters<typeof settledRestore>[2],
  check: () => Promise<void>,
) => Promise<pageOperations.Written> = (ctx, save, check) =>
  settledRestore(ctx, connection, save, check);

/** How the draft view in front of the person takes part in a restore, where there is one. */
export type RestoreSteps = {
  /** Runs first when the restore goes from outside a live session; throwing stops it. */
  beforeRestore?: (() => Promise<void> | undefined) | undefined;
  /**
   * Restores through the page's live session first, as the person's change
   * (ADR 0015 decision 8), saving it with `write`; false when it didn't go,
   * as the session couldn't or `write` threw.
   */
  restoreLive?: ((write: LiveWrite) => Promise<boolean>) | undefined;
  /** Runs once a restore from outside the session is the draft. */
  onRestored?: (() => Promise<void>) | undefined;
};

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
 * throws that, never trying the other way. It runs before the restore is
 * prepared, which may take a while, and again just before it is sent;
 * outside the session, before and after `beforeRestore` too.
 *
 * A save whose answer is lost, either way, is settled (`settledSave`)
 * before the restore goes on: through the session, inside its write, so
 * the session puts the restore in its document once saved. Refused, a
 * write through the session goes on from outside it. When it can't be
 * learned whether it was saved, this throws `RestoreUnknown`.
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
  const restore = (
    revisionId: RevisionId,
    options: Omit<Parameters<typeof pageOperations.restorePublished>[3] & {}, 'read'>,
  ) => pageOperations.restorePublished(ctx, page, revisionId, { read: readWikilinks, ...options });
  return async (revisionId: RevisionId, on?: RestoreOn): Promise<'live' | 'outside'> => {
    // Nothing is sent, or sent again, once the vault locks: the person left.
    const epoch = vaultStore.epoch();
    const stillOpen = () => {
      if (vaultStore.epoch() !== epoch) throw new Stopped('The vault locked');
    };
    // What the guard threw in the session, which tells the session only that it didn't go.
    let refused: { error: unknown } | null = null;
    // Whether a write through the session saved it, or why it didn't.
    let wrote: { error: unknown } | true | null = null;
    const write: LiveWrite = async ({ stillJoined, ...input }) => {
      // Again after the guard's waits, just before anything is sent.
      const joined = () => {
        stillOpen();
        if (!stillJoined()) throw new Stopped('This app left the live session');
      };
      const check = async () => {
        joined();
        await on?.guard(input.basedOn, 'live');
        joined();
      };
      try {
        await check();
      } catch (error) {
        refused = { error };
        throw error;
      }
      // Once more when the save is sealed, just before it goes (#1311). What
      // the guard refuses then goes nowhere, as above; a session left
      // meanwhile only didn't take it, so it goes on from outside.
      const beforeSend = async () => {
        joined();
        try {
          await on?.guard(input.basedOn, 'live');
        } catch (error) {
          refused = { error };
          throw error;
        }
        joined();
      };
      try {
        const saved = await settledSave(
          ctx,
          (onSend) => restore(revisionId, { ...input, beforeSend, onSend }),
          check,
        );
        wrote = true;
        refused = null;
        return saved;
      } catch (error) {
        wrote = { error };
        throw error;
      }
    };
    // Refused either way, so before the draft view leaves its session for it.
    await ctx.heldChanges?.refuse([page.pageId]);
    // In the session already: the draft view goes on, everyone seeing it.
    const went = (await restoreLive?.(write)) ?? false;
    if (refused) throw (refused as { error: unknown }).error;
    const written = wrote as { error: unknown } | true | null;
    // Saved, though the session couldn't put it in: it went that way all the same.
    const live = went || written === true;
    // Whether it went through the session can't be learned, so it never also goes from outside.
    if (!live && written?.error instanceof RestoreUnknown) throw written.error;
    if (!live) {
      // Its own ID, which an answer lost on the way back is settled by.
      const outside = newId(RevisionId);
      // Checked while the draft view still knows who is in the session, and
      // again once it has left and saved, for a change waiting on this
      // device meanwhile; the server then refuses the write if anything was
      // saved on top since.
      const check = async () => {
        stillOpen();
        await on?.guard(on.basedOn, 'outside');
        // Again after the guard's waits, just before anything is sent.
        stillOpen();
      };
      await check();
      await beforeRestore?.();
      await check();
      await settledSave(
        ctx,
        (onSend) =>
          restore(revisionId, {
            revisionId: outside,
            ...(on && { basedOn: on.basedOn }),
            // Once more when the save is sealed, just before it goes (#1311).
            beforeSend: check,
            onSend,
          }),
        check,
      );
      await onRestored?.();
    }
    await contentChanged(queryClient, ctx, page);
    return live ? 'live' : 'outside';
  };
}
