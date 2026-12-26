// Saving a share (#1046) as a new page, apart from its sheet
// (`ShareSheet.tsx`), so it can be tested without the phone: what it
// reads, where it saves, and whether it is still the share held, come in
// as `ShareSaving`.
import type { AttachmentRef, ClientContext } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import type { PagesLibrary } from './pages';
import { sharedMarkdown, type SharePlace } from './share';
import type { HeldShare, ShareProgress } from './shares-in';

export const signedOutError = (error: unknown) =>
  error instanceof ApiError && error.code === 'unauthenticated';

/** Refused on this phone, unsent, for a change waiting here (`ChangesHeld`, #1549), by its name. */
const heldHere = (error: unknown) => error instanceof Error && error.name === 'ChangesHeld';

/** A refusal that says the request did nothing: a 4xx, not an answer lost or a 5xx, or one unsent. */
const refused = (error: unknown) =>
  heldHere(error) || (error instanceof ApiError && error.status >= 400 && error.status < 500);

/**
 * The server's word that this file can't go in: too large, or of a kind it
 * won't take. Not a full account (`storage-full`), which room made fixes.
 */
const fileRefused = (error: unknown) =>
  error instanceof ApiError &&
  // A proxy's own 413, with a page of its own for an answer, counts too.
  ((error.status === 413 && error.code !== 'storage-full') || error.code === 'unsupported-image');

/**
 * How long after the server took a file at attach the share counts on it
 * having it still, as the queue counts on what it uploaded (`notUploaded`):
 * well within the day the server keeps an upload no version lists.
 */
const UPLOADED_MS = 60 * 60 * 1000;

export type ShareSaving = {
  ctx: ClientContext;
  library: Pick<PagesLibrary, 'pageWriter' | 'editing' | 'newPayload' | 'uploadHeld' | 'saveDraft'>;
  /** Online, and the session confirmed (`live`). */
  online: () => boolean;
  /** A shared file's bytes, by its copy's path. */
  read: (path: string) => Promise<Uint8Array>;
  /** Still the share held (`heldShare`), not let go of meanwhile, as by signing out. */
  stillHeld: () => boolean;
};

export type Outcome =
  | {
      kind: 'saved';
      pageId: string;
      waiting: boolean;
      leftOut: boolean;
      /** Its files' draft waits on this phone as a conflict, to merge (#1180). */
      conflict: boolean;
    }
  /** None of its files went in, and it has no text: its page stays, empty. */
  | { kind: 'empty' }
  | { kind: 'tooLong' }
  /** `held`: for a change waiting on this phone that it can't read now. */
  | { kind: 'failed'; held?: true }
  | { kind: 'signedOut' }
  | { kind: 'gone' };

/**
 * Those of `refs` the server may not have: held in this phone's queue, and
 * neither uploaded from this session within the hour (`notUploaded`) nor
 * taken by the server at attach within the hour (`progress.uploaded`). The
 * queue's record goes with a lock; the share's outlasts it (#1071).
 */
async function onlyHere(
  queue: NonNullable<ClientContext['keptContent']>['queue'] | undefined,
  progress: ShareProgress,
  refs: readonly AttachmentRef[],
): Promise<AttachmentRef[]> {
  return ((await queue?.notUploaded(refs)) ?? []).filter((ref) => {
    const at = progress.uploaded.get(ref.blobHash);
    const since = at === undefined ? Infinity : Date.now() - at;
    return !(since >= 0 && since < UPLOADED_MS);
  });
}

/**
 * Saves `share` in `place` as the web's clipper saves a clip: the page with
 * its text first (`newPageDraft`), then each file attached, then the draft
 * again with their links, through the page writer, so offline it waits in
 * this phone's queue. Goes on from where an earlier try stopped (its
 * `progress`): the page is made under the IDs chosen first, so one whose
 * answer was lost is found, not made twice, and where it went stays. A
 * file the server refuses, or past a version's files, is left out; any
 * other failure stops, to be tried again. Nothing is put in the trash: a
 * page made stays, as the clipper's does, and the person is told.
 */
export async function saveShare(
  saving: ShareSaving,
  share: HeldShare,
  place: SharePlace,
  title: string,
  gone: () => boolean,
  /** Tried again once already, after a file was refused with the draft. */
  again = false,
): Promise<Outcome> {
  const { ctx, library, online } = saving;
  const { shared, progress } = share;
  const writer = library.pageWriter(ctx, online);
  const failure = (error: unknown): Outcome =>
    signedOutError(error)
      ? { kind: 'signedOut' }
      : { kind: 'failed', ...(heldHere(error) && { held: true as const }) };
  const target = progress.target ?? { spaceId: place.spaceId, folderId: place.folderId, title };
  if (!progress.made) {
    // Too long for a page is said before anything is made or queued.
    try {
      library.editing.checkPayloadSize(
        library.newPayload({ title: target.title, markdown: sharedMarkdown(shared.text, []) }),
      );
    } catch {
      return { kind: 'tooLong' };
    }
    const sentBefore = progress.sent;
    progress.target = target;
    progress.sent = true;
    try {
      await writer.newPageDraft({
        spaceId: target.spaceId,
        parentId: target.folderId,
        title: target.title,
        markdown: sharedMarkdown(shared.text, []),
        ids: { ...progress.ids, sent: sentBefore },
      });
    } catch (error) {
      // Its IDs are its own, chosen at random for this share: taken, they
      // name the page it made, by an earlier try whose answer was lost, or
      // by this one, as when the writer's fallback finds a change another
      // window kept for it once made. It's there either way (#1127).
      const made = error instanceof ApiError && error.code === 'duplicate';
      if (!made) {
        // Refused, so not made: another place may be chosen.
        if (refused(error) && !sentBefore) {
          progress.sent = false;
          progress.target = null;
        }
        return failure(error);
      }
      progress.found = true;
    }
    progress.made = true;
  }
  const page = { spaceId: target.spaceId, pageId: progress.ids.pageId };
  // A file held here sent to the server alone, noted once taken, from when
  // it started, so no try after sends it again, which a server past a
  // lowered limit would refuse (#1071, #1127).
  const sendHeld = async (ref: AttachmentRef, blob: Uint8Array) => {
    const started = Date.now();
    await library.uploadHeld(ctx, page, blob);
    progress.uploaded.set(ref.blobHash, started);
  };
  // How it ended, saved.
  const saved = async (): Promise<Outcome> => {
    // Anything of it still in this phone's queue: not on the server yet, so
    // nothing to open there.
    // Found made, its page is on the server: what waits there is another's,
    // not read, or the share's own conflict, which `conflict` says.
    const queued = progress.found
      ? null
      : await ctx.keptContent?.queue.entryNow(page.pageId).catch(() => null);
    return {
      kind: 'saved',
      pageId: page.pageId,
      // Found made, nothing waits to be sent for it: a change waiting there is
      // another's, or its own, stopped as a conflict (`conflict`).
      waiting: Boolean(queued) && !progress.found,
      leftOut: shared.refused > 0 || progress.leftOut.size > 0,
      conflict: progress.conflict,
    };
  };
  // The files' draft of a page found made, refused by the server as
  // someone else's change landed first (`stale-head`, answered only once it
  // found the draft's own ID unused): kept in this phone's queue on the
  // first draft, stopped as a conflict, never sent until the person merges
  // it, as any change of this phone's that met one. On that draft as given,
  // never moved onto the change this phone's queue just sent (`asBased`),
  // whose text it doesn't hold. Only where nothing waits for the page there,
  // its draft (`seen: null`, under the queue's lock) nor anything else, as a
  // publish, so no other window's change is written over or held back; else
  // it is tried again once that has gone. Only while every file it names
  // is held here, which its send uploads again before it, whenever the
  // person merges: never relying on an upload the server lets go of after a
  // day. One this phone lacks, as one a change of keys failed to move,
  // leaves it to be tried again, as the share's offline save waits, and the
  // share's copies stay (#1180).
  const keptAsConflict = async (
    payload: Parameters<typeof library.saveDraft>[1]['payload'],
    refs: readonly AttachmentRef[],
  ): Promise<Outcome> => {
    const queue = ctx.keptContent?.queue;
    if (!queue) return { kind: 'failed' };
    try {
      if ((await queue.held(refs)).length < refs.length) return { kind: 'failed' };
      // Nothing waits for the page here at all, as a publish another window
      // queued after its change, which the conflict would hold back, or stop:
      // read strictly, so one that can't be read now never counts as none.
      if ((await queue.waitingNow(page.pageId)).length > 0) return { kind: 'failed' };
      await queue.saveDraft({
        page,
        basedOn: progress.ids.revisionId,
        region: null,
        payload,
        seen: null,
        stopped: true,
        asBased: true,
      });
    } catch (error) {
      return failure(error);
    }
    progress.conflict = true;
    progress.refusal = null;
    progress.saved = true;
    return saved();
  };
  for (const file of shared.files) {
    if (gone()) return { kind: 'gone' };
    if (progress.attached.has(file.path) || progress.leftOut.has(file.path)) continue;
    if (progress.attached.size >= library.editing.maxAttachments) {
      progress.leftOut.add(file.path);
      continue;
    }
    let bytes: Uint8Array;
    try {
      bytes = await saving.read(file.path);
    } catch {
      progress.leftOut.add(file.path);
      continue;
    }
    try {
      // As the editor and the clipper attach: online, to the server at
      // once, which says then if it won't take this one, and held in this
      // phone's queue too until the draft naming it lands; offline, held
      // there only.
      const started = Date.now();
      const input = { name: file.name, mediaType: file.mediaType, bytes };
      // Found made, online: to the server at once, as a live session's
      // editor attaches, whatever waits for the page here, which is another
      // window's change, not where this share's draft goes (#1191).
      const ref =
        progress.found && online()
          ? await writer.draft(page, { seen: null }).attach(input, { server: true })
          : await writer.attach(page, input);
      progress.attached.set(file.path, ref);
      const queue = ctx.keptContent?.queue;
      // Taken by the server just now, as the queue says while this session
      // lasts: noted here too, from when it started, so after a lock the
      // check for a refused file still leaves it be (#1071). Unknown, as
      // with the queue closed meanwhile, counts as not taken.
      if (queue) {
        const [kept, here] = await Promise.all([
          queue.held([ref]).catch(() => []),
          queue.notUploaded([ref]).catch(() => [ref]),
        ]);
        if (kept.length === 1 && here.length === 0) progress.uploaded.set(ref.blobHash, started);
      }
      // Held across locks, as this share is, until it's let go of (`letGo`),
      // unless that happened as it was attached, as when signed out.
      if (queue && saving.stillHeld()) {
        queue.hold(progress, [ref]);
        progress.release = () => queue.release(progress);
      }
    } catch (error) {
      // Refused for good, as one too large: the rest go on without it. Any
      // other failure, as a time-out or too many requests, is tried again.
      if (fileRefused(error)) {
        progress.leftOut.add(file.path);
        continue;
      }
      return failure(error);
    }
  }
  if (gone()) return { kind: 'gone' };
  const refs = shared.files.flatMap((file): AttachmentRef[] => {
    const ref = progress.attached.get(file.path);
    return ref ? [ref] : [];
  });
  if (!shared.text?.trim() && refs.length === 0) return { kind: 'empty' };
  if (refs.length > 0 && !progress.saved) {
    const payload = {
      ...library.newPayload({
        title: target.title,
        markdown: sharedMarkdown(shared.text, refs),
      }),
      attachments: refs,
    };
    try {
      library.editing.checkPayloadSize(payload);
    } catch {
      return { kind: 'tooLong' };
    }
    if (!online()) {
      // Offline, a file the queue doesn't hold, as one attached in an
      // earlier session that kept nothing on this phone, waits to be online:
      // each attached since is held there, those uploaded online too (#1048).
      // An earlier try whose answer was lost goes as sent under its ID (#1049).
      const held = (await ctx.keptContent?.queue.held(refs)) ?? [];
      if (held.length < refs.length) return { kind: 'failed' };
    }
    // A file refused with the draft, not yet put down to one: each file
    // held here goes up again alone, as held, sealed already, to the
    // server only, so the one it refuses is left out and let go of, and
    // the rest stay as they are. Online only, and finished before the
    // draft is tried again, so a refused file never waits in the queue.
    if (progress.refusal !== null && !online()) return { kind: 'failed' };
    if (progress.refusal === 'check') {
      const queue = ctx.keptContent?.queue;
      let found = false;
      // Not those the server took from here within the hour, which a
      // server that takes no hash may refuse again (#1048, #1071).
      for (const ref of await onlyHere(queue, progress, refs)) {
        // One that can't be read can't be checked, nor sent: tried again.
        const blob = await queue?.blob(ref.blobHash).catch(() => null);
        if (!blob) return { kind: 'failed' };
        try {
          await sendHeld(ref, blob);
        } catch (error) {
          if (!fileRefused(error)) return failure(error);
          found = true;
          for (const file of shared.files) {
            if (progress.attached.get(file.path)?.blobHash !== ref.blobHash) continue;
            progress.attached.delete(file.path);
            progress.leftOut.add(file.path);
          }
          void queue?.sent([ref]).catch(() => {});
        }
      }
      progress.refusal = found ? null : 'online';
      // Saved again without the one refused.
      if (found) return saveShare(saving, share, place, title, gone, again);
    }
    const filesBefore = progress.filesSent;
    progress.filesSent = true;
    try {
      // Found made, its page is the server's, where another window may have
      // kept a change for it, here or elsewhere: the files' draft goes to the
      // server only, online, as below, never into a change waiting in this
      // phone's queue, so it writes over nothing, and a change waiting meets
      // it as a conflict (#1127). Only a conflict the server answered goes
      // into the queue, as a change of its own, stopped (#1180). Offline, it
      // waits to be online.
      if (progress.found) {
        if (!online()) return { kind: 'failed' };
        const queue = ctx.keptContent?.queue;
        // A file refused for good doesn't stop the draft's own request, as
        // the page writer's doesn't: the server may have it still, and only
        // `missing-blob` says it doesn't, bringing back that refusal (#1048).
        let refusedFile: unknown = null;
        // Each refused so, with why.
        const refusedRefs: { ref: AttachmentRef; error: unknown }[] = [];
        for (const ref of await onlyHere(queue, progress, refs)) {
          const blob = await queue?.blob(ref.blobHash).catch(() => null);
          if (!blob) return { kind: 'failed' };
          try {
            await sendHeld(ref, blob);
          } catch (error) {
            // Any 413, a full account too, which a file the server holds
            // already takes no room in.
            const refusedHere =
              fileRefused(error) || (error instanceof ApiError && error.status === 413);
            if (!refusedHere) throw error;
            refusedFile = error;
            refusedRefs.push({ ref, error });
          }
        }
        // What the server answered the request itself, if it went: a
        // `stale-head` from before it, as for a base draft retention
        // removed, says nothing of whether an earlier try landed.
        let answered: unknown = null;
        try {
          await library.saveDraft(ctx, {
            page,
            basedOn: progress.ids.revisionId,
            payload,
            revisionId: progress.ids.filesRevisionId,
            requestFailed: (error) => void (answered = error),
          });
        } catch (error) {
          const missing = error instanceof ApiError && error.code === 'missing-blob';
          if (missing && refusedFile) throw refusedFile;
          // Someone's change landed on the page first, as another window's
          // this phone's queue sent: never on top of it unseen, nor tried
          // again on the first draft for ever. Kept on this phone as a
          // conflict, for the person to merge (#1180).
          if (error === answered && error instanceof ApiError && error.code === 'stale-head') {
            // A conflict never keeps a file the server just refused, which
            // its send would meet again: refused for good, as too large, it
            // is left out, and the draft goes again without it; the account
            // full, it's tried again once there's room (#1180).
            const full = refusedRefs.find((each) => !fileRefused(each.error));
            if (full) throw full.error;
            if (refusedRefs.length === 0) return keptAsConflict(payload, refs);
            for (const { ref } of refusedRefs) {
              for (const file of shared.files) {
                if (progress.attached.get(file.path)?.blobHash !== ref.blobHash) continue;
                progress.attached.delete(file.path);
                progress.leftOut.add(file.path);
              }
            }
            void queue?.sent(refusedRefs.map(({ ref }) => ref)).catch(() => {});
            return saveShare(saving, share, place, title, gone, again);
          }
          throw error;
        }
        void queue?.sent(refs).catch(() => {});
        progress.refusal = null;
        progress.saved = true;
        return saved();
      }
      const drafts = writer.draft(page, { seen: null });
      const waitingHead = await drafts.waitingHead();
      if (progress.refusal === 'online') {
        // Refused for a file none of those held was found to be alone: to
        // the server only, never into the queue, where it would be refused
        // again once the share is gone. Its files go up first, as held;
        // with no answer, it's tried again.
        if (waitingHead) return { kind: 'failed' };
        const queue = ctx.keptContent?.queue;
        for (const ref of await onlyHere(queue, progress, refs)) {
          const blob = await queue?.blob(ref.blobHash).catch(() => null);
          if (!blob) return { kind: 'failed' };
          await sendHeld(ref, blob);
        }
        await library.saveDraft(ctx, {
          page,
          basedOn: progress.ids.revisionId,
          payload,
          revisionId: progress.ids.filesRevisionId,
        });
        void queue?.sent(refs).catch(() => {});
      } else {
        // Under the ID chosen once: sent again after an answer was lost, it
        // is found landed (`duplicate`) rather than refused as stale, from
        // the queue too, where it waits as sent under it (#1049).
        await drafts.save({
          basedOn: waitingHead ?? progress.ids.revisionId,
          payload,
          revisionId: progress.ids.filesRevisionId,
          sent: filesBefore,
        });
      }
    } catch (error) {
      if (!(error instanceof ApiError && error.code === 'duplicate')) {
        // Refused, so this try didn't land; one before it still may have.
        if (refused(error) && !filesBefore) progress.filesSent = false;
        // A file refused with the draft: found before it's tried again.
        if (fileRefused(error)) {
          progress.refusal = 'check';
          if (!again) return saveShare(saving, share, place, title, gone, true);
        }
        return failure(error);
      }
      // Landed by an earlier try: its files held here go, as after any save that lands.
      void ctx.keptContent?.queue.sent(refs).catch(() => {});
    }
    progress.refusal = null;
    progress.saved = true;
  }
  return saved();
}
