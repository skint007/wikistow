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
// How many times this tab saw the database deleted: its connection closed
// for another tab's delete, or its own sign-out's.
let deletes = 0;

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
        deletes += 1;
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

/**
 * Taken as a queue turn is asked for: what it may still read and write in,
 * until this tab sees what's kept deleted, or hears of a sign-out. A turn
 * part way through, or still waiting, when another tab signs out would
 * otherwise go on in a database opened afresh, and an item sealed for the
 * person who signed out would stay on the device (#1169).
 */
type Asked = { deletes: number; signOuts: number };

// The queue turn this tab is running, as `asked`, if any.
let queueTurnAsked: Asked | null = null;

/**
 * Throws if the queue turn running here was asked for before what's kept
 * was deleted. Checked before the database is opened, so a turn doesn't
 * make it afresh, and again just before each transaction, so a delete in
 * between counts too.
 */
function stillKept(): void {
  const asked = queueTurnAsked;
  if (asked && (asked.deletes !== deletes || asked.signOuts !== signOuts)) {
    throw new Error('What’s kept was deleted at a sign-out');
  }
}

/** What `request` answers, once its transaction is done. */
async function transact<T>(
  store: string,
  mode: IDBTransactionMode,
  request: (store: IDBObjectStore) => IDBRequest<T> | void,
  checked: () => void = () => {},
): Promise<T | undefined> {
  checked();
  const db = await database();
  checked();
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

/**
 * `change` to `store`, in one transaction with a check that the lease this
 * tab's turn holds (`guard`), if any, is still its own: a tab whose turn
 * stalled past its lease, as under a dialog that stops the page's scripts,
 * writes nothing once another tab has taken it (#1140).
 */
async function guarded(
  store: 'items' | 'queue',
  guard: () => { key: string; token: string } | null,
  change: (store: IDBObjectStore) => void,
  checked: () => void,
): Promise<void> {
  const lease = guard();
  if (!lease) {
    await transact(store, 'readwrite', change, checked);
    return;
  }
  checked();
  const db = await database();
  checked();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([store, 'meta'], 'readwrite');
    let lost = false;
    const read = tx.objectStore('meta').get(lease.key);
    read.onsuccess = () => {
      const held: unknown = read.result;
      if (isLease(held) && held.token === lease.token) {
        change(tx.objectStore(store));
        return;
      }
      lost = true;
      tx.abort();
    };
    tx.oncomplete = () => resolve();
    const failed = () =>
      reject(lost ? new Error('Another tab took the queue’s turn meanwhile') : tx.error);
    tx.onerror = failed;
    tx.onabort = failed;
  });
}

function browserItems(
  store: 'items' | 'queue',
  guard: () => { key: string; token: string } | null = () => null,
): KeptItems {
  // The queue's items are bound to the turn they are read and written in.
  const checked = store === 'queue' ? stillKept : () => {};
  return {
    read: async (name) =>
      storedBytes(await transact(store, 'readonly', (s) => s.get(name), checked)),
    write: async (name, sealed) => {
      await guarded(
        store,
        guard,
        (s) => void s.put({ sealed, size: sealed.length }, name),
        checked,
      );
    },
    remove: async (names) => {
      await guarded(
        store,
        guard,
        (s) => {
          for (const name of names) s.delete(name);
        },
        checked,
      );
    },
    list: async () => {
      checked();
      const db = await database();
      checked();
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

// A lease seen unrenewed this long, as by a tab that closed holding it, may
// be taken by another. Timed on each tab's own monotonic clock, never by the
// time of day, which a correction can move under a live holder.
const LEASE_MS = 10_000;
const RENEW_MS = 2_000;
// How soon a tab finding the lease held asks again.
const RETRY_MS = 25;

// Who holds it, and how many times they have renewed it.
type Lease = { token: string; beat: number };
// This tab's turns so far, so each lease it takes is its own.
let turns = 0;
const isLease = (value: unknown): value is Lease =>
  typeof value === 'object' &&
  value !== null &&
  typeof Reflect.get(value, 'token') === 'string' &&
  typeof Reflect.get(value, 'beat') === 'number';

/**
 * The lease `key` in `meta` for `token`, in one transaction, which the
 * browser runs in turn with every other tab's on `meta`: taken if it is
 * free, or `stale` says its holder is gone; renewed (its beat counted on)
 * if it is `token`'s already, and with `'renew only'`, only then, so a
 * turn that lost it never takes it back. What was held there, if not taken.
 */
async function claimLease(
  key: string,
  token: string,
  stale: ((held: Lease) => boolean) | 'renew only',
): Promise<{ claimed: boolean; held: Lease | null }> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('meta', 'readwrite');
    const store = tx.objectStore('meta');
    let claimed = false;
    let other: Lease | null = null;
    const read = store.get(key);
    read.onsuccess = () => {
      const held: unknown = read.result;
      if (isLease(held) && held.token === token) {
        store.put({ token, beat: held.beat + 1 } satisfies Lease, key);
        claimed = true;
      } else if (stale !== 'renew only' && (!isLease(held) || stale(held))) {
        store.put({ token, beat: 0 } satisfies Lease, key);
        claimed = true;
      } else if (isLease(held)) {
        other = held;
      }
    };
    tx.oncomplete = () => resolve({ claimed, held: other });
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

async function releaseLease(key: string, token: string): Promise<void> {
  const db = await database();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('meta', 'readwrite');
    const store = tx.objectStore('meta');
    const read = store.get(key);
    read.onsuccess = () => {
      const held: unknown = read.result;
      if (isLease(held) && held.token === token) store.delete(key);
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

/**
 * One piece of work at a time across the browser's tabs, for a browser
 * without Web Locks, as a page served over plain HTTP has none (#1140): a
 * lease in the database, taken in one transaction, renewed while the work
 * runs, and given back after. Within this tab, in turn, as `inTurn`.
 * Another tab may take it once it has seen it unrenewed for `leaseMs`, as
 * a tab closed holding it leaves it; writes from a turn that lost it so fail.
 */
export function leaseTurn(name: string, { leaseMs = LEASE_MS, renewMs = RENEW_MS } = {}) {
  const here = inTurn();
  const key = `lock ${name}`;
  // The lease this tab's turn holds now, which its writes check (`guarded`).
  let holding: { key: string; token: string } | null = null;
  const turn = <T>(work: () => Promise<T>): Promise<T> =>
    here(async () => {
      turns += 1;
      const token = `${THIS_TAB}-${turns}`;
      // The lease as last seen held by another, and since when: gone once
      // seen unrenewed for a whole lease.
      let seen: (Lease & { since: number }) | null = null;
      const gone = (held: Lease) =>
        seen !== null &&
        seen.token === held.token &&
        seen.beat === held.beat &&
        performance.now() - seen.since >= leaseMs;
      for (;;) {
        const { claimed, held } = await claimLease(key, token, gone);
        if (claimed) break;
        if (held && (seen?.token !== held.token || seen.beat !== held.beat)) {
          seen = { ...held, since: performance.now() };
        }
        await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
      }
      // A lease in a database deleted since, as at a sign-out, is gone with
      // it: renewing or giving it back would only make the database afresh.
      const at = deletes;
      const renewing = setInterval(() => {
        if (deletes !== at) return clearInterval(renewing);
        claimLease(key, token, 'renew only')
          .then(({ claimed }) => {
            // Lost, as after a stall past it: its writes fail from now on.
            if (!claimed) clearInterval(renewing);
          })
          .catch(() => {});
      }, renewMs);
      holding = { key, token };
      try {
        return await work();
      } finally {
        holding = null;
        clearInterval(renewing);
        if (deletes === at) await releaseLease(key, token).catch(() => {});
      }
    });
  return Object.assign(turn, { holding: () => holding });
}

/**
 * The queue's items and its turns across tabs without Web Locks (#1140):
 * each write checks the lease its turn holds, if any.
 */
export function leasedQueue(name: string, options?: { leaseMs?: number; renewMs?: number }) {
  const turn = leaseTurn(name, options);
  return { turn, items: browserItems('queue', turn.holding) };
}

/** The browser's store: the `wikistow-kept` database, which its tabs share. */
function browserKeptStore(): KeptStore {
  const turn = inTurn();
  // The queue's turns hold for moments only, and keep tabs apart as they
  // read and write it, so they take turns across tabs even without Web
  // Locks (#1140).
  const { turn: queueTurn, items: queueItems } = leasedQueue(`${DATABASE}-queue`);
  const sendingHere = onlyOnce();
  return {
    items: browserItems('items'),
    queue: queueItems,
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
      deletes += 1;
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.deleteDatabase(DATABASE);
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error);
      });
    },
    // Tabs take turns through a Web Lock where there is one.
    exclusive: (work) => (hasLocks() ? navigator.locks.request(DATABASE, work) : turn(work)),
    // Each bound to what's kept as it was asked for (`stillKept`).
    queueExclusive: (work) => {
      const asked: Asked = { deletes, signOuts };
      const bound = async () => {
        queueTurnAsked = asked;
        try {
          return await work();
        } finally {
          queueTurnAsked = null;
        }
      };
      return hasLocks() ? navigator.locks.request(`${DATABASE}-queue`, bound) : queueTurn(bound);
    },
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
    // What the app shows takes a folder that can't be listed for empty, as it
    // always has; what lets go of anything asks `listOrFail` (#1552).
    list: () => bridge.keptItems(folder).catch(() => []),
    listOrFail: () => bridge.keptItems(folder),
  };
}

/**
 * The desktop app's store: its `kept`, `queue` and `unlock` folders.
 * Without a trusted keyring, pages and what unlocking reads are kept only
 * in memory, until the app quits; the queue is kept on disk either way.
 */
export function desktopKeptStore(bridge: DesktopBridge, secure: boolean): KeptStore {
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
  if (kept && kept.id !== account.id) {
    // The browser's other tabs are the other person's still.
    tellTabs(`${SIGNED_IN} ${THIS_TAB} ${account.id}`);
    await store.clear();
  }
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

/** Change the `/api/me` answer kept, if it is `accountId`'s. Failing only means the older one stays. */
export async function changeKeptMe(
  accountId: string,
  change: (me: MeAnswer) => MeAnswer,
): Promise<void> {
  await whileKeptBy(accountId, async () => {
    const { store } = await keptStore();
    const me = await keptUnlock(store).me();
    if (me) await keptUnlock(store).keepMe(change(me));
  }).catch(() => {});
}

let keptAnswer: string | null = null;

/**
 * Awaited before `/api/me` is read: what keeps its answer for going on
 * offline, once what's kept is this account's (`keptFor`). An answer read
 * before a sign-out, in this tab or another, isn't kept (#929, #951).
 * Failing only means an older answer stays.
 *
 * Null is the server saying there is no session: a start with no answer goes
 * no further than sign-in, rather than on offline. Everything else kept
 * stays, sealed, for the same account's next sign-in (decision 10). What
 * someone else's session kept meanwhile stays too (#1709).
 *
 * It answers with what to go by, which is `me` but for a vault registered in
 * another tab since the read began: the answer is from before that, and the
 * one kept has it (#1710).
 */
export async function meKeeper(): Promise<
  <T extends MeAnswer | null>(me: T) => Promise<T | MeAnswer>
> {
  // Counted before whose what's kept is read, so a sign-out during the read
  // counts. Read in turn, so never halfway through another account's keep
  // or a sign-out's delete.
  const known = signOuts;
  const vaultKept = async () =>
    (await keptUnlock((await keptStore()).store).me())?.identity ?? null;
  const [id, vault] = await accountTurn(async () => {
    const id = await keptAccountId();
    return [id, id === null ? null : await vaultKept()] as const;
  }).catch(() => [null, null] as const);
  const seen: Seen = { id, signOuts: known };
  return async (me) => {
    if (!me) {
      keptAnswer = null;
      await accountTurn(async () => {
        if (id === null || (await keptAccountId()) !== id) return;
        await keptUnlock((await keptStore()).store).forgetMe();
      }).catch(() => {});
      return me;
    }
    seenWith.set(me.account, seen);
    // One without a vault is looked at again, as another tab may have registered it.
    if (me.identity && JSON.stringify(me) === keptAnswer) return me;
    let now: MeAnswer = me;
    try {
      await keepIfStill(me.account, async (store, kept) => {
        await noteAccount(store, me.account, kept);
        if (!me.identity && !vault) now = { ...me, identity: await vaultKept() };
        await keptUnlock(store).keepMe(now);
        keptAnswer = JSON.stringify(now);
      });
    } catch {
      // Kept at the next answer.
    }
    return now;
  };
}

/**
 * Whether the browser's database exists, without making it, or a failure
 * where that can't be told. A browser that can't list its databases, as
 * Firefox before 126, is asked by opening it (#1648): one that would only
 * be made now is given up as it is made, which leaves none.
 */
async function databaseMade(): Promise<boolean> {
  if (typeof indexedDB.databases === 'function') {
    return (await indexedDB.databases()).some((db) => db.name === DATABASE);
  }
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE);
    let none = false;
    request.onupgradeneeded = () => {
      none = true;
      request.transaction?.abort();
    };
    request.onsuccess = () => {
      request.result.close();
      resolve(true);
    };
    request.onerror = () => (none ? resolve(false) : reject(request.error));
  });
}

/**
 * How many changes made offline this device holds that haven't been sent,
 * and whose they are, read before any vault opens, for the warnings before
 * signing out, or in as someone else (ADR 0009, decision 10). Null for none.
 * A count that can't be read just now is null, and warned of too, as both
 * delete whatever there is (#1599); so is a name.
 */
export async function changesNotSent(): Promise<{
  count: number | null;
  name: string | null;
} | null> {
  let count: number | null = null;
  // Asked itself, not through `keptHere`, which takes a failure for nothing kept.
  const made = desktop !== null || (await databaseMade().catch(() => null));
  if (made === false) return null;
  // Not known whether there is a database: reading whose it is could make one.
  if (made === null) return { count, name: null };
  try {
    count = await queueOperations.queuedChanges((await keptStore()).store);
    if (count === 0) return null;
  } catch {
    // Not known.
  }
  const account = await keptStore()
    .then(({ store }) => store.account())
    .catch(() => null);
  return { count, name: account?.name ?? null };
}

/**
 * What signing out warns of first, when changes made offline would go with
 * it, or may: `count` is null where they couldn't be counted.
 */
export const signOutWarning = (count: number | null) =>
  count === null
    ? shellText('account.signOutUnknown')
    : shellText('account.signOutWarning', { count });

const SIGNED_OUT = 'signed-out';
// Someone else signed in: with the tab that says so, and their account.
const SIGNED_IN = 'signed-in';

// The channel this tab hears the others on, which never hears what is posted on it.
let hearing: BroadcastChannel | null = null;

/** Tell the browser's other tabs, and not this one: every other channel object hears it, here too. */
function tellTabs(message: string): void {
  if (desktop || typeof BroadcastChannel === 'undefined') return;
  if (hearing) return hearing.postMessage(message);
  const channel = new BroadcastChannel(DATABASE);
  channel.postMessage(message);
  channel.close();
}

/**
 * Do `work`, which keeps something of `accountId`'s for unlocking offline,
 * only while what's kept is theirs: once someone else has signed in, or they
 * signed out, it would be kept over the next person's (#1709). Nor where
 * whose it is can't be read.
 */
export function whileKeptBy(accountId: string, work: () => Promise<void>): Promise<void> {
  return accountTurn(async () => {
    if ((await keptAccountId().catch(() => null)) === accountId) await work();
  });
}

/**
 * At sign-out (ADR 0009, decision 10): tell the browser's other tabs, which
 * lock and stop keeping, then delete everything kept. The desktop app's main
 * process deletes its folders as it signs out; this clears what it held in
 * memory.
 */
export async function forgetKept(): Promise<void> {
  signOuts += 1;
  tellTabs(SIGNED_OUT);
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
  tellTabs(`${KEYS_REPLACED} ${THIS_TAB}`);
}

/**
 * Run `signedOut` when another tab signs out, `replaced` when another tab
 * replaced the keys, and `signedIn` with the account when another tab signed
 * in as someone else, until the returned function is called.
 */
export function onSignedOutElsewhere(
  signedOut: () => void,
  replaced: () => void = signedOut,
  signedIn: (accountId: string) => void = () => {},
): () => void {
  if (desktop || typeof BroadcastChannel === 'undefined') return () => {};
  const channel = new BroadcastChannel(DATABASE);
  hearing = channel;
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
    } else if (typeof event.data === 'string' && event.data.startsWith(`${SIGNED_IN} `)) {
      const [, tab, accountId] = event.data.split(' ');
      if (accountId && tab !== THIS_TAB) signedIn(accountId);
    }
  };
  return () => {
    if (hearing === channel) hearing = null;
    channel.close();
  };
}
