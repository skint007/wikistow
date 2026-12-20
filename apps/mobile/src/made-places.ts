// Folders made on this phone and not sent yet, as places in the New tab
// (#1292), as the web's tree offers them: a page or folder made in one waits
// on this phone behind it, and goes once it is sent. Which places hold such
// a folder, and whether one is offered still, by the queue as last read.
// Kept apart from the screens, so it runs in Node's tests.
import type { queueOperations } from '@wikistow/client';
import type { FolderId } from '@wikistow/contracts';

type Entry = queueOperations.QueueEntry;

/** The folders made on this phone that a queue read holds, each waiting or stopped. */
export type MadeState = ReadonlyMap<string, 'waiting' | 'stopped'>;

export const madeState = (entries: readonly Entry[]): MadeState =>
  new Map(
    entries.flatMap((entry) =>
      entry.kind === 'folder'
        ? [[entry.id, entry.failure === null ? 'waiting' : 'stopped'] as const]
        : [],
    ),
  );

/**
 * For each folder of a tree, the folders made on this phone (`made`) in it
 * and above it, nearest first: none for a folder the server has, with
 * none made here above it. Walked once a tree, each folder's chain read
 * from the one above it.
 */
export function madeAbove(
  folders: readonly { id: FolderId; parentId: FolderId | null }[],
  made: MadeState,
): Map<FolderId, FolderId[]> {
  const parents = new Map(folders.map((folder) => [folder.id, folder.parentId]));
  const found = new Map<FolderId, FolderId[]>();
  for (const folder of folders) {
    // Up to the first folder already worked out, or the top.
    const climb: FolderId[] = [];
    const seen = new Set<FolderId>();
    let id: FolderId | null = folder.id;
    while (id !== null && parents.has(id) && !found.has(id) && !seen.has(id)) {
      seen.add(id);
      climb.push(id);
      id = parents.get(id) ?? null;
    }
    let above = id !== null ? (found.get(id) ?? []) : [];
    for (const each of climb.reverse()) {
      above = made.has(each) ? [each, ...above] : above;
      found.set(each, above);
    }
  }
  return found;
}

/**
 * Whether a place is offered, by the newest read of the queue (`now`):
 * one in no folder made here always; one in folders made here only while
 * each still waits there, not stopped and not gone, as when discarded, or
 * sent, until the places load again from that. Read against the same read
 * at Create, nothing awaited between, so what is made goes where shown.
 */
export const offeredNow = (made: readonly FolderId[], now: MadeState | null): boolean =>
  made.length === 0 || (now !== null && made.every((id) => now.get(id) === 'waiting'));

/** Whether a folder made here that a place is in has stopped, by that read: it is let go. */
export const stoppedNow = (made: readonly FolderId[], now: MadeState | null): boolean =>
  now !== null && made.some((id) => now.get(id) === 'stopped');
