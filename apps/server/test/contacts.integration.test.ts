import {
  ACCOUNT_SETTINGS_NAMESPACE,
  accountSettings,
  createApiClient,
  generateIdentity,
  IdentityId,
  keyHash,
  memoryKeptStore,
  newContactsPayloads,
  newId,
  openSession,
  PageId,
  pluginOperations,
  saveContacts,
  sealContacts,
  SpaceId,
  type ContactsChange,
  type PublicIdentity,
} from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { directoryEntry } from '@wikistow/client/testing';
import { contactsRoutes } from '@wikistow/contracts';
import { schema } from '@wikistow/server';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';
import { personWithVault, rejection } from './support/content.ts';
import { createTestApp, type TestApp } from './support/harness.ts';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.drop());

type Person = Awaited<ReturnType<typeof personWithVault>>;

/** Accepting an owner of a made-up space: a change two devices might each make. */
const acceptIn = (spaceId: SpaceId): ContactsChange => {
  const owner = generateIdentity({ kind: 'human', id: newId(IdentityId) }).public;
  return { kind: 'accept-owner', spaceId, owner: { id: owner.id, keyHash: keyHash(owner) } };
};

const rowsOf = (person: Person) =>
  t.db
    .select()
    .from(schema.contactsRecords)
    .where(eq(schema.contactsRecords.accountId, person.id))
    .orderBy(schema.contactsRecords.version);

describe('the contacts record', () => {
  it('takes account settings from two devices, once each though an answer was lost', async () => {
    const alice = await personWithVault(t);
    let lose = true;
    const losing = createApiClient({
      fetch: async (url, init) => {
        const answer = await alice.browser.fetch(url, init);
        if (init.method !== 'PUT' || !lose) return answer;
        lose = false;
        throw new TypeError('The connection went');
      },
    });
    const phone = await openSession(losing, alice.vault, { content: memoryKeptStore() });
    const laptop = await openSession(alice.api, alice.vault, { content: memoryKeptStore() });
    const page = { kind: 'page', id: newId(PageId), spaceId: newId(SpaceId) } as const;
    const other = { kind: 'page', id: newId(PageId), spaceId: newId(SpaceId) } as const;
    await accountSettings(phone).change({ kind: 'favourite-add', favourite: page });
    expect(await accountSettings(phone).send()).toBe('offline');
    // It landed: the laptop's own goes on top of it, and then the laptop takes it out.
    await accountSettings(laptop).change({ kind: 'favourite-add', favourite: other });
    expect(await accountSettings(laptop).send()).toBe('sent');
    expect(accountSettings(laptop).get().favourites).toEqual([page, other]);
    await accountSettings(laptop).change({ kind: 'favourite-remove', id: page.id });
    expect(await accountSettings(laptop).send()).toBe('sent');
    expect(await accountSettings(phone).send()).toBe('sent');
    expect(accountSettings(phone).get()).toMatchObject({ favourites: [other], waiting: false });
    const rows = await rowsOf(alice);
    expect(rows.map((row) => row.version)).toEqual([1, 2, 3]);
    // The server has no word of what was starred.
    expect(JSON.stringify(rows)).not.toContain(page.id);
    expect(JSON.stringify(rows)).not.toContain(ACCOUNT_SETTINGS_NAMESPACE);
  });

  it('is replaced by compare-and-swap, keeping what another device wrote meanwhile', async () => {
    const alice = await personWithVault(t);
    // A second device, opened before the first writes anything.
    const phone = await openSession(alice.api, alice.vault);
    const [one, two] = [newId(SpaceId), newId(SpaceId)];
    await saveContacts(alice.ctx, [acceptIn(one)]);
    expect(alice.ctx.contacts.book.record?.version).toBe(1);
    // The phone still holds no record, loses the race, and re-applies its change.
    await saveContacts(phone, [acceptIn(two)]);
    expect(phone.contacts.book.record?.version).toBe(2);
    const spaces = (ctx: typeof phone) =>
      ctx.contacts.book.payloads.shared.spaceOwners.map((entry) => entry.spaceId).sort();
    expect(spaces(phone)).toEqual([one, two].sort());
    // A new session reads what both wrote.
    expect(spaces(await openSession(alice.api, alice.vault))).toEqual([one, two].sort());
    // A device behind version 1 gets the chain from there.
    const { chain } = await alice.api.call(contactsRoutes.getContacts, { query: { after: 1 } });
    expect(chain.map((signed) => signed.record.version)).toEqual([2]);
  });

  it('keeps the keys a person pinned for their next session', async () => {
    const alice = await personWithVault(t);
    const bob = await personWithVault(t);
    const fresh = await openSession(alice.api, alice.vault);
    expect(fresh.trust.check(bob.vault.identity.public).kind).toBe('unknown');
    alice.ctx.trust.use(directoryEntry(bob.vault.identity.public, 'Bob'));
    await saveContacts(alice.ctx);
    const later = await openSession(alice.api, alice.vault);
    expect(later.trust.check(bob.vault.identity.public).kind).toBe('pinned');
    expect(later.contacts.book.payloads.private.labels.map((label) => label.name)).toEqual(['Bob']);
  });

  it('takes back a declined key once another device confirmed it (#1461)', async () => {
    const alice = await personWithVault(t);
    const id = newId(IdentityId);
    const [old, next] = [1, 2].map(
      (keyVersion) => generateIdentity({ kind: 'human', id, keyVersion }).public,
    ) as [PublicIdentity, PublicIdentity];
    alice.ctx.trust.use(directoryEntry(old, 'Fern'));
    alice.ctx.trust.declineKey(next);
    await saveContacts(alice.ctx);
    const phone = await openSession(alice.api, alice.vault);
    phone.trust.confirmKey(directoryEntry(next, 'Fern'));
    await saveContacts(phone);
    // Her next write merges the phone's record.
    await saveContacts(alice.ctx, [acceptIn(newId(SpaceId))]);
    expect(alice.ctx.trust.check(next).kind).toBe('pinned');
    expect(alice.ctx.trust.opensNoMore(id, 2, keyHash(next))).toBe(false);
  });

  it('never takes a decline back for a key another device only saw first (#1461)', async () => {
    const alice = await personWithVault(t);
    const phone = await openSession(alice.api, alice.vault);
    const fern = generateIdentity({ kind: 'human', id: newId(IdentityId) }).public;
    phone.trust.use(directoryEntry(fern, 'Fern'));
    alice.ctx.trust.declineKey(fern);
    await saveContacts(alice.ctx);
    // The phone's pin gives way: sealing to that key stops, and the decline stays.
    await expect(saveContacts(phone, [], { sealTo: [fern] })).rejects.toMatchObject({
      code: 'identity-key-changed',
    });
    expect(phone.trust.check(fern).kind).toBe('removed');
    expect(phone.contacts.pending).toEqual([]);
    await saveContacts(alice.ctx, [acceptIn(newId(SpaceId))]);
    expect(alice.ctx.trust.check(fern).kind).toBe('removed');
  });

  it('keeps a decline waiting beside a pin that gave way, when its write then fails (#1461)', async () => {
    const alice = await personWithVault(t);
    const phone = await openSession(alice.api, alice.vault);
    const [fern, gus] = [1, 2].map(
      () => generateIdentity({ kind: 'human', id: newId(IdentityId) }).public,
    ) as [PublicIdentity, PublicIdentity];
    const otherFern = generateIdentity({ kind: 'human', id: fern.id }).public;
    alice.ctx.trust.use(directoryEntry(fern, 'Fern'));
    await saveContacts(alice.ctx);
    // The phone saw Fern at another key, and declined Gus's; its second try gets no further.
    phone.trust.use(directoryEntry(otherFern, 'Fern'));
    phone.trust.declineKey(gus);
    let puts = 0;
    const failing = {
      ...phone,
      api: {
        ...phone.api,
        call: (...args: Parameters<typeof phone.api.call>) =>
          args[0] === contactsRoutes.putContacts && ++puts > 1
            ? Promise.reject(new ApiError(429, 'rate-limited', 'Slow down'))
            : phone.api.call(...args),
      },
    } as typeof phone;
    await expect(saveContacts(failing)).rejects.toMatchObject({ status: 429 });
    expect(phone.trust.check(otherFern).kind).toBe('changed');
    expect(phone.trust.check(gus).kind).toBe('removed');
    expect(phone.contacts.pending).toMatchObject([{ kind: 'decline-key' }]);
  });

  it('queues changes again when a write fails', async () => {
    const alice = await personWithVault(t);
    const accepted = newId(SpaceId);
    const change = acceptIn(accepted);
    const offline = {
      ...alice.ctx,
      api: { ...alice.ctx.api, call: () => Promise.reject(new Error('offline')) },
    } as typeof alice.ctx;
    await expect(saveContacts(offline, [change])).rejects.toThrow('offline');
    expect(alice.ctx.contacts.pending).toEqual([change]);
    await saveContacts(alice.ctx);
    expect(alice.ctx.contacts.pending).toEqual([]);
    const { shared } = (await openSession(alice.api, alice.vault)).contacts.book.payloads;
    expect(shared.spaceOwners.map((entry) => entry.spaceId)).toContain(accepted);
  });

  it('doesn’t make a plugin change that failed later, with the next write (#1386)', async () => {
    const alice = await personWithVault(t);
    const bob = await personWithVault(t);
    const hash = 'a'.repeat(64);
    for (const id of ['dusk', 'tally']) {
      await pluginOperations.approvePlugin(alice.ctx, { id, hash, access: [] });
    }
    // The next write of her record is refused once, as with too many requests.
    let refusals = 1;
    const busy = {
      ...alice.ctx,
      api: {
        ...alice.ctx.api,
        call: (...args: Parameters<typeof alice.api.call>) =>
          args[0] === contactsRoutes.putContacts && refusals-- > 0
            ? Promise.reject(new ApiError(429, 'rate-limited', 'Slow down'))
            : alice.ctx.api.call(...args),
      },
    } as typeof alice.ctx;
    // A key pinned meanwhile goes in the same write, and does wait for the next.
    alice.ctx.trust.use(directoryEntry(bob.vault.identity.public, 'Bob'));
    // The write after it was asked for already, so nothing of the first may be left to it.
    const removing = pluginOperations.removePlugin(busy, 'dusk');
    const turningOff = pluginOperations.setPluginEnabled(busy, 'tally', false);
    await expect(removing).rejects.toMatchObject({ status: 429 });
    await turningOff;

    expect(alice.ctx.contacts.pending).toEqual([]);
    const later = await openSession(alice.api, alice.vault);
    expect(
      pluginOperations.listPluginApprovals(later).map(({ id, enabled }) => ({ id, enabled })),
    ).toEqual([
      { id: 'dusk', enabled: true },
      { id: 'tally', enabled: false },
    ]);
    expect(later.trust.check(bob.vault.identity.public).kind).toBe('pinned');
  });

  it('is refused when someone else signs it, or it doesn’t follow the current one', async () => {
    const alice = await personWithVault(t);
    await saveContacts(alice.ctx, [acceptIn(newId(SpaceId))]);
    const { record } = await alice.api.call(contactsRoutes.getContacts, { query: {} });
    if (!record) throw new Error('expected a record');
    const put = (body: { expectedVersion: number; record: unknown }) =>
      rejection(alice.api.call(contactsRoutes.putContacts, { body: body as never }));
    const flipped = record.signature.replace(/^./, (c) => (c === 'A' ? 'B' : 'A'));
    const next = { ...record, record: { ...record.record, version: 2 } };
    expect(await put({ expectedVersion: 1, record: { ...next, signature: flipped } })).toBe(
      'contacts-invalid',
    );
    // Signed by Alice, but following a version that was never stored.
    const unchained = sealContacts({
      owner: alice.vault.identity,
      installationId: alice.ctx.installationId,
      previous: { ...record.record, payloadHash: 'A'.repeat(43) },
      ...newContactsPayloads(),
    });
    expect(await put({ expectedVersion: 1, record: unchained })).toBe('contacts-invalid');
    expect((await rowsOf(alice)).map((row) => row.version)).toEqual([1]);
  });
});
