// Keys replaced in this browser whose answer was lost (#1948): what it keeps
// stays sealed under the old keys until a session with the new ones opens, so
// the old passphrase opens it offline until then. The browser's tabs share
// what is kept, and one may open the old vault as another moves it all to the
// new keys: each tab here has modules of its own, over the one store.
import {
  createRotatedVault,
  createVault,
  generateIdentity,
  IdentityId,
  InstallationId,
  newId,
  replaceKeysOperations,
  signIdentityRotation,
  SpaceId,
} from '@wikistow/client';
import { FAST_KDF } from '@wikistow/client/testing';
import { AccountId } from '@wikistow/contracts';
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';

const accountId = newId(AccountId);
const installationId = newId(InstallationId);
const spaceId = newId(SpaceId);
const first = generateIdentity({ kind: 'human', id: newId(IdentityId) });
const second = generateIdentity({ kind: 'human', id: first.public.id, keyVersion: 2 });
const OLD = 'the passphrase from before';
const NEW = 'the passphrase after that';
const old = {
  wrapper: createVault({ accountId, identity: first, passphrase: OLD, kdf: FAST_KDF }).wrapper,
  version: 3,
};
const now = {
  wrapper: createRotatedVault({
    accountId,
    identity: second,
    retired: [first],
    passphrase: NEW,
    kdf: FAST_KDF,
  }).wrapper,
  version: 4,
};
const statement = signIdentityRotation({
  installationId,
  from: first,
  to: second,
  contacts: null,
});

/** What the server answers each path, or no answer where it has none. */
const server = new Map<string, () => unknown>();
const online = (vault: typeof old | typeof now, landed = vault === now) => {
  server.set('/api/installation', () => ({
    installationId,
    publicRegistration: false,
    restore: null,
  }));
  server.set('/api/vault', () => vault);
  server.set('/api/me/contacts', () => ({ record: null, chain: [] }));
  server.set(`/api/identities/${first.public.id}/rotations`, () => ({
    current: landed ? second.public : first.public,
    rotations: landed ? [statement] : [],
  }));
};
const offline = () => server.clear();

type Modules = {
  open: typeof import('../src/vault/open.ts');
  store: typeof import('../src/vault/store.ts');
  kept: typeof import('../src/data/kept-store.ts');
  connection: typeof import('../src/data/connection.ts');
  client: typeof import('@wikistow/client');
  changes: typeof import('../src/data/offline-changes.ts');
};
const SOURCES = {
  open: new URL('../src/vault/open.ts', import.meta.url).href,
  store: new URL('../src/vault/store.ts', import.meta.url).href,
  kept: new URL('../src/data/kept-store.ts', import.meta.url).href,
  connection: new URL('../src/data/connection.ts', import.meta.url).href,
  client: new URL('../../client/src/index.ts', import.meta.url).href,
  changes: new URL('../src/data/offline-changes.ts', import.meta.url).href,
};
/** What any tab asked the server to write. */
const written: string[] = [];
const respond = async (input: RequestInfo | URL, init?: RequestInit) => {
  const { pathname } = new URL(typeof input === 'string' ? input : String(input), location.href);
  if ((init?.method ?? 'GET') !== 'GET') written.push(pathname);
  const answer = server.get(pathname);
  if (!answer) throw new TypeError('No connection');
  return Response.json(await answer());
};

/**
 * A tab of this browser: a frame, so its modules are its own, over what all
 * of them keep. One still loading doesn't hear the others yet.
 */
async function tab({ hears = true } = {}) {
  const frame = document.createElement('iframe');
  frame.src = new URL('./blank-tab.html', import.meta.url).href;
  const loaded = new Promise((resolve) => (frame.onload = resolve));
  document.body.append(frame);
  await loaded;
  const page = frame.contentWindow as Window & typeof globalThis;
  for (const name of Object.keys(window))
    if (name.startsWith('__vitest') || name === 'process')
      Object.assign(page, { [name]: Reflect.get(window, name) });
  page.fetch = respond as typeof fetch;
  const modules = {} as Modules;
  for (const [name, source] of Object.entries(SOURCES))
    Object.assign(modules, { [name]: await page.eval(`import(${JSON.stringify(source)})`) });
  const { open, client } = modules;
  const { vaultStore } = modules.store;
  // As the app's shell does.
  const stop = hears
    ? modules.kept.onSignedOutElsewhere(
        () => {},
        () => void vaultStore.requestLock(() => false, { forget: false }),
      )
    : () => {};
  const made = {
    ...open,
    client,
    vaultStore,
    store: (await modules.kept.keptStore()).store,
    unlock: (passphrase: string) => {
      // As its probe would find out.
      if (server.size > 0) modules.connection.connection.heard();
      return open.unlockWith({ kind: 'passphrase', passphrase }, vaultStore.epoch());
    },
    writer: () => modules.changes.pageWriter(made.ctx()),
    heard: () => modules.connection.connection.heard(),
    ctx: () => {
      const state = vaultStore.get();
      if (state.status !== 'unlocked') throw new Error('Locked');
      return state.ctx;
    },
    titles: async () =>
      (await made.ctx().keptContent!.queue.entries()).flatMap((entry) =>
        entry.kind === 'page' ? [entry.payload.title] : [],
      ),
    type: (title: string) =>
      made.ctx().keptContent!.queue.newPage({
        spaceId,
        parentId: null,
        payload: client.newPayload({ title, markdown: 'Words' }),
      }),
  };
  cleanups.push(() => {
    vaultStore.lock();
    stop();
    frame.remove();
  });
  return made;
}

const cleanups: (() => unknown)[] = [];
let forget = async () => {};
beforeEach(async () => {
  const { forgetKept, keptStore } = await import('../src/data/kept-store.ts');
  forget = forgetKept;
  await (await keptStore()).store.keepAccount({ id: accountId, name: 'Sam' });
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  offline();
  written.length = 0;
  sessionStorage.clear();
  localStorage.clear();
  vi.restoreAllMocks();
  await forget();
});

/** A browser with a change typed offline, whose replaced keys landed with their answer lost; known to it since. */
async function replacedHere() {
  online(old);
  const before = await tab();
  await before.unlock(OLD);
  await before.ctx().keptContent!.keepList({
    spaces: [],
    order: { homeId: null, spaceIds: [] },
    shared: [],
  });
  await before.type('Before');
  before.ctx().kept!.raise(spaceId, spaceId as never, 7);
  // Once that is written.
  await before.ctx().kept!.renew([]);
  await before.keepSentRotation(replaceKeysOperations.rotationHash(statement));
  before.vaultStore.lock();
  online(now);
  before.heard();
  expect(await before.checkKeptKeys()).toEqual({ kind: 'same' });
  offline();
}

it('opens offline with the passphrase from before, and never confirms that session', async () => {
  await replacedHere();
  const one = await tab();
  await expect(one.unlock(NEW)).rejects.toMatchObject({ name: 'KeptWrapperRefused' });
  await one.unlock(OLD);
  expect(await one.titles()).toEqual(['Before']);
  expect((await one.keptAnchor())?.anchor).toEqual(second.public);
  // A server that went silent for the unlock, and then serves the old vault.
  online(old, true);
  one.heard();
  expect(await one.client.confirmSession(one.ctx())).toBe('passphrase-changed');
});

it('still refuses the old vault from the server, with its warning', async () => {
  await replacedHere();
  online(old, true);
  const one = await tab();
  await expect(one.unlock(OLD)).rejects.toMatchObject({ code: 'keys-rollback' });
  expect(one.vaultStore.get().status).toBe('locked');
});

it('still warns of an old vault kept that this browser didn’t replace the keys of itself', async () => {
  await replacedHere();
  const one = await tab();
  await one.client.keptUnlock(one.store).forgetReplacedKeys();
  await expect(one.unlock(OLD)).rejects.toMatchObject({ code: 'keys-rollback' });
});

it('remembers an unlock with the old keys at the old vault’s version', async () => {
  await replacedHere();
  const one = await tab();
  const vault = await one.unlock(OLD);
  // The server answers again, with the new vault.
  online(now);
  one.heard();
  await one.rememberOpenVault(vault);
  expect(JSON.parse(localStorage.getItem('wikistow.vault')!)).toMatchObject({ version: 3 });
});

it('opens offline with the new keys though the note of the old ones was left behind', async () => {
  await replacedHere();
  online(now);
  const one = await tab();
  await one.unlock(NEW);
  one.vaultStore.lock();
  const unlock = one.client.keptUnlock(one.store);
  await unlock.keepReplacedKeys({ from: first.public, to: second.public });
  offline();
  await one.unlock(NEW);
  expect(await one.titles()).toEqual(['Before']);
});

it('leaves a tab open that moved what is kept first, as another opens the new vault too', async () => {
  await replacedHere();
  online(now);
  // Still loading, it doesn’t hear the other move it, which would have it ask again.
  const one = await tab({ hears: false });
  const other = await tab();
  // Both have read the old vault as kept; then the other goes first.
  const contacts = server.get('/api/me/contacts')!;
  let first = true;
  server.set('/api/me/contacts', async () => {
    if (first) {
      first = false;
      await other.unlock(NEW);
    }
    return contacts();
  });
  await one.unlock(NEW);
  expect(other.vaultStore.get().status).toBe('unlocked');
  expect(await one.titles()).toEqual(['Before']);
});

it('moves nothing to the new keys where the tab locks as they open', async () => {
  await replacedHere();
  online(now);
  const one = await tab();
  const contacts = server.get('/api/me/contacts')!;
  server.set('/api/me/contacts', () => {
    one.vaultStore.lock({ forget: false });
    return contacts();
  });
  await expect(one.unlock(NEW)).rejects.toThrow('locked while it opened');
  offline();
  await one.unlock(OLD);
  expect(await one.titles()).toEqual(['Before']);
});

it('keeps the old vault, and its marks, while the first session with the new keys gets no answer', async () => {
  await replacedHere();
  online(now);
  server.delete('/api/me/contacts');
  const one = await tab();
  await expect(one.unlock(NEW)).rejects.toMatchObject({ code: 'network' });
  offline();
  await one.unlock(OLD);
  expect(await one.titles()).toEqual(['Before']);
  expect(one.ctx().marks.get(spaceId, spaceId as never)).toBe(7);
});

it('opens the old vault with its marks in another tab while the new keys’ first session waits for an answer', async () => {
  await replacedHere();
  online(now);
  let asked = () => {};
  const waiting = new Promise<void>((resolve) => (asked = resolve));
  let fail = () => {};
  server.set('/api/me/contacts', () => {
    asked();
    return new Promise((_resolve, reject) => (fail = () => reject(new TypeError('No connection'))));
  });
  const one = await tab();
  const opening = one.unlock(NEW);
  await waiting;
  offline();
  const older = await tab();
  await older.unlock(OLD);
  expect(older.ctx().marks.get(spaceId, spaceId as never)).toBe(7);
  expect(await older.titles()).toEqual(['Before']);
  fail();
  await expect(opening).rejects.toMatchObject({ code: 'network' });
});

it('moves everything to the new keys once they open, a change typed in a tab with the old vault open too', async () => {
  await replacedHere();
  const older = await tab();
  await older.unlock(OLD);
  // Typed there, and saved as that tab locks.
  older.vaultStore.guardLock(async () => {
    await older.type('Typed meanwhile');
    return true;
  });
  online(now);
  const one = await tab();
  await one.unlock(NEW);
  expect(older.vaultStore.get().status).toBe('locked');
  expect((await one.titles()).sort()).toEqual(['Before', 'Typed meanwhile']);
  expect(one.ctx().marks.get(spaceId, spaceId as never)).toBe(7);
  one.vaultStore.lock();
  offline();
  await expect(one.unlock(OLD)).rejects.toMatchObject({ name: 'KeptWrapperRefused' });
  await one.unlock(NEW);
  expect((await one.titles()).sort()).toEqual(['Before', 'Typed meanwhile']);
  expect(one.ctx().marks.get(spaceId, spaceId as never)).toBe(7);
});

it('sends nothing with the old keys once the server answers again: it waits here for the new ones', async () => {
  await replacedHere();
  const older = await tab();
  await older.unlock(OLD);
  online(old, true);
  older.heard();
  written.length = 0;
  await older.writer().newPage({ spaceId, parentId: null, title: 'Typed back online' });
  const { api } = older.ctx();
  const { pageRoutes } = await import('@wikistow/contracts');
  await expect(
    api.call(pageRoutes.saveDraft, { params: { pageId: 'any' }, body: {} } as never),
  ).rejects.toMatchObject({ code: 'network' });
  expect(written).toEqual([]);
  expect((await older.titles()).sort()).toEqual(['Before', 'Typed back online']);
});

it('opens nothing offline once what is kept moved with the new vault not served', async () => {
  await replacedHere();
  online(now);
  const one = await tab();
  const vault = await one.client.inlineVaultCrypto.unlock({
    wrapper: now.wrapper,
    secret: { kind: 'passphrase', passphrase: NEW },
  });
  one.client.closeSession(await one.startSession(vault, { replacing: true }));
  const unlock = one.client.keptUnlock(one.store);
  expect([await unlock.vault(), await unlock.replacedKeys()]).toEqual([null, null]);
  offline();
  // No vault to try the passphrase on: the server is asked for it, in vain.
  await expect(one.unlock(OLD)).rejects.toMatchObject({ code: 'network' });
});

it('moves nothing once someone else signed in as the new keys opened', async () => {
  await replacedHere();
  online(now);
  const one = await tab();
  const contacts = server.get('/api/me/contacts')!;
  server.set('/api/me/contacts', async () => {
    await one.store.keepAccount({ id: 'alex', name: 'Alex' });
    return contacts();
  });
  await expect(one.unlock(NEW)).rejects.toThrow('locked while it opened');
  expect((await one.client.keptUnlock(one.store).vault())?.version).toBe(3);
});

it('remembers no unlock with the old keys once another tab moved to the new', async () => {
  await replacedHere();
  const older = await tab();
  const vault = await older.unlock(OLD);
  older.vaultStore.guardLock(async () => false);
  online(now);
  const one = await tab();
  await one.rememberOpenVault(await one.unlock(NEW));
  const remembered = localStorage.getItem('wikistow.vault');
  expect(remembered).not.toBeNull();
  await older.rememberOpenVault(vault);
  expect(localStorage.getItem('wikistow.vault')).toBe(remembered);
});

it('goes on without a tab that can’t lock, whose marks never take the new ones’ place', async () => {
  await replacedHere();
  const older = await tab();
  await older.unlock(OLD);
  // Typing there that can't be saved keeps it open.
  older.vaultStore.guardLock(async () => false);
  online(now);
  const one = await tab();
  await one.unlock(NEW);
  await one.ctx().kept!.renew([]);
  expect(older.vaultStore.get().status).toBe('unlocked');
  older.ctx().kept!.raise(spaceId, spaceId as never, 9);
  await older.ctx().kept!.renew([]);
  await older.type('Typed after');
  one.vaultStore.lock();
  await one.unlock(NEW);
  expect(one.ctx().marks.get(spaceId, spaceId as never)).toBe(7);
  expect((await one.titles()).sort()).toEqual(['Before', 'Typed after']);
});

it('says the keys were replaced where the vault it read isn’t kept any more', async () => {
  await replacedHere();
  const one = await tab();
  const { read } = one.store.unlock;
  vi.spyOn(one.store.unlock, 'read').mockImplementation(async (name) => {
    // As another tab moved, with no room for the new vault.
    if (name === 'anchor') {
      await one.store.unlock.remove('vault');
      await one.store.unlock.remove('replaced-keys');
    }
    return read(name);
  });
  await expect(one.unlock(OLD)).rejects.toMatchObject({ code: 'keys-replaced-elsewhere' });
});

// As the wrapper kept was read, and as what it opens was judged.
it.each(['anchor', 'installation'])(
  'opens the old vault no more in a tab another moved everything from under, as it read the %s',
  async (at) => {
    await replacedHere();
    const one = await tab();
    const older = await tab({ hears: false });
    const { read } = older.store.unlock;
    let moved = false;
    vi.spyOn(older.store.unlock, 'read').mockImplementation(async (name) => {
      if (name === at && !moved) {
        moved = true;
        online(now);
        await one.unlock(NEW);
        offline();
      }
      return read(name);
    });
    await expect(older.unlock(OLD)).rejects.toMatchObject({ code: 'keys-replaced-elsewhere' });
    expect(older.vaultStore.get().status).toBe('locked');
    expect(one.ctx().marks.get(spaceId, spaceId as never)).toBe(7);
    expect(await one.titles()).toEqual(['Before']);
  },
);
