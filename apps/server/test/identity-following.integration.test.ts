// Following a rotation (protocol sections 4.6 and 8.4, #327, PR 3): the
// rotated person opens what was sealed to their earlier key, their contacts'
// apps and agents follow the chain to the new key, and a contact can decline.
import {
  ApiError,
  followOperations as follow,
  generateIdentity,
  groupOperations as groups,
  inlineVaultCrypto,
  keyHash,
  lookupPeople,
  memoryKeptStore,
  newPayload,
  openAgentSession,
  openSession,
  ownerOperations,
  pageOperations as pages,
  replaceKeysOperations as replaceKeys,
  rotatedShareOperations as rotated,
  saveContacts,
  sharingOperations as sharing,
  signIdentityRotation,
  spaceKeys,
  spaceOperations,
  type ClientContext,
} from '@wikistow/client';

import { FAST_KDF } from '@wikistow/client/testing';
import { contactsRoutes, identityRoutes, type RouteDef, type SpaceId } from '@wikistow/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';
import { asAgent, enrolledAgent } from './support/agents.ts';
import { draftOf, personWithVault, rejection } from './support/content.ts';
import { makeGroup } from './support/groups.ts';
import { createTestApp, type TestApp } from './support/harness.ts';
import { find, library, shareFolder, type Person } from './support/sharing.ts';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp({ identityRotation: true });
});
afterAll(() => t.drop());

/** A person with a space, and so a contacts record. */
async function personWithLibrary() {
  const person = await personWithVault(t);
  const lib = await library(person);
  await saveContacts(person.ctx);
  return { person, lib };
}

/** Replace `person`'s keys, keeping `keep`, and open a session at the new key. */
async function rotate(person: Person, keep: readonly string[] = []) {
  const prepared = await replaceKeys.prepareRotation(person.ctx, {
    vault: person.vault,
    crypto: inlineVaultCrypto,
    passphrase: 'a brand new vault passphrase',
    kdf: FAST_KDF,
    keep,
  });
  await replaceKeys.sendRotation(person.api, prepared);
  const ctx = await openSession(person.api, prepared.vault);
  return {
    ctx,
    vault: prepared.vault,
    old: person.vault.identity.public,
    next: prepared.vault.identity.public,
  };
}

/** `ctx` with the answers of `route` changed by `change`, as a lying server would. */
function answering(ctx: ClientContext, route: RouteDef, change: (answer: unknown) => unknown) {
  const send = ctx.api.call as unknown as (r: RouteDef, input: unknown) => Promise<unknown>;
  const call = (async (r: RouteDef, input: unknown) => {
    const answer = await send(r, input);
    return r === route ? change(answer) : answer;
  }) as ClientContext['api']['call'];
  return { ...ctx, api: { ...ctx.api, call } };
}

describe('the rotated person', () => {
  it('opens what was sealed to their earlier key, and writes nothing under a version sealed to it', async () => {
    const { person: alice, lib } = await personWithLibrary();
    const { person: bob, lib: theirs } = await personWithLibrary();
    await shareFolder(bob.ctx, {
      spaceId: theirs.spaceId,
      rootId: theirs.shared,
      people: [{ person: await find(bob, alice), role: 'editor', canPublish: false }],
    });
    // What Alice wrote in Bob's share, at her old key.
    await pages.editDraft(alice.ctx, theirs.page, { markdown: 'Alice, before' });

    const { ctx } = await rotate(alice);
    // Her own pages, sealed to her old key.
    expect(await draftOf(ctx, lib.beside)).toMatchObject({ payload: { markdown: '' } });
    expect(await draftOf(ctx, lib.page)).toMatchObject({ payload: { markdown: 'draft words' } });
    // Bob's share, whose keys were sealed to her old key.
    expect(await draftOf(ctx, theirs.page)).toMatchObject({
      payload: { markdown: 'Alice, before' },
    });
    // Those keys only open: she waits for Bob to give her the share at her new key.
    expect(
      await rejection(pages.editDraft(ctx, theirs.page, { markdown: 'under the old keys' })),
    ).toMatch(/missing-key|key-version/);
    // In her own space she writes on, at her new key.
    await pages.editDraft(ctx, lib.beside, { markdown: 'Alice, after' });
    expect(await draftOf(ctx, lib.beside)).toMatchObject({ payload: { markdown: 'Alice, after' } });
  });
});

describe('agents and the history routes', () => {
  it('lets an agent read its own person’s chain, and the people it may look up only', async () => {
    const { person: alice } = await personWithLibrary();
    const agent = await enrolledAgent(t, alice);
    await saveContacts(alice.ctx);
    const { person: carol } = await personWithLibrary();
    const id = alice.vault.identity.public.id;
    const mine = await asAgent(t, agent.token, `/api/identities/${id}/rotations`);
    expect(mine.status).toBe(200);
    expect((await asAgent(t, agent.token, `/api/identities/${id}/versions/1`)).status).toBe(200);
    // Carol wrote nothing it can read.
    const other = carol.vault.identity.public.id;
    for (const path of [
      `/api/identities/${other}/rotations`,
      `/api/identities/${other}/versions/1`,
    ]) {
      expect((await asAgent(t, agent.token, path)).status).toBe(404);
    }
  });

  it('lets an agent read the chain of a person whose agent wrote what it reads', async () => {
    // Carol shares a folder with Alice and with Bob; only Alice's agent writes there.
    const { person: carol, lib } = await personWithLibrary();
    const { person: alice } = await personWithLibrary();
    const { person: bob } = await personWithLibrary();
    await shareFolder(carol.ctx, {
      spaceId: lib.spaceId,
      rootId: lib.shared,
      people: [
        { person: await find(carol, alice), role: 'editor', canPublish: false },
        { person: await find(carol, bob), role: 'reader', canPublish: false },
      ],
    });
    const pick = { spaceId: lib.spaceId, folderId: lib.shared, canPublish: false };
    const writer = await enrolledAgent(t, alice, { picks: [{ ...pick, role: 'editor' }] });
    await pages.editDraft(writer.ctx, lib.page, { markdown: 'by Alice’s agent' });
    const reader = await enrolledAgent(t, bob, { picks: [{ ...pick, role: 'reader' }] });
    const id = alice.vault.identity.public.id;
    expect((await asAgent(t, reader.token, `/api/identities/${id}/versions/1`)).status).toBe(200);
  });
});

describe('a contact', () => {
  /** Bob, who shared with Alice, so pinned her; then Alice replaces her keys. */
  async function rotatedContact() {
    const { person: alice, lib } = await personWithLibrary();
    const { person: bob, lib: theirs } = await personWithLibrary();
    await shareFolder(bob.ctx, {
      spaceId: theirs.spaceId,
      rootId: theirs.shared,
      people: [{ person: await find(bob, alice), role: 'editor', canPublish: false }],
    });
    await pages.editDraft(alice.ctx, theirs.page, { markdown: 'Alice, before' });
    const rotated = await rotate(alice);
    return { alice, bob, lib, theirs, ...rotated };
  }

  it('follows a valid chain: the pin moves, unchecked, with a notice, and the old key opens only', async () => {
    const { alice, bob, theirs, old, next } = await rotatedContact();
    const id = old.id;
    expect(bob.ctx.trust.check(next).kind).toBe('changed');

    // Lookups side by side follow once, in one contacts write.
    const version = bob.ctx.contacts.book.record?.version ?? 0;
    await Promise.all([1, 2, 3, 4].map(() => lookupPeople(bob.ctx, [id])));
    expect(bob.ctx.contacts.book.record?.version).toBe(version + 1);
    expect(bob.ctx.trust.check(next)).toEqual({ kind: 'pinned', identity: next });
    // Stored, unchecked, by a confirmed write.
    const pin = bob.ctx.contacts.book.payloads.shared.contacts.find((c) => c.identity.id === id);
    expect(pin).toMatchObject({ identity: next, method: 'first-seen' });
    const label = bob.ctx.contacts.book.payloads.private.labels.find((l) => l.id === id);
    expect(label?.keyHash).toBe(keyHash(next));
    // The notice, with the key it came from, until Bob has seen it.
    const [notice] = follow.unseenFollows(bob.ctx);
    expect(notice?.from.identity).toEqual(old);
    expect(notice?.to).toMatchObject({ id, keyHash: keyHash(next) });
    // Both keys, for the contact's details.
    expect(bob.ctx.trust.earlierKeys(id)).toEqual([old]);
    // What Alice wrote before still opens, by her earlier key.
    expect(await draftOf(bob.ctx, theirs.page)).toMatchObject({
      payload: { markdown: 'Alice, before' },
    });
    // Another device of Bob's sees the follow in the record.
    const elsewhere = await openSession(bob.api, bob.vault);
    expect(elsewhere.trust.check(next).kind).toBe('pinned');
    expect(follow.unseenFollows(elsewhere)).toHaveLength(1);
    if (!notice) throw new Error('expected a notice');
    await follow.seeFollow(elsewhere, notice);
    expect(follow.unseenFollows(elsewhere)).toEqual([]);
    // Seen, it still names the key it came from, for details and a decline.
    expect(follow.followsOf(elsewhere)).toMatchObject([{ from: { identity: old }, seen: true }]);
    expect(alice.vault.identity.public).toEqual(old);
  });

  it('writes nothing more under a version the old key sealed, even one opened before it followed', async () => {
    const { person: alice, lib } = await personWithLibrary();
    const { person: bob } = await personWithLibrary();
    await shareFolder(alice.ctx, {
      spaceId: lib.spaceId,
      rootId: lib.shared,
      people: [{ person: await find(alice, bob), role: 'editor', canPublish: false }],
    });
    // Bob writes under Alice's version 1 while she is at her old key.
    await pages.editDraft(bob.ctx, lib.page, { markdown: 'Bob, before' });
    const { old } = await rotate(alice);
    await lookupPeople(bob.ctx, [old.id]);
    expect(await rejection(pages.editDraft(bob.ctx, lib.page, { markdown: 'Bob, after' }))).toMatch(
      /missing-key|key-version/,
    );
    // Reading goes on.
    expect(await draftOf(bob.ctx, lib.page)).toMatchObject({
      payload: { markdown: 'Bob, before' },
    });
    // Declining puts back a pin that only opens: still nothing written there.
    const [notice] = follow.unseenFollows(bob.ctx);
    if (!notice) throw new Error('expected a notice');
    await follow.declineFollow(bob.ctx, notice);
    expect(
      await rejection(pages.editDraft(bob.ctx, lib.page, { markdown: 'Bob, declined' })),
    ).toMatch(/missing-key|key-version/);
  });

  it('declines when the server stops serving the chain it followed', async () => {
    const { bob, old, next } = await rotatedContact();
    await lookupPeople(bob.ctx, [old.id]);
    const [notice] = follow.unseenFollows(bob.ctx);
    if (!notice) throw new Error('expected a notice');
    const withheld = answering(bob.ctx, identityRoutes.rotations, () => {
      throw new ApiError(404, 'not-found', 'Not found');
    });
    await follow.declineFollow(withheld, notice);
    expect(bob.ctx.trust.check(next).kind).toBe('removed');
    expect(
      bob.ctx.contacts.book.payloads.shared.contacts.find((c) => c.identity.id === old.id),
    ).toMatchObject({ identity: old });
  });

  it('takes a chain that doesn’t check out, or a fork, as a key change', async () => {
    const { alice, bob, old, next } = await rotatedContact();
    // The server withholds the statement.
    const withheld = answering(bob.ctx, identityRoutes.rotations, (answer) => ({
      ...(answer as object),
      rotations: [],
    }));
    await lookupPeople(withheld, [old.id]);
    expect(bob.ctx.trust.check(next).kind).toBe('changed');
    // Two statements for one key version, both signed with the old key: a fork.
    const other = signIdentityRotation({
      installationId: bob.ctx.installationId,
      from: alice.vault.identity,
      to: generateIdentity({ kind: 'human', id: old.id, keyVersion: 2 }),
      contacts: null,
    });
    const forked = answering(bob.ctx, identityRoutes.rotations, (answer) => {
      const { rotations } = answer as { rotations: Record<string, unknown>[] };
      return { ...(answer as object), rotations: [...rotations, other] };
    });
    await lookupPeople(forked, [old.id]);
    expect(bob.ctx.trust.check(next).kind).toBe('changed');
    expect(follow.unseenFollows(bob.ctx)).toEqual([]);
  });

  it('declines: the pin goes back, nothing is sealed to either key, and no device follows again', async () => {
    const { bob, old, next } = await rotatedContact();
    const before = bob.ctx.contacts.book.payloads.shared.contacts.find(
      (c) => c.identity.id === old.id,
    );
    await lookupPeople(bob.ctx, [old.id]);
    const [notice] = follow.unseenFollows(bob.ctx);
    if (!notice) throw new Error('expected a notice');

    await follow.declineFollow(bob.ctx, notice);
    const { shared, private: own } = bob.ctx.contacts.book.payloads;
    expect(shared.contacts.find((c) => c.identity.id === old.id)).toEqual(before);
    expect(shared.removed.map((r) => r.keyHash)).toContain(keyHash(next));
    expect(shared.extensions['wikistow.declined']).toEqual({
      format: 1,
      entries: [{ id: old.id, keyHash: keyHash(old) }],
    });
    expect(own.labels.find((l) => l.id === old.id)?.keyHash).toBe(keyHash(old));
    expect(follow.unseenFollows(bob.ctx)).toEqual([]);
    // Neither key is sealed to.
    expect(bob.ctx.trust.check(old).kind).toBe('removed');
    expect(bob.ctx.trust.check(next).kind).toBe('removed');

    // Another device reads the decline and follows nothing.
    const elsewhere = await openSession(bob.api, bob.vault);
    await lookupPeople(elsewhere, [old.id]);
    expect(elsewhere.trust.check(next).kind).toBe('removed');
    expect(follow.unseenFollows(elsewhere)).toEqual([]);
  });

  it('warns of spaces where an owner accepted the key it declined, naming them', async () => {
    const { alice, bob, old, next, ctx: aliceNow } = await rotatedContact();
    // Carol's space, which Bob is a member of; Carol adds Alice at her new key.
    const { person: carol, lib } = await personWithLibrary();
    await shareFolder(carol.ctx, {
      spaceId: lib.spaceId,
      rootId: lib.shared,
      people: [{ person: await find(carol, bob), role: 'reader', canPublish: false }],
    });
    await lookupPeople(bob.ctx, [old.id]);
    await lookupPeople(carol.ctx, [old.id]);
    const found = await find(carol, alice);
    expect(found.identity).toEqual(next);
    await ownerOperations.addCoOwner(carol.ctx, { spaceId: lib.spaceId, person: found });
    await spaceKeys(bob.ctx, lib.spaceId, { refresh: true });
    expect(
      bob.ctx.contacts.book.payloads.shared.spaceOwners
        .find((e) => e.spaceId === lib.spaceId)
        ?.owners.some((o) => o.keyHash === keyHash(next)),
    ).toBe(true);

    const [notice] = follow.unseenFollows(bob.ctx);
    if (!notice) throw new Error('expected a notice');
    // Said once the decline is saved, before its warnings are read (#1561).
    const asked: string[] = [];
    let saved: { asked: number; next: string } | undefined;
    const call = bob.ctx.api.call as (...args: unknown[]) => Promise<unknown>;
    const watching = (...args: unknown[]) => {
      asked.push((args[0] as { path: string }).path);
      return call(...args);
    };
    const watched = {
      ...bob.ctx,
      api: { ...bob.ctx.api, call: watching as unknown as typeof bob.ctx.api.call },
    };
    const spaces = await follow.declineFollow(watched, notice, {
      landed: () => {
        saved = { asked: asked.length, next: bob.ctx.trust.check(next).kind };
      },
    });
    expect(saved?.next).toBe('removed');
    // The save is the last thing asked before it, and every warning's read comes after.
    expect(asked[(saved?.asked ?? 0) - 1]).toBe(contactsRoutes.putContacts.path);
    expect(asked.length).toBeGreaterThan(saved?.asked ?? Infinity);
    expect(spaces).toEqual([
      {
        spaceId: lib.spaceId,
        addedBy: [carol.vault.identity.public.id],
        known: true,
        unchecked: false,
        owner: false,
        stillOwner: true,
      },
    ]);
    expect(aliceNow.identity.public).toEqual(next);
  });
});

describe('an agent', () => {
  it('follows its person’s chain from the key it pinned, and reads their record across it', async () => {
    const { person: alice } = await personWithLibrary();
    // Carol shares a folder with Alice, and Alice's agent picks it.
    const { person: carol, lib } = await personWithLibrary();
    await shareFolder(carol.ctx, {
      spaceId: lib.spaceId,
      rootId: lib.shared,
      people: [{ person: await find(carol, alice), role: 'editor', canPublish: false }],
    });
    const agent = await enrolledAgent(t, alice, {
      picks: [{ spaceId: lib.spaceId, folderId: lib.shared, role: 'editor', canPublish: false }],
    });
    // An agent Alice doesn't keep, which wrote there before.
    const dropped = await enrolledAgent(t, alice, {
      picks: [{ spaceId: lib.spaceId, folderId: lib.shared, role: 'editor', canPublish: false }],
    });
    await pages.editDraft(dropped.ctx, lib.page, { markdown: 'by the dropped agent' });
    await saveContacts(alice.ctx);
    // The agent's last session, before the rotation.
    const before = await openAgentSession(agent.api, {
      identity: agent.identity,
      person: alice.vault.identity.public,
      ...agent.kept,
    });
    const { old, next } = await rotate(alice, [agent.agentId]);

    const ctx = await openAgentSession(agent.api, {
      identity: agent.identity,
      person: old,
      mark: before.contacts.book.mark,
      ...agent.kept,
    });
    expect(ctx.agent?.person).toEqual(next);
    expect(ctx.agent?.followedFrom).toEqual(old);
    expect(ctx.contacts.book.record?.ownerKeyVersion).toBe(2);
    expect(ctx.trust.earlierKeys(old.id)).toEqual([old]);
    // What Alice sealed to it before, and what her dropped agent wrote, open.
    expect(await draftOf(ctx, lib.page)).toMatchObject({
      payload: { markdown: 'by the dropped agent' },
    });
    // So does it for Carol, once she follows Alice.
    await lookupPeople(carol.ctx, [old.id]);
    const fresh = await openSession(carol.api, carol.vault);
    expect(await draftOf(fresh, lib.page)).toMatchObject({
      payload: { markdown: 'by the dropped agent' },
    });

    // Once it holds the new key, there's nothing more to follow.
    const again = await openAgentSession(agent.api, {
      identity: agent.identity,
      person: next,
      mark: ctx.contacts.book.mark,
      ...agent.kept,
    });
    expect(again.agent?.followedFrom).toBeNull();
  });

  it('opens on a server from before following, which serves agents no history', async () => {
    const { person: alice } = await personWithLibrary();
    const agent = await enrolledAgent(t, alice);
    await saveContacts(alice.ctx);
    const send = agent.api.call as unknown as (r: RouteDef, input: unknown) => Promise<unknown>;
    const older = {
      ...agent.api,
      call: (async (r: RouteDef, input: unknown) => {
        if (r === identityRoutes.rotations) throw new ApiError(404, 'not-found', 'No such route');
        return send(r, input);
      }) as typeof agent.api.call,
    };
    const ctx = await openAgentSession(older, {
      identity: agent.identity,
      person: alice.vault.identity.public,
      ...agent.kept,
    });
    expect(ctx.agent?.followedFrom).toBeNull();
  });

  it('refuses a chain that doesn’t check out', async () => {
    const { person: alice } = await personWithLibrary();
    const agent = await enrolledAgent(t, alice);
    await saveContacts(alice.ctx);
    const { old } = await rotate(alice, [agent.agentId]);
    const send = agent.api.call as unknown as (r: RouteDef, input: unknown) => Promise<unknown>;
    const lying = {
      ...agent.api,
      call: (async (r: RouteDef, input: unknown) => {
        const answer = await send(r, input);
        return r === identityRoutes.rotations ? { ...(answer as object), rotations: [] } : answer;
      }) as typeof agent.api.call,
    };
    const opened = openAgentSession(lying, {
      identity: agent.identity,
      person: old,
      ...agent.kept,
    });
    expect(await rejection(opened)).toBe('identity-key-changed');
  });
});

const coOwner = async (owner: Person, other: Person, spaceId: SpaceId) => {
  await ownerOperations.addCoOwner(owner.ctx, { spaceId, person: await find(owner, other) });
  await confirmAdder(other.ctx, spaceId);
};

const confirmAdder = async (ctx: ClientContext, spaceId: SpaceId) => {
  const adder = await ownerOperations.ownerToConfirm(ctx, spaceId);
  if (!adder) throw new Error('expected the co-owner dialog');
  await ownerOperations.confirmOwner(ctx, { spaceId, adder });
};

// The connection drops for one request as the app follows someone's replaced
// keys, then returns (#1724): that says nothing of the keys.
describe('a follow that gets no answer', () => {
  /** `ctx` whose `nth` request to `route` gets none: before it goes, or, `landed`, after. */
  function dropping(ctx: ClientContext, route: RouteDef, { nth = 1, landed = false } = {}) {
    const send = ctx.api.call as unknown as (r: RouteDef, input: unknown) => Promise<unknown>;
    let asked = 0;
    const call = (async (r: RouteDef, input: unknown) => {
      if (r !== route || ++asked !== nth) return send(r, input);
      if (landed) await send(r, input);
      throw new ApiError(0, 'network', 'Dropped');
    }) as ClientContext['api']['call'];
    return { ctx: { ...ctx, api: { ...ctx.api, call } }, dropped: () => asked >= nth };
  }

  /** `person`'s next session, with a change to `page` queued offline on its draft now. */
  async function queued(person: Person, page: pages.PageRef) {
    const ctx = await openSession(person.api, person.vault, { content: memoryKeptStore() });
    const queue = ctx.keptContent!.queue;
    const { heads } = await pages.loadPage(ctx, page.pageId);
    await queue.saveDraft({
      page,
      basedOn: heads.draftHead!,
      region: null,
      payload: newPayload({ title: 'Plan', markdown: 'Typed offline' }),
      seen: null,
    });
    return { ctx, queue };
  }

  const drops = [
    { name: 'the chain', route: identityRoutes.rotations, landed: false },
    { name: 'the contacts write', route: contactsRoutes.putContacts, landed: false },
    { name: 'the contacts write’s answer', route: contactsRoutes.putContacts, landed: true },
  ];
  for (const { name, route, landed } of drops) {
    it(`leaves a queued change waiting where ${name} drops for an owner of the space`, async () => {
      const { person: alice, lib } = await personWithLibrary();
      const olive = await personWithVault(t);
      const carol = await personWithVault(t);
      await coOwner(alice, olive, lib.spaceId);
      await coOwner(alice, carol, lib.spaceId);
      await spaceKeys(olive.ctx, lib.spaceId, { refresh: true });
      const { old, next } = await rotate(alice);
      await lookupPeople(carol.ctx, [old.id]);
      await ownerOperations.addCoOwner(carol.ctx, {
        spaceId: lib.spaceId,
        person: await find(carol, alice),
      });

      const { ctx, queue } = await queued(olive, lib.beside);
      expect(ctx.trust.pinOf(old.id)?.identity).toEqual(old);
      const dropped = dropping(ctx, route, { landed });
      expect(await queue.send(dropped.ctx)).toBe('offline');
      expect(dropped.dropped()).toBe(true);
      expect(await queue.entries()).toMatchObject([{ kind: 'page', failure: null }]);
      // Connected again, it goes.
      expect(await queue.send(ctx)).toBe('sent');
      expect(await queue.entries()).toEqual([]);
      expect(ctx.trust.pinOf(old.id)?.identity).toEqual(next);
      expect(follow.unseenFollows(ctx)).toHaveLength(1);
      expect(await draftOf(ctx, lib.beside)).toMatchObject({
        payload: { markdown: 'Typed offline' },
      });
    });

    it(`leaves one waiting where ${name} drops for who wrote the version it is on`, async () => {
      const { person: alice, lib } = await personWithLibrary();
      const dave = await personWithVault(t);
      const shareId = await shareFolder(alice.ctx, {
        spaceId: lib.spaceId,
        rootId: lib.shared,
        people: [{ person: await find(alice, dave), role: 'editor', canPublish: false }],
      });
      const olive = await personWithVault(t);
      await coOwner(alice, olive, lib.spaceId);
      await pages.editDraft(dave.ctx, lib.page, { markdown: 'Dave, before' });
      // Olive read it, and so pinned Dave at the key he had.
      await draftOf(olive.ctx, lib.page);
      await saveContacts(dave.ctx);
      const { vault, old, next } = await rotate(dave);
      await find(alice, dave);
      const tick = [{ identityId: old.id, role: 'editor' as const }];
      await sharing.applyShareRotation(
        alice.ctx,
        await sharing.planShareRotation(alice.ctx, { spaceId: lib.spaceId, shareId, tick }),
      );
      const daveNow = await openSession(dave.api, vault);
      await pages.editDraft(daveNow, lib.page, { markdown: 'Dave, after' });

      const { ctx, queue } = await queued(olive, lib.page);
      expect(ctx.trust.pinOf(old.id)?.identity).toEqual(old);
      const dropped = dropping(ctx, route, { landed });
      expect(await queue.send(dropped.ctx)).toBe('offline');
      expect(dropped.dropped()).toBe(true);
      expect(await queue.entries()).toMatchObject([{ kind: 'page', failure: null }]);
      expect(await queue.send(ctx)).toBe('sent');
      expect(await queue.entries()).toEqual([]);
      expect(ctx.trust.pinOf(old.id)?.identity).toEqual(next);
    });
  }

  it('never leaves a member out of a share’s rotation for it', async () => {
    const { person: alice, lib } = await personWithLibrary();
    const { person: dave } = await personWithLibrary();
    const olive = await personWithVault(t);
    const shareId = await shareFolder(alice.ctx, {
      spaceId: lib.spaceId,
      rootId: lib.shared,
      people: [{ person: await find(alice, dave), role: 'editor', canPublish: false }],
    });
    await coOwner(alice, olive, lib.spaceId);
    await pages.editDraft(dave.ctx, lib.page, { markdown: 'Dave, before' });
    // Olive read it, and has Dave at that key from then on.
    await draftOf(olive.ctx, lib.page);
    const { old } = await rotate(dave);
    await find(alice, dave);
    const share = { spaceId: lib.spaceId, shareId };
    const tick = [{ identityId: old.id, role: 'editor' as const }];
    await sharing.applyShareRotation(
      alice.ctx,
      await sharing.planShareRotation(alice.ctx, { ...share, tick }),
    );
    const { ctx } = dropping(olive.ctx, identityRoutes.rotations);
    await expect(sharing.planShareRotation(ctx, share)).rejects.toMatchObject({ code: 'network' });
    const { plan } = await sharing.planShareRotation(ctx, share);
    expect(plan.removed).toEqual([]);
    expect(plan.remaining.map((r) => r.identity.id)).toContain(old.id);
  });

  it('forgets each space’s keys once anyone was followed, though the next follow gets none', async () => {
    const { person: bob, lib } = await personWithLibrary();
    const { person: one } = await personWithLibrary();
    const { person: two } = await personWithLibrary();
    await shareFolder(bob.ctx, {
      spaceId: lib.spaceId,
      rootId: lib.shared,
      people: [
        { person: await find(bob, one), role: 'reader', canPublish: false },
        { person: await find(bob, two), role: 'reader', canPublish: false },
      ],
    });
    const [first, second] = [await rotate(one), await rotate(two)];
    await spaceKeys(bob.ctx, lib.spaceId);
    expect(bob.ctx.spaces.size).toBe(1);
    const { ctx } = dropping(bob.ctx, identityRoutes.rotations, { nth: 2 });
    const entries = [first, second].map(({ next }) => ({ identity: next, name: '', email: '' }));
    await expect(follow.followRotations(ctx, entries, { answered: true })).rejects.toMatchObject({
      code: 'network',
    });
    expect(ctx.trust.check(first.next).kind).toBe('pinned');
    expect(ctx.trust.check(second.next).kind).toBe('changed');
    expect(ctx.spaces.size).toBe(0);
  });

  it('still shows someone looked up, their key a key change until they can be followed', async () => {
    const { person: alice } = await personWithLibrary();
    const { person: bob, lib } = await personWithLibrary();
    await shareFolder(bob.ctx, {
      spaceId: lib.spaceId,
      rootId: lib.shared,
      people: [{ person: await find(bob, alice), role: 'editor', canPublish: false }],
    });
    const { old, next } = await rotate(alice);
    const { ctx } = dropping(bob.ctx, identityRoutes.rotations);
    const found = await sharing.findPerson(ctx, alice.email);
    expect(found?.identity).toEqual(next);
    expect(ctx.trust.check(next).kind).toBe('changed');
    await lookupPeople(ctx, [old.id]);
    expect(ctx.trust.check(next).kind).toBe('pinned');
  });
});

// The server refuses a request for now, a 429 or 5xx, as the app follows
// someone's replaced keys (#1757): that says nothing of the keys either.
describe('a follow the server refuses for now', () => {
  /** `ctx` whose requests to `route` that `refuses` picks, by when they come, are refused. */
  function refusing(
    ctx: ClientContext,
    route: RouteDef,
    error = new ApiError(429, 'rate-limited', 'Slow down'),
    refuses: (nth: number, input: unknown) => boolean = () => true,
  ) {
    const send = ctx.api.call as unknown as (r: RouteDef, input: unknown) => Promise<unknown>;
    let asked = 0;
    let refused = 0;
    const call = (async (r: RouteDef, input: unknown) => {
      if (r !== route || !refuses(++asked, input)) return send(r, input);
      refused++;
      throw error;
    }) as ClientContext['api']['call'];
    return { ctx: { ...ctx, api: { ...ctx.api, call } }, refused: () => refused };
  }

  /** Olive, a co-owner who has Dave at his old key, in a share Alice gave him again at his new one. */
  async function daveGivenAgain() {
    const { person: alice, lib } = await personWithLibrary();
    const { person: dave } = await personWithLibrary();
    const { person: eve } = await personWithLibrary();
    const olive = await personWithVault(t);
    const shareId = await shareFolder(alice.ctx, {
      spaceId: lib.spaceId,
      rootId: lib.shared,
      people: [
        { person: await find(alice, dave), role: 'editor', canPublish: false },
        { person: await find(alice, eve), role: 'editor', canPublish: false },
      ],
    });
    await coOwner(alice, olive, lib.spaceId);
    await pages.editDraft(dave.ctx, lib.page, { markdown: 'Dave, before' });
    await draftOf(olive.ctx, lib.page);
    const { ctx: daveCtx, vault, old, next } = await rotate(dave);
    await find(alice, dave);
    const share = { spaceId: lib.spaceId, shareId };
    const tick = [{ identityId: old.id, role: 'editor' as const }];
    await sharing.applyShareRotation(
      alice.ctx,
      await sharing.planShareRotation(alice.ctx, { ...share, tick }),
    );
    expect(olive.ctx.trust.pinOf(old.id)?.identity).toEqual(old);
    return { alice, olive, eve, dave: { ...dave, ctx: daveCtx, vault }, lib, share, old, next };
  }

  const refusals = [
    new ApiError(429, 'rate-limited', 'Slow down'),
    new ApiError(500, 'internal', 'Failed'),
    new ApiError(408, 'request-timeout', 'Too slow'),
    // A proxy's own page, in place of the server's answer.
    new ApiError(408, 'unreadable-response', 'Too slow'),
    new ApiError(200, 'unreadable-response', 'A page'),
  ];
  const routes = [
    { name: 'the chain', route: identityRoutes.rotations },
    { name: 'the contacts write', route: contactsRoutes.putContacts },
    { name: 'reading the contacts back', route: contactsRoutes.getContacts },
  ];
  for (const { name, route } of routes) {
    it(`never leaves a member out of a share’s rotation for ${name}`, async () => {
      const { olive, share, old } = await daveGivenAgain();
      for (const error of refusals) {
        const { ctx, refused } = refusing(olive.ctx, route, error);
        await expect(sharing.planShareRotation(ctx, share)).rejects.toBe(error);
        expect(refused()).toBe(1);
      }
      // Tried again, the server answering: Dave keeps the share at his new key.
      const planned = await sharing.planShareRotation(olive.ctx, share);
      expect(planned.plan.removed).toEqual([]);
      expect(planned.plan.leftOut).toEqual([]);
      await sharing.applyShareRotation(olive.ctx, planned);
      const [after] = await sharing.listShares(olive.ctx, share.spaceId);
      expect(after?.members.map((m) => m.identityId)).toContain(old.id);
    });
  }

  it('stops every change that rotates a share’s keys, and none leaves the member out', async () => {
    const { alice, olive, eve, dave, lib, share, old } = await daveGivenAgain();
    const { spaceId, shareId } = share;
    // Dave's agent there has its keys from Dave, which counts for nobody else.
    await enrolledAgent(t, dave, {
      picks: [{ spaceId, folderId: lib.shared, role: 'editor', canPublish: false }],
    });
    const eveId = eve.vault.identity.public.id;
    const aliceId = alice.vault.identity.public.id;
    const { ctx } = refusing(olive.ctx, identityRoutes.rotations);
    // Taking Dave himself out needs no key of his.
    const without = await sharing.planShareRotation(ctx, { ...share, leaveOut: [old.id] });
    expect(without.plan.removed).toEqual([old.id]);
    const plans: Record<string, () => Promise<unknown>> = {
      'rotating a share’s keys': () => sharing.rotateKeys(ctx, share),
      'removing a member': () => sharing.removeMember(ctx, { ...share, identityId: eveId }),
      'demoting a member': () => sharing.demoteMember(ctx, { ...share, identityId: eveId }),
      'removing a direct grant': () =>
        groups.planRemoveDirectGrant(ctx, { spaceId, shareId, identityId: eveId }),
      'removing someone everywhere': () =>
        groups.planRemovalEverywhere(ctx, { spaceId, identityId: eveId }),
      'removing an owner': () =>
        ownerOperations.planOwnerRemoval(ctx, { spaceId, ownerId: aliceId }),
      'renewing keys after a transfer': () =>
        ownerOperations.planTransferRenewal(ctx, { spaceId, previousOwner: aliceId }),
    };
    const said: Record<string, string | undefined> = {};
    for (const [name, plan] of Object.entries(plans)) said[name] = await rejection(plan());
    expect(said).toEqual(Object.fromEntries(Object.keys(plans).map((n) => [n, 'rate-limited'])));
    const [after] = await sharing.listShares(olive.ctx, lib.spaceId);
    expect(after?.members.map((m) => m.identityId).sort()).toEqual([old.id, eveId].sort());
  });

  it('is named as not worked out while finishing one’s own replaced keys', async () => {
    const { alice, olive, share, old } = await daveGivenAgain();
    const { vault } = await rotate(olive);
    await lookupPeople(alice.ctx, [olive.vault.identity.public.id]);
    await ownerOperations.addCoOwner(alice.ctx, {
      spaceId: share.spaceId,
      person: await find(alice, olive),
    });
    const ctx = await openSession(olive.api, vault);
    await confirmAdder(ctx, share.spaceId);
    expect(ctx.trust.pinOf(old.id)?.identity).toEqual(old);
    const failing = refusing(ctx, identityRoutes.rotations).ctx;
    expect(await rotated.planFinishing(failing)).toMatchObject([
      { rotations: [], failed: [{ shareId: share.shareId, code: 'rate-limited' }] },
    ]);
    const [finishing] = await rotated.planFinishing(ctx);
    expect(finishing?.failed).toEqual([]);
    expect(finishing?.rotations.map(({ plan }) => plan.removed)).toEqual([[]]);
  });

  /**
   * Alice's space, whose co-owner Carol added her again at her new key, which
   * Olive hasn't followed. Alice's old key alone gave Dave the share.
   */
  async function ownerAddedAgain() {
    const { person: alice, lib } = await personWithLibrary();
    const { person: dave } = await personWithLibrary();
    const olive = await personWithVault(t);
    const carol = await personWithVault(t);
    const shareId = await shareFolder(alice.ctx, {
      spaceId: lib.spaceId,
      rootId: lib.shared,
      people: [],
    });
    const share = { spaceId: lib.spaceId, shareId };
    await coOwner(alice, olive, lib.spaceId);
    await coOwner(alice, carol, lib.spaceId);
    await sharing.rotateKeys(carol.ctx, share);
    await sharing.addMember(alice.ctx, {
      ...share,
      person: await find(alice, dave),
      role: 'reader',
    });
    await spaceKeys(olive.ctx, lib.spaceId, { refresh: true });
    const { old, next } = await rotate(alice);
    await lookupPeople(carol.ctx, [old.id]);
    await ownerOperations.addCoOwner(carol.ctx, {
      spaceId: lib.spaceId,
      person: await find(carol, alice),
    });
    expect(olive.ctx.trust.pinOf(old.id)?.identity).toEqual(old);
    return { olive, carol, dave, lib, share, old, next };
  }

  it('stops a rotation for an owner’s key too, saying what the server said', async () => {
    const { olive, share, next } = await ownerAddedAgain();
    const { ctx } = refusing(olive.ctx, identityRoutes.rotations);
    expect(await rejection(sharing.planShareRotation(ctx, share))).toBe('rate-limited');
    const { plan } = await sharing.planShareRotation(olive.ctx, share);
    expect(plan.remaining.map((r) => r.identity)).toContainEqual(next);
  });

  it('stops no other load, nor one going on beside a rotation it stops', async () => {
    const { olive, lib } = await ownerAddedAgain();
    const { ctx } = refusing(olive.ctx, identityRoutes.rotations);
    expect((await spaceOperations.loadSpaces(ctx)).map((space) => space.id)).toContain(lib.spaceId);
    expect((await spaceKeys(ctx, lib.spaceId, { refresh: true })).spaceId).toBe(lib.spaceId);
    ctx.spaces.clear();
    // Asked while a rotation's keys are worked out: it doesn't fail with them.
    const planning = rejection(sharing.rotationKeys(ctx, lib.spaceId));
    expect((await spaceKeys(ctx, lib.spaceId)).spaceId).toBe(lib.spaceId);
    expect(await planning).toBe('rate-limited');
  });

  it('stops no group change that rotates nothing', async () => {
    const { olive, carol, lib, share } = await ownerAddedAgain();
    const groupId = await makeGroup(carol, lib.spaceId, 'Cooks');
    const { ctx, refused } = refusing(olive.ctx, identityRoutes.rotations);
    const access = { role: 'reader', canPublish: false } as const;
    const shared = await groups.planShareGroup(ctx, { ...share, groupId, access });
    expect(shared.rotations).toEqual([]);
    expect((await groups.planDeleteGroup(ctx, { ...share, groupId })).rotations).toEqual([]);
    expect(refused()).toBeGreaterThan(0);
  });

  it('stops nothing in a space with no share left to rotate', async () => {
    const { person: alice, lib } = await personWithLibrary();
    const olive = await personWithVault(t);
    const carol = await personWithVault(t);
    const { spaceId } = lib;
    await coOwner(alice, olive, spaceId);
    await coOwner(alice, carol, spaceId);
    // Olive replaced her keys and is an owner again, with nothing left to move.
    const { vault } = await rotate(olive);
    await lookupPeople(carol.ctx, [olive.vault.identity.public.id]);
    await ownerOperations.addCoOwner(carol.ctx, { spaceId, person: await find(carol, olive) });
    const oliveNow = await openSession(olive.api, vault);
    await confirmAdder(oliveNow, spaceId);
    await rotate(alice);
    const { ctx, refused } = refusing(oliveNow, identityRoutes.rotations);
    const carolId = carol.vault.identity.public.id;
    expect(await rotated.planFinishing(ctx)).toEqual([]);
    expect(
      (await ownerOperations.planOwnerRemoval(ctx, { spaceId, ownerId: carolId })).rotations,
    ).toEqual([]);
    expect(
      (await ownerOperations.planTransferRenewal(ctx, { spaceId, previousOwner: carolId }))
        .rotations,
    ).toEqual([]);
    expect(refused()).toBeGreaterThan(0);
  });

  it('stops every one of them for an owner’s earlier key it couldn’t read (#1756)', async () => {
    const { olive, carol, dave, share } = await ownerAddedAgain();
    const { spaceId } = share;
    const daveId = dave.vault.identity.public.id;
    const carolId = carol.vault.identity.public.id;
    await rotate(dave);
    const session = await openSession(olive.api, olive.vault);
    const [person] = await lookupPeople(session, [daveId]);
    if (!person) throw new Error('expected Dave in the directory');
    await spaceKeys(session, spaceId, { refresh: true });
    const plans: Record<string, (ctx: ClientContext) => Promise<unknown>> = {
      'rotating a share’s keys': (ctx) => sharing.planShareRotation(ctx, share),
      'removing someone everywhere': (ctx) =>
        groups.planRemovalEverywhere(ctx, { spaceId, identityId: daveId }),
      'removing an owner': (ctx) =>
        ownerOperations.planOwnerRemoval(ctx, { spaceId, ownerId: carolId }),
      'renewing keys after a transfer': (ctx) =>
        ownerOperations.planTransferRenewal(ctx, { spaceId, previousOwner: carolId }),
      'giving access at new keys': (ctx) => rotated.planRekey(ctx, { spaceId, person }),
    };
    const said: Record<string, string | undefined> = {};
    for (const [name, plan] of Object.entries(plans)) {
      // Each in a session that has yet to read Alice's earlier key.
      const opened = await openSession(olive.api, olive.vault);
      said[name] = await rejection(plan(refusing(opened, identityRoutes.version).ctx));
    }
    expect(said).toEqual(Object.fromEntries(Object.keys(plans).map((n) => [n, 'rate-limited'])));

    // And finishing, once Olive replaced her own.
    const { vault } = await rotate(olive);
    await lookupPeople(carol.ctx, [olive.vault.identity.public.id]);
    await ownerOperations.addCoOwner(carol.ctx, { spaceId, person: await find(carol, olive) });
    await confirmAdder(await openSession(olive.api, vault), spaceId);
    const { ctx } = refusing(await openSession(olive.api, vault), identityRoutes.version);
    expect(await rotated.planFinishing(ctx)).toEqual([
      { spaceId, rotations: [], failed: [{ shareId: share.shareId, code: 'rate-limited' }] },
    ]);
  });

  it('works out nobody’s role from an owner’s earlier key it couldn’t read (#1756)', async () => {
    const { olive, share } = await ownerAddedAgain();
    // Olive follows Alice, then opens a session that has to read her earlier key again.
    await spaceKeys(olive.ctx, share.spaceId, { refresh: true });
    const fresh = () => openSession(olive.api, olive.vault);
    const { plan } = await sharing.planShareRotation(await fresh(), share);
    // Only her earlier key vouches for Dave: he is offered, never just left out.
    expect(plan.offers).toMatchObject([{ reason: 'old-key', role: 'reader' }]);
    for (const error of [new ApiError(0, 'network', 'Dropped'), ...refusals]) {
      const { ctx, refused } = refusing(
        await fresh(),
        identityRoutes.version,
        error,
        (n) => n === 1,
      );
      await expect(sharing.planShareRotation(ctx, share)).rejects.toBe(error);
      expect(refused()).toBe(1);
      expect((await sharing.planShareRotation(ctx, share)).plan.offers).toEqual(plan.offers);
    }
  });
});
