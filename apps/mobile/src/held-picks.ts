// A photo or file chosen in the system's picker, kept across a lock
// (#1378). On Android the pickers are other apps' screens, so with "Lock
// when you leave the app" on, the vault locks while one is open, and the
// screen that asked goes with it. An app can't tell a picker from leaving
// (#1432: a dialog of another app can sit over the picker unseen), so the
// lock happens as it would. What was chosen is kept here instead: its
// handle only, never read, for the account it was chosen for. Once that
// account unlocks again, the screen that asked opens again and goes on
// with it (`useResumePicks`). Another account's unlock, or a sign-out, lets it
// go. In memory only.
import type { FolderId, PageId, SpaceId } from '@wikistow/contracts';

/** Whose vault a pick was made in. */
export type PickAccount = { server: string; accountId: string };

/** What a pick was for, so the screen that asked can open again for it. */
export type PickPlace =
  // `was`, the cover as the editor had it (`coverMark`): any change to it since drops the pick.
  | { kind: 'cover'; spaceId: SpaceId; pageId: PageId; cover: 'banner' | 'icon'; was: string }
  // Files for the page itself, chosen in its editor (#1891): put in at the end of its draft.
  | { kind: 'files'; spaceId: SpaceId; pageId: PageId }
  | { kind: 'import'; spaceId: SpaceId; folderId: FolderId | null }
  // A folder's or space's image (#1466). `head`, the version of its metadata
  // the photo was picked on: one since drops the pick, as a choice made goes.
  | { kind: 'folder-look'; spaceId: SpaceId; folderId: FolderId; head: string }
  | { kind: 'space-look'; spaceId: SpaceId; head: string };

/** A pick kept across a lock, as `waiting` names it. */
export type WaitingPick = { id: string; place: PickPlace };

/** One unlock; `gone` once its account signed out. */
type Open = { account: PickAccount; gone: boolean };
type Held = WaitingPick & { account: PickAccount; value: unknown; release: () => void };

/**
 * A mark of a page's cover, to tell whether it changed across a lock
 * without keeping what it was: FNV-1a of its JSON.
 */
export function coverMark(part: unknown): string {
  const text = JSON.stringify(part) ?? '';
  let hash = 0x811c9dc5;
  for (let at = 0; at < text.length; at++) {
    hash ^= text.charCodeAt(at);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16);
}

const same = (one: PickAccount, other: PickAccount) =>
  one.server === other.server && one.accountId === other.accountId;

export class PickKeeper {
  // A new object for each unlock: a pick goes on only in the one it began in.
  #open: Open | null = null;
  #locking = 0;
  // In the background: what comes back then waits for the app's return, and the locks it starts.
  #away = false;
  // Picks waiting for that, each with the unlock it began in.
  #quiet: { began: Open | null; go: () => void }[] = [];
  #held: Held | null = null;
  // Each pick's number as it began: one that lands after a later one began is let go of.
  #begun = 0;
  // The unlocks since each account's last sign-out, for one to reach the picks begun in them.
  #opens: Open[] = [];
  #made = 0;
  readonly #listeners = new Set<() => void>();
  #locksOnLeaving = false;

  /**
   * Whether leaving the app locks the vault, so a picker that is another
   * app's screen does: the editor's page then leaves its picker to the app,
   * as what its own is given goes with the page (#1891).
   */
  get locksOnLeaving(): boolean {
    return this.#locksOnLeaving;
  }

  /** The person's choice of **Lock when you leave the app**. */
  lockOnLeaving(on: boolean): void {
    if (this.#locksOnLeaving === on) return;
    this.#locksOnLeaving = on;
    this.#changed();
  }

  /** The vault opened for `account`: a pick kept for another account goes. */
  opened(account: PickAccount): void {
    this.#open = { account, gone: false };
    this.#opens.push(this.#open);
    if (this.#held && !same(this.#held.account, account)) this.#letGo();
    this.#changed();
  }

  /** The vault locked, or its keys went otherwise: a pick that lands now is kept. */
  closed(): void {
    if (this.#open === null) return;
    this.#open = null;
    this.#changed();
  }

  /** `account` signed out, or its panel went: what was kept for it goes. */
  forget(account: PickAccount): void {
    if (this.#open && same(this.#open.account, account)) this.#open = null;
    for (const open of this.#opens) if (same(open.account, account)) open.gone = true;
    this.#opens = this.#opens.filter((open) => !open.gone);
    if (this.#held && same(this.#held.account, account)) this.#letGo();
    // Those waiting for the app's return go on now, to be let go of: no
    // listener may be left to wake them.
    const waking = this.#quiet.filter((each) => each.began?.gone);
    this.#quiet = this.#quiet.filter((each) => !each.began?.gone);
    for (const each of waking) each.go();
    this.#changed();
  }

  /**
   * A lock by itself is under way, which may or may not lock: a pick that
   * lands meanwhile waits to see. Returns its end.
   */
  locking(): () => void {
    this.#locking += 1;
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      this.#locking -= 1;
      this.#letThrough();
    };
  }

  /**
   * The app went to the background, or came back: React Native's
   * `AppState`. A pick that lands while it is away, as Android hands one
   * over before the app is in front, waits for its return and any lock
   * that starts then, as an idle lock overdue, or one tried again.
   */
  appState(state: string): void {
    if (state === 'background') this.#away = true;
    else if (state === 'active') {
      this.#away = false;
      this.#letThrough();
    }
  }

  // After what the moment starts has started, as a lock the app's return
  // or a lock kept open tries next, whichever heard of it first.
  #letThrough() {
    setTimeout(() => {
      if (this.#away || this.#locking > 0) return;
      for (const each of this.#quiet.splice(0)) each.go();
    }, 0);
  }

  /**
   * Run the picker for `place`. What it gives goes back to the screen that
   * asked if the vault it began in is still open once any lock under way
   * ends. If the vault locked meanwhile, it is kept for after the unlock,
   * and the screen gets null, as for none chosen, and must not let it go.
   * One that lands after another pick began is let go of: the later wins.
   */
  async pick<T>(
    place: PickPlace,
    pick: () => Promise<T | null>,
    release: (value: T) => void,
  ): Promise<T | null> {
    const began = this.#open;
    const mine = ++this.#begun;
    // A later pick: one kept from before goes, the later wins.
    if (this.#held) {
      this.#letGo();
      this.#changed();
    }
    const value = await pick();
    if (value === null) return null;
    if (began !== null && !began.gone && (this.#away || this.#locking > 0))
      await new Promise<void>((go) => this.#quiet.push({ began, go }));
    // Overtaken: the person went on to another pick meanwhile.
    const overtaken = mine !== this.#begun;
    if (!overtaken && began !== null && this.#open === began) return value;
    // Begun with no vault open, or its account signed out or another's open
    // meanwhile: nothing to go on with.
    if (
      overtaken ||
      began === null ||
      began.gone ||
      (this.#open !== null && !same(this.#open.account, began.account))
    ) {
      release(value);
      return null;
    }
    if (this.#held) this.#letGo();
    this.#made += 1;
    this.#held = {
      id: `pick-${this.#made}`,
      account: began.account,
      place,
      value,
      release: () => release(value),
    };
    this.#changed();
    return null;
  }

  /** Whether a vault is open, as a screen that reads a pick stops at once as it locks. */
  get isOpen(): boolean {
    return this.#open !== null;
  }

  /** The pick kept for the vault open now, to go on with; null while locked. */
  waiting(): WaitingPick | null {
    const held = this.#held;
    if (!held || !this.#open || !same(held.account, this.#open.account)) return null;
    return { id: held.id, place: held.place };
  }

  /** Whether a pick is kept for `account`, as its locked screen says. */
  keptFor(account: PickAccount): boolean {
    return this.#held !== null && same(this.#held.account, account);
  }

  /**
   * The pick `id`, now the caller's to use and let go of, once its vault is
   * open again; null if it went meanwhile.
   */
  take<T>(id: string): { place: PickPlace; value: T } | null {
    if (this.waiting()?.id !== id) return null;
    const held = this.#held as Held;
    this.#held = null;
    this.#changed();
    return { place: held.place, value: held.value as T };
  }

  /**
   * The pick `id` isn't gone on with, as its screen couldn't open, or went
   * first: let go of. What it was for, or null if it isn't there to let go
   * of. One whose screen went as the vault locked again isn't: it waits for
   * the next unlock.
   */
  drop(id: string): PickPlace | null {
    const waiting = this.waiting();
    if (waiting?.id !== id) return null;
    this.#letGo();
    this.#changed();
    return waiting.place;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  #letGo() {
    const held = this.#held;
    this.#held = null;
    try {
      held?.release();
    } catch {
      // Gone already.
    }
  }

  #changed() {
    for (const listener of this.#listeners) listener();
  }
}

/** The app's picks, across its locks. */
export const picks = new PickKeeper();
