import { fromBase64, toBase64 } from '@wikistow/client';
import { useSyncExternalStore } from 'react';
import { z } from 'zod';

/**
 * Keeps a browser tab's unlock across a refresh. The vault key goes into
 * this tab's sessionStorage sealed with AES-GCM under a non-extractable
 * CryptoKey held in IndexedDB, so neither store holds anything usable on
 * its own and no page script can read the wrapping key out. sessionStorage
 * belongs to the tab, so a new tab asks for the passphrase (a duplicated
 * one starts with a copy of it). Forgetting deletes the wrapping key too,
 * which makes every tab's copy useless: a lock or sign-out in one tab means
 * the next load anywhere asks again.
 *
 * Each account has a wrapping key of its own, and forgetting names the
 * account whose unlock goes: a tab whose session is over, as someone else
 * signed in in another, never forgets the next person's (#1918).
 *
 * Asked to, the browser also remembers the unlock for later visits: one more
 * copy, sealed the same way, in localStorage, with the vault version it was
 * remembered at, so a passphrase change made anywhere stops it opening.
 */
const ITEM = 'wikistow.vault';
const DATABASE = 'wikistow-vault';
const STORE = 'keys';
const wrappingKeyOf = (accountId: string) => `tab-unlock ${accountId}`;
// The one every account shared before #1918: opens what was sealed then, and seals nothing more.
const SHARED_KEY = 'tab-unlock';

// `version` only on the remembered copy.
const Stored = z.object({
  accountId: z.string(),
  iv: z.string(),
  sealed: z.string(),
  version: z.number().int().optional(),
});

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Run `work` on the key store, closing the database after, so deleting it is never blocked. */
async function withStore<T>(
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => IDBRequest<T>,
) {
  const open = indexedDB.open(DATABASE, 1);
  open.onupgradeneeded = () => open.result.createObjectStore(STORE);
  const db = await request(open);
  try {
    return await request(work(db.transaction(STORE, mode).objectStore(STORE)));
  } finally {
    db.close();
  }
}

// Web Crypto takes bytes backed by a plain ArrayBuffer, so these copy into one.
const accountAd = (accountId: string) => new TextEncoder().encode(accountId);
const bytes = (base64: string) => new Uint8Array(fromBase64(base64));

const isKey = (value: unknown): value is CryptoKey => value instanceof CryptoKey;

/** The wrapping key `accountId`'s tabs share, made on first use. */
async function wrappingKey(accountId: string): Promise<CryptoKey> {
  const name = wrappingKeyOf(accountId);
  const kept = await withStore('readonly', (store) => store.get(name));
  if (isKey(kept)) return kept;
  const made = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ]);
  // Another tab may have made one meanwhile: keep theirs, so its copy still opens.
  await withStore('readwrite', (store) => store.add(made, name)).catch(() => {});
  const shared = await withStore('readonly', (store) => store.get(name));
  return isKey(shared) ? shared : made;
}

// Each step runs alone, in the order asked: a lock right after an unlock
// forgets what that unlock was still sealing, and the unlock page shown after
// it finds nothing.
let queue: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const turn = queue.then(work);
  queue = turn.catch(() => {});
  return turn;
}

/** Copy `vaultKey` now and seal the copy in turn, under the shared wrapping key. */
function sealInTurn(
  accountId: string,
  vaultKey: Uint8Array,
  keep: (stored: z.input<typeof Stored>) => void,
): Promise<void> {
  const copy = new Uint8Array(vaultKey);
  return inTurn(async () => {
    try {
      const key = await wrappingKey(accountId);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const sealed = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: accountAd(accountId) },
        key,
        copy,
      );
      keep({ accountId, iv: toBase64(iv), sealed: toBase64(new Uint8Array(sealed)) });
    } finally {
      copy.fill(0);
    }
  });
}

/** Keep `vaultKey` for this tab's next load. It is copied now, so zeroing it after is fine. */
export function rememberInTab(accountId: string, vaultKey: Uint8Array): Promise<void> {
  return sealInTurn(accountId, vaultKey, (stored) =>
    sessionStorage.setItem(ITEM, JSON.stringify(stored)),
  );
}

/**
 * Remember `vaultKey` for later visits, while this browser stays signed in
 * and the vault stays at `version`. It is copied now, so zeroing it after is
 * fine.
 */
export function rememberInBrowser(
  accountId: string,
  vaultKey: Uint8Array,
  version: number,
): Promise<void> {
  return sealInTurn(accountId, vaultKey, (stored) => {
    localStorage.setItem(ITEM, JSON.stringify({ ...stored, version }));
    changed();
  });
}

/**
 * The vault key this tab kept for `accountId`, or else the one this browser
 * remembers with the version it was remembered at, or null. A copy that no
 * longer opens is dropped, and so is this tab's if it is someone else's. The
 * browser's is left then: whoever signed in since may have remembered it.
 */
export function rememberedInTab(accountId: string) {
  return inTurn(
    async () =>
      (await openKept(sessionStorage, accountId)) ?? (await openKept(localStorage, accountId)),
  );
}

async function openKept(storage: Storage, accountId: string) {
  const item = storage.getItem(ITEM);
  if (!item) return null;
  try {
    const stored = Stored.parse(JSON.parse(item));
    if (stored.accountId !== accountId) {
      if (storage === localStorage) return null;
      throw new Error('Kept for another account');
    }
    const own = await withStore('readonly', (store) => store.get(wrappingKeyOf(accountId)));
    const shared = await withStore('readonly', (store) => store.get(SHARED_KEY));
    // Sealed before each account had its own, maybe, by an app since updated.
    for (const key of [own, shared]) {
      if (!isKey(key)) continue;
      const opened = await crypto.subtle
        .decrypt(
          { name: 'AES-GCM', iv: bytes(stored.iv), additionalData: accountAd(accountId) },
          key,
          bytes(stored.sealed),
        )
        .catch(() => null);
      if (opened) return { vaultKey: new Uint8Array(opened), version: stored.version };
    }
    throw new Error('The wrapping key is gone');
  } catch {
    // Unless another took its place meanwhile.
    if (storage.getItem(ITEM) === item) storage.removeItem(ITEM);
    changed();
    return null;
  }
}

// What a storage keeps, where it can be read, without the key.
function keptIn(storage: () => Storage) {
  try {
    return Stored.parse(JSON.parse(storage().getItem(ITEM) ?? 'null'));
  } catch {
    return null;
  }
}

/**
 * Whose unlocks this browser keeps now, a tab's own only it can read among
 * them, closed and opened again maybe: each has its wrapping key here.
 */
export async function unlocksKeptFor(): Promise<string[]> {
  const copies = [() => sessionStorage, () => localStorage].flatMap(
    (each) => keptIn(each)?.accountId ?? [],
  );
  const names = await keyNames().catch(() => []);
  const keyed = names.flatMap((name) => {
    // The shared key names nobody, and goes with any account's.
    if (name === SHARED_KEY) return [''];
    return typeof name === 'string' && name.startsWith(wrappingKeyOf(''))
      ? [name.slice(wrappingKeyOf('').length)]
      : [];
  });
  return [...new Set([...copies, ...keyed])];
}

// The wrapping keys' names, without making the database to ask where the browser can list them.
async function keyNames(): Promise<IDBValidKey[]> {
  const databases = await indexedDB.databases?.();
  if (databases && !databases.some(({ name }) => name === DATABASE)) return [];
  return withStore('readonly', (store) => store.getAllKeys());
}

// Drop what `storage` keeps of `accountId`'s, but for a copy newer than `upTo`; whether one stays.
function drop(storage: Storage, accountId: string, upTo = Infinity): boolean {
  const kept = keptIn(() => storage);
  if (kept?.accountId !== accountId) return false;
  if (kept.version !== undefined && kept.version > upTo) return true;
  storage.removeItem(ITEM);
  changed();
  return false;
}

/**
 * Stop remembering `accountId`'s unlock for later visits, unless it was
 * remembered at a vault version after `upTo`. Tabs keep theirs for a refresh.
 */
export function forgetInBrowser(accountId: string, upTo?: number): Promise<void> {
  return inTurn(async () => void drop(localStorage, accountId, upTo));
}

/** Forget this tab's copy of `accountId`'s unlock alone, as it opens the vault no more. */
export function forgetCopy(accountId: string): Promise<void> {
  return inTurn(async () => void drop(sessionStorage, accountId));
}

/**
 * Forget `accountId`'s unlock: this tab's copy, the remembered one, and the
 * wrapping key that would open any tab's. One remembered at a vault version
 * after `upTo` stays, and the key with it: the person unlocked again since.
 */
export function forgetInTab(accountId: string, upTo?: number): Promise<void> {
  return inTurn(async () => {
    drop(sessionStorage, accountId);
    if (drop(localStorage, accountId, upTo)) return;
    const left = await withStore('readwrite', (store) => {
      for (const name of [wrappingKeyOf(accountId), SHARED_KEY]) store.delete(name);
      return store.count();
    });
    // Nothing is left behind, but another account's key.
    if (left === 0) await request(indexedDB.deleteDatabase(DATABASE));
  });
}

const listeners = new Set<() => void>();
function changed() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  // Remembering or forgetting in another tab shows here too.
  const elsewhere = (event: StorageEvent) => {
    if (event.key === ITEM || event.key === null) listener();
  };
  listeners.add(listener);
  window.addEventListener('storage', elsewhere);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', elsewhere);
  };
}

/** Whether this browser remembers `accountId`'s unlock for later visits. */
export function useRememberedInBrowser(accountId: string | undefined): boolean {
  return useSyncExternalStore(
    subscribe,
    () => accountId !== undefined && keptIn(() => localStorage)?.accountId === accountId,
  );
}
