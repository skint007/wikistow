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

/** `work`, a sign-out from before it counts what waits here until all it deletes is gone. */
export async function whileSigningOut(work: () => Promise<void>): Promise<void> {
  here += 1;
  try {
    // Shared, so two tabs signing out don't wait on each other.
    await (locks()?.request(LOCK, { mode: 'shared' }, work) ?? work());
  } finally {
    here -= 1;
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
