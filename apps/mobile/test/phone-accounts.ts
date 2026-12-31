// A phone in memory for the accounts' tests: its secure store and files,
// which outlive the app, the servers it signs in to, and the app started
// over them, as many times as a test wants.
import { AccountList, aboutNote, PhoneAccounts, type AccountStores } from '../src/accounts.ts';
import { OwedDeclines } from '../src/declined.ts';
import { ACCOUNT_KEYS, accountKey, FIRST, KEYS, vaultKeyOf } from '../src/fresh-install.ts';
import type { AccountKey, Slot } from '../src/fresh-install.ts';
import { memoryFolder, memoryFolders, phoneKept, type MeAnswer } from '../src/kept.ts';
import { accountLook, Look } from '../src/look.ts';
import { PluginThemeChoice } from '../src/plugin-theme.ts';
import { storeTurns, type PlainNote, type SecretText, type Session } from '../src/session.ts';
import { ShowProperties } from '../src/show-properties.ts';
import { forget } from '../src/unlock.ts';

export const HOME = 'https://wiki.example.com';
export const WORK = 'https://work.example.com';

export const PAT = person('0190a8e2-7b1c-7c3e-9d2a-5f6b7c8d9e0f', 'Pat');
export const SAM = person('0190a8e2-7b1c-7c3e-9d2a-5f6b7c8d9e10', 'Sam');
function person(id: string, name: string) {
  return { id, name, email: `${name.toLowerCase()}@example.com` };
}
export type Person = typeof PAT;

export const meOf = (account: Person): MeAnswer => ({
  account: {
    ...account,
    role: 'user',
    theme: 'system',
    language: 'system',
    languageChosenAt: null,
    avatar: null,
    listed: true,
  },
  session: { createdAt: '2026-12-30T08:00:00.000Z' },
  identity: null,
});

export const bytes = (text: string) => new TextEncoder().encode(text);

/** The hash's stand-in: long enough for the sign-out note's shape, and one for each text. */
const digest = (value: Uint8Array): Uint8Array => {
  const out = new Uint8Array(32);
  value.forEach((byte, at) => {
    out[at % 32] = ((out[at % 32] ?? 0) * 31 + byte + at) % 256;
  });
  return out;
};

type Files = {
  parts: ReturnType<typeof memoryFolders>;
  note: string | null;
  own: ReturnType<typeof memoryFolder>;
};

export function phone() {
  const secure = new Map<string, string>();
  const files = new Map<Slot, Files>();
  const sessions = new Map<string, Person>();
  const ended: string[] = [];
  const state = {
    offline: false,
    /** Writes and clears left before the app is closed: those after never happen. */
    left: Infinity,
    /** Reads that fail, by what they read. */
    unreadable: (_name: string): boolean => false,
  };

  /** One write or clear, unless the app was closed before it. */
  const change = (what: () => void) => {
    if (state.left <= 0) throw new Error('The app was closed');
    state.left -= 1;
    what();
  };
  const seen = <T>(name: string, value: T): T => {
    if (state.unreadable(name)) throw new Error(`Can’t read ${name}`);
    return value;
  };
  const text = (key: string): SecretText => ({
    read: async () => seen(key, secure.get(key) ?? null),
    write: async (value) => change(() => void secure.set(key, value)),
    clear: async () => change(() => void secure.delete(key)),
  });
  const filesOf = (slot: Slot): Files => {
    let found = files.get(slot);
    if (!found) {
      found = { parts: memoryFolders(), note: null, own: memoryFolder() };
      files.set(slot, found);
    }
    return found;
  };
  /** A folder whose changes the app's closing cuts short. */
  const closing = (folder: ReturnType<typeof memoryFolder>, name: string) => ({
    ...folder,
    read: async (file: string) => seen(`${name}/${file}`, await folder.read(file)),
    names: async () => seen(`${name}/`, await folder.names()),
    write: async (file: string, value: Uint8Array) =>
      change(() => void folder.files.set(file, value.slice())),
    remove: async (file: string) => change(() => void folder.files.delete(file)),
  });

  const send: typeof fetch = async (input, init) => {
    if (state.offline) throw new TypeError('No connection');
    const url = new URL(String(input));
    const cookie = new Headers(init?.headers).get('cookie') ?? '';
    const key = `${url.origin} ${cookie}`;
    if (url.pathname === '/api/auth/sign-out') {
      ended.push(cookie);
      sessions.delete(key);
      return Response.json({});
    }
    const who = sessions.get(key);
    return who
      ? Response.json(meOf(who))
      : Response.json({ error: { code: 'unauthenticated', message: 'No' } }, { status: 401 });
  };

  /** The app, started over what the phone holds. */
  const start = () => {
    const opened = new Map<Slot, AccountStores>();
    const list = new AccountList({
      list: text(KEYS.accounts),
      used: text(KEYS.used),
      folders: async () =>
        [...files].filter(([, { own }]) => own.files.size > 0).map(([slot]) => slot),
    });
    const tellServer = (session: Session) =>
      void send(`${session.server}/api/auth/sign-out`, { headers: { cookie: session.cookie } });
    const stores = (slot: Slot): AccountStores => {
      const known = opened.get(slot);
      if (known) return known;
      const own = filesOf(slot);
      const { parts } = own;
      const texts = Object.fromEntries(
        (Object.keys(ACCOUNT_KEYS) as AccountKey[]).map((name) => [
          name,
          text(accountKey(slot, name)),
        ]),
      ) as Record<AccountKey, SecretText>;
      const about = aboutNote(closing(own.own, `${slot}/own`));
      const note: PlainNote = {
        read: () => seen(`${slot}/note`, own.note),
        write: (value) => change(() => void (own.note = value)),
        clear: () => change(() => void (own.note = null)),
      };
      const guarded = vaultKeyOf(slot);
      const made: AccountStores = {
        slot,
        text: texts,
        keys: { marker: texts.remembered, key: text(`${guarded.service}/${guarded.key}`) },
        kept: phoneKept(
          {
            items: closing(parts.items, `${slot}/items`),
            queue: closing(parts.queue, `${slot}/queue`),
            unlock: closing(parts.unlock, `${slot}/unlock`),
            meta: closing(parts.meta, `${slot}/meta`),
            clear: async () => {
              for (const part of [parts.items, parts.queue, parts.unlock, parts.meta])
                change(() => part.files.clear());
            },
            finishClearing: async () => {},
          },
          (session) => `${session.server} ${session.cookie}`,
          () => about.read(),
        ),
        note,
        about,
        turns: storeTurns(texts.session, tellServer),
        look: new Look(accountLook(texts.look, text(KEYS.shown))),
        declined: new OwedDeclines(texts.declined),
        showProperties: new ShowProperties(texts.showProperties),
        pluginTheme: new PluginThemeChoice(texts.pluginTheme),
        meaningIndex: { read: async () => null, write: async () => {}, drop: () => {} },
        modelNotNeeded: () => {},
        removeFolder: async () => change(() => own.own.files.clear()),
      };
      opened.set(slot, made);
      return made;
    };
    let slots = files.size;
    const outside: { slot: Slot; byServer: boolean; last: boolean }[] = [];
    const accounts = new PhoneAccounts({
      list,
      stores,
      newSlot: () => (++slots).toString(16).padStart(16, '0'),
      send,
      sha256: digest,
      tellServer,
      forgetKey: forget,
      forgetOutside: async (slot, how) => void outside.push({ slot, ...how }),
    });
    return { accounts, list, stores, outside };
  };

  return {
    secure,
    files: filesOf,
    ended,
    state,
    start,
    /** A session `who` has on `server`, as signing in gives one. */
    session: (server: string, who: Person, cookie = `${who.name}-${sessions.size}`): Session => {
      sessions.set(`${server} s=${cookie}`, who);
      return { server, cookie: `s=${cookie}` };
    },
    /** The server ends it. */
    end: (session: Session) => void sessions.delete(`${session.server} ${session.cookie}`),
    /**
     * What one account keeps, whole: its keys and its files, but for the
     * phone's own note of whose it is.
     */
    keeps: (slot: Slot) => {
      const { parts, note } = filesOf(slot);
      const guarded = vaultKeyOf(slot);
      const keys = [
        ...(Object.keys(ACCOUNT_KEYS) as AccountKey[]).map((name) => accountKey(slot, name)),
        `${guarded.service}/${guarded.key}`,
      ];
      return {
        note,
        secure: Object.fromEntries(
          keys.flatMap((key) => (secure.has(key) ? [[key, secure.get(key)]] : [])),
        ),
        files: Object.fromEntries(
          (['items', 'queue', 'unlock', 'meta'] as const).flatMap((name) =>
            [...parts[name].files].map(([file, value]) => [
              `${name}/${file}`,
              new TextDecoder().decode(value),
            ]),
          ),
        ),
      };
    },
  };
}

/** The phone as an app from before several accounts left it: Pat's, signed in, with work not sent. */
export function updated() {
  const made = phone();
  const pats = made.session(HOME, PAT, 'pat');
  made.secure.set('wikistow.session', JSON.stringify(pats));
  made.secure.set('wikistow.vault.autoLock', '{"idle":5}');
  made.secure.set('wikistow.vault.remembered', '{"for":"pat"}');
  made.secure.set('wikistow.vault/wikistow.vault.key', 'pat’s vault key');
  made.secure.set('wikistow.look', '{"language":{"choice":"nb"},"theme":"slate"}');
  const { parts } = made.files(FIRST);
  parts.meta.files.set('account', bytes(JSON.stringify({ id: PAT.id, name: 'Pat', server: HOME })));
  // The last answer its server gave this session, for opening offline.
  parts.unlock.files.set('me', bytes(JSON.stringify(meOf(PAT))));
  parts.unlock.files.set(
    'me-session',
    bytes(JSON.stringify({ session: `${HOME} ${pats.cookie}`, me: meOf(PAT) })),
  );
  parts.items.files.set('page', bytes('sealed for Pat'));
  parts.queue.files.set('eAAAA', bytes('a change of Pat’s'));
  return { ...made, pats };
}
