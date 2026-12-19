// What the app says of the changes made offline that wait on a device
// (ADR 0009, decision 7), and which choices each offers: the web's offline
// note and the phone's Changes made offline both read them from here, so
// they decide alike (#1286).
import type { FolderId } from '@wikistow/contracts';
import {
  heldBehind,
  listedIn,
  renamedMetadata,
  type QueueEntry,
  type QueuedFolder,
  type QueuedPublish,
} from './operations/queue.ts';

/** A change's name: its page's title (or `untitled`), its folder's name, or what it was named when made. */
export function changeName(entry: QueueEntry, untitled: string): string {
  switch (entry.kind) {
    case 'page':
      return entry.payload.title || untitled;
    case 'folder':
      return entry.metadata.name;
    case 'rename':
      return renamedMetadata(entry).name;
    case 'delete':
    case 'move':
    case 'order':
      return entry.name || untitled;
    case 'publish':
      return entry.title || untitled;
  }
}

/** Which words say a change the server refused as gone or out of reach. */
export type GoneKey = 'newPage' | QueueEntry['kind'];

export const goneKey = (entry: QueueEntry): GoneKey =>
  entry.kind === 'page' && entry.newPage ? 'newPage' : entry.kind;

/** Which words say a change the server refused for another reason, before its reason. */
export type RefusedKey = 'saved' | 'moved' | 'published' | 'ordered';

export const REFUSED_KEY = {
  page: 'saved',
  folder: 'saved',
  rename: 'saved',
  delete: 'saved',
  move: 'moved',
  publish: 'published',
  order: 'ordered',
} as const satisfies Record<QueueEntry['kind'], RefusedKey>;

/**
 * Whether nothing is left to save of a stopped change, so the person is
 * only told (OK): a rename or delete of what's gone, or a move, reorder or
 * publish, which sent again would stop again, so the person makes it
 * again, online.
 */
export const nothingLeft = (entry: QueueEntry): boolean =>
  entry.kind === 'publish' ||
  entry.kind === 'move' ||
  entry.kind === 'order' ||
  ((entry.kind === 'rename' || entry.kind === 'delete') && entry.failure?.kind === 'gone');

/**
 * Whether a stopped publish is offered Try again: its draft as it stood
 * waits still, and what was typed after waits behind it, unstopped and not
 * on its way yet (`heldBehind`, #1117). Tried again, both go in order.
 */
export const publishTriedAgain = (
  publish: QueuedPublish,
  entries: readonly QueueEntry[],
): boolean =>
  entries.some(
    (other) =>
      other.kind === 'page' &&
      other.id === publish.id &&
      other.failure === null &&
      other.basedOn !== null &&
      heldBehind(publish, other),
  );

/**
 * The folder made offline that stopped, which `entry` waits behind: the
 * nearest such folder above where it is made, or moved or put in order,
 * among the folders made offline it is in. Null where none stopped, or it
 * waits on none.
 */
export function stoppedAbove(
  entry: QueueEntry,
  entries: readonly QueueEntry[],
): QueuedFolder | null {
  const folders = new Map(
    entries.flatMap((each) => (each.kind === 'folder' ? [[each.id, each]] : [])),
  );
  const seen = new Set<FolderId>();
  for (let id = listedIn(entry); id != null && !seen.has(id);) {
    seen.add(id);
    const folder = folders.get(id);
    if (!folder) return null;
    if (folder.failure) return folder;
    id = folder.parentId;
  }
  return null;
}

/**
 * What waits on this device behind `folder`, made offline: the changes
 * made, moved or put in order in it, or in a folder made offline in it.
 * Discarded, the folder isn't made, and they can't go there.
 */
export function waitingIn(folder: QueuedFolder, entries: readonly QueueEntry[]): QueueEntry[] {
  const folders = new Map(
    entries.flatMap((each) => (each.kind === 'folder' ? [[each.id, each]] : [])),
  );
  const under = (entry: QueueEntry): boolean => {
    const seen = new Set<FolderId>();
    for (let id = listedIn(entry); id != null && !seen.has(id);) {
      if (id === folder.id) return true;
      seen.add(id);
      const above = folders.get(id);
      if (!above) return false;
      id = above.parentId;
    }
    return false;
  };
  return entries.filter((entry) => entry !== folder && under(entry));
}
