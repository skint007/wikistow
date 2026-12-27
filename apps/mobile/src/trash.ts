// A space's trash, as the web's Trash lists it (protocol section 10): each
// item's name and when it was deleted, and what a restore that can't go
// says. Kept apart from the screen, so it runs in Node's tests.
import type { trashOperations } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import type { SpaceId } from '@wikistow/contracts';
import { isolated, shown } from './pages';
import { heldText } from './publishing';
import { filled, type Words } from './words';

type Entry = trashOperations.TrashEntry;

const DAY_MS = 24 * 60 * 60 * 1000;

/** An item of a space's trash as its row shows it. */
export type TrashRow = {
  trashId: string;
  kind: 'folder' | 'page';
  /** Its name, or what the web calls one whose name doesn't open. */
  name: string;
  /** Whether it has a name of its own, which sentences about it quote. */
  named: boolean;
  emoji: string | null;
  /** Who deleted it and when, and how long it's kept. */
  detail: string;
};

/**
 * The items of `spaceId`'s trash, newest first as the server lists them,
 * each with who deleted it and when, and until when it is kept
 * (`days` after), dates written by `day`.
 */
export function trashRows(
  entries: readonly Entry[],
  spaceId: SpaceId,
  words: Words,
  { days, day }: { days: number; day: (at: number) => string },
): TrashRow[] {
  return entries
    .filter((entry) => entry.spaceId === spaceId)
    .map((entry) => {
      const deleted = Date.parse(entry.deletedAt);
      const dates = { date: day(deleted), until: day(deleted + days * DAY_MS) };
      const title = entry.title === null ? '' : shown(entry.title);
      return {
        trashId: entry.trashId,
        kind: entry.kind,
        name: title || (entry.kind === 'folder' ? words.trash.aFolder : words.trash.aPage),
        named: title !== '',
        emoji: entry.emoji === null ? null : shown(entry.emoji) || null,
        detail: entry.deletedBy
          ? filled(words.trash.deletedBy, { ...dates, name: isolated(shown(entry.deletedBy)) })
          : filled(words.trash.deletedOn, dates),
      };
    });
}

/**
 * What a restore the server refused says, as the web's Trash says it: the
 * folder that held the shared folder it was in, which goes back first, or
 * that who can see where it was changed. Null for any other failure.
 */
export function restoreProblem(
  error: unknown,
  entries: readonly Entry[],
  words: Words,
): string | null {
  if (!(error instanceof ApiError) || error.code !== 'region-mismatch') return null;
  const folder = entries.find((entry) => entry.nodeId === error.detail.nodeIds?.[0]);
  if (!folder) return words.trash.regionChanged;
  const title = folder.title === null ? '' : shown(folder.title);
  return title
    ? filled(words.trash.restoreFolderFirst, { title: isolated(title) })
    : words.trash.restoreFolderFirstUntitled;
}

/**
 * What a refusal the server's own says, in the web's words: gone from the
 * trash, as when another owner restored it, not this person's to do, or a
 * server too old to empty it; a restore's own refusals first
 * (`restoreProblem`). So does one refused here for a change that goes first
 * (`heldText`). Null for any other.
 */
export function refusalText(
  error: unknown,
  entries: readonly Entry[],
  words: Words,
): string | null {
  const own = restoreProblem(error, entries, words);
  if (own) return own;
  if (!(error instanceof ApiError)) return heldText(words, error);
  // Empty trash alone sends a body to misread: a server from before it named
  // its items refuses it, deleting nothing (#1288).
  if (error.code === 'invalid-request') return words.trash.serverTooOld;
  if (error.code === 'not-found') return words.trash.notFound;
  if (error.code === 'forbidden') return words.trash.forbidden;
  return null;
}

/** What was done, for the line above the list: restored or deleted for good. */
export function doneText(words: Words, done: 'restored' | 'purged', row: TrashRow): string {
  if (!row.named)
    return done === 'restored' ? words.trash.restoredUntitled : words.trash.purgedUntitled;
  return filled(done === 'restored' ? words.trash.restored : words.trash.purged, {
    title: isolated(row.name),
  });
}
