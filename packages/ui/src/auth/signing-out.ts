/**
 * Whether this browser is signing out, in any of its tabs. The server may
 * take its time to answer, and once it does, everything kept on the device
 * is deleted: until then no vault opens, as what was typed in one meanwhile
 * would go too, with nothing said (#1649). A sign-out that failed lets it
 * open again, and so does closing or reloading the tab that began it, which
 * deletes nothing.
 *
 * Across tabs through a Web Lock, which the sign-outs under way share; a
 * page without Web Locks, as one served over plain HTTP, knows of its own
 * tab's only, as the session turn does (`session-turn.ts`).
 */
const LOCK = 'wikistow-signing-out';
// The sign-outs under way in this tab, known without waiting for the lock.
let here = 0;

/**
 * Whether a sign-out in this tab has its mark standing: the server is, or is
 * about to be, asked, and these pages must be here for its answer, so they
 * can't be left for another account's (#1883). One still saving asked nothing.
 */
export const signOutMarked = (): boolean => here > 0;

const locks = () => (typeof navigator === 'undefined' ? undefined : navigator.locks);

/** A sign-out's mark: no vault opens from `begin` until `end`. Each does nothing done twice. */
export type SigningOutMark = { begin: () => Promise<void>; end: () => void };

/**
 * `work`, a sign-out, given its mark. It begins as it counts what waits
 * here, and stands until `work` is done, all it deletes gone, or has
 * failed. Not while it saves what was typed, before the count or again
 * after it: a save the server never answers would keep the next session's
 * vault shut. It stands too for the moments the other tabs are given to
 * save and lock (`lockOtherTabs`), so none opens again meanwhile.
 */
export async function whileSigningOut(
  work: (mark: SigningOutMark) => Promise<void>,
): Promise<void> {
  let standing: { ready: Promise<void>; over: () => void } | null = null;
  const begin = () => {
    if (standing) return standing.ready;
    let over = () => {};
    const ended = new Promise<void>((resolve) => (over = resolve));
    const ready = new Promise<void>((resolve, reject) => {
      const held = locks();
      if (!held) return resolve();
      // Shared, so two tabs signing out don't wait on each other.
      held
        .request(LOCK, { mode: 'shared' }, () => {
          resolve();
          return ended;
        })
        .catch(reject);
    });
    here += 1;
    standing = { ready, over };
    return ready;
  };
  const end = () => {
    if (!standing) return;
    here -= 1;
    standing.over();
    standing = null;
  };
  try {
    await work({ begin, end });
  } finally {
    end();
  }
}

/** The vault stays locked, as this browser is signing out. */
export class SigningOut extends Error {
  readonly code = 'signing-out';
  constructor() {
    super('This browser is signing out');
    this.name = 'SigningOut';
  }
}

/** Throws `SigningOut` while any tab of this browser signs out: asked before work that opens a vault at its end. */
export async function notSigningOut(): Promise<void> {
  const held = here > 0 ? [] : ((await locks()?.query())?.held ?? []);
  // Asked last, as this tab may have begun one meanwhile.
  if (here > 0 || held.some(({ name, mode }) => name === LOCK && mode === 'shared')) {
    throw new SigningOut();
  }
}

/**
 * Run `open`, which opens a vault, in one step with the check that no tab
 * signs out: under the lock held alone, which a sign-out begun meanwhile
 * waits for. `notSigningOut` alone says only how things were as it asked.
 */
export async function openUnlessSigningOut(open: () => void): Promise<void> {
  for (;;) {
    await notSigningOut();
    const held = locks();
    if (!held) return open();
    const opened = await held.request(LOCK, { ifAvailable: true }, (lock) => {
      if (!lock) return false;
      if (here > 0) throw new SigningOut();
      open();
      return true;
    });
    if (opened) return;
    // Held: by a sign-out, which the next check finds, or for the moment another tab's vault opens.
  }
}
