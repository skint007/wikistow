// The accounts on this computer (#1883), one object each for as long as the
// app runs (`desktopAccount`): finding them at the start, giving a sign-in
// its account, and signing out of one. Nothing here touches Electron:
// main.ts gives it what does.
import { randomBytes } from 'node:crypto';
import { mkdir, readdir, rm, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { Cipher } from '../secrets.ts';
import { serverOrigin } from '@wikistow/contracts';
import { cookieChange } from '../forward.ts';
import {
  desktopAccount,
  FILES,
  FIRST,
  isSlot,
  NOBODY,
  type About,
  type DesktopAccount,
  type Files,
  type Slot,
} from './account.ts';

/**
 * The computer's own note: which accounts were open last, the latest first,
 * and the server last signed out of, which the sign-in page starts with.
 */
const Used = z.object({ used: z.array(z.string()), server: z.string().nullable().optional() });

/** One of the accounts can't be read for now, and may be the one asked for. */
export class AccountUnread extends Error {
  constructor() {
    super('An account on this computer can’t be read for now');
    this.name = 'AccountUnread';
  }
}

export type AccountsOptions = {
  userData: string;
  cipher: Cipher | null;
  files?: Files;
  /** Deletes what an account keeps outside its folder: its pages' browser storage, and its plugins' choices. */
  forgetOutside: (account: DesktopAccount) => Promise<void>;
  /** Ends a session on its server; nobody waits for the answer. */
  endOnServer: (server: string, cookie: string) => void;
};

export async function desktopAccounts(options: AccountsOptions) {
  const { userData, cipher, files = FILES, forgetOutside, endOnServer } = options;
  const root = join(userData, 'accounts');
  const usedFile = files.json(join(userData, 'accounts.json'), Used);
  const make = (slot: Slot) =>
    desktopAccount({
      slot,
      folder: slot === FIRST ? userData : join(root, slot),
      cipher,
      files,
    });

  const here = new Map<Slot, DesktopAccount>();
  /** The sign-in page's: it has no server, and keeps nothing. */
  const nobody = desktopAccount({ slot: NOBODY, folder: null, cipher, files });
  /** The accounts' folders couldn't be listed, so there may be more than `here`. */
  let unlisted = false;
  /**
   * Whether the data folder itself holds no account, so the next new one may
   * have it, where an app from before #1883 finds it too. Only as the app
   * starts: once signed out of, writes still under way could reach the next.
   */
  let firstFree = false;
  let used: Slot[] = [];
  let lastServer: string | null = null;
  const saveUsed = () => void usedFile.write({ used, server: lastServer }).catch(() => {});
  /** Signed out of, with files still going, which quitting waits for. */
  const leaving = new Set<Promise<unknown>>();

  /** Sign-ins, one at a time, so two of one account find one slot. */
  let turn: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const done = turn.then(work);
    turn = done.catch(() => {});
    return done;
  };

  /**
   * Everything `account` keeps goes: its own files, then, once `away` has
   * left its pages, what is outside its folder. False if some of it
   * wouldn't: the next start finishes it.
   */
  async function forget(account: DesktopAccount, away = async () => {}): Promise<boolean> {
    let all = true;
    const tried = (work: Promise<unknown>) => work.catch(() => void (all = false));
    await tried(account.leave());
    await away();
    await tried(forgetOutside(account));
    if (!all) return false;
    await tried(
      account.slot === FIRST
        ? account.left()
        : rm(join(root, account.slot), { recursive: true, force: true }),
    );
    return all;
  }

  const listed = await readdir(root).catch((error: unknown) => {
    unlisted = (error as NodeJS.ErrnoException | null)?.code !== 'ENOENT';
    return [];
  });
  for (const slot of [FIRST, ...listed.filter(isSlot).sort()]) {
    const account = make(slot);
    const found = await account.load();
    if (found === 'here') here.set(slot, account);
    const gone = found === 'none' || (found === 'left' && (await forget(account)));
    if (slot === FIRST) {
      firstFree = gone;
      // An app from before leaves the server there as its person signs out.
      if (gone) lastServer = account.server();
    }
    // A folder a sign-in cut short left empty; one that holds anything stays.
    else if (found === 'none') await rmdir(join(root, slot)).catch(() => {});
  }
  const note = await usedFile.read();
  used = note?.used ?? [];
  lastServer ??= serverOrigin(note?.server ?? '');

  const byUse = () => {
    const at = ({ slot }: DesktopAccount) => (used.includes(slot) ? used.indexOf(slot) : Infinity);
    return [...here.values()].sort((a, b) => (at(a) === at(b) ? 0 : at(a) - at(b)));
  };

  /** Read again those that couldn't be: not one with a session, which its file could only set back. */
  async function readAgain() {
    for (const account of here.values()) {
      if (!account.unread() || account.cookie()) continue;
      // Its sign-out was cut short, which is only read now: finished, as at the start.
      if ((await account.load()) !== 'left') continue;
      here.delete(account.slot);
      await forget(account);
    }
  }

  /**
   * The account `id` on `server`, if it is here. One whose server nobody can
   * tell is it by its ID. Throws where one that may be it can't be read for
   * now: a second slot would strand what the first has not sent.
   */
  async function find(
    server: string,
    id: string,
    asked: DesktopAccount | null,
  ): Promise<DesktopAccount | null> {
    await readAgain();
    const all = [...here.values()];
    const its = all.filter((each) => each.about()?.id === id);
    // Two of one account, as once an app from before signed in to it in the
    // data folder: the one whose pages asked, so what waits in either can go.
    const found =
      its.find((each) => each === asked && each.server() === server) ??
      its.find((each) => each.server() === server) ??
      its.find((each) => each.server() === null && !each.unread());
    if (found) return found;
    // An app from before kept the server without saying whose the session is.
    const unnamed = all.find((each) => !each.about() && each.server() === server && !each.unread());
    if (unnamed && !unnamed.hasSession()) return unnamed;
    // Its own by the ID, but on which server can't be read, nor whether its person signed out.
    const maybe = all.some((each) => each.unread() && (!each.about() || its.includes(each)));
    if (unlisted || maybe) throw new AccountUnread();
    return null;
  }

  function fresh(): DesktopAccount {
    if (!firstFree) return make(`a${randomBytes(8).toString('hex')}`);
    firstFree = false;
    return make(FIRST);
  }

  return {
    nobody,
    /** Every account, in the order they were added. */
    all: () => [...here.values()].sort((a, b) => a.since() - b.since()),
    /** The account whose pages are at `host`, the sign-in page's too; null for none here. */
    at: (host: string): DesktopAccount | null =>
      host === NOBODY ? nobody : (here.get(host) ?? null),

    /**
     * Read again those that couldn't be read, but for one with a session,
     * which its file could only set back. In turn with sign-ins, for the same reason.
     */
    readAgain: () => inTurn(readAgain),

    /** What to open the app on: the account used last, or the sign-in page. */
    start: () => byUse().find((account) => account.server() !== null) ?? nobody,
    /** What to open in place of `left`, which was signed out of: the last used of those signed in. */
    after: (left: DesktopAccount) =>
      byUse().find((account) => account !== left && account.server() && account.hasSession()) ??
      nobody,
    /** `account` is open: the app opens on it next. */
    use(account: DesktopAccount) {
      if (account === nobody || used[0] === account.slot) return;
      used = [account.slot, ...used.filter((slot) => slot !== account.slot)];
      saveUsed();
    },
    /** The server the sign-in page starts with: the last one signed out of. */
    lastServer: () => lastServer,

    /**
     * Give the session `redeemed`, which `server` just made, to its account
     * on this computer: the one here already takes it in place of the one it
     * had, which ends on the server, and keeps everything else; another gets
     * a slot of its own. The remembered unlock goes, as the passphrase is
     * asked for again, unless the account is open and stays so (`stays`).
     * No other account's files are written to. `asked` is the account whose
     * pages it was asked on.
     */
    place: (
      { server, cookies, about }: { server: string; cookies: string[]; about: About },
      asked: DesktopAccount | null = null,
      stays: (account: DesktopAccount) => boolean = () => false,
    ): Promise<DesktopAccount> =>
      inTurn(async () => {
        const found = await find(server, about.id, asked);
        const account = found ?? fresh();
        const before = account.cookie();
        // After every other's, however soon after.
        const added = Math.max(Date.now(), ...[...here.values()].map((each) => each.since() + 1));
        account.signedIn(server, cookieChange(before, cookies) ?? before ?? '', about, added);
        here.set(account.slot, account);
        await mkdir(account.folder ?? '', { recursive: true, mode: 0o700 }).catch(() => {});
        // Its config first, which says there is an account. Signed in either
        // way: a failed write only means signing in again next time.
        await account.saveConfig().catch(() => {});
        await (stays(account) ? account.persist() : account.forgetVault());
        if (before) endOnServer(server, before);
        return account;
      }),

    /**
     * Sign out of `account` on this computer: it and all it keeps go, and
     * nothing of another's. `away` opens something else in place of its
     * pages. `server` is the one the sign-in page then starts with, if any.
     */
    leave(
      account: DesktopAccount,
      away?: () => Promise<void>,
      server: string | null = null,
    ): Promise<boolean> {
      if (account === nobody || !here.delete(account.slot)) return Promise.resolve(true);
      lastServer = server;
      used = used.filter((slot) => slot !== account.slot);
      saveUsed();
      const done = forget(account, away);
      leaving.add(done);
      return done.finally(() => leaving.delete(done));
    },

    busy: () => leaving.size > 0 || [...here.values()].some((account) => account.busy()),
    settled: () =>
      Promise.all([...leaving, ...[...here.values()].map((account) => account.settled())]),
  };
}

export type DesktopAccounts = Awaited<ReturnType<typeof desktopAccounts>>;
