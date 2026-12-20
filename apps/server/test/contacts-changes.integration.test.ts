// The contacts changes stream (`routes/contacts-changes.ts`), and a session
// reading a newer record from it (`readNewerContacts`, `watchContacts`): as
// the phone hears a plugin turned off on another device (#1442).
import {
  generateIdentity,
  IdentityId,
  keyHash,
  newId,
  openSession,
  pluginOperations,
  readNewerContacts,
  saveContacts,
  SpaceId,
  watchContacts,
  watchContactsChanges,
} from '@wikistow/client';
import { directoryEntry } from '@wikistow/client/testing';
import { listenForTreeChanges } from '@wikistow/server';
import { afterAll, beforeAll, expect, it } from 'vite-plus/test';
import { personWithVault } from './support/content.ts';
import { createTestApp, type TestApp } from './support/harness.ts';

let t: TestApp;
let listening: Awaited<ReturnType<typeof listenForTreeChanges>>;
beforeAll(async () => {
  t = await createTestApp();
  listening = await listenForTreeChanges(t.config.databaseUrl, t.treeChanges.changed, {
    onContacts: t.contactsChanges.changed,
  });
});
afterAll(async () => {
  t.treeChanges.close();
  t.contactsChanges.close();
  await listening.close();
  await t.drop();
});

const SOON = { timeout: 5_000 };

type Person = Awaited<ReturnType<typeof personWithVault>>;

const PLUGIN = 'dusk';
const HASH = 'a'.repeat(64);

// How many times `person`'s stream told of a change, its first opening
// included, once it is open.
async function hearing(person: Person, signal: AbortSignal) {
  const heard = { count: 0 };
  const { promise: open, resolve } = Promise.withResolvers<void>();
  void watchContactsChanges({
    fetch: async (url, init) => {
      const response = await person.browser.fetch(url, init);
      if (response.ok) resolve();
      return response;
    },
    signal,
    onChange: () => heard.count++,
  });
  await open;
  return heard;
}

it('tells each of the person’s streams that their record changed, and nobody else', async () => {
  const alice = await personWithVault(t);
  const bob = await personWithVault(t);
  const stop = new AbortController();
  try {
    const [byAlice, byBob] = await Promise.all([
      hearing(alice, stop.signal),
      hearing(bob, stop.signal),
    ]);
    // The first opening counts: what was written before it went unheard.
    await expect.poll(() => byAlice.count, SOON).toBe(1);
    await expect.poll(() => byBob.count, SOON).toBe(1);
    // Another of Alice's devices installs a plugin.
    const laptop = await openSession(alice.api, alice.vault);
    await pluginOperations.approvePlugin(laptop, { id: PLUGIN, hash: HASH, access: [] });
    await expect.poll(() => byAlice.count, SOON).toBe(2);
    // Bob's stream hears nothing of it; his own write he hears of.
    await saveContacts(bob.ctx, [
      {
        kind: 'accept-owner',
        spaceId: newId(SpaceId),
        owner: (() => {
          const owner = generateIdentity({ kind: 'human', id: newId(IdentityId) }).public;
          return { id: owner.id, keyHash: keyHash(owner) };
        })(),
      },
    ]);
    await expect.poll(() => byBob.count, SOON).toBe(2);
    expect(byAlice.count).toBe(2);
  } finally {
    stop.abort();
  }
});

it('tells every open stream when changes may have gone unheard', async () => {
  const alice = await personWithVault(t);
  const bob = await personWithVault(t);
  const stop = new AbortController();
  try {
    const [byAlice, byBob] = await Promise.all([
      hearing(alice, stop.signal),
      hearing(bob, stop.signal),
    ]);
    await expect.poll(() => byAlice.count + byBob.count, SOON).toBe(2);
    // As when the database listener listens again after its connection dropped.
    t.contactsChanges.missed();
    await expect.poll(() => byAlice.count, SOON).toBe(2);
    await expect.poll(() => byBob.count, SOON).toBe(2);
  } finally {
    stop.abort();
  }
});

it('reads a newer record written on another device, without the session taking it', async () => {
  const alice = await personWithVault(t);
  const phone = await openSession(alice.api, alice.vault);
  const laptop = await openSession(alice.api, alice.vault);
  let told = 0;
  const stop = watchContacts(phone, () => told++);
  try {
    // Nothing newer: nothing.
    expect(await readNewerContacts(phone)).toBeNull();
    // The laptop installs a plugin, then turns it off, and pins Bob.
    await pluginOperations.approvePlugin(laptop, { id: PLUGIN, hash: HASH, access: [] });
    await pluginOperations.setPluginEnabled(laptop, PLUGIN, false);
    const bob = generateIdentity({ kind: 'human', id: newId(IdentityId) }).public;
    laptop.trust.use(directoryEntry(bob, 'Bob'));
    await saveContacts(laptop);
    const before = phone.contacts.book.mark;
    const newer = await readNewerContacts(phone);
    expect(newer?.mark).toEqual(laptop.contacts.book.mark);
    expect(
      pluginOperations.listPluginApprovals({
        ...phone,
        contacts: { ...phone.contacts, book: newer! },
      }),
    ).toMatchObject([{ id: PLUGIN, hash: HASH, enabled: false }]);
    // The session holds what it held: its record, pins, and nobody told.
    expect(phone.contacts.book.mark).toEqual(before);
    expect(phone.trust.check(bob).kind).toBe('unknown');
    expect(told).toBe(0);
    // Its next write merges it, and is told.
    await pluginOperations.approvePlugin(phone, { id: 'other', hash: HASH, access: [] });
    expect(told).toBe(1);
    expect(await readNewerContacts(phone)).toBeNull();
  } finally {
    stop();
  }
});

it('tells of a newer record a write of its own merged, and of its own writes', async () => {
  const alice = await personWithVault(t);
  const phone = await openSession(alice.api, alice.vault);
  const laptop = await openSession(alice.api, alice.vault);
  let told = 0;
  const stop = watchContacts(phone, () => told++);
  try {
    await pluginOperations.approvePlugin(laptop, { id: PLUGIN, hash: HASH, access: [] });
    // The phone's write loses the race, merges the laptop's approval, and is told once.
    await pluginOperations.approvePlugin(phone, { id: 'other', hash: HASH, access: [] });
    expect(told).toBe(1);
    expect(
      pluginOperations
        .listPluginApprovals(phone)
        .map(({ id }) => id)
        .sort(),
    ).toEqual([PLUGIN, 'other'].sort());
    // A listener stopped hears no more.
    stop();
    await pluginOperations.setPluginEnabled(phone, PLUGIN, false);
    expect(told).toBe(1);
  } finally {
    stop();
  }
});
