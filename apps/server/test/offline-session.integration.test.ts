import {
  accountSettings,
  changeVaultPassphrase,
  confirmSession,
  createApiClient,
  createRotatedVault,
  generateIdentity,
  IdentityId,
  inlineVaultCrypto,
  keepWrapper,
  KeptMarks,
  keptUnlock,
  keyHash,
  memoryKeptStore,
  newId,
  openKeptSession,
  openSession,
  PageId,
  saveContacts,
  SpaceId,
  type ClientContext,
  type ContactsChange,
  type KeptFile,
} from '@wikistow/client';
import { directoryEntry, FAST_KDF } from '@wikistow/client/testing';
import { AccountId, contactsRoutes, systemRoutes, vaultRoutes } from '@wikistow/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';
import { personWithVault, rejection } from './support/content.ts';
import { createTestApp, type TestApp } from './support/harness.ts';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.drop());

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
    expect(await confirmSession(backOnline)).toBe('confirmed');
    expect(backOnline.unconfirmed).toBeUndefined();
    expect(backOnline.trust.check(fernAgain.public).kind).toBe('pinned');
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
