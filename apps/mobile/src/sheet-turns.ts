// The one sheet of a tree's screen (`TreeSheet`), and what waits for it. An
// action chosen in one of iOS's menus may run with nothing shown (#1518,
// `runsUnseen`), so another can be chosen meanwhile, on the same row or
// another: it goes next, rather than nowhere.

/** A sheet open on `at`, `id` its own and never used again, and what was chosen since, in order. */
export type Turn<T> = { id: number; at: T; waiting: readonly T[] };

let ids = 0;

/**
 * `at` opens, or waits while what is open runs `unseen`. Over a sheet the
 * person sees, nothing else can be chosen, and nothing opens.
 */
export function opened<T>(now: Turn<T> | null, at: T, unseen: (at: T) => boolean): Turn<T> {
  if (!now) return { id: (ids += 1), at, waiting: [] };
  return unseen(now.at) ? { ...now, waiting: [...now.waiting, at] } : now;
}

/** The sheet `id` is done with: what waited goes next. Said again, it changes nothing. */
export function closed<T>(now: Turn<T> | null, id: number): Turn<T> | null {
  if (now?.id !== id) return now;
  const [next, ...waiting] = now.waiting;
  return next === undefined ? null : { id: (ids += 1), at: next, waiting };
}
