import {
  accountSettings,
  changeVaultPassphrase,
  closeSession,
  confirmSession,
  createApiClient,
  createRotatedVault,
  generateIdentity,
  IdentityId,
  inlineVaultCrypto,
  keepWrapper,
  KeptMarks,
  keptOperations,
  keptUnlock,
  keyHash,
  memoryKeptStore,
  newFolderMetadata,
  newId,
  openKeptSession,
  openSession,
  pageOperations,
  PageId,
  saveContacts,
  SpaceId,
  type ClientContext,
  type ContactsChange,
  type KeptFile,
  type RevisionId,
} from '@wikistow/client';
import { directoryEntry, FAST_KDF } from '@wikistow/client/testing';
import { AccountId, contactsRoutes, systemRoutes, vaultRoutes } from '@wikistow/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';
import { personWithVault, rejection } from './support/content.ts';
import { createTestApp, type TestApp } from './support/harness.ts';
import { invite, library, shareFolder } from './support/sharing.ts';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.drop());

/** Open the page's draft as the server has it. */
const draftNow = (
  ctx: ClientContext,
  page: { spaceId: SpaceId; pageId: PageId },
  revisionId: RevisionId | null,
) => {
  if (!revisionId) throw new Error('no draft');
  return pageOperations.openRevisionOf(ctx, page, 'draft', revisionId, { fresh: true });
};

const acceptIn = (spaceId: SpaceId): ContactsChange => {
  const owner = generateIdentity({ kind: 'human', id: newId(IdentityId) }).public;
  return { kind: 'accept-owner', spaceId, owner: { id: owner.id, keyHash: keyHash(owner) } };
};

// A person the device pinned, whose new key another device confirms while it is offline.
const fern = generateIdentity({ kind: 'human', id: newId(IdentityId) });
const fernAgain = generateIdentity({ kind: 'human', id: fern.public.id, keyVersion: 2 });

function memoryFile(): KeptFile {
  let kept: Uint8Array | null = null;
  return {
    read: async () => kept,
    write: async (sealed) => {
      kept = sealed;
    },
  };
}

// No answer from the server, as when it is down.
const noServer = createApiClient({ fetch: () => Promise.reject(new TypeError('Offline')) });

/**
 * A person whose device kept what an offline unlock reads (ADR 0009,
 * decision 5): an online session with the device's stores, which keeps the
 * installation ID and the contacts record at version 2 with its mark.
 */
async function keptDevice() {
  const alice = await personWithVault(t);
  await saveContacts(alice.ctx, [acceptIn(newId(SpaceId))]);
  const first = await alice.api.call(contactsRoutes.getContacts, { query: {} });
  const file = memoryFile();
  const content = memoryKeptStore();
  const online = await openSession(alice.api, alice.vault, { kept: file, content });
  online.trust.use(directoryEntry(fern.public, 'Fern'));
  await saveContacts(online);
  const who = { identity: alice.vault.identity, installationId: online.installationId };
  await expect.poll(async () => (await KeptMarks.open(file, who)).contactsMark?.version).toBe(2);
  const opened = await openKeptSession(noServer, alice.vault, {
    kept: file,
    content,
    vaultVersion: 1,
  });
  if (!opened) throw new Error('Nothing kept to open offline');
  // Back online, it asks the server; or a server that serves the first
  // record again, from before the one this device kept.
  const backOnline: ClientContext = { ...opened, api: alice.api };
  const rolledBack: ClientContext = {
    ...opened,
    api: createApiClient({
      fetch: (url, init) =>
        new URL(url, 'http://app').pathname === contactsRoutes.getContacts.path
          ? Promise.resolve(Response.json(first))
          : alice.browser.fetch(url, init),
    }),
  };
  return { alice, online, opened, backOnline, rolledBack, content };
}

describe('a session opened offline', () => {
  it('opens from the record kept with its mark, and takes the newer one once the server answers', async () => {
    const { alice, online, opened, backOnline } = await keptDevice();
    expect(opened.contacts.book.mark).toEqual(online.contacts.book.mark);
    expect(opened.contacts.book.payloads).toEqual(online.contacts.book.payloads);
    expect(opened.unconfirmed).toEqual({ vaultVersion: 1 });
    // Meanwhile another device confirms Fern's new key.
    const phone = await openSession(alice.api, alice.vault);
    phone.trust.confirmKey(directoryEntry(fernAgain.public, 'Fern'));
    await saveContacts(phone);
    expect(backOnline.maxUploadBytes).toBeUndefined();
    expect(await confirmSession(backOnline)).toBe('confirmed');
    expect(backOnline.unconfirmed).toBeUndefined();
    // The largest file the server takes, heard now (#1953).
    expect(backOnline.maxUploadBytes).toBe(alice.ctx.maxUploadBytes);
    expect(backOnline.maxUploadBytes).toBeGreaterThan(0);
    expect(backOnline.trust.check(fernAgain.public).kind).toBe('pinned');
  });

  it('keeps a decline still to be written once the server answers (#1461)', async () => {
    const { opened, backOnline } = await keptDevice();
    opened.trust.declineKey(fernAgain.public);
    await expect(saveContacts(opened)).rejects.toThrow();
    expect(opened.contacts.pending).toHaveLength(1);
    // Another, whose write hasn't begun, as while one before it runs.
    const gus = generateIdentity({ kind: 'human', id: newId(IdentityId) }).public;
    opened.trust.declineKey(gus);
    expect(await confirmSession(backOnline)).toBe('confirmed');
    expect(backOnline.trust.check(fernAgain.public).kind).toBe('removed');
    expect(backOnline.trust.check(gus).kind).toBe('removed');
    await saveContacts(backOnline);
    expect(backOnline.contacts.book.payloads.shared.removed).toHaveLength(2);
    expect(backOnline.trust.check(fernAgain.public).kind).toBe('removed');
  });

  it('goes by an older record for this person’s own writing only, until confirmed (#1560)', async () => {
    const [alice, ed] = await Promise.all([personWithVault(t), personWithVault(t)]);
    const lib = await library(alice);
    await shareFolder(alice.ctx, {
      spaceId: lib.spaceId,
      rootId: lib.shared,
      people: [await invite(alice, ed, 'editor')],
    });
    const file = memoryFile();
    const content = memoryKeptStore();
    const online = await openSession(alice.api, alice.vault, { kept: file, content });
    online.trust.use(directoryEntry(fern.public, 'Fern'));
    await saveContacts(online);
    const version = online.contacts.book.mark?.version ?? 0;
    await expect.poll(() => keptUnlock(content).contactsNote()).toBe(version);
    // Fern's key is declined, but the device has no room to keep the record that says so.
    const { write } = file;
    file.write = () => Promise.reject(new Error('No room left'));
    online.trust.declineKey(fern.public);
    await saveContacts(online);
    await expect.poll(() => keptUnlock(content).contactsNote()).toBeNull();
    closeSession(online);
    file.write = write;

    const open = () =>
      openKeptSession(noServer, alice.vault, { kept: file, content, vaultVersion: 1 });
    const opened = await open();
    if (!opened) throw new Error('Nothing kept to open offline');
    const { trust } = opened;
    expect(trust.opensNoMore(fern.public.id, 1, keyHash(fern.public))).toBe(true);
    expect(trust.opensNoMore(alice.vault.identity.public.id, 1)).toBe(false);

    const backOnline: ClientContext = { ...opened, api: alice.api };
    // Till it is confirmed, what the server gives of others' waits too, and of hers opens.
    const reads = async () => {
      const { heads } = await pageOperations.loadPage(backOnline, lib.page.pageId);
      return rejection(draftNow(backOnline, lib.page, heads.draftHead));
    };
    expect(await reads()).toBe('no error');
    await pageOperations.editDraft(ed.ctx, lib.page, { markdown: 'by ed' });
    expect(await reads()).toBe('contacts-outdated');
    expect(await confirmSession(backOnline)).toBe('confirmed');
    expect(await reads()).toBe('no error');
    expect(backOnline.trust.byOwnOnly).toBe(false);
    expect(backOnline.trust.check(fern.public).kind).toBe('removed');
    // Kept now: the next offline unlock knows of the decline itself.
    await expect.poll(() => keptUnlock(content).contactsNote()).toBe(version + 1);
    const later = await open();
    expect(later?.trust.byOwnOnly).toBe(false);
    expect(later?.trust.check(fern.public).kind).toBe('removed');
  });

  it('shows the account settings a restored server has, not the newer ones it kept', async () => {
    const { alice, online, opened, content } = await keptDevice();
    await accountSettings(online).change({
      kind: 'favourite-add',
      favourite: { kind: 'page', id: newId(PageId), spaceId: newId(SpaceId) },
    });
    // Seen here, but only in a version from after the backup.
    const before = await alice.api.call(contactsRoutes.getContacts, { query: {} });
    expect(await accountSettings(online).send()).toBe('sent');
    const restoredAt = '2026-12-28T00:00:00.000Z';
    const api = createApiClient({
      fetch: async (url, init) => {
        const { pathname } = new URL(url, 'http://app');
        if (pathname === contactsRoutes.getContacts.path) return Response.json(before);
        const answer = await alice.browser.fetch(url, init);
        if (pathname !== systemRoutes.installation.path) return answer;
        const restore = { restoredAt, backupTakenAt: restoredAt };
        return Response.json({ ...((await answer.json()) as object), restore });
      },
    });
    const back: ClientContext = { ...opened, api, contacts: { ...online.contacts, pending: [] } };
    expect(accountSettings(back).get().favourites).toHaveLength(1);
    expect(await confirmSession(back)).toBe('confirmed');
    expect(accountSettings(back).get().favourites).toEqual([]);
    expect(await accountSettings(back).send()).toBe('sent');
    expect(await content.queue.list()).toEqual([]);
  });

  it('is checked against the mark back online, and ends after a passphrase change elsewhere', async () => {
    const { rolledBack } = await keptDevice();
    expect(await rejection(confirmSession(rolledBack))).toBe('contacts-rollback');

    const changed = await keptDevice();
    await changeVaultPassphrase({
      api: changed.alice.api,
      crypto: inlineVaultCrypto,
      vault: changed.alice.vault,
      passphrase: 'a passphrase from elsewhere',
      kdf: FAST_KDF,
    });
    expect(await confirmSession(changed.backOnline)).toBe('passphrase-changed');
    // The wrapper kept for the next offline unlock is the new one.
    expect((await keptUnlock(changed.content).vault())?.version).toBe(2);
  });

  it('keeps the wrapper of a passphrase change made here while the server’s answer was slow (#1886)', async () => {
    const { alice, opened, content } = await keptDevice();
    await keepWrapper(content, await alice.api.call(vaultRoutes.getVault));
    const slow: ClientContext = {
      ...opened,
      api: createApiClient({
        fetch: async (url, init) => {
          const answer = await alice.browser.fetch(url, init);
          if (new URL(url, 'http://app').pathname !== vaultRoutes.getVault.path) return answer;
          // Answered as it was before the change another tab makes and keeps.
          const before = Response.json(await answer.json());
          const changed = await changeVaultPassphrase({
            api: alice.api,
            crypto: inlineVaultCrypto,
            vault: alice.vault,
            passphrase: 'a passphrase from another tab',
            kdf: FAST_KDF,
          });
          await keepWrapper(content, changed);
          return before;
        },
      }),
    };
    expect(await confirmSession(slow)).toBe('confirmed');
    expect((await keptUnlock(content).vault())?.version).toBe(2);
  });

  it('keeps the wrapper of a server restored from a backup, for the passphrase it has now (#1886)', async () => {
    const { alice, opened, content } = await keptDevice();
    const backup = await alice.api.call(vaultRoutes.getVault);
    await keepWrapper(
      content,
      await changeVaultPassphrase({
        api: alice.api,
        crypto: inlineVaultCrypto,
        vault: alice.vault,
        passphrase: 'a passphrase from after the backup',
        kdf: FAST_KDF,
      }),
    );
    const restored: ClientContext = {
      ...opened,
      unconfirmed: { vaultVersion: 2 },
      api: createApiClient({
        fetch: (url, init) =>
          new URL(url, 'http://app').pathname === vaultRoutes.getVault.path
            ? Promise.resolve(Response.json(backup))
            : alice.browser.fetch(url, init),
      }),
    };
    expect(await confirmSession(restored)).toBe('passphrase-changed');
    const kept = await keptUnlock(content).vault();
    expect(kept).toMatchObject({ version: 1, wrapper: backup.wrapper });
  });

  it('leaves the wrapper to the app when it keeps it itself, once the directory answered', async () => {
    const changed = await keptDevice();
    await keepWrapper(changed.content, await changed.alice.api.call(vaultRoutes.getVault));
    await changeVaultPassphrase({
      api: changed.alice.api,
      crypto: inlineVaultCrypto,
      vault: changed.alice.vault,
      passphrase: 'a passphrase from elsewhere',
      kdf: FAST_KDF,
    });
    expect(await confirmSession(changed.backOnline, { keepWrapper: false })).toBe(
      'passphrase-changed',
    );
    expect((await keptUnlock(changed.content).vault())?.version).toBe(1);
  });

  it('keeps its wrapper when the vault was replaced elsewhere, as after a rotation', async () => {
    const { alice, opened, content } = await keptDevice();
    const id = alice.vault.identity.public.id;
    const rotated = createRotatedVault({
      accountId: AccountId.parse(alice.id),
      identity: generateIdentity({ kind: 'human', id, keyVersion: 2 }),
      retired: [alice.vault.identity],
      passphrase: 'a passphrase from elsewhere',
      kdf: FAST_KDF,
    });
    const elsewhere: ClientContext = {
      ...opened,
      api: createApiClient({
        fetch: (url, init) =>
          new URL(url, 'http://app').pathname === vaultRoutes.getVault.path
            ? Promise.resolve(Response.json({ wrapper: rotated.wrapper, version: 2 }))
            : alice.browser.fetch(url, init),
      }),
    };
    await keepWrapper(content, await alice.api.call(vaultRoutes.getVault));
    expect(await confirmSession(elsewhere)).toBe('passphrase-changed');
    // Kept until the person says whether they replaced their keys, and unlocks.
    expect((await keptUnlock(content).vault())?.version).toBe(1);
  });

  // As after someone replaced their keys with a later app (section 4.6).
  it('asks to update for a vault in a format this version doesn’t unlock, keeping its wrapper', async () => {
    const { alice, opened, content } = await keptDevice();
    const newer: ClientContext = {
      ...opened,
      api: createApiClient({
        fetch: (url, init) =>
          new URL(url, 'http://app').pathname === vaultRoutes.getVault.path
            ? Promise.resolve(
                Response.json({ wrapper: { format: 3, accountId: alice.id }, version: 2 }),
              )
            : alice.browser.fetch(url, init),
      }),
    };
    // What the device kept at its last online unlock.
    await keepWrapper(content, await alice.api.call(vaultRoutes.getVault));
    expect(await confirmSession(newer)).toBe('update-app');
    expect((await keptUnlock(content).vault())?.version).toBe(1);
  });
});

describe('what the device kept and can’t be read after the keys were replaced (#1613)', () => {
  it('is given up by the server’s time, whatever the device’s clock says', async () => {
    const alice = await personWithVault(t);
    const { id, keyVersion } = alice.vault.identity.public;
    // The key before this one, which the device kept its changes under.
    const earlier = generateIdentity({ kind: 'human', id, keyVersion });
    const content = memoryKeptStore();
    const { installationId } = alice.ctx;
    const before = await keptOperations.KeptContent.open(content, {
      identity: earlier,
      installationId,
    });
    const spaceId = newId(SpaceId);
    for (const name of ['One', 'Another']) {
      await before.queue.newFolder({ spaceId, parentId: null, metadata: newFolderMetadata(name) });
    }
    const [lost] = await content.queue.list();
    const read = content.queue.read.bind(content.queue);
    content.queue.read = async (name) => {
      if (name === lost!.name) throw new Error('Input/output error');
      return read(name);
    };
    /** Whether a session keeps things here, the server's time `hours` on, or not said. */
    const keeps = async (hours: number | null) => {
      const api = createApiClient({
        fetch: async (url, init) => {
          const res = await alice.browser.fetch(url, init);
          if (new URL(url, 'http://app').pathname !== systemRoutes.installation.path) return res;
          const { now, ...told } = (await res.json()) as { now: string };
          const later = hours !== null && Date.parse(now) + hours * 60 * 60 * 1000;
          return Response.json({ ...told, ...(later && { now: new Date(later).toISOString() }) });
        },
      });
      const vault = { ...alice.vault, retired: [earlier] };
      const ctx = await openSession(api, vault, { content });
      return ctx.keptContent !== undefined;
    };
    expect(await keeps(0)).toBe(false);
    expect(await keeps(2)).toBe(false);
    // An older server doesn't say its time: nothing is given up, nor forgotten.
    expect(await keeps(null)).toBe(false);
    expect(await keeps(25)).toBe(true);
  });
});
