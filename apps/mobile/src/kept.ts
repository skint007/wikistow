// What the phone keeps for offline use (ADR 0009, decision 2), in its own
// files, as the desktop app keeps them in its folders: the client library's
// `KeptStore` (sealed pages, trees and the space list, the queue, and what
// unlocking offline reads, unsealed), the trust marks with the contacts
// record (`KeptFile`), and whose it all is. Nothing here names the phone:
// `device.ts` supplies the folders, and tests supply folders in memory.
import type { KeptFile, KeptItem, KeptStore } from '@wikistow/client';
import { accountRoutes } from '@wikistow/contracts';
import { z } from 'zod';

/**
 * One of the app's own folders, of small files each written whole: a write
 * cut short leaves the file as it was, or gone, never half written. Made
 * when first written to.
 */
export interface PlainFolder {
  read(name: string): Promise<Uint8Array | null>;
  write(name: string, bytes: Uint8Array): Promise<void>;
  remove(name: string): Promise<void>;
  /** The files in it, by name, with their sizes: none if it can't be listed for now, on Android. */
  list(): Promise<KeptItem[]>;
  /** The names `list` gives, failing if it can't be listed for now. */
  names(): Promise<string[]>;
}

/** Where the phone keeps it all: a folder for each part, and how to delete the lot. */
export interface PhoneFolders {
  items: PlainFolder;
  queue: PlainFolder;
  unlock: PlainFolder;
  /** Whose it is, and the trust marks. */
  meta: PlainFolder;
  /**
   * Delete every folder, with all they hold. Noted first, so one cut short,
   * or that failed, is finished by `finishClearing`.
   */
  clear(): Promise<void>;
  /** Finish a delete that was cut short or failed, if one was. */
  finishClearing(): Promise<void>;
}

/**
 * The names a kept item can have: base64url tags, as the desktop app takes
 * them (`KEPT_ITEM_NAME`), so a name never reaches outside its folder, and a
 * file half written beside one (`<name>.next`) is never listed.
 */
const NAME = /^[\w-]{1,64}$/;

function named(name: string): string {
  if (!NAME.test(name)) throw new Error('Not a kept item’s name');
  return name;
}

// Each is `async`, so a name refused rejects as any failure to read or write does.
function items(folder: PlainFolder): KeptStore['items'] {
  return {
    read: async (name) => folder.read(named(name)),
    write: async (name, sealed) => folder.write(named(name), sealed),
    remove: async (names) => {
      for (const name of names) await folder.remove(named(name));
    },
    list: async () => (await folder.list()).filter((item) => NAME.test(item.name)),
    // For the keeper, which needs no sizes.
    listOrFail: async () =>
      (await folder.names()).filter((name) => NAME.test(name)).map((name) => ({ name, size: 0 })),
  };
}

/** One piece of work at a time, in order. */
function inTurn() {
  let queue: Promise<unknown> = Promise.resolve();
  return <T>(work: () => Promise<T>): Promise<T> => {
    const done = queue.then(work);
    queue = done.catch(() => {});
    return done;
  };
}

/** `work`, unless it is running already: then false, at once. */
function onlyOnce() {
  let running = false;
  return async (work: () => Promise<void>): Promise<boolean> => {
    if (running) return false;
    running = true;
    try {
      await work();
      return true;
    } finally {
      running = false;
    }
  };
}

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

const readJson = <T>(folder: PlainFolder, name: string, schema: z.ZodType<T>) =>
  readJsonNow(folder, name, schema).catch(() => null);

/** What the file holds, or null for none or a damaged one. Throws where it can't be read for now. */
export async function readJsonNow<T>(
  folder: Pick<PlainFolder, 'read'>,
  name: string,
  schema: z.ZodType<T>,
) {
  const bytes = await folder.read(name);
  if (!bytes) return null;
  try {
    const parsed = schema.safeParse(JSON.parse(decoder.decode(bytes)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export const writeJson = (folder: Pick<PlainFolder, 'write'>, name: string, value: unknown) =>
  folder.write(name, encoder.encode(JSON.stringify(value)));

/** Whose what's kept is: the account, and the server it is on. */
const Whose = z.strictObject({
  id: z.string().min(1).max(100),
  name: z.string().max(200),
  server: z.string().min(1),
});
export type Whose = z.infer<typeof Whose>;

const ACCOUNT = 'account';
const TRUST_MARKS = 'trust-marks';
// What `keptUnlock` keeps the last `/api/me` answer as, among what unlocking reads.
const ME = 'me';
// Which session that answer came to (`sessionTag`), beside it.
const ME_SESSION = 'me-session';
const MeSession = z.strictObject({
  session: z.string().min(1),
  me: accountRoutes.me.response,
});

/** The signed-in account, as `GET /api/me` answers. */
export type MeAnswer = z.infer<typeof accountRoutes.me.response>;

/** The account a session is for, as the phone notes whose what it keeps is. */
export type KeptAccount = { id: string; name: string };

/**
 * One account's store on the phone, and what keeps it to that account:
 * each account has folders of its own (`accounts.ts`), and before a session
 * opens, what is in them is made sure to be its account's (`keptFor`).
 * Nothing of another's is ever deleted for it, nor taken for its own.
 * Signing out deletes it all.
 *
 * A sign-out counts at once (`signOuts`), and work that read the server
 * before it, as asking who the session is, keeps nothing after it: that
 * answer is about the account signed out of. Pass `signOuts()` from before
 * the read as `since`.
 */
/**
 * The prefixes of a queued change's name, and of the account's settings
 * waiting, beside the queue's other items (`queuedChanges`).
 */
const NOT_SENT = ['e', 's'];

export function phoneKept(
  folders: PhoneFolders,
  /** A tag for a session that holds no secret, as a hash of it (`sessionTag`). */
  tagOf: (session: { server: string; cookie: string }) => string,
  /**
   * Whose these folders are, by the phone's own note of the account
   * (`AccountStores.about`), for a record of it here that doesn't read.
   */
  owner: () => Promise<{ id: string; server: string } | null> = async () => null,
) {
  const turn = inTurn();
  const queueTurn = inTurn();
  const sending = onlyOnce();
  // Whose what's kept is, and what is deleted, take turns of their own: the
  // keeper holds `exclusive` for as long as it runs.
  const accountTurn = inTurn();
  // The trust marks' writes take turns across sessions, each taking in what
  // was kept meanwhile (`KeptFile.exclusive`): a write a locked vault left
  // under way can't land over a newer one.
  const marksTurn = inTurn();
  let signOuts = 0;
  // The sessions found to be this store's account's, while the app runs (`holds`).
  const ours = new WeakSet<object>();
  // Writes under way, which a delete waits for: one that began before a
  // sign-out must not land after its delete.
  const writing = new Set<Promise<unknown>>();

  const whose = () => readJson(folders.meta, ACCOUNT, Whose);
  /** As `whose`, but a record that can't be read for now throws: only one missing, or damaged, is none. */
  const whoseNow = () => readJsonNow(folders.meta, ACCOUNT, Whose);
  /** Whether nothing is kept here at all. Throws where a folder can't be listed. */
  const nothing = async (): Promise<boolean> => {
    for (const folder of [folders.items, folders.queue, folders.unlock, folders.meta]) {
      if ((await folder.names()).length > 0) return false;
    }
    return true;
  };
  /**
   * With no record of whose it is that reads: whether something else kept
   * says it is `account`'s. Throws where that can't be read for now.
   */
  const ownedBy = async (
    account: KeptAccount,
    session: { server: string; cookie: string },
  ): Promise<boolean> => {
    const named = await owner();
    if (named) return named.id === account.id && named.server === session.server;
    // The last answer kept, if it came to this very session.
    const to = await readJsonNow(folders.unlock, ME_SESSION, MeSession);
    return to?.session === tagOf(session) && to.me.account.id === account.id;
  };

  /** Delete it all, once the keeper and every write under way are done. */
  const clear = () =>
    turn(async () => {
      await Promise.allSettled([...writing]);
      await folders.clear();
    });

  /** No write a session begun before now lands from here on, and none under way is still landing. */
  const endSessions = async () => {
    signOuts += 1;
    await Promise.allSettled([...writing]);
  };

  /**
   * `folder`, whose writes and removals fail once a sign-out came after
   * `since`: a session's writes, as an unlock still under way, keep
   * nothing after its sign-out deleted what was kept.
   */
  const guarded = (folder: PlainFolder, since: number): PlainFolder => {
    const change = <T>(work: () => Promise<T>): Promise<T> => {
      if (since !== signOuts) return Promise.reject(new Error('Signed out since'));
      const running = work();
      writing.add(running);
      void running.finally(() => writing.delete(running)).catch(() => {});
      return running;
    };
    return {
      read: (name) => folder.read(name),
      list: () => folder.list(),
      names: () => folder.names(),
      write: (name, bytes) => change(() => folder.write(name, bytes)),
      remove: (name) => change(() => folder.remove(name)),
    };
  };

  /** The store and the trust marks for a session begun now. */
  const forSession = (): { content: KeptStore; marks: KeptFile } => {
    const since = signOuts;
    const unlock = guarded(folders.unlock, since);
    const meta = guarded(folders.meta, since);
    const content: KeptStore = {
      items: items(guarded(folders.items, since)),
      queue: items(guarded(folders.queue, since)),
      unlock: {
        read: async (name) => unlock.read(named(name)),
        write: async (name, bytes) => unlock.write(named(name), bytes),
        remove: async (name) => unlock.remove(named(name)),
      },
      account: async () => {
        const kept = await whose();
        return kept && { id: kept.id, name: kept.name };
      },
      // Only through `keptFor`, which knows the server too.
      keepAccount: () => Promise.reject(new Error('Kept through keptFor')),
      clear: () => (since === signOuts ? clear() : Promise.resolve()),
      exclusive: turn,
      queueExclusive: queueTurn,
      sending,
    };
    // The session's first read, as it opens its marks, waits its turn too,
    // so it sees what a write still under way from the last session keeps.
    // Later reads come within a turn already (`KeptMarks`), and go at once.
    let opened = false;
    const marks: KeptFile = {
      read: () => {
        if (opened) return meta.read(TRUST_MARKS);
        opened = true;
        return marksTurn(() => meta.read(TRUST_MARKS));
      },
      write: (sealed) => meta.write(TRUST_MARKS, sealed),
      exclusive: marksTurn,
    };
    return { content, marks };
  };

  /**
   * How many changes made on this phone wait to be sent (the queue's
   * entries, named so they can be counted while the vault is locked, as
   * `queuedChanges` counts them): signing out deletes them, so it warns.
   * Null if they can't be counted, which warns too.
   */
  const changesNotSent = async (): Promise<number | null> => {
    try {
      // Android's plain listing answers none for a folder it can't list (#1599).
      const { queue } = forSession().content;
      const listed = await (queue.listOrFail?.() ?? queue.list());
      return listed.filter(({ name }) => NOT_SENT.some((prefix) => name.startsWith(prefix))).length;
    } catch {
      return null;
    }
  };

  /** In turn, `work`, unless a sign-out came since `since`. */
  const stillThen = <T>(since: number, work: () => Promise<T>): Promise<T | null> =>
    accountTurn(async () => (since === signOuts ? work() : null));

  return {
    /** What a session begun now keeps, until the next sign-out. */
    forSession,
    /** How many sign-outs this app has begun: work begun before one keeps nothing. */
    signOuts: () => signOuts,
    /** Whose what's kept is, or null for nothing kept, or a record that doesn't read. */
    whose: () => whose().catch(() => null),
    /** As `whose`, but a record that can't be read for now throws. */
    whoseNow,
    /** Whether `session` was found to be this account's since the app started. */
    known: (session: object): boolean => ours.has(session),
    /**
     * Whether `session` is this account's, as far as anything here says:
     * found so since the app started, or by the last answer kept; or nothing
     * is kept that could be another's.
     */
    holds: async (session: { server: string; cookie: string }): Promise<boolean> => {
      if (ours.has(session)) return true;
      const to = await readJsonNow(folders.unlock, ME_SESSION, MeSession);
      return to?.session === tagOf(session) || (await nothing());
    },
    /** Whether nothing at all is kept. Throws where nobody can tell for now. */
    nothing,
    /**
     * Before `session`, `account`'s, opens: make sure what's kept here is
     * that account's on that server, and note whose it is where nothing is
     * kept yet. `kept` once it is; `other` where it is another account's, or
     * where nobody can say whose: nothing is deleted, and the session
     * belongs elsewhere (`PhoneAccounts.moved`); `signedOut` if a sign-out
     * came since `since`; `failed` if it couldn't be read or noted, when
     * nobody can say whose what's kept, and its anchor, is.
     */
    keptFor: (
      account: KeptAccount,
      session: { server: string; cookie: string },
      since: number,
    ): Promise<'kept' | 'other' | 'signedOut' | 'failed'> =>
      stillThen(since, async () => {
        // A sign-out's delete that didn't finish goes first.
        await folders.finishClearing();
        const kept = await whoseNow();
        const { server } = session;
        const note = () =>
          writeJson(folders.meta, ACCOUNT, { id: account.id, name: account.name, server });
        if (kept) {
          if (kept.id !== account.id || kept.server !== server) return 'other' as const;
          // Already this account's: a name that couldn't be noted anew is no matter.
          if (kept.name !== account.name) await note().catch(() => {});
          return 'kept' as const;
        }
        if (!(await nothing()) && !(await ownedBy(account, session))) return 'other' as const;
        await note();
        return 'kept' as const;
      }).then(
        (done) => {
          if (done === 'kept') ours.add(session);
          return done ?? 'signedOut';
        },
        () => 'failed' as const,
      ),
    /**
     * Keep `me`, the server's answer, for opening offline (decision 5), if
     * what's kept is its account's on `server` (`keptFor`). Failing only
     * means an older answer stays.
     */
    keepMe: (
      me: MeAnswer,
      session: { server: string; cookie: string },
      since: number,
    ): Promise<void> =>
      stillThen(since, async () => {
        const kept = await whose();
        if (kept?.id === me.account.id && kept.server === session.server) {
          // The answer with the session it came to, in one file, so a write
          // that fails leaves the one before whole. Then alone, as
          // `keptUnlock` reads it.
          await writeJson(folders.unlock, ME_SESSION, { session: tagOf(session), me });
          await writeJson(folders.unlock, ME, me);
        }
      })
        .then(() => {})
        .catch(() => {}),
    /**
     * The last answer kept, for going on offline, if it came to `session`
     * and is for the account everything kept belongs to. A later sign-in,
     * even on the same server, goes on offline only once it has had one.
     */
    keptMe: async (session: { server: string; cookie: string }): Promise<MeAnswer | null> => {
      const [kept, to] = await Promise.all([
        whose(),
        readJson(folders.unlock, ME_SESSION, MeSession),
      ]);
      const mine =
        kept &&
        to?.session === tagOf(session) &&
        kept.server === session.server &&
        to.me.account.id === kept.id;
      if (!mine) return null;
      ours.add(session);
      return to.me;
    },
    /**
     * The server says there is no session: a start with no answer goes no
     * further than signing in. The rest stays, sealed, for the same
     * account's next sign-in (decision 10). False if that couldn't be
     * removed.
     */
    forgetMe: (): Promise<boolean> => {
      // The session the server ended keeps nothing more either.
      const ended = endSessions();
      return accountTurn(async () => {
        await ended;
        await folders.unlock.remove(ME);
        await folders.unlock.remove(ME_SESSION);
      }).then(
        () => true,
        () => false,
      );
    },
    changesNotSent,
    /**
     * Signing out: delete everything kept, once the keeper has stopped.
     * Counts at once, so work begun before keeps nothing after. False if
     * the delete failed; it is noted, and finished later (`finishClearing`).
     */
    forgetAll: (): Promise<boolean> => {
      const ended = endSessions();
      return accountTurn(async () => {
        await ended;
        await clear();
      }).then(
        () => true,
        () => false,
      );
    },
    /** At start: finish a sign-out's delete that an app closed, or a failure, cut short. */
    finishClearing: (): Promise<void> =>
      accountTurn(() => folders.finishClearing()).catch(() => {}),
  };
}

export type PhoneKept = ReturnType<typeof phoneKept>;

/** A folder in memory, for tests. */
export function memoryFolder(): PlainFolder & { files: Map<string, Uint8Array> } {
  const files = new Map<string, Uint8Array>();
  return {
    files,
    read: async (name) => files.get(name)?.slice() ?? null,
    write: async (name, bytes) => {
      files.set(name, bytes.slice());
    },
    remove: async (name) => {
      files.delete(name);
    },
    list: async () => [...files].map(([name, bytes]) => ({ name, size: bytes.length })),
    names: async () => [...files.keys()],
  };
}

/** Folders in memory, for tests. */
export function memoryFolders() {
  const parts = {
    items: memoryFolder(),
    queue: memoryFolder(),
    unlock: memoryFolder(),
    meta: memoryFolder(),
  };
  const clear = async () => {
    for (const part of Object.values(parts)) part.files.clear();
  };
  return { ...parts, clear, finishClearing: async () => {} };
}
