// What another app shared (#1046), from when the app takes it until it is
// saved or dropped. Held here, outside the screens, so a lock or a
// restart of the signed-in screens mid-save comes back to the same share
// and the same page once the vault opens again. It goes to whichever account
// is open as it is saved, and from then on is that account's alone (#1866):
// no other sees it, and signing out of that one deletes it.
import type { AttachmentRef } from '@wikistow/client';
import type { FolderId, PageId, RevisionId, SpaceId } from '@wikistow/contracts';
import { clearShared, dropShared, takeShared, type Shared } from '../modules/wikistow-share';
import type { Slot } from './fresh-install';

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

export type HeldShare = {
  shared: Shared;
  progress: ShareProgress;
  /** The account it is being saved to, from the first press of Save; null while it may go to any. */
  account: Slot | null;
};

let held: readonly HeldShare[] = [];
let turn: Promise<unknown> = Promise.resolve();
// Counts the times every share was let go of: one being taken then goes too.
let generation = 0;

/** The share for the account in `slot` to save: its own, or the oldest no account began to. */
export const heldShare = (slot: Slot): HeldShare | null =>
  held.find((share) => share.account === slot) ??
  held.find((share) => share.account === null) ??
  null;

/** Whether `share` is still held, not let go of meanwhile, as by signing out. */
export const stillHeld = (share: HeldShare): boolean => held.includes(share);

/**
 * `share` is saved to the account in `slot` from now on, until `save` ends
 * with nothing sent for it. Nothing runs for one another account has.
 */
export async function savingTo<T>(
  share: HeldShare,
  slot: Slot,
  save: () => Promise<T>,
): Promise<T | 'gone'> {
  if (share.account !== null && share.account !== slot) return 'gone';
  share.account = slot;
  try {
    return await save();
  } finally {
    // Nothing of it may be in the account: any can have it.
    if (!share.progress.sent && share.progress.running === null) share.account = null;
  }
}

/**
 * The share to show in the account in `slot`: the one held for it, or the
 * oldest the app hasn't taken yet, then held. One with nothing the app could
 * read is let go, `unreadable` told, and the next looked at. Taken one at a
 * time.
 */
export function nextShare(
  slot: Slot,
  ids: () => ShareProgress['ids'],
  unreadable: () => void,
): Promise<HeldShare | null> {
  const asked = generation;
  const next = turn.then(async (): Promise<HeldShare | null> => {
    while (!heldShare(slot)) {
      if (asked !== generation) return null;
      const found = await takeShared();
      if (!found) return null;
      if (asked !== generation) {
        // Taken as the last account signed out: it goes too.
        for (const file of found.files) dropShared(file.path);
        return null;
      }
      if (found.text?.trim() || found.files.length > 0) {
        const share: HeldShare = {
          shared: found,
          account: null,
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
        held = [...held, share];
      } else if (found.refused > 0) unreadable();
    }
    return heldShare(slot);
  });
  turn = next.catch(() => null);
  return next;
}

/** Done with `share`, saved or dropped: its copies deleted, and it no longer held. */
export function letGo(share: HeldShare) {
  for (const file of share.shared.files) dropShared(file.path);
  // Its files are the queue's to reclaim again, once no change names them.
  share.progress.release?.();
  held = held.filter((each) => each !== share);
}

/**
 * Signing out of the account in `slot`: the share being saved to it goes.
 * With `all`, as when no account is left, every one waiting goes too, with
 * all their copies.
 */
export function forgetShares(slot: Slot, { all }: { all: boolean }) {
  for (const share of held) if (share.account === slot) letGo(share);
  if (!all) return;
  generation += 1;
  for (const share of held) share.progress.release?.();
  held = [];
  clearShared();
}
