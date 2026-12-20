// The pickers the app opens itself (#1378): the system's photo and file
// pickers. On Android each is another app's screen, so opening one sends
// the app to the background; the vault's lock (`AutoLock.ownPicker`) is told
// of each, so the pick doesn't count as leaving the app.

/** What hears of each picker: told as it opens, and answers what to call once it settles. */
type Watcher = () => () => void;

const watchers = new Set<Watcher>();

/** Runs `open`, a picker of the app's own, with every watcher told of it until it settles. */
export async function ownPicker<T>(open: () => Promise<T>): Promise<T> {
  const settled = [...watchers].map((watch) => watch());
  try {
    return await open();
  } finally {
    for (const settle of settled) settle();
  }
}

/** Tells `watch` of each picker opened from now on. Answers how to stop. */
export function watchOwnPickers(watch: Watcher): () => void {
  const own: Watcher = () => watch();
  watchers.add(own);
  return () => void watchers.delete(own);
}
