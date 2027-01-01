// A page left offline while its live session holds typing no draft has
// (#1906). What was typed is kept on the device, and the session goes on
// without its editor, as it would on screen: it may resume within its join's
// 30 s, and it alone knows what of the typing the server took. Opened again
// meanwhile, the page shows that same session, so the person's own text never
// meets itself in a merge, as it would with one session ending beside another.
import type { PageId } from '@wikistow/client';
import type { DraftSession } from './draft-session';

/** A draft session with what its view holds beside it, as the page is left and opened again. */
export type OpenedDraft = {
  session: Pick<DraftSession, 'unfinished' | 'subscribe' | 'goOn' | 'close' | 'drop'>;
  /** Stop telling the session what the queue says of its page. */
  stop: () => void;
};

/** What ends a session left to go on. */
type Ends = {
  /** Hear of each change to the page's entries in this device's queue. */
  onQueueChanged(listener: () => void): () => void;
  /** Whether what the session kept still waits as it kept it, with nothing of the page's beside it. */
  asKept(): Promise<boolean>;
  /** Hear of the vault locking, or opening as another session, as replacing the keys opens one. */
  onLock(listener: () => void): () => void;
};

/**
 * How long one goes on at most: past its join's 30 s and the minute the
 * server keeps a session nobody is in. Nothing it could still resume or join
 * again is left then, and the queue sends what was kept.
 */
export const LEFT_MS = 120_000;

const left = new Map<PageId, { opened: OpenedDraft; release: () => void; drop: () => void }>();

/** The session `pageId`'s view was left with, while it goes on. */
export const leftDraft = (pageId: PageId): OpenedDraft | null => left.get(pageId)?.opened ?? null;

/** `opened` is on screen again, and goes on there. */
export function showLeft(pageId: PageId, opened: OpenedDraft) {
  const found = left.get(pageId);
  if (found?.opened !== opened) return;
  left.delete(pageId);
  found.release();
}

/**
 * `pageId`'s view goes away: `opened` goes on without it until its typing is
 * saved, the person has to choose (the change kept says so then), or
 * `LEFT_MS`. It ends at once, saving nothing more, where the vault locks, or
 * where the change it kept was discarded, saved into or is to be published:
 * from then on the queue has it, and the session would bring back what was
 * discarded, or take the change from under the publish.
 */
export function leaveDraft(pageId: PageId, opened: OpenedDraft, ends: Ends) {
  const { session } = opened;
  // One left before, which the page didn't show again, is over.
  left.get(pageId)?.drop();
  const end = ({ saving }: { saving: boolean }) => {
    if (left.get(pageId)?.opened !== opened) return;
    showLeft(pageId, opened);
    opened.stop();
    if (saving) session.close();
    else session.drop();
  };
  const look = () => {
    if (!session.unfinished()) end({ saving: true });
  };
  const timer = setTimeout(() => end({ saving: true }), LEFT_MS);
  const stops = [
    () => clearTimeout(timer),
    session.subscribe(look),
    ends.onLock(() => end({ saving: false })),
    ends.onQueueChanged(() => {
      void ends.asKept().then((kept) => {
        if (!kept) end({ saving: false });
      });
    }),
  ];
  left.set(pageId, {
    opened,
    release: () => {
      for (const stop of stops) stop();
    },
    drop: () => end({ saving: false }),
  });
  session.goOn();
  look();
}
