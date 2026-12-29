// The account's address is told when two-factor sign-in or a passkey
// changes (#964): one notice for each change, none for a refused one.
import { randomUUID } from 'node:crypto';
import { schema } from '@wikistow/server';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';
import { escapeHtml } from '../src/mail/layout.ts';
import type { Mail } from '../src/mail/mailer.ts';
import { Browser, createTestApp, ORIGIN, type TestApp } from './support/harness.ts';
import { PASSWORD, signedInPerson, signIn } from './support/accounts.ts';
import { passkeyRegistration } from './support/passkey.ts';
import { secretFromUri, totp } from './support/totp.ts';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.drop());

const SUBJECTS = {
  on: 'Two-factor sign-in turned on for your WikiStow account',
  off: 'Two-factor sign-in turned off for your WikiStow account',
  codes: 'New backup codes for your WikiStow account',
  added: 'A passkey was added to your WikiStow account',
  removed: 'A passkey was removed from your WikiStow account',
};
const NOTICES = new Set(Object.values(SUBJECTS));

/** Every sign-in notice sent to `email` so far. */
const noticesTo = (email: string): Mail[] =>
  t.mails.filter((m) => m.to === email && NOTICES.has(m.subject));

const post = (browser: Browser, path: string, json: unknown) =>
  browser.request(`/api/auth${path}`, { method: 'POST', json });

/** Starts two-factor set-up; it isn't on until a code from the authenticator. */
async function startTwoFactor(browser: Browser) {
  const started = await post(browser, '/two-factor/enable', { password: PASSWORD });
  expect(started.status).toBe(200);
  const { totpURI } = (await started.json()) as { totpURI: string };
  return secretFromUri(totpURI);
}

/** A signed-in account with two-factor on; its "turned on" notice already sent. */
async function withTwoFactor() {
  const person = await signedInPerson(t);
  const secret = await startTwoFactor(person.browser);
  expect(
    (await post(person.browser, '/two-factor/verify-totp', { code: totp(secret) })).status,
  ).toBe(200);
  return { ...person, secret };
}

/**
 * Registers a software passkey for the signed-in `browser`, named as
 * Settings names one: in the challenge's context.
 */
async function addPasskey(
  browser: Browser,
  { name, userVerified = true }: { name?: string; userVerified?: boolean } = {},
) {
  const query = name === undefined ? '' : `?${new URLSearchParams({ context: name })}`;
  const options = await browser.request(`/api/auth/passkey/generate-register-options${query}`);
  expect(options.status).toBe(200);
  const challenge = (await options.json()) as {
    challenge: string;
    rp: { id: string };
    user: { name: string };
  };
  // The browser still shows the account's email for it, not the passkey's name.
  expect(challenge.user.name).toContain('@');
  const response = passkeyRegistration(challenge, ORIGIN, { userVerified });
  return post(browser, '/passkey/verify-registration', { response });
}

describe('two-factor sign-in notices', () => {
  it('tells the address once two-factor is on, not when set-up only starts or a code is wrong', async () => {
    const { browser, email } = await signedInPerson(t);
    expect((await post(browser, '/two-factor/enable', { password: 'not it' })).status).toBe(400);
    const secret = await startTwoFactor(browser);
    expect(noticesTo(email)).toEqual([]);
    // Letters never match a code; a request the schema refuses changes nothing either.
    expect((await post(browser, '/two-factor/verify-totp', { code: 'abcdef' })).status).toBe(401);
    expect((await post(browser, '/two-factor/verify-totp', { code: 123456 })).status).toBe(400);
    expect(noticesTo(email)).toEqual([]);

    expect((await post(browser, '/two-factor/verify-totp', { code: totp(secret) })).status).toBe(
      200,
    );
    const [notice, ...more] = noticesTo(email);
    expect(more).toEqual([]);
    expect(notice?.subject).toBe(SUBJECTS.on);
    expect(notice?.text).toMatch(
      /^Two-factor sign-in was turned on for your WikiStow account on \w+, \w+ \d{1,2}, \d{4} at \d\d:\d\d UTC\./,
    );
    expect(notice?.text).toContain('Settings → Sign-in');
    expect(notice?.text).toContain('administrator');
    // Its one link is to sign-in; the footer after it only names the server.
    const [body, footer] = notice?.text.split('\n\nSent by the WikiStow at ') ?? [];
    expect(body?.match(/https?:\/\/\S+/g)).toEqual([`${ORIGIN}/sign-in`]);
    expect(footer).toBe(`${ORIGIN}. You got this email because this is the account's address.\n`);
    expect(notice?.html).toContain('>Open the sign-in page</a>');
  });

  it('sends nothing for a code that signs in or confirms it’s you, with two-factor on', async () => {
    const { email, id, secret } = await withTwoFactor();
    const before = noticesTo(email).length;
    const browser = new Browser(t.app);
    expect((await signIn(browser, email)).status).toBe(200);
    // Each code works once, so the step used before is forgotten each time.
    const forgetCodes = () =>
      t.db
        .update(schema.twoFactors)
        .set({ lastTotpStep: null })
        .where(eq(schema.twoFactors.userId, id));
    await forgetCodes();
    expect((await post(browser, '/two-factor/verify-totp', { code: totp(secret) })).status).toBe(
      200,
    );
    await forgetCodes();
    const reauth = await browser.request('/api/me/reauth', {
      method: 'POST',
      json: { password: PASSWORD, code: { kind: 'totp', value: totp(secret) } },
    });
    expect(await reauth.json()).toEqual({ status: 'confirmed' });
    expect(noticesTo(email)).toHaveLength(before);
  });

  it('tells the address once two-factor is off, and not after a wrong password', async () => {
    const { browser, email } = await withTwoFactor();
    const before = noticesTo(email).length;
    expect((await post(browser, '/two-factor/disable', { password: 'not it' })).status).toBe(400);
    expect((await post(browser, '/two-factor/disable', { password: 12 })).status).toBe(400);
    expect(noticesTo(email)).toHaveLength(before);
    expect((await post(browser, '/two-factor/disable', { password: PASSWORD })).status).toBe(200);
    const notices = noticesTo(email).slice(before);
    expect(notices.map((m) => m.subject)).toEqual([SUBJECTS.off]);
    expect(notices[0]?.text).toMatch(/^Two-factor sign-in was turned off .+ UTC\./);
  });

  it('sends nothing when set-up is abandoned and turned off', async () => {
    const { browser, email } = await signedInPerson(t);
    await startTwoFactor(browser);
    expect((await post(browser, '/two-factor/disable', { password: PASSWORD })).status).toBe(200);
    expect(noticesTo(email)).toEqual([]);
  });

  it('tells the address once new backup codes are made, and not after a wrong password', async () => {
    const { browser, email } = await withTwoFactor();
    const before = noticesTo(email).length;
    const make = (password: string) =>
      post(browser, '/two-factor/generate-backup-codes', { password });
    expect((await make('not it')).status).toBe(400);
    expect(
      (await post(browser, '/two-factor/generate-backup-codes', { password: 12 })).status,
    ).toBe(400);
    expect(noticesTo(email)).toHaveLength(before);
    expect((await make(PASSWORD)).status).toBe(200);
    const notices = noticesTo(email).slice(before);
    expect(notices.map((m) => m.subject)).toEqual([SUBJECTS.codes]);
    expect(notices[0]?.text).toMatch(/UTC\. The old ones no longer work\./);
  });
});

describe('passkey notices', () => {
  it('tells the address once a passkey is added, naming it, and not when verification fails', async () => {
    const { browser, email } = await signedInPerson(t);
    const refused = await addPasskey(browser, { name: 'Unchecked', userVerified: false });
    // Refused by the passkey plugin itself, as `userVerification` is `required`.
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ code: 'FAILED_TO_VERIFY_REGISTRATION' });
    expect(noticesTo(email)).toEqual([]);

    const name = '<b>Ada\'s "work" & home';
    expect((await addPasskey(browser, { name })).status).toBe(200);
    const [notice, ...more] = noticesTo(email);
    expect(more).toEqual([]);
    expect(notice?.subject).toBe(SUBJECTS.added);
    const quoted = `"${name}"`;
    expect(notice?.text.startsWith(`A passkey named ${quoted} was added to your WikiStow `)).toBe(
      true,
    );
    expect(notice?.text).toMatch(/ on .+ UTC\. It signs in on its own, without the password/);
    // Named as text in the HTML, never as markup.
    expect(notice?.html).toContain(escapeHtml(quoted));
    expect(notice?.html).not.toContain('<b>Ada');
  });

  it('tells the address once a passkey is removed, naming it, and not for one it can’t remove', async () => {
    const { browser, email, id } = await signedInPerson(t);
    expect((await addPasskey(browser, { name: 'Work laptop' })).status).toBe(200);
    const [passkey] = await t.db
      .select({ id: schema.passkeys.id })
      .from(schema.passkeys)
      .where(eq(schema.passkeys.userId, id));
    const other = await signedInPerson(t);
    const remove = (by: Browser, passkeyId: string) =>
      post(by, '/passkey/delete-passkey', { id: passkeyId });

    // Someone else's passkey, and one that isn't there.
    expect((await remove(other.browser, passkey!.id)).ok).toBe(false);
    expect((await remove(browser, randomUUID())).status).toBe(404);
    expect(noticesTo(other.email)).toEqual([]);
    expect(noticesTo(email).map((m) => m.subject)).toEqual([SUBJECTS.added]);

    // Postgres takes a UUID without its hyphens too, and so removes the same passkey.
    expect((await remove(browser, passkey!.id.replaceAll('-', ''))).status).toBe(200);
    const removed = noticesTo(email).slice(1);
    expect(removed.map((m) => m.subject)).toEqual([SUBJECTS.removed]);
    expect(removed[0]?.text).toMatch(
      /^The passkey named "Work laptop" was removed from your WikiStow account on .+ UTC\. It no longer signs in\./,
    );
  });

  it('adds none for a challenge whose session has ended, so none goes unannounced', async () => {
    const { browser, id } = await signedInPerson(t);
    const options = await browser.request('/api/auth/passkey/generate-register-options');
    const challenge = options.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');
    const response = passkeyRegistration(
      (await options.json()) as { challenge: string; rp: { id: string } },
      ORIGIN,
    );
    // Signed out elsewhere after the recent sign-in check: only the challenge is left.
    const added = t.auth.api.verifyPasskeyRegistration({
      headers: new Headers({ cookie: challenge, origin: ORIGIN }),
      body: { response },
    });
    await expect(added).rejects.toMatchObject({ statusCode: 401 });
    expect(await t.db.select().from(schema.passkeys).where(eq(schema.passkeys.userId, id))).toEqual(
      [],
    );
  });

  it('says only "a passkey" for one with no name', async () => {
    const { browser, email } = await signedInPerson(t);
    expect((await addPasskey(browser)).status).toBe(200);
    expect(noticesTo(email)[0]?.text).toMatch(/^A passkey was added to your WikiStow account on /);
  });
});

describe('session renewal', () => {
  /** As if the session were six days old: the next request renews it. */
  const ageSession = (userId: string) =>
    t.db
      .update(schema.sessions)
      .set({ expiresAt: new Date(Date.now() + 60 * 60_000) })
      .where(eq(schema.sessions.userId, userId));
  const renews = (res: Response) =>
    res.headers.getSetCookie().some((c) => /session_token=[^;]+/.test(c));

  // Only `/api/me` and a POST of the session renew it (#1182): these leave
  // its cookie be, renewed or not.
  it('leaves an ageing session’s cookie be when a passkey is removed or backup codes are made', async () => {
    const { browser, id } = await withTwoFactor();
    expect((await addPasskey(browser, { name: 'Old' })).status).toBe(200);
    const [passkey] = await t.db
      .select({ id: schema.passkeys.id })
      .from(schema.passkeys)
      .where(eq(schema.passkeys.userId, id));
    await ageSession(id);
    const deleted = await post(browser, '/passkey/delete-passkey', { id: passkey!.id });
    expect(deleted.status).toBe(200);
    expect(renews(deleted)).toBe(false);
    const codes = await post(browser, '/two-factor/generate-backup-codes', { password: PASSWORD });
    expect(codes.status).toBe(200);
    expect(renews(codes)).toBe(false);
    // The session is still the one signed in.
    expect((await browser.request('/api/me')).status).toBe(200);
  });
});
