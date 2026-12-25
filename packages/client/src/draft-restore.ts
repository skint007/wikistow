// A restore's save settled when its answer is lost (#971): History's
// **Restore as draft** and **Discard changes** (#945) on the web and the
// phone. Pure but for the server, and the connection each app gives it.
import { pageRoutes, type RevisionId } from '@wikistow/contracts';
import { ApiError, outcomeUnknown } from './api/client.ts';
import type { SentRestore, Written } from './operations/pages.ts';
import type { ClientContext } from './operations/session.ts';

/** Whether the server answers, as each app follows it: asked again by `check`. */
export type RestoreConnection = {
  check(): Promise<unknown>;
  get(): { online: boolean };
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
async function wasSaved(
  ctx: ClientContext,
  connection: RestoreConnection,
  revisionId: RevisionId,
): Promise<boolean> {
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
export class RestoreStopped extends Error {}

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
 * asking `check` just before (`restorePublished`'s `beforeSend`) and handing `onSend` the save as sent. Refused, or failed before it was sent,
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
export async function settledRestore(
  ctx: ClientContext,
  connection: RestoreConnection,
  save: (onSend: (sent: SentRestore | null) => void) => Promise<Written>,
  check: () => Promise<void>,
): Promise<Written> {
  // Null again once the server refused it, as when it is then sealed with newer keys.
  let sent: SentRestore | null = null;
  try {
    return await save((each) => (sent = each));
  } catch (error) {
    const lost = sent as SentRestore | null;
    if (!outcomeUnknown(error) || !lost) throw error;
    const { restore, sendAgain } = lost;
    // Looked for again whenever a refusal doesn't settle it: the first may have landed meanwhile.
    const unlessSaved = async () => {
      if (await wasSaved(ctx, connection, restore.revisionId)) return restore;
      throw new RestoreUnknown();
    };
    // A lookup that fails goes on to the tries below, as each later one does (#975).
    if (await wasSaved(ctx, connection, restore.revisionId).catch(notFound)) return restore;
    for (const wait of [...WAITS_MS, null]) {
      // Asked first, so the check's reads go, and the resend after it never
      // waits on the connection; while it doesn't answer, this waits instead.
      await connection.check();
      let checked = connection.get().online;
      if (checked) {
        try {
          await check();
        } catch (refusal) {
          if (refusal instanceof RestoreStopped || wait === null) return unlessSaved();
          checked = false;
        }
      }
      if (!checked) {
        if (wait === null) return unlessSaved();
        // A lookup that fails now uses up this try, as the check's refusal does.
        if (await wasSaved(ctx, connection, restore.revisionId).catch(notFound)) return restore;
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
