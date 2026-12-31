// A tab forgets only the unlock of its own session (#1918). Two tabs of one
// browser: this one is Sam's, and what Alex does in the other is done to what
// they share, as a tab the browser suspended finds it when it wakes.
import { createVault, generateIdentity, IdentityId, type ClientContext } from '@wikistow/client';
import { FAST_KDF } from '@wikistow/client/testing';
import { AccountId } from '@wikistow/contracts';
import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import { meQuery } from '../src/api.ts';
import { forgetKept, keptStore } from '../src/data/kept-store.ts';
import { signedInAs } from '../src/vault/account-switch.ts';
import { rememberOpenVault, restoreInTab } from '../src/vault/open.ts';
import { vaultStore } from '../src/vault/store.ts';
import {
  forgetInBrowser,
  rememberedInTab,
  rememberInBrowser,
  rememberInTab,
} from '../src/vault/tab-unlock.ts';

const SAM = '00000000-0000-4000-8000-000000001918';
const ALEX = '00000000-0000-4000-8000-000000001919';

const vaultFor = (id: string) =>
  createVault({
    accountId: AccountId.parse(id),
    identity: generateIdentity({ kind: 'human', id: IdentityId.parse(id) }),
    passphrase: 'a passphrase of theirs',
    kdf: FAST_KDF,
  });
const session = () =>
  ({
    keyring: { wipe() {} },
    revisions: { close() {} },
    spaces: new Map(),
  }) as unknown as ClientContext;

const done = <T,>(req: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

const refused = (status: number, code: string) =>
  Response.json({ error: { code, message: 'No' } }, { status });

/** What the server answers, by path; anything else isn't there. */
const server = new Map<string, () => Response | Promise<Response>>();

const me = (id: string) =>
  Response.json({
    account: {
      id,
      email: `${id}@example.test`,
      name: id,
      role: 'user',
      theme: 'system',
      language: 'system',
      languageChosenAt: null,
      avatar: null,
      listed: true,
    },
    session: { createdAt: '2026-12-31T00:00:00.000Z' },
    identity: null,
  });
const askWho = () => new QueryClient().fetchQuery(meQuery);

/** Alex, in the other tab: signed in, and unlocked with the unlock remembered. */
async function alexInTheOtherTab(vault = vaultFor(ALEX).vault) {
  await (await keptStore()).store.keepAccount({ id: ALEX, name: 'Alex' });
  await rememberInBrowser(ALEX, vault.vaultKey, 4);
}

/** The version a new tab opens `id`'s vault at, by the browser's unlock alone. */
async function rememberedFor(id: string) {
  sessionStorage.clear();
  return (await rememberedInTab(id))?.version;
}

/** Past what was asked of the unlocks kept, in its turn. */
const settled = () => forgetInBrowser('nobody');

const cleanups: (() => void)[] = [];
beforeEach(async () => {
  // What other files' tests left: one browser runs them in turn.
  await done(indexedDB.deleteDatabase('wikistow-vault'));
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const { pathname } = new URL(
      input instanceof Request ? input.url : String(input),
      location.href,
    );
    return (await server.get(pathname)?.()) ?? refused(404, 'not-found');
  });
  await (await keptStore()).store.keepAccount({ id: SAM, name: 'Sam' });
  signedInAs(SAM);
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vaultStore.lock();
  for (const id of [SAM, ALEX]) {
    signedInAs(id);
    vaultStore.lock();
  }
  await settled();
  localStorage.removeItem('wikistow.vault');
  sessionStorage.clear();
  server.clear();
  vi.restoreAllMocks();
  await forgetKept();
});

it('leaves the next person’s where this tab’s copy doesn’t open the vault served', async () => {
  const alex = vaultFor(ALEX);
  await rememberInTab(SAM, vaultFor(SAM).vault.vaultKey);
  await alexInTheOtherTab(alex.vault);
  server.set('/api/vault', () => Response.json({ wrapper: alex.wrapper, version: 4 }));
  // `/api/me`, as this tab last read it, is Sam still.
  await restoreInTab(SAM);
  expect(vaultStore.get().status).toBe('locked');
  expect(await rememberedInTab(SAM)).toBeNull();
  expect(await rememberedFor(ALEX)).toBe(4);
});

it('leaves the next person’s where this tab keeps no copy, looking at theirs', async () => {
  await alexInTheOtherTab();
  await restoreInTab(SAM);
  expect(await rememberedFor(ALEX)).toBe(4);
});

it('leaves the next person’s, remembered as the vault version was being asked', async () => {
  const alex = vaultFor(ALEX);
  await rememberInBrowser(SAM, vaultFor(SAM).vault.vaultKey, 1);
  server.set('/api/vault', async () => {
    await alexInTheOtherTab(alex.vault);
    return Response.json({ wrapper: alex.wrapper, version: 9 });
  });
  await restoreInTab(SAM);
  expect(await rememberedFor(ALEX)).toBe(4);
});

it('leaves the same person’s newer one where an old copy opens the vault no more', async () => {
  // Their keys were replaced, and unlocked with in the other tab, which remembered it.
  const now = vaultFor(SAM);
  await rememberInTab(SAM, vaultFor(SAM).vault.vaultKey);
  await rememberInBrowser(SAM, now.vault.vaultKey, 2);
  server.set('/api/vault', () => Response.json({ wrapper: now.wrapper, version: 2 }));
  await restoreInTab(SAM);
  expect(await rememberedFor(SAM)).toBe(2);
});

it('forgets the unlock tried once the vault’s version moved on', async () => {
  const { vault, wrapper } = vaultFor(SAM);
  await rememberInBrowser(SAM, vault.vaultKey, 1);
  server.set('/api/vault', () => Response.json({ wrapper, version: 2 }));
  await restoreInTab(SAM);
  expect(await rememberedFor(SAM)).toBeUndefined();
});

for (const heard of [true, false]) {
  it(`ends a lock that waited for a save as someone else signed in (${heard ? 'heard' : 'not heard yet'})`, async () => {
    vaultStore.unlock(session(), vaultFor(SAM).vault);
    await rememberInBrowser(SAM, new Uint8Array(32), 1);
    const save = Promise.withResolvers<boolean>();
    cleanups.push(vaultStore.guardLock(() => save.promise));
    const locking = vaultStore.requestLock(() => false);
    await alexInTheOtherTab();
    if (heard) signedInAs(ALEX);
    // Alex's own, being opened here by now.
    const alexs = heard ? vaultStore.stage(vaultFor(ALEX).vault) : null;
    const epoch = vaultStore.epoch();
    save.resolve(true);
    expect(await locking).toBe(true);
    expect(vaultStore.get().status).toBe('locked');
    if (alexs) {
      expect(vaultStore.isStaged(alexs)).toBe(true);
      expect(vaultStore.epoch()).toBe(epoch);
    }
    await settled();
    expect(await rememberedFor(ALEX)).toBe(4);
  });
}

it('leaves the next person’s as it hears its own person signed out', async () => {
  vaultStore.unlock(session(), vaultFor(SAM).vault);
  await alexInTheOtherTab();
  // Twice: with its vault open, then locked, as signing out elsewhere may find it.
  vaultStore.lock();
  vaultStore.lock();
  await settled();
  expect(await rememberedFor(ALEX)).toBe(4);
});

it('leaves the next person’s unlock kept for a refresh, which only their tab sees', async () => {
  await rememberInTab(ALEX, vaultFor(ALEX).vault.vaultKey);
  const theirs = sessionStorage.getItem('wikistow.vault')!;
  sessionStorage.clear();
  vaultStore.unlock(session(), vaultFor(SAM).vault);
  vaultStore.lock();
  await settled();
  sessionStorage.setItem('wikistow.vault', theirs);
  expect(await rememberedInTab(ALEX)).not.toBeNull();
});

it('leaves the unlock of whoever signed in before the answer that nobody was', async () => {
  await rememberInBrowser(SAM, new Uint8Array(32), 1);
  server.set('/api/me', async () => {
    await alexInTheOtherTab();
    return refused(401, 'unauthenticated');
  });
  expect(await askWho()).toBeNull();
  expect(await rememberedFor(ALEX)).toBe(4);
});

it('forgets the unlock kept once nobody is signed in', async () => {
  await rememberInBrowser(SAM, new Uint8Array(32), 1);
  server.set('/api/me', () => refused(401, 'unauthenticated'));
  expect(await askWho()).toBeNull();
  expect(await rememberedFor(SAM)).toBeUndefined();
});

it('forgets the unlock a closed tab kept once nobody is signed in', async () => {
  await rememberInTab(SAM, new Uint8Array(32));
  const closed = sessionStorage.getItem('wikistow.vault')!;
  sessionStorage.clear();
  server.set('/api/me', () => refused(401, 'unauthenticated'));
  expect(await askWho()).toBeNull();
  // Sam signs in again, and opens the closed tab again, which brings its copy back.
  sessionStorage.setItem('wikistow.vault', closed);
  expect(await rememberedInTab(SAM)).toBeNull();
});

it('forgets the unlock of the one before as someone else signs in', async () => {
  await rememberInBrowser(SAM, new Uint8Array(32), 1);
  server.set('/api/me', () => me(ALEX));
  await askWho();
  expect(localStorage.getItem('wikistow.vault')).toBeNull();
});

it('remembers nothing over the next person’s', async () => {
  const { vault, wrapper } = vaultFor(SAM);
  vaultStore.unlock(session(), vault);
  server.set('/api/vault', async () => {
    await alexInTheOtherTab();
    return Response.json({ wrapper, version: 1 });
  });
  await rememberOpenVault(vault);
  expect(await rememberedFor(ALEX)).toBe(4);
});

it('remembers nothing once the vault locked while that waited its turn', async () => {
  const { vault, wrapper } = vaultFor(SAM);
  vaultStore.unlock(session(), vault);
  server.set('/api/vault', () => Response.json({ wrapper, version: 1 }));
  // Another tab has the turn in which what's kept changes hands.
  const turn = Promise.withResolvers<void>();
  const held = navigator.locks.request('wikistow-kept-account', () => turn.promise);
  const waiting = async () =>
    (await navigator.locks.query()).pending?.some(({ name }) => name === 'wikistow-kept-account');
  const remembering = rememberOpenVault(vault);
  await expect.poll(waiting).toBe(true);
  vaultStore.lock();
  turn.resolve();
  await Promise.all([held, remembering]);
  expect(await rememberedFor(SAM)).toBeUndefined();
});

it('remembers a session not confirmed yet at the version it unlocked against', async () => {
  const { vault, wrapper } = vaultFor(SAM);
  const ctx = Object.assign(session(), { unconfirmed: { vaultVersion: 1 } });
  vaultStore.unlock(ctx, vault);
  // The passphrase was changed since, which its check is about to find.
  server.set('/api/vault', () => Response.json({ wrapper, version: 2 }));
  await rememberOpenVault(vault);
  expect(await rememberedFor(SAM)).toBe(1);
});

it('forgets its own everywhere on a lock, and leaves no database behind', async () => {
  vaultStore.unlock(session(), vaultFor(SAM).vault);
  await rememberInBrowser(SAM, new Uint8Array(32), 1);
  await settled();
  sessionStorage.clear();
  await rememberInTab(SAM, new Uint8Array(32));
  const another = sessionStorage.getItem('wikistow.vault')!;
  vaultStore.lock();
  // As a stranger, in turn after the lock's: it keeps nothing.
  await rememberedInTab('nobody');
  expect(localStorage.getItem('wikistow.vault')).toBeNull();
  expect((await indexedDB.databases()).map(({ name }) => name)).not.toContain('wikistow-vault');
  // Another tab's copy opens no more.
  sessionStorage.setItem('wikistow.vault', another);
  expect(await rememberedInTab(SAM)).toBeNull();
});

it('opens an unlock kept before each account had a wrapping key of its own', async () => {
  await rememberInBrowser(SAM, new Uint8Array(32).fill(5), 3);
  const db = await done(indexedDB.open('wikistow-vault', 1));
  const keys = () => db.transaction('keys', 'readwrite').objectStore('keys');
  const key = await done(keys().get(`tab-unlock ${SAM}`));
  if (key) {
    await done(keys().put(key, 'tab-unlock'));
    await done(keys().delete(`tab-unlock ${SAM}`));
  }
  db.close();
  expect((await rememberedInTab(SAM))?.vaultKey).toEqual(new Uint8Array(32).fill(5));
});
