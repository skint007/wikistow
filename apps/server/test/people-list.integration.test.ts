import { sharingOperations as sharing, spaceOperations } from '@wikistow/client';
import { accountRoutes, peopleRoutes } from '@wikistow/contracts';
import { createInvitation, schema } from '@wikistow/server';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';
import { PASSWORD, signedInPerson, signIn, testIssuer } from './support/accounts.ts';
import { personWithVault } from './support/content.ts';
import { Browser, createTestApp, lastMailTo, linkIn, type TestApp } from './support/harness.ts';
import { shareFolder, type Person } from './support/sharing.ts';

// Who the list of people shows, and who only a whole name or email finds
// (protocol section 7.3, #1732).

let t: TestApp;
let asker: Person;
beforeAll(async () => {
  t = await createTestApp();
  asker = await personWithVault(t);
});
afterAll(() => t.drop());

const hide = (person: Pick<Person, 'api'>, listed = false) =>
  person.api.call(accountRoutes.setListed, { body: { listed } });
const nameOf = (person: { email: string }) => person.email.split('@')[0]!;
const rename = (person: Person, name: string) =>
  person.api.call(accountRoutes.setName, { body: { name } });

/** Everything the list tells `asker`, as text, so no field can be missed. */
const listing = async () => JSON.stringify(await asker.api.call(peopleRoutes.listPeople));

describe('the list of people', () => {
  it('leaves out someone who hides, and shows them again when they ask', async () => {
    const hidden = await personWithVault(t);
    expect(await listing()).toContain(hidden.email);
    expect((await hidden.api.call(accountRoutes.me)).account.listed).toBe(true);

    expect(await hide(hidden)).toEqual({ listed: false });
    expect((await hidden.api.call(accountRoutes.me)).account.listed).toBe(false);
    const seen = await listing();
    expect(seen).not.toContain(hidden.email);
    expect(seen).not.toContain(hidden.vault.identity.public.id);
    // They still see everyone else.
    const theirs = await hidden.api.call(peopleRoutes.listPeople);
    expect(theirs.people.map((person) => person.email)).toContain(asker.email);

    await hide(hidden, true);
    expect(await listing()).toContain(hidden.email);
  });

  it('leaves out someone hidden who has no vault yet', async () => {
    const hidden = await signedInPerson(t);
    expect(await listing()).toContain(hidden.email);
    const answer = await hidden.browser.request('/api/me/listed', {
      method: 'PUT',
      json: { listed: false },
    });
    expect(answer.status).toBe(200);
    expect(await listing()).not.toContain(hidden.email);
  });

  it('changes nobody else’s setting', async () => {
    const other = await personWithVault(t);
    await hide(await personWithVault(t));
    expect(await listing()).toContain(other.email);
  });
});

describe('finding someone hidden', () => {
  it('takes their whole name or email, and says nothing for part of either', async () => {
    const hidden = await personWithVault(t);
    await rename(hidden, 'Ann Lee');
    await hide(hidden);
    const id = hidden.vault.identity.public.id;

    for (const name of ['Ann Lee', ' ann   LEE ']) {
      const found = await sharing.findPersonNamed(asker.ctx, name);
      expect(found?.identity.id).toBe(id);
      expect(found?.foundBy).toBe(hidden.email);
    }
    expect((await sharing.findPerson(asker.ctx, hidden.email))?.identity.id).toBe(id);

    const nobody = await asker.api.call(peopleRoutes.lookupPerson, { body: { name: 'No One' } });
    for (const name of ['Ann', 'Ann Le', 'Ann Lee%', 'Ann_Lee', '', ' '])
      expect(
        await asker.api.call(peopleRoutes.lookupPerson, { body: { name } }),
        `“${name}”`,
      ).toEqual(nobody);
    expect(await sharing.findPerson(asker.ctx, hidden.email.slice(1))).toBeNull();
    // No name holds a control character, so none is looked up.
    expect(await sharing.findPersonNamed(asker.ctx, 'Ann\0Lee')).toBeNull();
  });

  it('says nothing of one without a vault, one suspended, or the asker', async () => {
    const unready = await signedInPerson(t);
    expect(await sharing.findPersonNamed(asker.ctx, nameOf(unready))).toBeNull();
    const suspended = await personWithVault(t);
    expect(await sharing.findPersonNamed(asker.ctx, nameOf(suspended))).not.toBeNull();
    await t.db
      .update(schema.users)
      .set({ suspendedAt: new Date() })
      .where(eq(schema.users.id, suspended.id));
    expect(await sharing.findPersonNamed(asker.ctx, nameOf(suspended))).toBeNull();
    expect(await sharing.findPersonNamed(asker.ctx, nameOf(asker))).toBeNull();
  });

  it('shares with them, and they see each other there', async () => {
    const hidden = await personWithVault(t);
    await hide(hidden);
    const person = await sharing.findPersonNamed(asker.ctx, nameOf(hidden));
    const spaceId = await spaceOperations.createSpace(asker.ctx, { name: 'Shared' });
    await shareFolder(asker.ctx, {
      spaceId,
      rootId: null,
      people: [{ person: person!, role: 'reader', canPublish: false }],
    });
    const { people } = await asker.api.call(peopleRoutes.directory, {
      query: { ids: hidden.vault.identity.public.id },
    });
    expect(people.map((each) => each.email)).toEqual([hidden.email]);
    expect(await listing()).not.toContain(hidden.email);
  });
});

describe('a new account', () => {
  const confirm = async (email: string) =>
    new Browser(t.app).request(linkIn(lastMailTo(t.mails, email)));
  const issue = async (email: string | null) =>
    (await createInvitation(t.db, { email, role: 'user', createdBy: await testIssuer(t) })).token;

  it('can stay off the list from an invitation, before it is ever on it', async () => {
    const email = 'quiet-invited@example.test';
    const created = await new Browser(t.app).request('/api/accounts', {
      method: 'POST',
      json: {
        token: await issue(email),
        email,
        name: 'Quiet Invited',
        password: PASSWORD,
        listed: false,
      },
    });
    expect(created.status).toBe(201);
    await confirm(email);
    expect((await signIn(new Browser(t.app), email)).status).toBe(200);
    expect(await listing()).not.toContain(email);
  });

  it('can stay off the list from the emailed setup link, which alone decides it', async () => {
    const email = 'quiet-setup@example.test';
    // Whoever holds a generic link names only the address: `listed` here does nothing.
    const asked = await new Browser(t.app).request('/api/accounts', {
      method: 'POST',
      json: { token: await issue(null), email, listed: false },
    });
    expect(asked.status).toBe(201);
    const rows = () => t.db.select().from(schema.users).where(eq(schema.users.email, email));
    expect((await rows())[0]?.listed).toBe(true);

    const token = new URL(linkIn(lastMailTo(t.mails, email)), 'http://x').searchParams.get('token');
    const finished = await new Browser(t.app).request('/api/accounts/setup', {
      method: 'POST',
      json: { token, name: 'Quiet Setup', password: PASSWORD, listed: false },
    });
    expect(finished.status).toBe(200);
    expect((await signIn(new Browser(t.app), email)).status).toBe(200);
    expect((await rows())[0]?.listed).toBe(false);
    expect(await listing()).not.toContain(email);
  });
});
