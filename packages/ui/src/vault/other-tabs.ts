import { notSigningOut } from '../auth/signing-out';
import { desktop } from '../desktop';
import { vaultStore } from './store';

/**
 * A sign-out and the browser's other tabs (#1672). It deletes what every tab
 * keeps, so each tab whose vault is open saves what was typed there and
 * locks before the sign-out counts what waits. One that can't save, or
 * doesn't answer in time, is asked about in the tab signing out.
 *
 * Tabs talk on a `BroadcastChannel`. Which have a vault open is told by a
 * Web Lock each of them holds, a frozen tab too, and the browser lets go of
 * it for a tab that closed. A page without Web Locks, as one served over
 * plain HTTP, hears only from the tabs that answer. The desktop app has one
 * window.
 */
const CHANNEL = 'wikistow-lock-tabs';
/** The lock a tab holds while its vault is open or opening: this, and a name new each time. */
const OPEN = 'wikistow-vault-open ';
// How long a page without Web Locks waits to hear which other tabs there are.
const HEAR_MS = 1_000;

const newId = () =>
  Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) => n.toString(36)).join('');
// The names this tab has held.
const mine = new Set<string>();

/** Of the sign-out `signOut`: its tab asking the others to lock, or how the one named `tab` stands. */
type Message = { signOut: string; tab?: string; answer?: 'here' | 'locked' | 'unsaved' };
const isMessage = (data: unknown): data is Message =>
  typeof data === 'object' && data !== null && typeof Reflect.get(data, 'signOut') === 'string';

const locks = () => (typeof navigator === 'undefined' ? undefined : navigator.locks);
const alone = () => desktop !== null || typeof BroadcastChannel === 'undefined';

// What opens a vault at its end, under way in this tab.
const openings = new Set<Promise<unknown>>();
let held: { name: string; taken: Promise<void>; letGo: () => void } | null = null;
let channel: BroadcastChannel | null = null;
// The sign-outs this tab asked the others to lock for, which it hears itself.
const asking = new Set<string>();
let locked = false;

function hold() {
  channel ??= listen();
  const name = newId();
  mine.add(name);
  let letGo = () => {};
  const over = new Promise<void>((resolve) => (letGo = resolve));
  const taken = new Promise<void>((resolve) => {
    const web = locks();
    if (!web) return resolve();
    web
      .request(OPEN + name, () => {
        resolve();
        return over;
      })
      // The other tabs then can't tell this one has a vault open.
      .catch(() => resolve());
  });
  return { name, taken, letGo };
}

/** Hold this tab's lock while its vault is open or opening. Resolves once it is held. */
async function follow(): Promise<void> {
  if (alone()) return;
  const open = vaultStore.get().status === 'unlocked';
  if (open) locked = false;
  if (open || openings.size > 0) return (held ??= hold()).taken;
  held?.letGo();
  held = null;
}
// Asked for as the vault opens, which is under the sign-out's own lock
// (`openUnlessSigningOut`): a sign-out begun next finds it.
vaultStore.subscribe(() => void follow());
void follow();

/**
 * Run `work`, which changes something and then opens a vault, as setting one
 * up does: a sign-out in another tab waits until it is done, then has that
 * vault lock, rather than leave it half done. `work` checks that none is
 * under way (`notSigningOut`) before it changes anything.
 */
export async function whileOpening(work: () => Promise<void>): Promise<void> {
  let over = () => {};
  const opening = new Promise<void>((resolve) => (over = resolve));
  openings.add(opening);
  try {
    // First, so a sign-out begun meanwhile finds it, or is found by the check.
    await follow();
    await work();
  } finally {
    openings.delete(opening);
    over();
    void follow();
  }
}

/** Once nothing is opening a vault here. */
export async function opened(): Promise<void> {
  while (openings.size > 0) await Promise.all(openings);
}

/**
 * Whether this tab locked for a sign-out in another. It opens again with the
 * passphrase, or on a reload if that sign-out was given up, but not by itself
 * meanwhile.
 */
export const lockedForSignOut = () => locked;

/** That sign-out has ended, and the unlock kept with it: the next session's opens as ever. */
export function signedOutElsewhere() {
  locked = false;
}

function listen(): BroadcastChannel {
  const heard = new BroadcastChannel(CHANNEL);
  heard.onmessage = ({ data }) => {
    if (!isMessage(data) || data.answer || asking.has(data.signOut)) return;
    if (held) void lockForSignOut(data.signOut, held.name);
  };
  return heard;
}

/**
 * Save and lock as an idle lock does, with nobody asked, and say how it
 * went. The unlock kept for a reload stays, as the sign-out may be given up;
 * if it isn't, it forgets it.
 */
async function lockForSignOut(signOut: string, tab: string): Promise<void> {
  const say = (answer: NonNullable<Message['answer']>) =>
    channel?.postMessage({ signOut, tab, answer } satisfies Message);
  say('here');
  await opened();
  if (vaultStore.get().status === 'unlocked') {
    // A save may take longer than the sign-out waited: once that was given up, nothing locks.
    const goOn = async () => {
      const under = notSigningOut().then(
        () => false,
        () => true,
      );
      return (locked = !locks() || (await under));
    };
    await vaultStore.requestLock(() => false, { forget: false, goOn }).catch(() => false);
  }
  const open = vaultStore.get().status === 'unlocked';
  if (open) locked = false;
  say(open ? 'unsaved' : 'locked');
}

/** The other tabs whose vault is open or opening, or null for a page that can't tell. */
async function openTabs(): Promise<string[] | null> {
  if (alone()) return [];
  const all = await locks()?.query();
  if (!all) return null;
  return [...(all.held ?? []), ...(all.pending ?? [])].flatMap(({ name }) =>
    name?.startsWith(OPEN) && !mine.has(name.slice(OPEN.length)) ? [name.slice(OPEN.length)] : [],
  );
}

/** Whether another tab is known to have its vault open, besides those of `without`. */
export const otherTabsOpen = async (without: ReadonlySet<string>): Promise<boolean> =>
  ((await openTabs()) ?? []).some((one) => !without.has(one));

/**
 * Have the other tabs save and lock, for a sign-out that has begun its mark
 * (`whileSigningOut`), so none opens again meanwhile. Those that haven't
 * within `ms`: they couldn't save, or are still saving, or don't answer. Not
 * asked or named are those of `without`, which it goes on without.
 */
export async function lockOtherTabs(ms: number, without: ReadonlySet<string>): Promise<string[]> {
  const others = (all: Iterable<string>) => [...all].filter((one) => !without.has(one));
  const found = await openTabs();
  const open = found && others(found);
  if (open?.length === 0) return [];
  const signOut = newId();
  asking.add(signOut);
  const said = new Map<string, Message['answer']>();
  let look = () => {};
  const answers = new BroadcastChannel(CHANNEL);
  answers.onmessage = ({ data }) => {
    if (!isMessage(data) || !data.answer || !data.tab || data.signOut !== signOut) return;
    said.set(data.tab, data.answer);
    look();
  };
  /** Until `done`, or `most` ms have passed. */
  const until = (done: () => boolean, most: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, most);
      look = () => {
        if (!done()) return;
        clearTimeout(timer);
        resolve();
      };
      look();
    });
  try {
    answers.postMessage({ signOut } satisfies Message);
    if (!open) await until(() => false, HEAR_MS);
    const tabs = () => open ?? others(said.keys());
    await until(() => tabs().every((one) => ![undefined, 'here'].includes(said.get(one))), ms);
    const left = tabs().filter((one) => said.get(one) !== 'locked');
    // One that closed meanwhile holds its lock no more.
    const still = left.length > 0 ? await openTabs() : [];
    return left.filter((one) => still === null || still.includes(one));
  } finally {
    answers.close();
  }
}

// How long a tab is given before it is told again: one just loaded may not have been listening.
const TELL_AGAIN_MS = 1_000;

/**
 * `tell` the other tabs to lock, until none has its vault open or `ms` have
 * passed: one that can't save stays open. A page without Web Locks can't
 * know of them, so it tells them once and goes on.
 */
export async function otherTabsLocked(tell: () => void, ms: number): Promise<void> {
  const until = performance.now() + ms;
  for (;;) {
    tell();
    const open = await openTabs().catch(() => null);
    const left = until - performance.now();
    if (!open?.length || left <= 0) return;
    // Each tab's lock is free once its vault locked, or the tab closed.
    const giveUp = AbortSignal.timeout(Math.min(left, TELL_AGAIN_MS));
    await Promise.all(
      open.map((name) => navigator.locks.request(OPEN + name, { signal: giveUp }, () => {})),
    ).catch(() => {});
  }
}
