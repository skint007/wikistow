// What another app shared (#1046), from when the app takes it until it is
// saved or dropped. Held here, outside the screens, so a lock or a
// restart of the signed-in screens mid-save comes back to the same share
// and the same page once the vault opens again; deleted on signing out.
import type { AttachmentRef } from '@wikistow/client';
import type { FolderId, PageId, RevisionId, SpaceId } from '@wikistow/contracts';
import { clearShared, dropShared, takeShared, type Shared } from '../modules/wikistow-share';

/**
 * How far saving a share got, so trying again goes on from there: the IDs
 * its page is made under, chosen once, so a page whose answer was lost
 * isn't made twice (`sent`), where and as what it was made, and each file
 * attached, or left out for good, by its copy's path.
 */
export type ShareProgress = {
  /** The page's, its first draft's, and the draft with the files', so that one sent again is known too. */
  ids: { pageId: PageId; revisionId: RevisionId; filesRevisionId: RevisionId };
  /** A request to make the page may have gone: where, and titled what, it then stays. */
  sent: boolean;
  target: { spaceId: SpaceId; folderId: FolderId | null; title: string } | null;
  /** The page is made, here or on the server. */
  made: boolean;
  /**
   * Found made (`duplicate`), on the server: a change waiting for it, as
   * one another window kept, isn't this share's, which saves to the server
   * only from then on (#1127), unless the server answers it as a conflict:
   * then it is kept on this phone, stopped (#1180).
   */
  found: boolean;
  attached: Map<string, AttachmentRef>;
  /**
   * When the upload of each file the server took at attach started, by its
   * blob hash: the queue's own record of that ends with a lock (#1071).
   */
  uploaded: Map<string, number>;
  leftOut: Set<string>;
  /** A request to save the draft with the files may have gone. */
  filesSent: boolean;
  /**
   * A refusal of the files' draft for one of its files, not yet put down to
   * which (`check`), or found to be none of those held (`online`): either
   * way, settled online before the draft is tried again.
   */
  refusal: 'check' | 'online' | null;
  /** The draft with the files is saved. */
  saved: boolean;
  /**
   * Saved on this phone, as a conflict with someone's change that landed on
   * its page first, found made (#1180): for the person to merge.
   */
  conflict: boolean;
  /** The person chose not to save it, after its page may have been made. */
  dropped: boolean;
  /** A save under way, which another waits for first. */
  running: Promise<unknown> | null;
  /** Lets go of the files the queue keeps from reclaiming for this share (`OfflineQueue.hold`). */
  release: (() => void) | null;
};

export type HeldShare = { shared: Shared; progress: ShareProgress };

let held: HeldShare | null = null;
let turn: Promise<unknown> = Promise.resolve();
// Counts sign-outs: a share taken for a session before one is let go, not held.
let generation = 0;

/** The share being saved, if one is. */
export const heldShare = () => held;

/**
 * The share to show: the one held, or the oldest the app hasn't taken yet,
 * then held. One with nothing the app could read is let go, `unreadable`
 * told, and the next looked at. Taken one at a time.
 */
export function nextShare(
  ids: () => ShareProgress['ids'],
  unreadable: () => void,
): Promise<HeldShare | null> {
  const asked = generation;
  const next = turn.then(async (): Promise<HeldShare | null> => {
    while (!held) {
      if (asked !== generation) return null;
      const found = await takeShared();
      if (!found) return null;
      if (asked !== generation) {
        // Taken as the session that asked signed out: it goes too.
        for (const file of found.files) dropShared(file.path);
        return null;
      }
      if (found.text?.trim() || found.files.length > 0) {
        held = {
          shared: found,
          progress: {
            ids: ids(),
            sent: false,
            target: null,
            made: false,
            attached: new Map(),
            uploaded: new Map(),
            leftOut: new Set(),
            found: false,
            filesSent: false,
            refusal: null,
            saved: false,
            conflict: false,
            dropped: false,
            running: null,
            release: null,
          },
        };
      } else if (found.refused > 0) unreadable();
    }
    return held;
  });
  turn = next.catch(() => null);
  return next;
}

/** Done with `share`, saved or dropped: its copies deleted, and it no longer held. */
export function letGo(share: HeldShare) {
  for (const file of share.shared.files) dropShared(file.path);
  // Its files are the queue's to reclaim again, once no change names them.
  share.progress.release?.();
  if (held === share) held = null;
}

/** Signing out: the share held and every one waiting go, with all their copies. */
export function forgetShares() {
  generation += 1;
  held?.progress.release?.();
  held = null;
  clearShared();
}
