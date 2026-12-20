// Folders made on this phone and not sent yet, as places in the New tab
// (#1292), as the web's tree offers them: a page or folder made in one waits
// on this phone behind it, and goes once it is sent. Which places hold such
// a folder, and whether one is offered still, by the queue as last read.
// Kept apart from the screens, so it runs in Node's tests.
import type { queueOperations } from '@wikistow/client';
import type { FolderId } from '@wikistow/contracts';

type Entry = queueOperations.QueueEntry;

/**
 * The folders made on this phone that a queue read holds: each waiting,
 * stopped, or moved here since (`moving`), which the tree doesn't place
 * until the server has it (`withQueued` moves only what it lists), so it
 * isn't offered until then, nor what is in it.
 */
export type MadeState = ReadonlyMap<string, 'waiting' | 'stopped' | 'moving'>;

export function madeState(entries: readonly Entry[]): MadeState {
  const moved = new Set(entries.flatMap((entry) => (entry.kind === 'move' ? [entry.id] : [])));
  return new Map(
    entries.flatMap((entry) =>
      entry.kind === 'folder'
        ? [
            [
              entry.id,
              entry.failure !== null ? 'stopped' : moved.has(entry.id) ? 'moving' : 'waiting',
            ] as const,
          ]
        : [],
    ),
  );
}

/**
 * What of a queue read decides the places in folders made here: the
 * folders made here, the moves and deletes, each with where it goes and
 * whether it stopped. Two reads alike in it give the same places, so a read
 * taken for a tree's reload alone, the queue as it was, changes nothing.
 */
export const placesSign = (entries: readonly Entry[]): string =>
  JSON.stringify(
    entries.flatMap((entry): (string | null)[][] =>
      entry.kind === 'folder' || entry.kind === 'move'
        ? [[entry.kind, entry.id, entry.parentId, entry.failure?.kind ?? null]]
        : entry.kind === 'delete'
          ? [[entry.kind, entry.id, entry.failure?.kind ?? null]]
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
