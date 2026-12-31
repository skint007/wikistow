// The accounts on this phone (#1866): each a server and an account on it,
// with stores of its own (`AccountStores`) that nothing of another's is ever
// written to or read from. Work holds its account's stores from its start,
// so what is still under way as another account opens ends where it began.
// Everything the phone keeps is either one account's, and in here, or the
// phone's own (docs/mobile.md, What the phone keeps). Nothing here names the
// phone: `device.ts` supplies the stores, and tests supply maps.
import { z } from 'zod';
import { signedInAgain } from './account-security';
import type { OwedDeclines } from './declined';
import { FIRST, isSlot, slotsIn, type AccountKey, type Slot } from './fresh-install';
import { readJsonNow, writeJson, type PhoneKept, type PlainFolder } from './kept';
import type { Look } from './look';
import type { MeaningAccount } from './meaning';
import type { PluginThemeChoice } from './plugin-theme';
import {
  endSession,
  finishLeftOver,
  keepSession,
  keptSession,
  noteForgetting,
  noteSigningOut,
  SERVER_WAIT_MS,
  signOutBegun,
  startingSession,
  whoAmI,
  type Leaving,
  type PlainNote,
  type SecretText,
  type Session,
  type StoreTurns,
} from './session';
import type { ShowProperties } from './show-properties';
import type { KeyStores } from './unlock';

/** Whose a slot is, as its server last answered: what lists it with nothing open. */
const About = z.object({
  server: z.string().min(1),
  id: z.string().min(1),
  name: z.string(),
  email: z.string(),
  avatar: z.string().nullable(),
});
export type About = z.infer<typeof About>;

/** Everything one account keeps on this phone. One object a slot, for as long as the app runs. */
export interface AccountStores {
  slot: Slot;
  /** Its keys in the secure store, but for the vault key behind the check (`keys`). */
  text: Record<AccountKey, SecretText>;
  /** Its remembered vault key. */
  keys: KeyStores;
  /** What it keeps for offline use, with its changes not sent yet. */
  kept: PhoneKept;
  /** That a sign-out of it was begun. */
  note: PlainNote;
  /** Whose it is. */
  about: AboutNote;
  /** Its session's writes and clears, one at a time. */
  turns: StoreTurns;
  look: Look;
  declined: OwedDeclines;
  showProperties: ShowProperties;
  pluginTheme: PluginThemeChoice;
  /** Search by meaning's vectors, among what it keeps, and the model it shares with the others. */
  meaningIndex: MeaningAccount['meaningIndex'];
  modelNotNeeded: MeaningAccount['modelNotNeeded'];
  /** Deletes the folder its files are in, once what they hold is gone. */
  removeFolder(): Promise<void>;
}

const ABOUT = 'about';
const UNREAD = { server: null, name: null, email: null, avatar: null };

/** The phone's note of whose a slot is, in a file of the account's own folder. */
export function aboutNote(folder: Pick<PlainFolder, 'read' | 'write' | 'remove'>) {
  let gone = false;
  return {
    /** Null for none, or one that doesn't read as a note. Throws where it can't be read for now. */
    read: (): Promise<About | null> => readJsonNow(folder, ABOUT, About),
    /** Kept as well as can be: failing, the one before stays. */
    write: async (about: About): Promise<void> => {
      if (gone) return;
      await writeJson(folder, ABOUT, About.parse(about)).catch(() => {});
    },
    /** Signed out: nothing is noted from here on. */
    clear: async (): Promise<void> => {
      gone = true;
      await folder.remove(ABOUT);
    },
    /** The account signed in again. */
    reopen: () => {
      gone = false;
    },
  };
}
export type AboutNote = ReturnType<typeof aboutNote>;

/**
 * Which slots there are. A slot is listed before anything of its own is
 * written, so a fresh install on iOS, whose secure store can't list its
 * keys, forgets each (`clearEarlierInstall`). The folders the accounts'
 * files are in name them too, so a list that doesn't read hides none.
 */
export class AccountList {
  readonly #list: SecretText;
  readonly #used: SecretText;
  readonly #folders: () => Promise<string[]>;
  #turn: Promise<unknown> = Promise.resolve();

  constructor({
    list,
    used,
    folders,
  }: {
    list: SecretText;
    used: SecretText;
    /** The names of the accounts' folders. */
    folders: () => Promise<string[]>;
  }) {
    this.#list = list;
    this.#used = used;
    this.#folders = folders;
  }

  #inTurn<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#turn.then(work);
    this.#turn = next.catch(() => {});
    return next;
  }

  /** Every slot, in the order they were added, as far as anything here says. */
  async slots(): Promise<Slot[]> {
    const [text, folders] = await Promise.all([
      this.#list.read().catch(() => null),
      this.#folders().catch(() => []),
    ]);
    return [...new Set([...slotsIn(text), ...folders.filter(isSlot)])];
  }

  /** As `slots`, but throws where one may be missed, as nothing that says them can be read. */
  async slotsNow(): Promise<Slot[]> {
    const [text, folders] = await Promise.all([this.#list.read(), this.#folders()]);
    return [...new Set([...slotsIn(text), ...folders.filter(isSlot)])];
  }

  /** Lists `slot`, with every other a folder names. Throws if the list couldn't be read, or written: nothing may be kept in it then. */
  add(slot: Slot): Promise<void> {
    return this.#inTurn(async () => {
      const text = await this.#list.read();
      const listed = slotsIn(text);
      const folders = (await this.#folders().catch(() => [])).filter(isSlot);
      const all = [...new Set([...listed, ...folders, slot])];
      if (text === null || all.length > listed.length) await this.#list.write(JSON.stringify(all));
    });
  }

  /** `slot`, with nothing left in it, is listed no more. */
  remove(slot: Slot): Promise<void> {
    return this.#inTurn(async () => {
      const listed = slotsIn(await this.#list.read());
      if (listed.includes(slot))
        await this.#list.write(JSON.stringify(listed.filter((each) => each !== slot)));
      const used = await this.#lastUsed();
      if (used.includes(slot)) await this.#keepUsed(used.filter((each) => each !== slot));
    });
  }

  async #lastUsed(): Promise<Slot[]> {
    try {
      const used: unknown = JSON.parse((await this.#used.read()) ?? '[]');
      return Array.isArray(used) ? used.filter(isSlot) : [];
    } catch {
      return [];
    }
  }

  #keepUsed(slots: Slot[]): Promise<void> {
    return this.#used.write(JSON.stringify(slots)).catch(() => {});
  }

  /** `slot` is open: the app opens on it next. Not kept, it opens on the one before. */
  use(slot: Slot): Promise<void> {
    return this.#inTurn(async () => {
      const used = await this.#lastUsed();
      if (used[0] !== slot) await this.#keepUsed([slot, ...used.filter((each) => each !== slot)]);
    });
  }

  /** `slots`, the last used first. */
  async byUse(slots: readonly Slot[]): Promise<Slot[]> {
    const used = await this.#lastUsed();
    return [
      ...used.filter((slot) => slots.includes(slot)),
      ...slots.filter((s) => !used.includes(s)),
    ];
  }
}

/** An account open, or to open: its stores, and its session. */
export type OpenAccount = { stores: AccountStores; session: Session };

/** An account on this phone, as a list of them says it. */
export type ListedAccount = {
  slot: Slot;
  /**
   * `signedOut` by its server, with what it keeps still here for its next
   * sign-in. `unread` where the phone can't read what it keeps for now, or
   * can't say whose it is.
   */
  state: 'signedIn' | 'signedOut' | 'unread';
  server: string | null;
  name: string | null;
  email: string | null;
  avatar: string | null;
  /** How many changes made in it wait to be sent, which happens while it is open; null where they can't be counted. */
  notSent: number | null;
};

/** Why a session the server gave couldn't be made an account's here. It is still the caller's to end. */
export class NotPlaced extends Error {
  readonly why: 'unreachable' | 'failed';
  constructor(why: NotPlaced['why']) {
    super(`The sign-in wasn’t kept: ${why}`);
    this.name = 'NotPlaced';
    this.why = why;
  }
}

export interface AccountsTools {
  list: AccountList;
  /** The stores of `slot`: the same object each time. */
  stores: (slot: Slot) => AccountStores;
  /** A slot's name nobody has. */
  newSlot: () => Slot;
  send: typeof fetch;
  sha256: (bytes: Uint8Array) => Uint8Array;
  /** Tell the server a session is over; nobody waits for the answer. */
  tellServer: (session: Session) => void;
  /**
   * What an account signed out of leaves outside its stores goes: `slot`'s
   * own, and with no account left (`last`), what waits for whichever opens next.
   */
  forgetOutside: (slot: Slot, how: { byServer: boolean; last: boolean }) => Promise<void>;
  /** Forget the remembered key in `keys` (`unlock.ts`). */
  forgetKey: (keys: KeyStores) => Promise<void>;
  waitMs?: number;
}

/** The accounts on this phone, and signing in to, opening and signing out of each. */
export class PhoneAccounts {
  readonly #tools: AccountsTools;
  /** Sessions are placed one at a time, so two of one account find one slot. */
  #placing: Promise<unknown> = Promise.resolve();

  constructor(tools: AccountsTools) {
    this.#tools = tools;
  }

  /** What signing out of the account in `stores` deletes, and whom it tells. */
  #leaving(stores: AccountStores): Leaving {
    return {
      // The remembered key goes with the session: the next sign-in asks for the passphrase.
      forgetKey: () => this.#tools.forgetKey(stores.keys),
      // Signing out deletes everything the account keeps here (ADR 0009,
      // decision 10). The server ending the session keeps the pages, sealed,
      // and its settings, for the account's next sign-in: only what opens
      // them offline goes.
      forgetKept: async (byServer) => {
        const last = (await this.#others(stores.slot)) === 0;
        await this.#tools.forgetOutside(stores.slot, { byServer, last }).catch(() => {});
        const gone = byServer ? await stores.kept.forgetMe() : await stores.kept.forgetAll();
        if (!byServer) await this.#forgetSettings(stores);
        return gone;
      },
      tellServer: this.#tools.tellServer,
    };
  }

  /** The account's settings and whose it was. Throws if any wouldn't go. */
  async #forgetSettings(stores: AccountStores): Promise<void> {
    const { session: _, remembered: __, ...settings } = stores.text;
    for (const text of Object.values(settings)) await text.clear();
    await stores.about.clear();
  }

  /** Whether the slot holds nothing at all. Throws where nobody can tell for now. */
  async #empty(stores: AccountStores): Promise<boolean> {
    if (stores.note.read() !== null) return false;
    if (await stores.text.session.read()) return false;
    if (await stores.about.read()) return false;
    return stores.kept.nothing();
  }

  /**
   * A slot left with nothing in it, as after signing out, is no account any
   * more: whatever a clear before couldn't take goes, and it is listed no
   * more. Not `FIRST`, which is always looked at (`slotsIn`).
   */
  async #dropEmpty(stores: AccountStores): Promise<void> {
    if (stores.slot === FIRST) return;
    try {
      if (!(await this.#empty(stores))) return;
      if (await stores.text.remembered.read()) await this.#tools.forgetKey(stores.keys);
      // Listed until the key behind the check is surely gone: nothing else could find it.
      await stores.keys.key.clear();
      await this.#forgetSettings(stores);
      await stores.removeFolder();
      await this.#tools.list.remove(stores.slot);
    } catch {
      // Left listed: looked at again at the next start.
    }
  }

  /**
   * The account in `slot`, to open: a sign-out of it that was cut short is
   * finished first (`startingSession`). Null where it has no session that
   * may open, signed out or not readable for now, with nothing deleted that
   * nobody asked to delete.
   */
  open(slot: Slot): Promise<OpenAccount | null> {
    const stores = this.#tools.stores(slot);
    return stores.turns.run(async () => {
      await stores.kept.finishClearing();
      const session = await startingSession(
        stores.text.session,
        stores.note,
        this.#tools.sha256,
        this.#leaving(stores),
      );
      if (!session) {
        await this.#dropEmpty(stores);
        return null;
      }
      return { stores, session: stores.turns.opened(session) };
    });
  }

  /**
   * The account to open the app on: the last used of those signed in. One
   * that can't be read, or fails, never keeps the others from opening. Every
   * other's cut-short sign-out is finished behind it. Never `left`, the one
   * just signed out of, whatever its store says of that.
   */
  async start(left?: Slot): Promise<OpenAccount | null> {
    const all = (await this.#tools.list.slots()).filter((slot) => slot !== left);
    const slots = await this.#tools.list.byUse(all);
    for (const [at, slot] of slots.entries()) {
      const opened = await this.open(slot).catch(() => null);
      if (!opened) continue;
      void (async () => {
        for (const other of slots.slice(at + 1)) await this.open(other).catch(() => null);
      })();
      return opened;
    }
    return null;
  }

  /**
   * The slot of the account `id` on `server`, or null for one not on this
   * phone. What it keeps says whose it is, or else the phone's note of it.
   * Throws where one that may be it can't be read for now: a second slot
   * would strand what the first has not sent.
   */
  async #find(server: string, id: string): Promise<Slot | null> {
    let unread: unknown = null;
    const unnamed: AccountStores[] = [];
    for (const slot of await this.#tools.list.slotsNow()) {
      const stores = this.#tools.stores(slot);
      let failed: unknown = null;
      const orFailed = <T>(reading: Promise<T>): Promise<T | null> =>
        reading.catch((error: unknown) => {
          failed = error;
          return null;
        });
      const whose =
        (await orFailed(stores.kept.whoseNow())) ?? (await orFailed(stores.about.read()));
      if (whose?.id === id && whose.server === server) return slot;
      if (whose) continue;
      const session = await orFailed(keptSession(stores.text.session));
      // One signed in on another server is another account, whatever else can't be read.
      if (session && session.server !== server) continue;
      if (failed) unread ??= failed;
      else unnamed.push(stores);
    }
    if (unread) throw new Error('An account on this phone can’t be read', { cause: unread });
    // One signed in whose server hasn't said yet who it is, as before its
    // first answer. Not one that keeps what nobody can say whose it is.
    for (const { slot, text, kept } of unnamed) {
      const session = await keptSession(text.session);
      if (!session || !(await kept.nothing())) continue;
      const found = await whoAmI(session, this.#tools.send, this.#tools.waitMs);
      if (found.state === 'signed-in' && found.account.id === id) return slot;
    }
    return null;
  }

  /**
   * Makes `session`, which the server just gave, its account's on this
   * phone: the account that is here already takes it in place of the one it
   * had, which ends on the server, and keeps everything else; another gets a
   * slot of its own. The server says whose it is first, so without its word
   * nothing is kept (`NotPlaced`). An account that is open goes on, its
   * requests with the new cookie. No other account's stores are written to,
   * however this ends.
   */
  place(session: Session): Promise<OpenAccount> {
    const placed = this.#placing.then(() => this.#place(session));
    this.#placing = placed.catch(() => {});
    return placed;
  }

  async #place(session: Session): Promise<OpenAccount> {
    const found = await whoAmI(session, this.#tools.send, this.#tools.waitMs ?? SERVER_WAIT_MS);
    if (found.state !== 'signed-in')
      throw new NotPlaced(found.state === 'unreachable' ? 'unreachable' : 'failed');
    const { account } = found;
    const here = await this.#find(session.server, account.id);
    const stores = this.#tools.stores(here ?? this.#tools.newSlot());
    return stores.turns.run(async () => {
      try {
        // Listed first, in the slot's own turn: one found by its folder, or
        // left meanwhile, may not be.
        await this.#tools.list.add(stores.slot);
        // What an earlier sign-out of it left undone, before a new session is
        // kept: the key it remembered too, as the passphrase is asked for again.
        if (noted(stores.note)) await this.#tools.forgetKey(stores.keys).catch(() => {});
        if (!(await finishLeftOver(stores.note, this.#leaving(stores))))
          throw new Error('A sign-out isn’t finished');
        stores.about.reopen();
        const before = await keptSession(stores.text.session).catch(() => null);
        await keepSession(stores.text.session, session);
        const mine = stores.turns.signedIn(session);
        signedInAgain(mine);
        const since = stores.kept.signOuts();
        // Asked again as the account opens, which says so if this fails.
        if ((await stores.kept.keptFor(account, mine, since)) === 'kept')
          await stores.kept.keepMe(found.me, mine, since);
        await stores.about.write(aboutOf(session.server, account));
        if (before && before.cookie !== session.cookie) this.#tools.tellServer(before);
        return { stores, session: mine };
      } catch (error) {
        if (here === null) await this.#dropEmpty(stores);
        throw error;
      }
    });
  }

  /** `open` is on screen: the app opens on it next. */
  used({ stores }: OpenAccount): Promise<void> {
    return this.#tools.list.use(stores.slot);
  }

  /**
   * Whether `open`'s stores are surely its session's account's: any slot but
   * `FIRST` only ever had one account, and that one says so itself.
   */
  #surelyOwn({ stores, session }: OpenAccount): boolean {
    return stores.slot !== FIRST || stores.kept.known(session);
  }

  /** Notes at once that a sign-out of `open` was begun, before anything waits (`noteSigningOut`). */
  noteLeaving(open: OpenAccount, byServer: boolean): void {
    const { stores, session } = open;
    // As the server's, which deletes no pages, until they are known to be this account's.
    noteSigningOut(stores.note, session, this.#tools.sha256, byServer || !this.#surelyOwn(open));
  }

  /**
   * Signs the phone out of `open`, and of nothing else: by the person, all
   * the account keeps here goes, and it with it; ended by the server
   * (`byServer`), it stays, signed out, with its pages, changes and settings.
   * So does what is kept where the session sits with another account's
   * stores (`keptFor`'s `other`), or nobody can tell: only the session goes.
   */
  async leave(open: OpenAccount, byServer: boolean): Promise<void> {
    const { stores, session } = open;
    this.noteLeaving(open, byServer);
    // From here on no new cookie for it is kept, and its clearing waits for
    // one being kept now, which it then clears.
    await stores.turns.leave(session, async () => {
      const own = this.#surelyOwn(open) || (await stores.kept.holds(session).catch(() => false));
      const asServer = byServer || !own;
      await endSession(
        stores.text.session,
        stores.note,
        session,
        this.#tools.sha256,
        this.#leaving(stores),
        asServer,
      );
      if (!asServer) await this.#dropEmpty(stores);
    });
  }

  /** Every account on this phone, in the order they were added. */
  async list(): Promise<ListedAccount[]> {
    const listed = await Promise.all(
      (await this.#tools.list.slots()).map((slot) =>
        this.#listed(slot).catch((): ListedAccount => ({
          ...UNREAD,
          slot,
          state: 'unread',
          notSent: null,
        })),
      ),
    );
    return listed.filter((each) => each !== null);
  }

  /** The account in `slot`, or null for none, or one whose sign-out is still being finished. */
  async #listed(slot: Slot): Promise<ListedAccount | null> {
    const stores = this.#tools.stores(slot);
    const begun = signOutBegun(stores.note);
    if (begun === 'person') return null;
    let read = begun !== 'unread';
    const orUnread = <T>(reading: Promise<T>): Promise<T | null> =>
      reading.catch(() => {
        read = false;
        return null;
      });
    const session = await orUnread(keptSession(stores.text.session));
    const about = await orUnread(stores.about.read());
    const whose = about ?? (await stores.kept.whose());
    const nothing = await orUnread(stores.kept.nothing());
    if (read && !session && !about && nothing) return null;
    return {
      slot,
      // With no session, one nobody can name can't be signed in to again either.
      state:
        !read || (!session && !whose) ? 'unread' : session && !begun ? 'signedIn' : 'signedOut',
      server: whose?.server ?? session?.server ?? null,
      name: whose?.name ?? null,
      email: about?.email ?? null,
      avatar: about?.avatar ?? null,
      notSent: await stores.kept.changesNotSent(),
    };
  }

  /**
   * Deletes everything the account in `slot` keeps here, for one that isn't
   * open: signed out by its server, say. False if some of it wouldn't go,
   * which the next start then finishes.
   */
  forget(slot: Slot): Promise<boolean> {
    const stores = this.#tools.stores(slot);
    return stores.turns.run(async () => {
      // Naming its session where it has one, so the next start ends it too.
      const session = await keptSession(stores.text.session).catch(() => null);
      try {
        if (!session) noteForgetting(stores.note);
        else if (!noteSigningOut(stores.note, session, this.#tools.sha256)) return false;
      } catch {
        return false;
      }
      await this.#tools.forgetKey(stores.keys).catch(() => {});
      if (session) this.#tools.tellServer(session);
      try {
        await stores.text.session.clear();
      } catch {
        return false;
      }
      if (!(await finishLeftOver(stores.note, this.#leaving(stores)))) return false;
      await this.#dropEmpty(stores);
      return true;
    });
  }

  /** How many other accounts have a session here, or may. */
  async #others(slot: Slot): Promise<number> {
    let count = 0;
    for (const other of await this.#tools.list.slots()) {
      if (other === slot) continue;
      const session = await this.#tools
        .stores(other)
        .text.session.read()
        .catch(() => 'unread');
      if (session) count += 1;
    }
    return count;
  }
}

/** Whether a sign-out was begun and not finished, or may have been: a note there, or unreadable. */
function noted(note: PlainNote): boolean {
  try {
    return note.read() !== null;
  } catch {
    return true;
  }
}

/**
 * Whether an account on the phone, but for `without`, has search by meaning
 * on: its model is one copy for them all. Throws where a choice can't be read.
 */
export async function meaningWanted(
  accounts: readonly Pick<AccountStores, 'slot' | 'text'>[],
  without: Slot | null = null,
): Promise<boolean> {
  for (const { slot, text } of accounts) {
    if (slot !== without && (await text.meaning.read()) === '1') return true;
  }
  return false;
}

/** What the phone notes of `account`, as its server answered for it. */
export const aboutOf = (
  server: string,
  { id, name, email, avatar }: Omit<About, 'server'>,
): About => ({ server, id, name, email, avatar });
