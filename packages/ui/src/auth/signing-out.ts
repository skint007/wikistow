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

const locks = () => (typeof navigator === 'undefined' ? undefined : navigator.locks);

/**
 * `work`, a sign-out, which calls `begin` before it counts what waits here:
 * from then until `work` is done, all it deletes gone, or has failed, no
 * vault opens. Not while it still saves what was typed: a save the server
 * never answers would keep the next session's vault shut.
 */
export async function whileSigningOut(
  work: (begin: () => Promise<void>) => Promise<void>,
): Promise<void> {
  let end: (() => void) | null = null;
  let begun: Promise<void> | null = null;
  const begin = () =>
    (begun ??= new Promise<void>((resolve, reject) => {
      here += 1;
      const ended = new Promise<void>((over) => (end = over));
      const held = locks();
      if (!held) return resolve();
      // Shared, so two tabs signing out don't wait on each other.
      held
        .request(LOCK, { mode: 'shared' }, () => {
          resolve();
          return ended;
        })
        .catch(reject);
    }));
  try {
    await work(begin);
  } finally {
    if (begun) here -= 1;
    (end as (() => void) | null)?.();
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

/** Throws `SigningOut` while any tab of this browser signs out: asked before work that ends in `openUnlessSigningOut`. */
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
