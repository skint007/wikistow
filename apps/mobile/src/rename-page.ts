// A page's Rename… on the phone (#1241), as the web's menu renames one
// (`packages/ui/src/shell/page-rename.tsx`): online on the server, after
// nothing of the page waits on this phone; offline, or when the server
// doesn't answer before the save was sent, on this phone, sent with the
// rest. Kept apart from the screen, so it runs in Node's tests.
import { ApiError, noAnswer } from '@wikistow/client/api';
import type { Renamed } from '@wikistow/client';

/** Something was sent that may have landed, and then the rename failed: the title may be in the draft. */
export class RenameUncertain extends Error {
  constructor(cause: unknown) {
    super('The new title may be in the draft', { cause });
    this.name = 'RenameUncertain';
  }
}

/** What renaming here needs: each side of it, so it can be tried without a server. */
export type RenameHere = {
  /** Online, and the session confirmed. */
  live: () => boolean;
  /** Whether a change of the page waits on this phone, read strictly. */
  waiting: () => Promise<boolean>;
  /** The error that says a change of the page goes first (`RenameSendsFirst`). */
  sendsFirst: () => Error;
  /** The rename on the server (`renamePage`); `wrote` is told once its save landed or may have (`renameOperations`). */
  online: (wrote: () => void) => Promise<Renamed>;
  /** The rename on this phone (`renameOnDevice`). */
  onDevice: () => Promise<Renamed>;
};

const stale = (error: unknown) => error instanceof ApiError && error.code === 'stale-head';

/**
 * Rename as the web does: offline on this phone; online, only once
 * nothing of the page waits here, which goes first; with no answer before
 * its save was sent, on this phone after all. A failure once the save
 * landed or may have, but someone's save meanwhile, may have left the
 * title in the draft (`RenameUncertain`).
 */
export async function renameHere(here: RenameHere): Promise<Renamed> {
  if (!here.live()) return here.onDevice();
  let wrote = false;
  try {
    if (await here.waiting()) throw here.sendsFirst();
    return await here.online(() => {
      wrote = true;
    });
  } catch (error) {
    if (noAnswer(error) && !wrote) return here.onDevice();
    if (!wrote || stale(error)) throw error;
    throw new RenameUncertain(error);
  }
}
