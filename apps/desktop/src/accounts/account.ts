// One account in the desktop app (#1883): a server and an account on it,
// with everything the app keeps or holds for it. Its pages have an origin of
// their own, `app://<slot>`, which every request and bridge call they make
// names, so each reaches this object however late it comes, whichever
// account the window shows by then. Nothing here asks which one is open.
import { KEPT_FOLDERS, serverOrigin, type KeptAccount, type KeptFolder } from '@wikistow/contracts';
import { countQueued } from '@wikistow/client/queued-names';
import { join } from 'node:path';
import { z } from 'zod';
import { hasSession } from '../forward.ts';
import { keptFile, keptFolder, keptJson } from '../kept-file.ts';
import { secretFile, type Cipher, type Secrets } from '../secrets.ts';

/**
 * An account's name on this computer: its folder's, and its pages' host.
 * `FIRST` is the one an app from before there were several kept, whose
 * files stay in the data folder itself and whose pages stay at
 * `app://wikistow`, so updating moves nothing.
 */
export type Slot = string;
export const FIRST: Slot = 'wikistow';
/** The sign-in page's, with no account open. It keeps nothing. */
export const NOBODY: Slot = 'sign-in';
/** The rest: made here, and safe as a folder's name and a host's. */
const MADE = /^a[0-9a-f]{16}$/;
export const isSlot = (name: string): name is Slot => MADE.test(name);

const About = z.object({
  id: z.string().min(1).max(100),
  name: z.string().max(1_000),
  email: z.string().max(1_000),
});
/** Whose an account is, as its server last said. */
export type About = z.infer<typeof About>;

/**
 * An account's `config.json`: its server and whose it is, none of it secret.
 * `left` is a sign-out begun: whatever is still there goes at the next start.
 * An app from before #1883 writes only `server`, which drops the rest, so
 * neither ever speaks of a sign-in that app made since.
 */
export const Config = z.object({
  server: z.string().nullable(),
  account: About.optional(),
  /** Its server said its session is over. Dropped by the next sign-in, an older app's too. */
  refused: z.literal(true).optional(),
  /** When it was added here, which the list of accounts goes by. */
  since: z.number().optional(),
  left: z.literal(true).optional(),
});
export type Config = z.infer<typeof Config>;

const KeptAccountJson = z.object({ id: z.string().max(100), name: z.string().max(200) });

/** How an account's files are reached; tests stand in for these. */
export type Files = { json: typeof keptJson; file: typeof keptFile; folder: typeof keptFolder };
export const FILES: Files = { json: keptJson, file: keptFile, folder: keptFolder };

export type AccountOptions = {
  slot: Slot;
  /** Where its files are, or null for one that keeps nothing (`NOBODY`). */
  folder: string | null;
  cipher: Cipher | null;
  files?: Files;
};

/** Its files are gone, or going: it was signed out of. */
export class AccountGone extends Error {
  constructor() {
    super('This account was signed out of');
    this.name = 'AccountGone';
  }
}

export function desktopAccount({ slot, folder, cipher, files = FILES }: AccountOptions) {
  const at = (name: string) => join(folder ?? '', name);
  const config = files.json(at('config.json'), Config);
  const secrets = secretFile(at('secrets.json'), cipher, files.json);
  const single = {
    searchIndex: files.file(at('search-index')),
    meaningIndex: files.file(at('meaning-index')),
    trustMarks: files.file(at('trust-marks')),
  };
  const folders = {
    kept: files.folder(at('kept')),
    queue: files.folder(at('queue')),
    unlock: files.folder(at('unlock')),
  } satisfies Record<KeptFolder, unknown>;
  const keptAccountFile = files.file(at('kept-account'));

  /** Its server. Not a secret. */
  let server: string | null = null;
  let about: About | null = null;
  let since: number | undefined;
  /** The server's cookies, the session among them (`Upstream`). Only ever in this process. */
  let cookie: string | null = null;
  /** The remembered vault key, if the person asked for one. */
  let vault: Secrets['vault'] = null;
  /**
   * Whether the session is known to be `about`'s. Not one an app from
   * before #1883 left: it could be another account's on the same server,
   * signed in to moments before the update.
   */
  let checked = false;
  /** Its server said there is no such session: kept until a new one, but it is signed out. */
  let refused = false;
  /** Signed out of: nothing is written, sent or answered from here on. */
  let gone = folder === null;
  /** Some of its files couldn't be read at the start, for now. */
  let unread = false;
  /** Its session's file couldn't, so it is left as it is until a sign-in writes a new one. */
  let sessionUnread = false;

  let writing: Promise<unknown> = Promise.resolve();
  let unwritten = 0;
  /** A write of the session or the config, which quitting waits for. */
  function written(work: () => Promise<void>): Promise<void> {
    unwritten += 1;
    const done = writing.then(work);
    writing = done.catch(() => {}).finally(() => (unwritten -= 1));
    return done;
  }

  /**
   * Keep the latest cookies and unlock, one write at a time. It never fails:
   * when a write does, the file goes, so the app forgets rather than keeps.
   */
  const persist = (): Promise<void> =>
    written(async () => {
      if (gone || sessionUnread) return;
      const now = { origin: server, account: checked ? (about?.id ?? null) : null, cookie, vault };
      await secrets.write(now).catch(() => secrets.clear().catch(() => {}));
    });

  const saveConfig = (): Promise<void> =>
    written(async () => {
      if (!gone)
        await config.write({
          server,
          ...(about && { account: about }),
          ...(since && { since }),
          ...(refused && { refused }),
        });
    });

  /** Drop the remembered vault key, overwriting the copy held here. */
  function dropVault() {
    vault?.key.fill(0);
    vault = null;
  }

  const writable = () => {
    if (gone) throw new AccountGone();
  };

  /** Deletes what the pages kept that needs a trusted keyring. Not changes made offline, nor whose they are. */
  const sealedKept = () => [
    single.searchIndex.remove,
    single.meaningIndex.remove,
    single.trustMarks.remove,
    folders.kept.clear,
    folders.unlock.clear,
  ];

  /** The pages' note of whose what they keep is; null for none, or one that isn't a note. */
  async function keptAccount(): Promise<KeptAccount | null> {
    const kept = await keptAccountFile.readIfThere();
    if (!kept) return null;
    try {
      return KeptAccountJson.parse(JSON.parse(Buffer.from(kept).toString('utf8')));
    } catch {
      return null;
    }
  }

  /** `store`, only while the account is here and, but for the queue, with a trusted keyring. */
  const sealed = (name: keyof typeof single) => ({
    read: async () => (gone || !secrets.secure ? null : single[name].read()),
    readIfThere: async () => (gone || !secrets.secure ? null : single[name].readIfThere()),
    write: async (bytes: Uint8Array) => {
      writable();
      if (secrets.secure) await single[name].write(bytes);
    },
    remove: async () => {
      if (!gone) await single[name].remove();
    },
  });

  return {
    slot,
    folder,
    server: () => server,
    about: () => about,
    since: () => since ?? 0,
    /**
     * Whose it is, read from the pages' note where nothing has said yet, as
     * when it couldn't be read at the start. Fails while it still can't be:
     * what it keeps may be another account's than its session's.
     */
    async whoseNow(): Promise<About | null> {
      const whose = about ? null : await keptAccount();
      about ??= whose && { ...whose, email: '' };
      return about;
    },
    cookie: () => cookie,
    /** Whether it is signed in, as far as this computer knows. */
    hasSession: () => hasSession(cookie) && !refused,
    /** The server's word on the session held: it knows it, or doesn't. */
    answered(known: boolean) {
      if (refused === !known || gone) return;
      refused = !known;
      void saveConfig().catch(() => {});
    },
    checked: () => checked,
    gone: () => gone,
    unread: () => unread,
    /** Whether anything it keeps is sealed by a trusted keyring. */
    secure: secrets.secure,

    /**
     * Read what it kept: whether it is an account's (`here`), one whose
     * sign-out was cut short (`left`), or nobody's (`none`). What can't be
     * read for now is left as it is, and `unread` says so.
     */
    async load(): Promise<'here' | 'left' | 'none'> {
      unread = false;
      const orUnread = <T>(reading: Promise<T>): Promise<T | null> =>
        reading.catch(() => {
          unread = true;
          return null;
        });
      const read = await orUnread(config.look());
      about = read?.value?.account ?? null;
      since = read?.value?.since ?? 0;
      refused = read?.value?.refused === true;
      if (read?.value?.left) return 'left';
      const whose = await orUnread(keptAccount());
      if (!secrets.secure) {
        // Left by a run that had a keyring: kept no more than a sign-in is.
        await secrets.clear().catch(() => {});
        await Promise.allSettled(sealedKept().map((remove) => remove()));
      }
      const kept = await secrets.read().catch(() => null);
      sessionUnread = kept === null;
      unread ||= sessionUnread;
      const queued = await orUnread(folders.queue.list());
      // A config that is damaged, or gone, leaves what the session says.
      server = serverOrigin((read?.value ? read.value.server : read && kept?.origin) ?? '');
      // The pages' note goes first: an app from before may have signed in to
      // another account since, and then deleted what the first one kept.
      if (whose && whose.id !== about?.id) about = { ...whose, email: '' };
      // Kept for another server than the one chosen (a write cut short
      // between the two files): those cookies must not go to this one.
      if (kept && server && kept.origin === server) {
        ({ cookie, vault } = kept);
        checked = kept.account !== null && kept.account === about?.id;
      }
      const damaged = read !== null && read.there && !read.value;
      // An app from before leaves the config as its person signs out in the
      // data folder: with nothing else there, not even the pages' note, it says nothing.
      const named = about && (whose || slot !== FIRST);
      const holds = named || hasSession(cookie) || unread || damaged || (queued?.length ?? 0) > 0;
      return holds ? 'here' : 'none';
    },

    /** The session of `next`, whose account `whose` is, in place of any it had. One new here was added `now`. */
    signedIn(origin: string, next: string, whose: About, now = Date.now()) {
      server = origin;
      about = whose;
      since ??= now;
      cookie = next;
      refused = false;
      checked = true;
      unread = false;
      sessionUnread = false;
    },
    /** Its cookies, as an answer changed them. */
    setCookie(next: string | null) {
      cookie = next;
      void persist();
    },
    /** What its server says of it now. The session is its own from here on. */
    noted(whose: About) {
      if (gone) return;
      const same = JSON.stringify(whose) === JSON.stringify(about);
      if (same && checked) return;
      about = whose;
      if (!checked) {
        checked = true;
        void persist();
      }
      if (!same) void saveConfig().catch(() => {});
    },
    /** Its session is over here: what it keeps stays, for its next sign-in. */
    endSession() {
      cookie = null;
      dropVault();
      void persist();
    },
    /** The session ends with the app, as nothing kept it. */
    takeSession(): string | null {
      const held = cookie;
      cookie = null;
      return held;
    },
    persist,
    saveConfig,

    async rememberVault(accountId: string, key: Uint8Array) {
      writable();
      if (!secrets.secure) throw new Error('No secret store');
      dropVault();
      vault = { accountId, key };
      await persist();
    },
    rememberedVault: (accountId: unknown) =>
      !gone && vault && vault.accountId === accountId ? vault.key : null,
    async forgetVault() {
      dropVault();
      await persist();
    },

    searchIndex: sealed('searchIndex'),
    meaningIndex: sealed('meaningIndex'),
    trustMarks: sealed('trustMarks'),
    /**
     * A folder of what the pages keep, or null where nothing may be kept in
     * it: changes made offline are kept with or without a keyring, the rest
     * only with one (ADR 0009).
     */
    kept(name: unknown) {
      const known = z.enum(KEPT_FOLDERS).parse(name);
      if (gone) return null;
      return known === 'queue' || secrets.secure ? folders[known] : null;
    },
    /** As `kept`, for a write, which fails once it was signed out of rather than seem kept. */
    keptToWrite(name: unknown) {
      writable();
      return this.kept(name);
    },
    /** How many changes wait in it to be sent. Fails where they can't be listed for now. */
    notSent: async () => countQueued((await folders.queue.list()).map(({ name }) => name)),
    keptAccount: async () => (gone ? null : keptAccount().catch(() => null)),
    async keepKeptAccount(input: unknown) {
      writable();
      const whose = KeptAccountJson.parse(input);
      await keptAccountFile.write(Buffer.from(JSON.stringify(whose)));
    },

    /**
     * Sign out of it here: noted first, in one write, so one cut short is
     * finished at the next start (`left`), then everything goes, the
     * session first. Throws if some of it wouldn't. Whose it was is still
     * said, for what is kept outside its folder.
     */
    async leave() {
      gone = true;
      cookie = null;
      dropVault();
      const note: Config = { server: null, left: true, ...(about && { account: about }) };
      await written(() => config.write(note)).catch(() => {});
      // Each is tried, whichever fails, as one another program holds open.
      const done = [
        await secrets.clear().then(
          () => null,
          (error: unknown) => ({ error }),
        ),
        ...(
          await Promise.allSettled([
            ...sealedKept().map((remove) => remove()),
            folders.queue.clear(),
            keptAccountFile.remove(),
          ])
        ).map((each) => (each.status === 'rejected' ? { error: each.reason as unknown } : null)),
      ];
      const failed = done.find((each) => each !== null);
      if (failed) throw new Error('Not everything could be deleted', { cause: failed.error });
    },
    /** The last of `leave`: nothing is left to finish. */
    left: () => config.write({ server: null }),

    busy: () => unwritten > 0,
    settled: () => writing.then(() => {}),
  };
}

export type DesktopAccount = ReturnType<typeof desktopAccount>;
