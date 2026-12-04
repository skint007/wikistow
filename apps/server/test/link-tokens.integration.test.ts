// Single-use link tokens (#870): links stored the way each flow stored them
// before `accounts/link-tokens.ts` are still taken, and new ones are stored
// the same way, so links already sent keep working.
import {
  approveDesktopHandoff,
  confirmEmailChange,
  createEmailChangeToken,
  createSetupToken,
  finishAccountSetup,
  inspectInvitation,
  newInvitationLink,
  redeemDesktopHandoff,
  schema,
} from '@wikistow/server';
import { and, eq, sql } from 'drizzle-orm';
import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';
import { signedInPerson } from './support/accounts.ts';
import { createTestApp, type TestApp } from './support/harness.ts';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.drop());

// The token and hashes exactly as the code before #870 wrote them.
const oldToken = () => randomBytes(32).toString('base64url');
const hex = (token: string) => createHash('sha256').update(token).digest('hex');
const base64url = (token: string) => createHash('sha256').update(token).digest('base64url');

let counter = 0;
/** An account nobody can sign in to yet, as open registration leaves one. */
async function unfinishedAccount(): Promise<string> {
  const [user] = await t.db
    .insert(schema.users)
    .values({ name: '', email: `unfinished${++counter}-${Date.now()}@example.test` })
    .returning({ id: schema.users.id });
  if (!user) throw new Error('no user');
  return user.id;
}

/** The account's newest session: the one `signedInPerson` signed in with. */
async function sessionOf(userId: string): Promise<string> {
  const [session] = await t.db
    .select({ id: schema.sessions.id })
    .from(schema.sessions)
    .where(eq(schema.sessions.userId, userId))
    .orderBy(sql`${schema.sessions.createdAt} desc`)
    .limit(1);
  if (!session) throw new Error('no session');
  return session.id;
}

/** A link's stored value, and how many hours it lasts from now. */
const verification = (identifier: string) =>
  t.db
    .select({
      value: schema.verifications.value,
      hours: sql<number>`round(extract(epoch from ${schema.verifications.expiresAt} - now()) / 3600)::int`,
    })
    .from(schema.verifications)
    .where(eq(schema.verifications.identifier, identifier));

describe('account setup links', () => {
  it('takes a link stored before #870, once', async () => {
    const accountId = await unfinishedAccount();
    const token = oldToken();
    await t.db.insert(schema.verifications).values({
      identifier: `account-setup:${hex(token)}`,
      value: accountId,
      expiresAt: sql`now() + make_interval(hours => 24)`,
    });
    const input = { token, name: 'Old Link', password: 'a password for the old link' };
    expect(await finishAccountSetup(t.db, input)).toEqual({ accountId });
    await expect(finishAccountSetup(t.db, input)).rejects.toMatchObject({
      code: 'setup-link-invalid',
    });
  });

  it('stores a new link as before', async () => {
    const accountId = await unfinishedAccount();
    const token = await createSetupToken(t.db, accountId);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await verification(`account-setup:${hex(token)}`)).toEqual([
      { value: accountId, hours: 24 },
    ]);
  });

  it('refuses an expired link', async () => {
    const accountId = await unfinishedAccount();
    const token = oldToken();
    await t.db.insert(schema.verifications).values({
      identifier: `account-setup:${hex(token)}`,
      value: accountId,
      expiresAt: sql`now() - interval '1 second'`,
    });
    await expect(
      finishAccountSetup(t.db, { token, name: 'Late', password: 'a password too late' }),
    ).rejects.toMatchObject({ code: 'setup-link-invalid' });
  });
});

describe('email change links', () => {
  it('takes a link stored before #870, once', async () => {
    const person = await signedInPerson(t);
    const token = oldToken();
    const to = `moved${++counter}-${Date.now()}@example.test`;
    await t.db.insert(schema.verifications).values({
      identifier: `email-change:${hex(token)}`,
      value: `${person.id} ${to}`,
      expiresAt: sql`now() + make_interval(hours => 24)`,
    });
    expect(await confirmEmailChange(t.db, token)).toEqual({
      accountId: person.id,
      from: person.email,
      to,
    });
    await expect(confirmEmailChange(t.db, token)).rejects.toMatchObject({
      code: 'email-link-invalid',
    });
  });

  it('stores a new link as before, ending the account’s earlier one', async () => {
    const person = await signedInPerson(t);
    const first = await createEmailChangeToken(t.db, person.id, 'First@Example.test');
    const second = await createEmailChangeToken(t.db, person.id, ' second@example.test');
    expect(await verification(`email-change:${hex(first)}`)).toEqual([]);
    expect(await verification(`email-change:${hex(second)}`)).toEqual([
      { value: `${person.id} second@example.test`, hours: 24 },
    ]);
  });
});

describe('desktop sign-in codes', () => {
  it('takes a code stored before #870, once', async () => {
    const person = await signedInPerson(t);
    const sessionId = await sessionOf(person.id);
    const code = oldToken();
    const verifier = oldToken();
    await t.db.insert(schema.desktopHandoffs).values({
      codeHash: base64url(code),
      challenge: base64url(verifier),
      userId: person.id,
      sessionId,
      expiresAt: sql`now() + interval '2 minutes'`,
    });
    expect(await redeemDesktopHandoff(t.db, code, verifier)).toMatchObject({
      userId: person.id,
      sessionId,
    });
    expect(await redeemDesktopHandoff(t.db, code, verifier)).toBeNull();
  });

  it('stores a new code as before, for two minutes', async () => {
    const person = await signedInPerson(t);
    const sessionId = await sessionOf(person.id);
    const challenge = base64url(oldToken());
    const code = await approveDesktopHandoff(t.db, { userId: person.id, sessionId }, challenge);
    const [row] = await t.db
      .select({
        challenge: schema.desktopHandoffs.challenge,
        minutes: sql<number>`round(extract(epoch from ${schema.desktopHandoffs.expiresAt} - now()) / 60)::int`,
      })
      .from(schema.desktopHandoffs)
      .where(eq(schema.desktopHandoffs.codeHash, base64url(code)));
    expect(row).toEqual({ challenge, minutes: 2 });
  });
});

describe('invitation links', () => {
  it('stores a replaced link with the hash the invitation page reads', async () => {
    const admin = await signedInPerson(t, 'admin');
    const email = `invited${++counter}-${Date.now()}@example.test`;
    const [invitation] = await t.db
      .insert(schema.invitations)
      .values({
        tokenHash: hex(oldToken()),
        email,
        role: 'user',
        createdBy: admin.id,
        expiresAt: sql`now() + make_interval(days => 7)`,
      })
      .returning({ id: schema.invitations.id });
    if (!invitation) throw new Error('no invitation');
    const { token } = await newInvitationLink(t.db, { actor: admin.id, id: invitation.id });
    const [row] = await t.db
      .select({ tokenHash: schema.invitations.tokenHash })
      .from(schema.invitations)
      .where(and(eq(schema.invitations.id, invitation.id)));
    expect(row?.tokenHash).toBe(hex(token));
    expect(await inspectInvitation(t.db, token)).toMatchObject({ status: 'valid', email });
  });
});
