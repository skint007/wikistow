import type { ClientContext, queueOperations } from '@wikistow/client';
import { pageStopped } from '../offline-changes';
import { ticksQueued } from '../reading-ticks';
import type { PageId } from '@wikistow/contracts';
import { useEffect, useState } from 'react';

type QueuedPublish = queueOperations.QueuedPublish;

/**
 * A page's Publish in this phone's queue: one waiting to be sent, and one
 * that stopped; and the page's change waiting with it, which a Publish its
 * ticks queued publishes (#1251).
 */
export type QueuedPublishes = {
  waiting: QueuedPublish | null;
  stopped: QueuedPublish | null;
  change: queueOperations.QueuedPage | null;
  /** The page's change that stopped, not a Publish: it waits for the person to choose (#1728). */
  needsChoice: queueOperations.QueueEntry | null;
  /**
   * Whether they are what ticks waiting offline leave, and nothing else of
   * the page's waits (`ticksQueued`): what Undo takes back (#1385).
   */
  undoable: boolean;
};

const NONE: QueuedPublishes = {
  waiting: null,
  stopped: null,
  change: null,
  needsChoice: null,
  undoable: false,
};

/**
 * The page's Publish in this phone's queue, followed from the queue
 * itself: read as the screen opens and again on each of the queue's
 * events, and with each load of the page, apart from that load, so a
 * send that stops it, or one that lands, shows at once, never a read taken
 * before it. Only the newest read counts; one that fails for now leaves
 * what was shown, until the next event or load. It is only shown: what
 * Unpublish decides on is read again, strictly, as it goes.
 */
export function useQueuedPublish(
  ctx: ClientContext,
  pageId: PageId,
  editor: boolean,
  /** Read again when this changes, as with each load of the page. */
  again: number,
) {
  const [shown, setShown] = useState<{ pageId: PageId; publishes: QueuedPublishes }>({
    pageId,
    publishes: NONE,
  });
  const queue = editor ? (ctx.keptContent?.queue ?? null) : null;
  useEffect(() => {
    if (!queue) return;
    let asked = 0;
    let gone = false;
    const read = () => {
      const now = ++asked;
      // Strictly: an entry that can't be read for now leaves what was shown.
      void queue
        .waitingNow(pageId)
        .then((entries) => {
          if (gone || now !== asked) return;
          const publishes = entries.filter(
            (entry): entry is QueuedPublish => entry.kind === 'publish',
          );
          const waiting = publishes.find((entry) => entry.failure === null) ?? null;
          const change =
            entries.find((entry): entry is queueOperations.QueuedPage => entry.kind === 'page') ??
            null;
          const queued = ticksQueued(entries);
          setShown({
            pageId,
            publishes: {
              waiting,
              stopped: publishes.find((entry) => entry.failure !== null) ?? null,
              change,
              needsChoice: pageStopped(entries),
              // Not in place of a publish that may have landed (`undoTicked`, #1913).
              undoable: queued !== null && !queued.publish.orOn,
            },
          });
        })
        .catch(() => {});
    };
    const stop = queue.subscribe(() => read());
    read();
    return () => {
      gone = true;
      stop();
    };
  }, [queue, pageId, again]);
  // Another page's, as the screen turned to it, isn't this one's.
  return queue && shown.pageId === pageId ? shown.publishes : NONE;
}
