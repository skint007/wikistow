import {
  inTurn,
  keptUnlock,
  onlyOnce,
  queueOperations,
  memoryKeptStore,
  type KeptAccount,
  type KeptBytes,
  type KeptFile,
  type KeptItem,
  type KeptItems,
  type KeptStore,
  type MarksChannel,
  type MeAnswer,
} from '@wikistow/client';
import type { DesktopBridge, KeptFolder } from '@wikistow/contracts';
import { desktop } from '../desktop';
import { shellText } from '../lib/shell-text';
import { forgetModel } from '../meaning/embedder';

// Where this device keeps pages for offline use (ADR 0009, decision 2).

const DATABASE = 'wikistow-kept';
const ACCOUNT = 'account';

let opening: Promise<IDBDatabase> | null = null;

/**
 * The browser's database, opened once per page. Another tab deleting it
 * (signing out) closes it here, so the deletion never waits on this tab,
 * and the next use opens it afresh.
 */
function database(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      // Items are `{ sealed, size }`, by name; the size index lists them
      // with their sizes without reading what they hold.
      for (const store of ['items', 'queue']) {
        db.createObjectStore(store).createIndex('size', 'size');
      }
      db.createObjectStore('meta');
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        opening = null;
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  }).catch((error: unknown) => {
    opening = null;
    throw error;
  });
  return opening;
}

/** What `request` answers, once its transaction is done. */
async function transact<T>(
  store: string,
  mode: IDBTransactionMode,
  request: (store: IDBObjectStore) => IDBRequest<T> | void,
): Promise<T | undefined> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const asked = request(tx.objectStore(store));
    tx.oncomplete = () => resolve(asked ? asked.result : undefined);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

const storedBytes = (value: unknown) =>
  value && typeof value === 'object' && 'sealed' in value && value.sealed instanceof Uint8Array
    ? value.sealed
    : null;

function browserItems(store: 'items' | 'queue'): KeptItems {
  return {
    read: async (name) => storedBytes(await transact(store, 'readonly', (s) => s.get(name))),
    write: async (name, sealed) => {
      await transact(store, 'readwrite', (s) => void s.put({ sealed, size: sealed.length }, name));
    },
    remove: async (names) => {
      await transact(store, 'readwrite', (s) => {
        for (const name of names) s.delete(name);
      });
    },
    list: async () => {
      const db = await database();
      return new Promise<KeptItem[]>((resolve, reject) => {
        const items: KeptItem[] = [];
        const cursor = db.transaction(store).objectStore(store).index('size').openKeyCursor();
        cursor.onsuccess = () => {
          const at = cursor.result;
          if (!at) return resolve(items);
          if (typeof at.primaryKey === 'string' && typeof at.key === 'number') {
            items.push({ name: at.primaryKey, size: at.key });
          }
          at.continue();
        };
        cursor.onerror = () => reject(cursor.error);
      });
    },
  };
}

// What unlocking offline reads, unsealed, beside the account in `meta`.
const browserUnlock: KeptBytes = {
  read: async (name) => {
    const kept = await transact('meta', 'readonly', (s) => s.get(`unlock ${name}`));
    return kept instanceof Uint8Array ? kept : null;
  },
  write: async (name, bytes) => {
    await transact('meta', 'readwrite', (s) => void s.put(bytes, `unlock ${name}`));
  },
  remove: async (name) => {
    await transact('meta', 'readwrite', (s) => void s.delete(`unlock ${name}`));
  },
};

const hasLocks = () => typeof navigator !== 'undefined' && navigator.locks !== undefined;

/** The browser's store: the `wikistow-kept` database, which its tabs share. */
function browserKeptStore(): KeptStore {
  const turn = inTurn();
  const queueTurn = inTurn();
  const sendingHere = onlyOnce();
  return {
    items: browserItems('items'),
    queue: browserItems('queue'),
    unlock: browserUnlock,
    account: async () => {
      const kept = await transact('meta', 'readonly', (s) => s.get(ACCOUNT));
      return kept && typeof kept === 'object' && 'id' in kept && 'name' in kept
        ? { id: String(kept.id), name: String(kept.name) }
        : null;
    },
    keepAccount: async (account: KeptAccount) => {
      await transact('meta', 'readwrite', (s) => void s.put({ ...account }, ACCOUNT));
    },
    // Every tab closes its connection when asked (`database`), so this
    // never waits on one, and none writes into the deleted database.
    clear: async () => {
      const db = await opening?.catch(() => null);
      db?.close();
      opening = null;
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.deleteDatabase(DATABASE);
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error);
      });
    },
    // Tabs take turns through a Web Lock where there is one.
    exclusive: (work) => (hasLocks() ? navigator.locks.request(DATABASE, work) : turn(work)),
    queueExclusive: (work) =>
      hasLocks() ? navigator.locks.request(`${DATABASE}-queue`, work) : queueTurn(work),
    // One tab sends; the others find the lock taken and leave it.
    sending: (work) =>
      hasLocks()
        ? navigator.locks.request(`${DATABASE}-sending`, { ifAvailable: true }, async (lock) => {
            if (!lock) return false;
            await work();
            return true;
          })
        : sendingHere(work),
  };
}

function bridgeBytes(bridge: DesktopBridge, folder: KeptFolder): KeptBytes {
  return {
    read: (name) => bridge.keptItem(folder, name),
    write: (name, bytes) => bridge.keepItem(folder, name, bytes),
    remove: (name) => bridge.dropKeptItems(folder, [name]),
  };
}

function bridgeItems(bridge: DesktopBridge, folder: KeptFolder): KeptItems {
  return {
    read: (name) => bridge.keptItem(folder, name),
    write: (name, sealed) => bridge.keepItem(folder, name, sealed),
    remove: (names) => bridge.dropKeptItems(folder, [...names]),
    list: () => bridge.keptItems(folder),
  };
}

/**
 * The desktop app's store: its `kept`, `queue` and `unlock` folders.
 * Without a trusted keyring, pages and what unlocking reads are kept only
 * in memory, until the app quits; the queue is kept on disk either way.
 */
function desktopKeptStore(bridge: DesktopBridge, secure: boolean): KeptStore {
  const memory = memoryKeptStore();
  return {
    items: secure ? bridgeItems(bridge, 'kept') : memory.items,
    queue: bridgeItems(bridge, 'queue'),
    unlock: secure ? bridgeBytes(bridge, 'unlock') : memory.unlock,
    account: () => bridge.keptAccount(),
    keepAccount: (account) => bridge.keepKeptAccount(account),
    clear: async () => {
      await memory.clear();
      await bridge.clearKept();
    },
    exclusive: (work) => memory.exclusive(work),
    queueExclusive: (work) => memory.queueExclusive(work),
    sending: (work) => memory.sending(work),
  };
}

/** Sealed bytes kept under `name` in the database's `meta` store. */
const metaFile = (name: string) => ({
  read: async () => {
    const kept = await transact('meta', 'readonly', (s) => s.get(name));
    return kept instanceof Uint8Array ? kept : null;
  },
  write: async (sealed: Uint8Array) => {
    await transact('meta', 'readwrite', (s) => void s.put(sealed, name));
  },
  drop: async () => {
    await transact('meta', 'readwrite', (s) => void s.delete(name));
  },
});

/**
 * The browser's search index, kept in the same database (ADR 0009,
 * decision 9), sealed by the pages (`sealKept`). Deleted with it at sign-out.
 */
export const browserSearchIndex = metaFile('search-index');

/**
 * Search by meaning's vectors, kept beside the search index (ADR 0016,
 * decision 4), sealed by the pages (`sealMeaningIndex`). Deleted with the
 * database at sign-out, and at a sign-in to another account.
 */
export const browserMeaningIndex = metaFile('meaning-index');

const TRUST_MARKS = 'trust-marks';

/**
 * How tabs say they wrote the trust marks (section 6.8): a
 * `BroadcastChannel` whose messages carry nothing but that, never text,
 * opened when a session first uses it.
 */
function marksChannel(): MarksChannel {
  let channel: BroadcastChannel | null = null;
  const open = () => (channel ??= new BroadcastChannel(`${DATABASE}-${TRUST_MARKS}`));
  return {
    post: () => open().postMessage(null),
    listen: (listener) => {
      const heard = () => listener();
      open().addEventListener('message', heard);
      return () => open().removeEventListener('message', heard);
    },
  };
}

/**
 * The browser's trust marks and contacts record (`KeptMarks`), kept in the
 * same database (ADR 0009, decision 2), sealed by the pages. Tabs write
 * them in turn under a Web Lock, each taking in what the others kept.
 * Deleted with the database at sign-out.
 */
export const browserTrustMarks: KeptFile = {
  read: async () => {
    const kept = await transact('meta', 'readonly', (s) => s.get(TRUST_MARKS));
    return kept instanceof Uint8Array ? kept : null;
  },
  write: async (sealed) => {
    await transact('meta', 'readwrite', (s) => void s.put(sealed, TRUST_MARKS));
  },
  exclusive: (work) =>
    typeof navigator !== 'undefined' && navigator.locks
      ? navigator.locks.request(`${DATABASE}-${TRUST_MARKS}`, work)
      : work(),
  ...(typeof BroadcastChannel !== 'undefined' && { channel: marksChannel() }),
};

let kept: Promise<{ store: KeptStore; onDisk: boolean }> | null = null;

/**
 * This device's store, and whether it keeps pages between launches: always
 * in a browser, only with a trusted keyring in the desktop app.
 */
export function keptStore(): Promise<{ store: KeptStore; onDisk: boolean }> {
  kept ??= (async () => {
    if (!desktop) return { store: browserKeptStore(), onDisk: true };
    const secure = await desktop.secureStorage().catch(() => false);
    return { store: desktopKeptStore(desktop, secure), onDisk: secure };
  })();
  return kept;
}

let checked: string | null = null;

// Keeping whose the account is, and deleting what's kept at sign-out, take
// turns across the browser's tabs (#929, #951): a keep checks whose what's
// kept is and writes in one turn, and a sign-out deletes in one. Its own
// lock, as keeping pages holds the store's lock for long.
const accountTurnHere = inTurn();
function accountTurn<T>(work: () => Promise<T>): Promise<T> {
  return hasLocks() ? navigator.locks.request(`${DATABASE}-account`, work) : accountTurnHere(work);
}

// How many sign-outs this tab has started or heard of.
let signOuts = 0;

/**
 * For each account answer, whose what's kept was before it was read (an
 * account ID, or null for nothing kept) and how many sign-outs this tab
 * knew of. A sign-out in this tab counts up, and one in another tab
 * deletes what's kept, which this tab may not hear of in time; either way
 * an answer read before then keeps nothing (#929, #951): it is the account
 * signed out of.
 */
type Seen = { id: string | null; signOuts: number };
const seenWith = new WeakMap<KeptAccount, Seen>();

/**
 * Whose what's kept is, without making the browser's database to ask where
 * the browser can list its databases. One that can't is asked by opening it.
 */
async function keptAccount(store: KeptStore): Promise<KeptAccount | null> {
  if (!desktop && typeof indexedDB.databases === 'function' && !(await keptHere())) return null;
  return store.account();
}

async function keptAccountId(): Promise<string | null> {
  const { store } = await keptStore();
  return (await keptAccount(store))?.id ?? null;
}

/**
 * In turn: `work`, given whose what's kept is now, if it is still whose it
 * was when `account` was read, or already `account`'s.
 */
function keepIfStill(
  account: KeptAccount,
  work: (store: KeptStore, kept: KeptAccount | null) => Promise<void>,
): Promise<void> {
  // An account with no note, as a copy made after it was read (a language
  // saved, say), counts as seen when what's kept was already its own.
  const seen = seenWith.get(account) ?? { id: account.id, signOuts };
  return accountTurn(async () => {
    if (seen.signOuts !== signOuts) return;
    const { store } = await keptStore();
    const kept = await keptAccount(store);
    const now = kept?.id ?? null;
    if (now !== seen.id && now !== account.id) return;
    await work(store, kept);
  });
}

/** If what's kept is another account's, delete it all, then note it as `account`'s. */
async function noteAccount(store: KeptStore, account: KeptAccount, kept: KeptAccount | null) {
  if (kept && kept.id !== account.id) await store.clear();
  if (kept?.id !== account.id || kept.name !== account.name) {
    await store.keepAccount({ id: account.id, name: account.name });
  }
  checked = account.id;
  // What's kept is this account's now: deleted, it isn't noted again.
  seenWith.set(account, { id: account.id, signOuts });
}

/**
 * Before a session for `account` opens: if what's kept is another
 * account's, delete it all (ADR 0009, decision 10), then note whose it is.
 * What's kept for the same account stays. Failing only means checking
 * again next time.
 */
export async function keptFor(account: KeptAccount): Promise<void> {
  if (checked === account.id) return;
  try {
    await keepIfStill(account, (store, kept) => noteAccount(store, account, kept));
  } catch {
    // Checked again at the next navigation.
  }
}

/**
 * Whether this device may keep anything already: the desktop app's bridge
 * always, a browser only once its database exists. Opening it to ask would
 * make it, as on the sign-in page after signing out.
 */
async function keptHere(): Promise<boolean> {
  if (desktop) return true;
  const databases = await indexedDB.databases?.().catch(() => null);
  return databases?.some((db) => db.name === DATABASE) ?? false;
}

/**
 * The last `/api/me` answer this device kept, for going on offline (ADR
 * 0009, decision 5), if it is for the account everything kept belongs to.
 */
export async function keptMe(): Promise<MeAnswer | null> {
  try {
    if (!(await keptHere())) return null;
    const { store } = await keptStore();
    const [me, account] = await Promise.all([keptUnlock(store).me(), store.account()]);
    if (!me || me.account.id !== account?.id) return null;
    seenWith.set(me.account, { id: me.account.id, signOuts });
    return me;
  } catch {
    return null;
  }
}

let keptAnswer: string | null = null;

/**
 * Awaited before `/api/me` is read: what keeps its answer for going on
 * offline, once what's kept is this account's (`keptFor`). An answer read
 * before a sign-out, in this tab or another, isn't kept (#929, #951).
 * Failing only means an older answer stays.
 */
export async function meKeeper(): Promise<(me: MeAnswer) => Promise<void>> {
  // Counted before whose what's kept is read, so a sign-out during the read
  // counts. Read in turn, so never halfway through another account's keep
  // or a sign-out's delete.
  const known = signOuts;
  const id = await accountTurn(keptAccountId).catch(() => null);
  const seen: Seen = { id, signOuts: known };
  return async (me) => {
    seenWith.set(me.account, seen);
    const json = JSON.stringify(me);
    if (json === keptAnswer) return;
    try {
      await keepIfStill(me.account, async (store, kept) => {
        await noteAccount(store, me.account, kept);
        await keptUnlock(store).keepMe(me);
        keptAnswer = json;
      });
    } catch {
      // Kept at the next answer.
    }
  };
}

/**
 * The server says there is no session: a start with no answer goes no
 * further than sign-in, rather than on offline. Everything else kept
 * stays, sealed, for the same account's next sign-in (decision 10).
 */
export async function forgetKeptMe(): Promise<void> {
  keptAnswer = null;
  try {
    if (!(await keptHere())) return;
    const { store } = await keptStore();
    await keptUnlock(store).forgetMe();
  } catch {
    // Nothing kept to forget.
  }
}

/**
 * How many changes made offline this device holds that haven't been sent,
 * and whose they are, read before any vault opens, for the warnings before
 * signing out, or in as someone else (ADR 0009, decision 10). Null for none.
 */
export async function changesNotSent(): Promise<{ count: number; name: string } | null> {
  try {
    if (!(await keptHere())) return null;
    const { store } = await keptStore();
    const [count, account] = await Promise.all([
      queueOperations.queuedChanges(store),
      store.account(),
    ]);
    return count > 0 && account ? { count, name: account.name } : null;
  } catch {
    return null;
  }
}

/** What signing out warns of first, when changes made offline would go with it. */
export const signOutWarning = (count: number) => shellText('account.signOutWarning', { count });

const SIGNED_OUT = 'signed-out';

/**
 * At sign-out (ADR 0009, decision 10): tell the browser's other tabs, which
 * lock and stop keeping, then delete everything kept. The desktop app's main
 * process deletes its folders as it signs out; this clears what it held in
 * memory.
 */
export async function forgetKept(): Promise<void> {
  signOuts += 1;
  if (!desktop && typeof BroadcastChannel !== 'undefined') {
    const channel = new BroadcastChannel(DATABASE);
    channel.postMessage(SIGNED_OUT);
    channel.close();
  }
  const { store } = await keptStore();
  // The model search by meaning keeps, too (ADR 0016, decision 3).
  await Promise.all([
    accountTurn(() => store.clear()).catch(() => {}),
    forgetModel().catch(() => {}),
  ]);
  // After the delete, as a keep in its turn before it noted them.
  checked = null;
  keptAnswer = null;
}

const KEYS_REPLACED = 'keys-replaced';
// This tab, so it doesn't take its own message: every channel object hears it, here too.
// `getRandomValues`, not `randomUUID`, which plain-HTTP origins lack.
const THIS_TAB =
  typeof crypto === 'undefined'
    ? String(Math.random())
    : Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) => n.toString(36)).join('');

/**
 * After this tab replaced the person's keys (section 4.6): tell the
 * browser's other tabs, which lock, so none keeps signing, sealing or
 * keeping on this device with the old keys.
 */
export function tellKeysReplaced(): void {
  if (desktop || typeof BroadcastChannel === 'undefined') return;
  const channel = new BroadcastChannel(DATABASE);
  channel.postMessage(`${KEYS_REPLACED} ${THIS_TAB}`);
  channel.close();
}

/**
 * Run `signedOut` when another tab signs out, and `replaced` when another
 * tab replaced the keys, until the returned function is called.
 */
export function onSignedOutElsewhere(
  signedOut: () => void,
  replaced: () => void = signedOut,
): () => void {
  if (desktop || typeof BroadcastChannel === 'undefined') return () => {};
  const channel = new BroadcastChannel(DATABASE);
  channel.onmessage = (event) => {
    if (event.data === SIGNED_OUT) {
      signOuts += 1;
      checked = null;
      keptAnswer = null;
      signedOut();
    } else if (
      typeof event.data === 'string' &&
      event.data.startsWith(`${KEYS_REPLACED} `) &&
      event.data !== `${KEYS_REPLACED} ${THIS_TAB}`
    ) {
      replaced();
    }
  };
  return () => channel.close();
}
