import {
  newId,
  pageOperations,
  RevisionId,
  type ClientContext,
  type PagePayload,
} from '@wikistow/client';
import { ApiError, outcomeUnknown } from '@wikistow/client/api';
import { pageRoutes } from '@wikistow/contracts';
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

/**
 * A restore that may have landed with its answer lost, through the session
 * or from outside it, when this app couldn't then learn whether it was
 * saved.
 */
export class RestoreUnknown extends Error {}

/**
 * Whether the revision `revisionId` was saved, as the server sends it;
 * `RestoreUnknown` if it can't say. Asked for alone, a saved revision is
 * always sent whole, never deferred, so only one sent counts: a found save
 * through a live session goes into its document.
 */
async function wasSaved(ctx: ClientContext, revisionId: RevisionId): Promise<boolean> {
  try {
    // The lost answer may have taken the app offline, where reads aren't
    // sent: the server is asked first, as for a write.
    await connection.check();
    const { revisions } = await ctx.api.call(pageRoutes.fetchRevisions, {
      body: { ids: [revisionId] },
    });
    return revisions.some(({ revision }) => revision.record.revisionId === revisionId);
  } catch {
    throw new RestoreUnknown();
  }
}

/** A lookup that couldn't be answered, which counts as nothing found yet. */
function notFound(failed: unknown): false {
  if (failed instanceof RestoreUnknown) return false;
  throw failed;
}

/**
 * How long to wait before each try again: while the first save is still
 * being saved (busy), or while the check refuses for now, as a live
 * session's stream comes back after the lost answer took it down too.
 */
const WAITS_MS = [500, 1000, 2000, 4000];

/**
 * How long a resend waits for its answer before it counts as lost: writes
 * keep no deadline of their own (`api`), and the person waits on this one.
 */
const RESEND_MS = 60_000;

/** The restore can't go on at all: the vault locked, or this app left the session. */
class Stopped extends Error {}

/**
 * Refusals of a resend that hold for the first save with its key too,
 * whenever it lands: the save's own checks past the key (`saveDraft`) on
 * what only moves on (the heads, the permission and key versions), or the
 * identical body, read the same way. Any other refusal may come before the
 * server looks at the key (the caller's session, the request's origin, a
 * 404 from outside the API), or may not hold a moment later (storage
 * freed, old drafts swept, a page back from the trash), and says nothing
 * of a first save still on its way. `duplicate` says the revision ID is
 * taken, which only this app's own save could have done.
 */
const REFUSES_THE_SAVE = new Set([
  'stale-head',
  'permission-version',
  'key-version',
  'region-mismatch',
  'binding-mismatch',
  'bad-signature',
  'recipients-mismatch',
  'missing-blob',
  'invalid-request',
]);

/** The first save with the key still being saved (`busy`), or a rate limit: both wait. */
const BUSY = new Set(['rate-limited', 'account-rate-limited']);

/**
 * A restore's save, settled if its answer is lost (#971). `save` sends it,
 * handing `onSend` the save as sent. Refused, or failed before it was sent,
 * it throws that: nothing was written. With its answer lost, it is looked
 * for by its revision ID; not found, or not answered, it may still be on its way (a proxy
 * can give up with a 504 while the server is still saving). So once `check`
 * lets it go again, the exact save is sent again under the same revision
 * ID and `Idempotency-Key`: the server answers as it did the first time if
 * that saved it, saves it now if not, and is busy while the first is still
 * being saved. A busy server, or a check that refuses, is tried again a
 * few times over some seconds, the check run again before each resend,
 * after asking the server whether it answers, so neither the check's reads
 * nor the resend wait on the connection. Resolves to what was saved;
 * throws the server's refusal of the resend, with nothing written, or
 * `RestoreUnknown` when that can't be learned: the server can't be asked
 * over those seconds, the resend's answer is lost too, it stays busy, it is refused in a way
 * that may come before the server looks at its key, or the check still
 * refuses (at once when it stopped), while the first may still land.
 */
async function settledSave(
  ctx: ClientContext,
  save: (onSend: (sent: pageOperations.SentRestore) => void) => Promise<pageOperations.Written>,
  check: () => Promise<void>,
): Promise<pageOperations.Written> {
  let sent: pageOperations.SentRestore | null = null;
  try {
    return await save((each) => (sent = each));
  } catch (error) {
    const lost = sent as pageOperations.SentRestore | null;
    if (!outcomeUnknown(error) || !lost) throw error;
    const { restore, sendAgain } = lost;
    // Looked for again whenever a refusal doesn't settle it: the first may have landed meanwhile.
    const unlessSaved = async () => {
      if (await wasSaved(ctx, restore.revisionId)) return restore;
      throw new RestoreUnknown();
    };
    // A lookup that fails goes on to the tries below, as each later one does (#975).
    if (await wasSaved(ctx, restore.revisionId).catch(notFound)) return restore;
    for (const wait of [...WAITS_MS, null]) {
      // Asked first, so the check's reads go, and the resend after it never
      // waits on the connection; while it doesn't answer, this waits instead.
      await connection.check();
      let checked = connection.get().online;
      if (checked) {
        try {
          await check();
        } catch (refusal) {
          if (refusal instanceof Stopped || wait === null) return unlessSaved();
          checked = false;
        }
      }
      if (!checked) {
        if (wait === null) return unlessSaved();
        // A lookup that fails now uses up this try, as the check's refusal does.
        if (await wasSaved(ctx, restore.revisionId).catch(notFound)) return restore;
      }
      if (checked) {
        const deadline = new AbortController();
        const timer = setTimeout(() => deadline.abort(), RESEND_MS);
        try {
          return await sendAgain(deadline.signal);
        } catch (again) {
          if (outcomeUnknown(again)) throw new RestoreUnknown();
          const code = again instanceof ApiError ? again.code : null;
          if (code !== null && REFUSES_THE_SAVE.has(code)) throw again;
          if (code === null || !BUSY.has(code) || wait === null) return unlessSaved();
        } finally {
          clearTimeout(timer);
        }
      }
      // Nothing tells this app when the first save finishes but its key, nor
      // when its session's stream is back, so it waits and asks again.
      await new Promise((resolve) => setTimeout(resolve, wait ?? 0));
    }
    return unlessSaved();
  }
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
      try {
        const saved = await settledSave(
          ctx,
          (onSend) => restore(revisionId, { ...input, onSend }),
          check,
        );
        wrote = true;
        return saved;
      } catch (error) {
        wrote = { error };
        throw error;
      }
    };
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
