// What the app says of the changes made offline that wait on a device
// (ADR 0009, decision 7), and which choices each offers: the web's offline
// note and the phone's Changes made offline both read them from here, so
// they decide alike (#1286).
import type { FolderId } from '@wikistow/contracts';
import type { Lost } from './kept-lost.ts';
import { reviseMetadata } from './metadata.ts';
import {
  heldBehind,
  listedIn,
  renamedMetadata,
  stoppedInLoop,
  stoppedForMove,
  type QueueEntry,
  type QueuedFolder,
  type QueuedPublish,
  type QueuedRename,
} from './operations/queue.ts';
import type { LoadedMetadata } from './operations/records.ts';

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
 * Which words say why this device itself stopped a change, in the person's
 * language, in place of the queue's own reason: `inLoop`, a folder made
 * offline that is inside itself, which the person moves out (#1547), or
 * `stillInside` or `mayBeInside`, a folder's delete, as what a refused move
 * was to take out of it is still in it, or may be (#1535), or
 * `mayHoldLost`, as a change that couldn't be read may have been to take
 * something out of it (#1613).
 */
export type StoppedWhy = 'inLoop' | 'stillInside' | 'mayBeInside' | 'mayHoldLost';

export const stoppedWhy = (entry: QueueEntry): StoppedWhy | null =>
  stoppedInLoop(entry) ? 'inLoop' : stoppedForMove(entry);

/** Which words say what this device went on without, as it couldn't be read for good (#1613). */
export type LostKey =
  | 'pages'
  | 'file'
  | 'unknown'
  | QueueEntry['kind']
  /** For a page or folder this device has no name of. */
  | `${QueueEntry['kind']}Unnamed`;

/**
 * Which words say `lost`, with the name of its page, folder or space, empty
 * for one untitled, and for a file its own.
 */
export function lostWords({ what }: Lost): { key: LostKey; name: string; file: string } {
  if (what.kind === 'file') return { key: 'file', name: what.page, file: what.name };
  if (what.kind === 'pages') return { key: 'pages', name: '', file: '' };
  if (!what.change) return { key: 'unknown', name: '', file: '' };
  const { kind, name } = what.change;
  return name === null
    ? { key: `${kind}Unnamed`, name: '', file: '' }
    : { key: kind, name, file: '' };
}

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
 * For a folder renamed offline that someone changed meanwhile (`conflict`):
 * the folder as **Yours** would leave it, the changes made here on top of
 * `theirs` (as `renameOnTop` sends them), or, with theirs unknown or in a
 * newer format, as renamed here. Theirs is the folder as the server has it,
 * without the changes waiting on this device.
 */
export const renameYours = (
  entry: QueuedRename,
  theirs: LoadedMetadata | null,
): LoadedMetadata => ({
  ...entry.base,
  opened: {
    kind: 'current',
    metadata:
      theirs?.opened.kind === 'current'
        ? reviseMetadata(theirs.opened, entry.changes)
        : renamedMetadata(entry),
  },
});
