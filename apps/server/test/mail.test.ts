import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { SMTPServer } from 'smtp-server';
import { describe, expect, it } from 'vite-plus/test';
import { escapeHtml, letter, MARK_CID } from '../src/mail/layout.ts';
import { smtpDeliver, type Mail } from '../src/mail/mailer.ts';
import { MARK_PNG_BASE64 } from '../src/mail/mark.ts';
import {
  accountExistsMail,
  confirmNewEmailMail,
  emailChangedMail,
  invitationMail,
  PASSKEY_NAME_LIMIT,
  passwordChangedMail,
  resetPasswordMail,
  setPasswordMail,
  signInChangedMail,
  testMail,
  verifyEmailMail,
} from '../src/mail/templates.ts';

const ORIGIN = 'https://wiki.example';
const URL_ = 'https://wiki.example/reset-password?token=abc&setup=1';
const TO = 'ada@example.test';

/** Every email, with its heading, button (if any) and footer reason. */
const EMAILS: [Mail, string, string | null, string][] = [
  [
    invitationMail(TO, URL_, 'Grace', ORIGIN),
    'Grace invited you to WikiStow',
    'Create your account',
    'You got this email because Grace invited this address.',
  ],
  [
    verifyEmailMail(TO, URL_, ORIGIN),
    'Confirm your email',
    'Confirm email',
    'You got this email because someone created an account there with this address.',
  ],
  [
    accountExistsMail(TO, URL_, ORIGIN),
    'You already have an account',
    'Sign in',
    'You got this email because someone tried to create an account there with this address.',
  ],
  [
    resetPasswordMail(TO, URL_, ORIGIN),
    'Reset your password',
    'Choose a new password',
    'You got this email because someone asked to reset the password for this address.',
  ],
  [
    setPasswordMail(TO, URL_, ORIGIN),
    'Finish setting up your account',
    'Choose name and password',
    'You got this email because an account there has this address and no password yet.',
  ],
  [
    confirmNewEmailMail(TO, URL_, ORIGIN),
    'Confirm your new email',
    'Confirm new email',
    'You got this email because someone asked to move an account there to this address.',
  ],
  [
    emailChangedMail(TO, 'new@example.test', ORIGIN),
    'Your email changed',
    null,
    "You got this email because this was the account's address until the change.",
  ],
  [
    passwordChangedMail(
      TO,
      URL_,
      { at: new Date('2026-12-05T21:14:00Z'), via: 'change', othersSignedOut: false },
      ORIGIN,
    ),
    'Your password changed',
    'Open the sign-in page',
    "You got this email because this is the account's address.",
  ],
  ...(
    [
      [{ kind: 'two-factor-on' }, 'Two-factor sign-in turned on'],
      [{ kind: 'two-factor-off' }, 'Two-factor sign-in turned off'],
      [{ kind: 'backup-codes' }, 'New backup codes'],
      [{ kind: 'passkey-added', name: 'Work laptop' }, 'Passkey added'],
      [{ kind: 'passkey-removed', name: null }, 'Passkey removed'],
    ] as const
  ).map(([change, heading]): [Mail, string, string, string] => [
    signInChangedMail(TO, URL_, { ...change, at: new Date('2026-12-05T21:14:00Z') }, ORIGIN),
    heading,
    'Open the sign-in page',
    "You got this email because this is the account's address.",
  ]),
  [
    testMail(TO, ORIGIN),
    'Test email',
    null,
    'You got this email because an administrator sent a test to this address.',
  ],
];

const anchors = (html: string) => [...html.matchAll(/<a\b[^>]*>/g)].map((m) => m[0]);

describe('emails', () => {
  it.each(EMAILS)(
    'lays out %#: heading, button, link and footer in both parts',
    (mail, heading, button, reason) => {
      const footer = `Sent by the WikiStow at ${ORIGIN}. ${reason}`;
      expect(mail.text.endsWith(`\n\n${footer}\n`)).toBe(true);
      expect(mail.html).toContain(`>${escapeHtml(heading)}</h1>`);
      expect(mail.html).toContain(
        `Sent by the WikiStow at <strong>${ORIGIN}</strong>. ${escapeHtml(reason)}`,
      );
      if (button === null) {
        expect(anchors(mail.html)).toEqual([]);
        expect(mail.html).not.toContain('If the button doesn');
      } else {
        // The button and the link written out, both to the email's link.
        expect(mail.text).toContain(`\n\n${URL_}\n`);
        const href = `href="${escapeHtml(URL_)}"`;
        expect(anchors(mail.html)).toHaveLength(2);
        expect(anchors(mail.html).every((a) => a.includes(href))).toBe(true);
        expect(mail.html).toContain(`>${button}</a>`);
        expect(mail.html).toContain(
          'If the button doesn&#39;t work, paste this link into your browser:',
        );
      }
      // The first link in the text is still the email's own (tests and people use it).
      if (button !== null) expect(mail.text.match(/https?:\/\/\S+/)?.[0]).toBe(URL_);
    },
  );

  it.each(EMAILS)('loads nothing from a server: %#', (mail) => {
    const sources = [...mail.html.matchAll(/\b(?:src|background)=["']?([^"'\s>]+)/g)].map(
      (m) => m[1],
    );
    expect(sources).toEqual([`cid:${MARK_CID}`]);
    expect(mail.html).not.toMatch(/<link\b|@import|url\(|@font-face/i);
    // Dark mode comes from the colour-scheme rule, with the light palette inline.
    expect(mail.html).toContain('@media (prefers-color-scheme: dark)');
    expect(mail.html).toContain('#131110');
    // Outlook on Windows ignores max-width; a fixed 560px table holds it there.
    expect(mail.html).toContain('<!--[if mso]><table role="presentation" width="560"');
  });

  it('keeps the plain text wording, with the footer line after it', () => {
    expect(resetPasswordMail(TO, URL_, ORIGIN).text).toBe(
      `Use this link to choose a new password. It expires in 30 minutes.\n\n${URL_}\n\n` +
        `Resetting your password signs out your other sessions. It does not change your vault ` +
        `passphrase, and it can't unlock your encrypted pages.\n\n` +
        `If you didn't ask for this, ignore this message.\n\n` +
        `Sent by the WikiStow at ${ORIGIN}. You got this email because someone asked to reset ` +
        `the password for this address.\n`,
    );
  });

  describe('a sign-in notice', () => {
    const at = new Date('2026-12-05T21:14:00Z');
    const added = (name: string | null) =>
      signInChangedMail(TO, URL_, { kind: 'passkey-added', name, at }, ORIGIN).text;

    it('says what changed and when, in UTC, and what to do if it was someone else', () => {
      expect(signInChangedMail(TO, URL_, { kind: 'two-factor-off', at }, ORIGIN).text).toBe(
        'Two-factor sign-in was turned off for your WikiStow account on Saturday, December 5, ' +
          '2026 at 21:14 UTC. Signing in with the password no longer needs a code, and the ' +
          'backup codes no longer work.\n\n' +
          "If you made this change, there's nothing more to do. You can sign in here:\n\n" +
          `${URL_}\n\n` +
          "If you didn't, someone else may be able to sign in to your account. Sign in, then " +
          "in Settings → Sign-in remove any passkey you don't recognize and change your " +
          'password.\n\n' +
          'Ask your WikiStow administrator for help.\n\n' +
          `Sent by the WikiStow at ${ORIGIN}. You got this email because this is the ` +
          "account's address.\n",
      );
    });

    it('quotes a passkey name on one line, without reordering marks, cut short', () => {
      expect(added('Work\n\nlaptop‮‏')).toMatch(/^A passkey named "Work laptop" was added /);
      expect(added('YubiKey 5.7 NFC')).toMatch(/^A passkey named "YubiKey 5.7 NFC" was added /);
      // Only the start of a very long name is read.
      expect(added(`Ada${'\u0301'.repeat(100_000)}`)).toMatch(/^A passkey named "Ada\u0301+…" was/);
      expect(added('x'.repeat(100_000)).length).toBeLessThan(2_000);
      expect(added('  \n\t')).toMatch(/^A passkey was added /);
      expect(added(null)).toMatch(/^A passkey was added /);
      // Counted as people see characters: a family emoji is one.
      const family = '👩‍👩‍👧';
      const long = `${family.repeat(PASSKEY_NAME_LIMIT)}more`;
      expect(added(long)).toMatch(
        new RegExp(`^A passkey named "${family.repeat(PASSKEY_NAME_LIMIT)}…" was added `),
      );
    });
  });

  describe('escapes every value in the HTML', () => {
    const hostile = [
      '<script>alert(1)</script>',
      '"><a href="https://evil.example">click</a>',
      "'><img src=x onerror=alert(1)>",
    ];

    it.each(hostile)('an inviter named %s comes out as text', (name) => {
      const mail = invitationMail(TO, URL_, name, ORIGIN);
      expect(mail.html).not.toContain(name);
      expect(mail.html).toContain(escapeHtml(name));
      expect(mail.html).not.toMatch(/<script|evil\.example"|<img src=x/);
      expect(anchors(mail.html)).toHaveLength(2);
      expect([...mail.html.matchAll(/<img\b/g)]).toHaveLength(1);
      // Heading, message, footer reason and <title> each carry the name.
      expect(mail.html.split(escapeHtml(name)).length - 1).toBe(4);
      // The plain text part keeps the name as written.
      expect(mail.text).toContain(name);
    });

    it.each(hostile)('a new address of %s comes out as text', (value) => {
      const mail = emailChangedMail(TO, value, ORIGIN);
      expect(mail.html).not.toContain(value);
      expect(mail.html).toContain(escapeHtml(value));
      expect(anchors(mail.html)).toEqual([]);
    });

    it.each(['<script>alert(1)', '"><img src=x onerror=alert(1)>', "'><b>Ada's & co"])(
      'a passkey named %s comes out as text',
      (name) => {
        for (const kind of ['passkey-added', 'passkey-removed'] as const) {
          const mail = signInChangedMail(TO, URL_, { kind, name, at: new Date() }, ORIGIN);
          expect(mail.html).not.toContain(name);
          expect(mail.html).toContain(escapeHtml(`"${name}"`));
          expect(mail.html).not.toMatch(/<script|evil\.example"|<img src=x/);
          expect(anchors(mail.html)).toHaveLength(2);
          expect(mail.text).toContain(`"${name}"`);
        }
      },
    );

    it.each([
      'https://evil.example',
      'evil.example',
      'help@evil.example',
      'see evil/help',
      'Call +1 (555) 010-9999',
    ])('leaves out a passkey name a mail app could link: %s', (name) => {
      const mail = signInChangedMail(
        TO,
        URL_,
        { kind: 'passkey-added', name, at: new Date() },
        ORIGIN,
      );
      expect(mail.text).toMatch(/^A passkey was added /);
      expect(mail.text).not.toContain(name);
      expect(mail.html).not.toContain(escapeHtml(name));
    });

    it('escapes the link and the installation address', () => {
      const url = 'https://wiki.example/x?a="><script>alert(1)</script>&b=1';
      const origin = 'https://wiki.example/"><script>alert(2)</script>';
      const mail = verifyEmailMail(TO, url, origin);
      expect(mail.html).not.toContain('<script');
      expect(mail.html).toContain(`href="${escapeHtml(url)}"`);
      expect(mail.html).toContain(`<strong>${escapeHtml(origin)}</strong>`);
      expect(anchors(mail.html)).toHaveLength(2);
    });

    it('refuses a link that is not http(s)', () => {
      expect(() =>
        letter('s', ORIGIN, {
          heading: 'h',
          message: [],
          link: { url: 'javascript:alert(1)', label: 'x' },
          reason: 'r',
        }),
      ).toThrow(/http/);
    });
  });

  it('carries the committed mark.png', () => {
    // Named by its bytes, so a changed mark gets a new Content-ID.
    expect(MARK_CID).toMatch(/^mark-[0-9a-f]{16}@wikistow$/);
    const png = readFileSync(new URL('../src/mail/mark.png', import.meta.url));
    expect(MARK_PNG_BASE64).toBe(png.toString('base64'));
  });

  it('sends text and HTML as alternatives, with the mark attached by CID', async () => {
    let raw = '';
    const server = new SMTPServer({
      authOptional: true,
      disabledCommands: ['STARTTLS'],
      onData(stream, _session, callback) {
        stream.on('data', (chunk: Buffer) => (raw += chunk.toString()));
        stream.on('end', () => callback());
      },
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = server.server.address() as AddressInfo;
      const deliver = smtpDeliver({
        from: 'WikiStow <wiki@example.test>',
        connection: {
          host: '127.0.0.1',
          port,
          security: 'none',
          username: null,
          password: null,
        },
      });
      await deliver(testMail(TO, ORIGIN));
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    expect(raw).toMatch(/Content-Type: multipart\/alternative/i);
    expect(raw).toMatch(/Content-Type: text\/plain/i);
    expect(raw).toMatch(/Content-Type: multipart\/related/i);
    expect(raw).toMatch(/Content-Type: text\/html/i);
    expect(raw).toMatch(/Content-Type: image\/png/i);
    expect(raw).toContain(`Content-ID: <${MARK_CID}>`);
    expect(raw).toMatch(/Content-Disposition: inline/i);
  });
});
