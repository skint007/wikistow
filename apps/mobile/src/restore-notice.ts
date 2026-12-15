// Saying the server was restored from a backup (docs/operations.md, "What a
// restore undoes"), as the web's restore notice says it: once per restore,
// to a phone that used the server before. The session drops the marks the
// restore undid itself (`unseenRestore` in `openSession`); this only tells
// the person.
import { unseenRestore, type Restore } from '@wikistow/client/restore';
import { filled } from './words';

/** The `restoredAt` of the last restore this phone told of, by the server's installation; '' for none. */
export type SeenRestore = {
  read(installationId: string): Promise<string | null>;
  write(installationId: string, restoredAt: string): Promise<void>;
};

/**
 * The restore to tell of, if any. A phone meeting the server for the first
 * time keeps its last restore and tells of none, as the web does.
 */
export async function restoreToTell(
  served: { installationId: string; restore?: Restore | null | undefined },
  seen: SeenRestore,
): Promise<Restore | null> {
  const kept = await seen.read(served.installationId);
  if (kept === null) {
    await seen.write(served.installationId, served.restore?.restoredAt ?? '');
    return null;
  }
  return unseenRestore(served.restore, kept || null);
}

/** What the notice says, in the phone's words: when the backup was taken, else when it was restored. */
export function restoreText(
  restore: Restore,
  words: { taken: string; older: string },
  date: (iso: string) => string,
): string {
  return restore.backupTakenAt
    ? filled(words.taken, { date: date(restore.backupTakenAt) })
    : filled(words.older, { date: date(restore.restoredAt) });
}
