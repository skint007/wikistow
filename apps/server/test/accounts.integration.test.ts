import { accountRoutes } from '@wikistow/contracts';
import { createInvitation, schema, storedResetLink } from '@wikistow/server';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';
import {
  Browser,
  ORIGIN,
  createTestApp,
  lastMailTo,
  linkIn,
  scratchApps,
  type TestApp,
} from './support/harness.ts';
import { EQUAL_TIME_FLOOR_MS } from '../src/auth/auth.ts';
import { PASSWORD, resetPassword, signIn, testIssuer } from './support/accounts.ts';

let t: TestApp;
const scratchApp = scratchApps();
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.drop());

let counter = 0;
const uniqueEmail = () => `person${++counter}@example.test`;

const invite = async (email: string | null, role: 'user' | 'admin' = 'user') =>
  (await createInvitation(t.db, { email, role, createdBy: await testIssuer(t) })).token;

// Names are unique on a server, so each account gets its own unless the test names it.
let named = 0;
const createAccount = (body: Record<string, unknown>, browser = new Browser(t.app)) =>
  browser.request('/api/accounts', {
    method: 'POST',
    json: { name: `Jo ${++named}`, password: PASSWORD, ...body },
  });

const errorCode = async (res: Response) =>
  ((await res.json()) as { error: { code: string } }).error.code;
/** Better Auth's own routes answer `{ code, message }`. */
const authErrorCode = async (res: Response) => ((await res.json()) as { code: string }).code;

/** Follow the newest verification link sent to `email`. */
async function verify(email: string) {
  const res = await new Browser(t.app).request(linkIn(lastMailTo(t.mails, email)));
  expect(res.status).toBe(302);
}

/** An invited, verified, signed-in account. */
async function signedInAccount(role: 'user' | 'admin' = 'user') {
  const email = uniqueEmail();
  const browser = new Browser(t.app);
  expect((await createAccount({ token: await invite(email, role), email }, browser)).status).toBe(
    201,
  );
  await verify(email);
  expect((await signIn(browser, email)).status).toBe(200);
  return { browser, email };
}

describe('accepting an invitation', () => {
  it('creates an account that must verify its email before signing in', async () => {
    const email = uniqueEmail();
    const browser = new Browser(t.app);
    const res = await createAccount(
      { token: await invite(email), email: email.toUpperCase() },
      browser,
    );
    expect(res.status).toBe(201);
    // Invitation holders already know the address is theirs, so they get the ID.
    expect(await res.json()).toMatchObject({ accountId: expect.any(String) });

    const unverified = await signIn(browser, email);
    expect(unverified.status).toBe(403);
    expect(await authErrorCode(unverified)).toBe('EMAIL_NOT_VERIFIED');
    await verify(email);
    expect((await signIn(browser, email)).status).toBe(200);

    const me = await (await browser.request('/api/me')).json();
    expect(me.account).toMatchObject({ email, role: 'user', theme: 'system' });
  });

  it.each([
    ['expired', { expiresAt: sql`now() - interval '1 second'` }, 'invitation-expired'],
    ['revoked', { revokedAt: sql`now()` }, 'invitation-revoked'],
  ] as const)('refuses an %s invitation', async (_name, change, code) => {
    const email = uniqueEmail();
    const token = await invite(email);
    await t.db.update(schema.invitations).set(change).where(eq(schema.invitations.email, email));
    expect(await errorCode(await createAccount({ token, email }))).toBe(code);
  });

  it('refuses a used or misaddressed invitation', async () => {
    const email = uniqueEmail();
    const token = await invite(email);
    expect(await errorCode(await createAccount({ token, email: uniqueEmail() }))).toBe(
      'invitation-email-mismatch',
    );
    expect((await createAccount({ token, email })).status).toBe(201);
    expect(await errorCode(await createAccount({ token, email }))).toBe('invitation-used');
  });
});

/** Ask for a reset link for `email`; answers the token it mailed. */
async function requestReset(email: string) {
  await new Browser(t.app).request('/api/auth/request-password-reset', {
    method: 'POST',
    json: { email, redirectTo: '/reset-password' },
  });
  const link = new URL(linkIn(lastMailTo(t.mails, email)), ORIGIN);
  const token = link.pathname.split('/').pop() ?? '';
  expect(token).toMatch(/^[A-Za-z0-9]{24}$/);
  return token;
}
const reset = (token: string, newPassword = 'a different long passphrase') =>
  new Browser(t.app).request('/api/auth/reset-password', {
    method: 'POST',
    json: { token, newPassword },
  });
const accountId = async (email: string) => {
  const [user] = await t.db
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(eq(schema.users.email, email));
  return user?.id ?? '';
};

describe('password reset', () => {
  it('signs out every existing session and leaves the old password useless', async () => {
    const { browser, email } = await signedInAccount();
    const stolen = browser.clone();
    expect((await stolen.request('/api/me')).status).toBe(200);

    const anon = new Browser(t.app);
    await anon.request('/api/auth/request-password-reset', {
      method: 'POST',
      json: { email, redirectTo: '/reset-password' },
    });
    const callback = await anon.request(linkIn(lastMailTo(t.mails, email)));
    expect(callback.status).toBe(302);
    const token = new URL(callback.headers.get('location') ?? '', 'http://x').searchParams.get(
      'token',
    );
    const reset = await anon.request('/api/auth/reset-password', {
      method: 'POST',
      json: { token, newPassword: 'a different long passphrase' },
    });
    expect(reset.status).toBe(200);

    expect((await stolen.request('/api/me')).status).toBe(401);
    expect((await signIn(new Browser(t.app), email)).status).toBe(401);
    expect((await signIn(new Browser(t.app), email, 'a different long passphrase')).status).toBe(
      200,
    );
  });

  it('stores only a hash of the token, which is no token itself', async () => {
    const { email } = await signedInAccount();
    const token = await requestReset(email);
    const holding = await t.db
      .select()
      .from(schema.verifications)
      .where(
        sql`strpos(${schema.verifications.identifier}, ${token}) > 0 or strpos(${schema.verifications.value}, ${token}) > 0`,
      );
    expect(holding).toEqual([]);
    const [row] = await t.db
      .select({ identifier: schema.verifications.identifier })
      .from(schema.verifications)
      .where(eq(schema.verifications.value, await accountId(email)));
    expect(row?.identifier).toMatch(/^reset-password-sha256:[0-9a-f]{64}$/);

    // Better Auth also tries a submitted token as written, for older links.
    const stored = row?.identifier ?? '';
    for (const guess of [stored, stored.slice(stored.indexOf(':') + 1)]) {
      const refused = await reset(guess);
      expect(refused.status).toBe(400);
      expect(await authErrorCode(refused)).toBe('INVALID_TOKEN');
    }
    expect((await reset(token)).status).toBe(200);
    expect((await reset(token)).status).toBe(400);
    expect((await signIn(new Browser(t.app), email, 'a different long passphrase')).status).toBe(
      200,
    );
  });

  it('takes only the newest link', async () => {
    const { email } = await signedInAccount();
    const older = await requestReset(email);
    const newer = await requestReset(email);
    // The newer request already ended the older link, before either is used.
    const links = await t.db
      .select({ identifier: schema.verifications.identifier })
      .from(schema.verifications)
      .where(eq(schema.verifications.value, await accountId(email)));
    expect(links).toEqual([{ identifier: await storedResetLink(`reset-password:${newer}`) }]);
    const refused = await reset(older);
    expect(refused.status).toBe(400);
    expect(await authErrorCode(refused)).toBe('INVALID_TOKEN');
    expect((await reset(newer)).status).toBe(200);
  });

  it('checks the token Better Auth takes, from the query when the body’s is empty', async () => {
    const { email } = await signedInAccount();
    const older = await requestReset(email);
    await requestReset(email);
    // The newer request ended the older link; put it back, as a missed clean-up would leave it.
    await t.db.insert(schema.verifications).values({
      identifier: await storedResetLink(`reset-password:${older}`),
      value: await accountId(email),
      expiresAt: sql`now() + interval '30 minutes'`,
      createdAt: sql`now() - interval '1 minute'`,
    });
    const refused = await new Browser(t.app).request(`/api/auth/reset-password?token=${older}`, {
      method: 'POST',
      json: { token: '', newPassword: 'a different long passphrase' },
    });
    expect(refused.status).toBe(400);
    expect(await authErrorCode(refused)).toBe('INVALID_TOKEN');
    expect((await signIn(new Browser(t.app), email)).status).toBe(200);
  });

  it('ends the account’s other links once the password is reset', async () => {
    const { email } = await signedInAccount();
    const token = await requestReset(email);
    // A link from before tokens were hashed, still live, left beside the newer one.
    await t.db.insert(schema.verifications).values({
      identifier: 'reset-password:legacylinkstilllive00000',
      value: await accountId(email),
      expiresAt: sql`now() + interval '10 minutes'`,
      createdAt: sql`now() - interval '1 minute'`,
    });
    expect((await reset(token)).status).toBe(200);
    expect((await reset('legacylinkstilllive00000', 'yet another long passphrase')).status).toBe(
      400,
    );
    expect((await signIn(new Browser(t.app), email, 'a different long passphrase')).status).toBe(
      200,
    );
  });

  it('refuses an older link even when a newer one was stored after the clean-up', async () => {
    const { email } = await signedInAccount();
    const older = await requestReset(email);
    // As a request finishing at the same moment would leave it.
    await t.db.insert(schema.verifications).values({
      identifier: await storedResetLink('reset-password:concurrentlinknewer00000'),
      value: await accountId(email),
      expiresAt: sql`now() + interval '30 minutes'`,
      createdAt: sql`now() + interval '1 second'`,
    });
    const refused = await reset(older);
    expect(refused.status).toBe(400);
    expect(await authErrorCode(refused)).toBe('INVALID_TOKEN');
    expect((await reset('concurrentlinknewer00000')).status).toBe(200);
  });

  it('answers a known and an unknown address alike, and no sooner than the floor', async () => {
    const { email } = await signedInAccount();
    await requestReset(email);
    const ask = async (address: string) => {
      const started = performance.now();
      const res = await new Browser(t.app).request('/api/auth/request-password-reset', {
        method: 'POST',
        json: { email: address, redirectTo: '/reset-password' },
      });
      return { status: res.status, body: await res.text(), ms: performance.now() - started };
    };
    const known = await ask(email);
    const unknown = await ask(uniqueEmail());
    expect({ ...known, ms: 0 }).toEqual({ ...unknown, ms: 0 });
    expect(known.status).toBe(200);
    expect(Math.min(known.ms, unknown.ms)).toBeGreaterThanOrEqual(EQUAL_TIME_FLOOR_MS - 1);
  });

  it('still takes a link stored before tokens were hashed, until it expires', async () => {
    const { email } = await signedInAccount();
    const userId = await accountId(email);
    const plain = (token: string, expiresAt: ReturnType<typeof sql>) =>
      t.db
        .insert(schema.verifications)
        .values({ identifier: `reset-password:${token}`, value: userId, expiresAt });
    await plain('olderlinkexpired00000000', sql`now() - interval '1 second'`);
    expect((await reset('olderlinkexpired00000000')).status).toBe(400);

    await plain('olderlinkstillgood000000', sql`now() + interval '10 minutes'`);
    const callback = await new Browser(t.app).request(
      '/api/auth/reset-password/olderlinkstillgood000000?callbackURL=%2Freset-password',
    );
    expect(callback.headers.get('location')).toContain('token=olderlinkstillgood000000');
    expect((await reset('olderlinkstillgood000000')).status).toBe(200);
    expect((await reset('olderlinkstillgood000000')).status).toBe(400);
    expect((await signIn(new Browser(t.app), email, 'a different long passphrase')).status).toBe(
      200,
    );
  });

  it('keeps an opened link’s token out of the rate limiter’s table', async () => {
    const limited = await scratchApp({ rateLimit: true });
    const browser = new Browser(limited.app);
    await browser.request('/api/auth/reset-password/openedlinktoken000000000?callbackURL=%2F');
    await browser.request('/api/auth/reset-password', {
      method: 'POST',
      json: { token: 'submittedtoken0000000000', newPassword: 'a different long passphrase' },
    });
    const keys = (await limited.db.select({ key: schema.rateLimits.key }).from(schema.rateLimits))
      .map(({ key }) => key)
      .join('\n');
    expect(keys).toContain('/reset-password');
    expect(keys).not.toContain('openedlinktoken');
    expect(keys).not.toContain('submittedtoken');
  });
});

describe('the password changed notice', () => {
  const CHANGED = 'Your WikiStow password changed';
  const noticesTo = (email: string) =>
    t.mails.filter((m) => m.to === email && m.subject === CHANGED);
  const changePassword = (browser: Browser, current: string, revokeOtherSessions = true) =>
    browser.request('/api/auth/change-password', {
      method: 'POST',
      json: {
        currentPassword: current,
        newPassword: 'a changed long passphrase',
        revokeOtherSessions,
      },
    });

  it('goes to the address after a reset, saying when and what to do, linking only to sign-in', async () => {
    const { email } = await signedInAccount();
    await resetPassword(t, email, 'a different long passphrase');
    const [notice, ...more] = noticesTo(email);
    expect(more).toEqual([]);
    expect(notice?.text).toMatch(
      /^The password for your WikiStow account was reset with an emailed link on \w+, \w+ \d{1,2}, \d{4} at \d\d:\d\d UTC\. Your other sessions were signed out\./,
    );
    expect(notice?.text).toContain('"Forgot password"');
    expect(notice?.text).toContain('administrator');
    // Its one link is to sign-in; the footer after it only names the server.
    const [body, footer] = notice?.text.split('\n\nSent by the WikiStow at ') ?? [];
    expect(body?.match(/https?:\/\/\S+/g)).toEqual([`${ORIGIN}/sign-in`]);
    expect(footer).toBe(`${ORIGIN}. You got this email because this is the account's address.\n`);
    expect(notice?.html).toContain('>Open the sign-in page</a>');
  });

  it('goes after a change while signed in, and not after a refused one', async () => {
    const { browser, email } = await signedInAccount();
    expect((await changePassword(browser, 'not the current password')).status).toBe(400);
    expect(noticesTo(email)).toEqual([]);
    expect((await changePassword(browser, PASSWORD)).status).toBe(200);
    const notices = noticesTo(email);
    expect(notices).toHaveLength(1);
    expect(notices[0]?.text).toMatch(
      /was changed while signed in on .+ UTC\. Your other sessions were signed out\./,
    );
  });

  it('says other sessions stay signed in when the change kept them', async () => {
    const { browser, email } = await signedInAccount();
    expect((await changePassword(browser, PASSWORD, false)).status).toBe(200);
    expect(noticesTo(email)[0]?.text).toContain('Your other sessions stay signed in.');
  });

  it.each(['reset', 'change'] as const)(
    'never holds up or undoes a %s when it can’t be sent',
    async (how) => {
      const { browser, email } = await signedInAccount();
      // A reset mails its link first, so the transport fails only after that.
      const token = how === 'reset' ? await requestReset(email) : '';
      const deliver = t.mails.push.bind(t.mails);
      const failedBefore = t.logs.filter((l) => l.event === 'mail-failed').length;
      t.mails.push = () => {
        throw new Error('the mail server is down');
      };
      try {
        const done =
          how === 'reset'
            ? await reset(token, 'a changed long passphrase')
            : await changePassword(browser, PASSWORD);
        expect(done.status).toBe(200);
        await expect
          .poll(() => t.logs.filter((l) => l.event === 'mail-failed').length)
          .toBe(failedBefore + 1);
      } finally {
        t.mails.push = deliver;
      }
      expect((await signIn(new Browser(t.app), email, 'a changed long passphrase')).status).toBe(
        200,
      );
      // Signed out by a reset, or kept by a change made with revokeOtherSessions.
      expect((await browser.request('/api/me')).status).toBe(how === 'reset' ? 401 : 200);
    },
  );
});

describe('changing the email address', () => {
  it('needs a recent sign-in, and changes nothing until the new address opens its link', async () => {
    const { browser, email } = await signedInAccount();
    await t.db
      .update(schema.sessions)
      .set({ authenticatedAt: sql`now() - interval '11 minutes'` })
      .where(eq(schema.sessions.userId, sql`(select id from users where email = ${email})`));
    const next = uniqueEmail();
    const ask = () => browser.request('/api/me/email', { method: 'POST', json: { email: next } });
    expect(await errorCode(await ask())).toBe('reauth-required');
    const reauth = { method: 'POST', json: { password: PASSWORD } };
    expect((await browser.request('/api/me/reauth', reauth)).status).toBe(200);
    expect((await ask()).status).toBe(200);

    expect((await signIn(new Browser(t.app), next)).status).toBe(401);
    expect((await signIn(new Browser(t.app), email)).status).toBe(200);

    const token = new URL(linkIn(lastMailTo(t.mails, next)), ORIGIN).searchParams.get('token');
    const confirm = () =>
      new Browser(t.app).request('/api/accounts/email/confirm', {
        method: 'POST',
        json: { token },
      });
    expect(await (await confirm()).json()).toEqual({ email: next });
    expect((await signIn(new Browser(t.app), next)).status).toBe(200);
    expect((await signIn(new Browser(t.app), email)).status).toBe(401);
    expect(lastMailTo(t.mails, email)?.text).toContain(next);
    expect(await errorCode(await confirm())).toBe('email-link-invalid');
  });
});

describe('a suspended account', () => {
  it('is refused on its next request and cannot sign in again', async () => {
    const { browser, email } = await signedInAccount();
    // Set directly, without deleting sessions, to prove every request re-checks.
    await t.db
      .update(schema.users)
      .set({ suspendedAt: new Date() })
      .where(eq(schema.users.email, email));
    const res = await browser.request('/api/me');
    expect(res.status).toBe(403);
    expect(await errorCode(res)).toBe('account-suspended');
    const again = await signIn(new Browser(t.app), email);
    expect(again.status).toBe(403);
    expect(await authErrorCode(again)).toBe('ACCOUNT_SUSPENDED');
  });
});

describe('session renewal', () => {
  /** Two days into a seven-day session: due for renewal. Its expiry, to compare. */
  async function ageing(email: string) {
    const [user] = await t.db.select().from(schema.users).where(eq(schema.users.email, email));
    const [aged] = await t.db
      .update(schema.sessions)
      .set({ expiresAt: sql`now() + interval '5 days'` })
      .where(eq(schema.sessions.userId, user?.id ?? ''))
      .returning({ id: schema.sessions.id, expiresAt: schema.sessions.expiresAt });
    const expiry = async () => {
      const [row] = await t.db
        .select({ expiresAt: schema.sessions.expiresAt })
        .from(schema.sessions)
        .where(eq(schema.sessions.id, aged?.id ?? ''));
      return row?.expiresAt.getTime();
    };
    return { before: aged?.expiresAt.getTime(), expiry };
  }
  const renewed = (res: Response) => /session_token=[^;]+/.test(res.headers.getSetCookie().join());

  it('sends the renewed cookie, so active people stay signed in', async () => {
    const { browser, email } = await signedInAccount();
    const { before, expiry } = await ageing(email);
    const viaApp = await browser.request('/api/me');
    expect(renewed(viaApp)).toBe(true);
    expect(await expiry()).toBeGreaterThan(before ?? Infinity);
  });

  // A browser sends `/api/me` in its session turn, one at a time with what
  // replaces or ends the session. A renewal on any other read could land
  // after a replacement and put the ended session's cookie back (#1182).
  it('renews only on reading who is signed in, or a POST of the session', async () => {
    const { browser, email } = await signedInAccount();
    const { before, expiry } = await ageing(email);
    for (const path of ['/api/ai', '/api/auth/get-session', '/api/auth/list-sessions']) {
      const read = await browser.request(path);
      expect(read.status, path).toBe(200);
      expect(renewed(read), path).toBe(false);
    }
    expect(await expiry()).toBe(before);
    const posted = await browser.request('/api/auth/get-session', { method: 'POST', json: {} });
    expect(renewed(posted)).toBe(true);
    expect(await expiry()).toBeGreaterThan(before ?? Infinity);
  });
});

describe('a session this browser replaced', () => {
  // Changing the password with other devices signed out, as turning
  // two-factor on or off does, gives this browser a new session and ends the
  // old one. A request it sent with the old cookie is answered after the
  // new cookie arrived: its refusal mustn't expire that cookie (#1143).
  it('is refused without expiring the browser’s cookie', async () => {
    const { browser } = await signedInAccount();
    const sentBefore = browser.clone();
    const changed = await browser.request('/api/auth/change-password', {
      method: 'POST',
      json: {
        currentPassword: PASSWORD,
        newPassword: 'another long password 1143',
        revokeOtherSessions: true,
      },
    });
    expect(changed.status).toBe(200);
    const expiring = (res: Response) =>
      res.headers
        .getSetCookie()
        .filter((cookie) => /^[^=]*session_token=(;|$)|max-age=0/i.test(cookie));
    const me = await sentBefore.request('/api/me');
    expect(me.status).toBe(401);
    expect(expiring(me)).toEqual([]);
    const read = await sentBefore.request('/api/auth/get-session');
    expect(await read.json()).toBeNull();
    expect(expiring(read)).toEqual([]);
    // Nor do Better Auth's routes that need a session, as the passkey list
    // that Settings shows beside two-factor.
    for (const path of ['/api/auth/passkey/list-user-passkeys', '/api/auth/list-sessions']) {
      const refused = await sentBefore.request(path);
      expect(refused.status).toBe(401);
      expect(expiring(refused)).toEqual([]);
    }
    // The browser, with the new cookie, is still signed in.
    expect((await browser.request('/api/me')).status).toBe(200);
    // Signing out still expires it.
    const out = await browser.request('/api/auth/sign-out', { method: 'POST', json: {} });
    expect(expiring(out).length).toBeGreaterThan(0);
  });
});

describe('sign-in rate limiting', () => {
  // What @hono/node-server hands the app for a real connection.
  const fromSocket = (address: string) => ({
    incoming: { socket: { remoteAddress: address, remotePort: 5555, remoteFamily: 'IPv4' } },
  });

  it('keys on the socket address, which spoofed headers cannot change', async () => {
    const limited = await scratchApp({ rateLimit: true, trustProxy: false });
    const attempt = (socket: string, spoof: string) =>
      limited.app.request(
        '/api/auth/sign-in/email',
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: limited.config.publicOrigin,
            'x-real-ip': spoof,
            'x-forwarded-for': spoof,
            'x-wikistow-client-address': spoof,
          },
          body: JSON.stringify({
            email: 'target@example.test',
            password: 'wrong password guess',
          }),
        },
        fromSocket(socket),
      );
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++)
      statuses.push((await attempt('198.51.100.1', `203.0.113.${i}`)).status);
    expect(statuses.slice(0, 5).every((s) => s === 401)).toBe(true);
    expect(statuses[5]).toBe(429);
    // A different client has its own allowance; nobody shares one bucket.
    expect((await attempt('198.51.100.2', '203.0.113.99')).status).toBe(401);
  });

  it('slows password guessing per client address', async () => {
    const limited = await scratchApp({ rateLimit: true, trustProxy: true });
    const attempt = (ip: string) =>
      new Browser(limited.app).request('/api/auth/sign-in/email', {
        method: 'POST',
        json: { email: 'target@example.test', password: 'wrong password guess' },
        headers: { 'x-real-ip': ip },
      });
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await attempt('203.0.113.7')).status);
    expect(statuses.slice(0, 5).every((s) => s === 401)).toBe(true);
    expect(statuses[5]).toBe(429);
    // Another client is unaffected.
    expect((await attempt('203.0.113.8')).status).toBe(401);
  });
});

describe('avatars', () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const svg = (body: string) =>
    new TextEncoder().encode(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1">${body}</svg>`,
    );
  // Node needs `duplex` to send a streamed body; the DOM's types don't list it.
  const streams = { duplex: 'half' };
  const upload = (browser: Browser, body: BodyInit, headers: Record<string, string> = {}) =>
    browser.fetch('/api/me/avatar', { method: 'PUT', body, headers, ...streams });
  const avatarOf = async (browser: Browser) =>
    ((await (await browser.request('/api/me')).json()) as { account: { avatar: string | null } })
      .account.avatar;
  const fetchAvatar = (id: string | null) => new Browser(t.app).request(`/api/avatars/${id}`);

  it('changes only the signed-in account’s own avatar, and drops the old image', async () => {
    const alice = (await signedInAccount()).browser;
    const bob = (await signedInAccount()).browser;
    expect((await upload(alice, PNG)).status).toBe(200);
    const before = await avatarOf(alice);
    // Nobody signed out, and no other site, can set or remove one.
    expect((await upload(new Browser(t.app), PNG)).status).toBe(401);
    for (const method of ['PUT', 'DELETE'] as const) {
      const crossSite = await alice.request('/api/me/avatar', {
        method,
        headers: { origin: 'https://evil.example' },
      });
      expect(crossSite.status).toBe(403);
    }

    // Bob's changes reach only Bob's avatar, which anyone may fetch.
    expect((await upload(bob, svg(''))).status).toBe(200);
    expect((await bob.request('/api/me/avatar', { method: 'DELETE' })).status).toBe(200);
    expect(await avatarOf(alice)).toBe(before);
    const served = await fetchAvatar(before);
    expect(served.headers.get('content-type')).toBe('image/png');
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(PNG);

    // Replacing gives a new address, and the old one stops working.
    expect((await upload(alice, svg(''))).status).toBe(200);
    const after = await avatarOf(alice);
    expect(after).not.toBe(before);
    expect((await fetchAvatar(before)).status).toBe(404);
    expect((await alice.request('/api/me/avatar', { method: 'DELETE' })).status).toBe(200);
    expect(await avatarOf(alice)).toBeNull();
    expect((await fetchAvatar(after)).status).toBe(404);
  });

  it('takes images by their bytes, serves SVG sandboxed, and refuses big ones', async () => {
    const { browser } = await signedInAccount();
    // A page claiming to be an image, and SVGs that would run or fetch something.
    for (const body of [
      new TextEncoder().encode('<html><script>alert(1)</script></html>'),
      svg('<script>alert(1)</script>'),
      svg('<rect onload="alert(1)"/>'),
      svg('<image href="https://evil.example/x.png"/>'),
      svg('<style>rect { fill: url(https://evil.example/f) }</style>'),
    ]) {
      expect((await upload(browser, body, { 'content-type': 'image/png' })).status).toBe(415);
    }

    expect((await upload(browser, svg('<rect width="1" height="1"/>'))).status).toBe(200);
    const res = await fetchAvatar(await avatarOf(browser));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/svg+xml');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-security-policy')).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    );
    expect(res.headers.get('content-disposition')).toBe('inline; filename="avatar.svg"');

    // The largest avatar fits the database too.
    const largest = new Uint8Array(accountRoutes.MAX_AVATAR_BYTES);
    largest.set(PNG);
    expect((await upload(browser, largest)).status).toBe(200);

    // Too big whether the length is stated or only found while streaming.
    const big = new Uint8Array(accountRoutes.MAX_AVATAR_BYTES + 1);
    big.set(PNG);
    expect((await upload(browser, big)).status).toBe(413);
    const streamed = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(big);
        controller.close();
      },
    });
    expect((await upload(browser, streamed)).status).toBe(413);
  });
});

describe('the app’s language', () => {
  const at = (seconds: number) => new Date(Date.UTC(2026, 11, 4, 12, 0, seconds)).toISOString();
  const ids = new Map<Browser, string>();
  const setLanguage = async (browser: Browser, language: string, chosenAt = at(0)) => {
    const accountId =
      ids.get(browser) ??
      ((await (await browser.request('/api/me')).json()) as { account: { id: string } }).account.id;
    ids.set(browser, accountId);
    return browser.request('/api/me/language', {
      method: 'PUT',
      json: { language, chosenAt, accountId },
    });
  };
  const kept = async (browser: Browser) =>
    (
      (await (await browser.request('/api/me')).json()) as {
        account: { language: string; languageChosenAt: string | null };
      }
    ).account;

  it('follows the device until the person picks one, and keeps their pick', async () => {
    const { browser } = await signedInAccount();
    expect(await kept(browser)).toMatchObject({ language: 'system', languageChosenAt: null });
    const set = await setLanguage(browser, 'nb', at(1));
    expect(set.status).toBe(200);
    expect(await set.json()).toEqual({ language: 'nb', chosenAt: at(1) });
    // Another sign-in, as on another device, gets the same.
    expect(await kept(browser.clone())).toEqual(
      expect.objectContaining({ language: 'nb', languageChosenAt: at(1) }),
    );
  });

  it('keeps the choice made last, whatever order the saves arrive in', async () => {
    const { browser } = await signedInAccount();
    await setLanguage(browser, 'de', at(5));
    // Chosen before German, arriving after it: it changes nothing.
    const late = await setLanguage(browser, 'fr', at(4));
    expect(await late.json()).toEqual({ language: 'de', chosenAt: at(5) });
    expect(await kept(browser)).toMatchObject({ language: 'de', languageChosenAt: at(5) });
    await setLanguage(browser, 'system', at(6));
    expect(await kept(browser)).toMatchObject({ language: 'system', languageChosenAt: at(6) });
  });

  it('refuses a choice made for another account', async () => {
    const ada = await signedInAccount();
    const bea = await signedInAccount();
    const beaId = (
      (await (await bea.browser.request('/api/me')).json()) as { account: { id: string } }
    ).account.id;
    const sent = await ada.browser.request('/api/me/language', {
      method: 'PUT',
      json: { language: 'nb', chosenAt: at(1), accountId: beaId },
    });
    expect(sent.status).toBe(400);
    expect(await errorCode(sent)).toBe('binding-mismatch');
    expect((await kept(ada.browser)).language).toBe('system');
    expect((await kept(bea.browser)).language).toBe('system');
  });

  it('refuses a language the app doesn’t list', async () => {
    const { browser } = await signedInAccount();
    expect((await setLanguage(browser, 'tlh')).status).toBe(400);
    expect((await kept(browser)).language).toBe('system');
  });

  it('reads a language it no longer lists as the device’s', async () => {
    const { browser, email } = await signedInAccount();
    await t.db.update(schema.users).set({ language: 'tlh' }).where(eq(schema.users.email, email));
    expect((await kept(browser)).language).toBe('system');
  });
});
