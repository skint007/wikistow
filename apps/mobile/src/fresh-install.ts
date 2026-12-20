// A fresh install starts with nothing kept (#1486). iOS keeps an app's
// Keychain items when the app is deleted, and Android doesn't keep its
// store: so on iOS a reinstalled app would open signed in, and its vault
// key would still open with Face ID. A mark in the app's own files, which
// go with the app, tells the first start after an install from the starts
// after it; an update keeps the files, and the mark with them. Nothing here
// names the phone: `device.ts` supplies the mark and the store.
import type { SecretText } from './session';

/** That the app has started on this install before: a file of the app's own. */
export interface InstallMark {
  /** Throws if it can't be read. */
  has(): boolean;
  set(): void;
}

/**
 * Waits, before each use of the secure store, for what an earlier install
 * left there to be gone. On the first start of an install `clear` forgets
 * it all, and the mark is set once it has: an app closed meanwhile clears
 * again at its next start. A clear that fails is tried again at the next
 * use, and that use fails meanwhile, so nothing an earlier install kept is
 * read or written over. A mark that can't be read is taken as set: an
 * update must never sign anyone out, and an install has no files to fail.
 * A mark that can't be set leaves the store as cleared, and the next start
 * clears it again.
 */
export function freshInstall(mark: InstallMark, clear: () => Promise<void>) {
  let done: Promise<void> | null = null;
  return (): Promise<void> => {
    if (done) return done;
    let fresh: boolean;
    try {
      fresh = !mark.has();
    } catch {
      fresh = false;
    }
    if (!fresh) {
      done = Promise.resolve();
      return done;
    }
    const clearing = clear().then(() => {
      try {
        mark.set();
      } catch {
        // Cleared all the same; the next start clears again.
      }
    });
    done = clearing;
    clearing.catch(() => {
      if (done === clearing) done = null;
    });
    return clearing;
  };
}

/** `text`, used only once `ready` says the store holds nothing of an earlier install. */
export function afterFresh(ready: () => Promise<void>, text: SecretText): SecretText {
  return {
    read: () => ready().then(() => text.read()),
    write: (value) => ready().then(() => text.write(value)),
    clear: () => ready().then(() => text.clear()),
  };
}

/**
 * The installations (`seenRestores`) whose last restore the phone keeps,
 * one secure-store key each: listed, so a fresh install can forget each.
 * The list is written before the record it names, one change at a time.
 */
export function listedRecords(list: SecretText, record: (id: string) => SecretText) {
  let turn: Promise<unknown> = Promise.resolve();
  const listed = async (): Promise<string[]> => {
    const text = await list.read();
    if (!text) return [];
    try {
      const ids: unknown = JSON.parse(text);
      return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
    } catch {
      return [];
    }
  };
  return {
    read: (id: string) => record(id).read(),
    write: (id: string, text: string): Promise<void> => {
      const next = turn.then(async () => {
        const ids = await listed();
        if (!ids.includes(id)) await list.write(JSON.stringify([...ids, id]));
        await record(id).write(text);
      });
      turn = next.catch(() => {});
      return next;
    },
    /** Forgets every record listed, then the list. */
    clear: async (): Promise<void> => {
      for (const id of await listed()) await record(id).clear();
      await list.clear();
    },
  };
}
