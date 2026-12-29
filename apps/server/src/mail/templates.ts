import { EMAIL_CHANGE_LINK_TTL_HOURS, SETUP_LINK_TTL_HOURS } from '@wikistow/server';
import { letter, type Letter } from './layout.ts';
import type { Mail } from './mailer.ts';

// Every email is sent as plain text and as HTML (multipart/alternative),
// both from one Letter, so the two parts say the same. `origin` is the
// installation's public address, named in the footer.

const mail = (to: string, subject: string, origin: string, words: Letter): Mail => ({
  to,
  subject,
  ...letter(subject, origin, words),
});

export const verifyEmailMail = (to: string, url: string, origin: string): Mail =>
  mail(to, 'Confirm your email for WikiStow', origin, {
    heading: 'Confirm your email',
    message: ['Confirm this address to finish setting up your WikiStow account:'],
    link: { url, label: 'Confirm email' },
    aside: ["If you didn't create an account, ignore this message."],
    reason: 'You got this email because someone created an account there with this address.',
  });

export const accountExistsMail = (to: string, signInUrl: string, origin: string): Mail =>
  mail(to, 'Your WikiStow account', origin, {
    heading: 'You already have an account',
    message: [
      'Someone tried to create a WikiStow account with this address, which already has one.',
      'If that was you, sign in here, or use "Forgot password" on that page:',
    ],
    link: { url: signInUrl, label: 'Sign in' },
    aside: ["If it wasn't you, ignore this message. Nothing has changed."],
    reason:
      'You got this email because someone tried to create an account there with this address.',
  });

export const invitationMail = (to: string, url: string, inviter: string, origin: string): Mail =>
  mail(to, `${inviter} invited you to WikiStow`, origin, {
    heading: `${inviter} invited you to WikiStow`,
    message: [
      `${inviter} invited you to their WikiStow, a private wiki for family and friends.`,
      'Create your account with this link. It works once and expires in 7 days.',
    ],
    link: { url, label: 'Create your account' },
    reason: `You got this email because ${inviter} invited this address.`,
  });

export const resetPasswordMail = (to: string, url: string, origin: string): Mail =>
  mail(to, 'Reset your WikiStow password', origin, {
    heading: 'Reset your password',
    message: ['Use this link to choose a new password. It expires in 30 minutes.'],
    link: { url, label: 'Choose a new password' },
    aside: [
      'Resetting your password signs out your other sessions. It does not change your vault ' +
        "passphrase, and it can't unlock your encrypted pages.",
      "If you didn't ask for this, ignore this message.",
    ],
    reason: 'You got this email because someone asked to reset the password for this address.',
  });

export const setPasswordMail = (to: string, url: string, origin: string): Mail =>
  mail(to, 'Finish setting up your WikiStow account', origin, {
    heading: 'Finish setting up your account',
    message: [
      'Use this link to choose your name and password. That also confirms this email address. ' +
        `It works once and expires in ${SETUP_LINK_TTL_HOURS} hours.`,
    ],
    link: { url, label: 'Choose name and password' },
    aside: [
      'Then sign in with this address and your new password.',
      "If you didn't ask for an account, ignore this message. Nobody can sign in to it until " +
        'this link is used.',
    ],
    reason: 'You got this email because an account there has this address and no password yet.',
  });

export const confirmNewEmailMail = (to: string, url: string, origin: string): Mail =>
  mail(to, 'Confirm your new email for WikiStow', origin, {
    heading: 'Confirm your new email',
    message: [
      "Use this link to make this your WikiStow account's email address. " +
        `It works once and expires in ${EMAIL_CHANGE_LINK_TTL_HOURS} hours.`,
    ],
    link: { url, label: 'Confirm new email' },
    aside: [
      'Until then, the account keeps its current address.',
      "If you didn't ask for this, ignore this message. Nothing changes.",
    ],
    reason: 'You got this email because someone asked to move an account there to this address.',
  });

export const emailChangedMail = (to: string, newEmail: string, origin: string): Mail =>
  mail(to, 'Your WikiStow email changed', origin, {
    heading: 'Your email changed',
    message: [
      `Your WikiStow account now uses ${newEmail}. Sign in with that address from now on, ` +
        'and account mail goes there.',
    ],
    aside: ["If you didn't make this change, ask your WikiStow administrator for help."],
    reason: "You got this email because this was the account's address until the change.",
  });

/** When, in UTC: `Saturday, December 5, 2026 at 21:14 UTC`. */
function utcWhen(at: Date): string {
  const utc = { timeZone: 'UTC' } as const;
  const day = at.toLocaleDateString('en-US', {
    ...utc,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  const time = at.toLocaleTimeString('en-GB', { ...utc, hour: '2-digit', minute: '2-digit' });
  return `${day} at ${time} UTC`;
}

const MADE_IT = "If you made this change, there's nothing more to do. You can sign in here:";
const SIGN_IN_LABEL = 'Open the sign-in page';
const ACCOUNT_ADDRESS = "You got this email because this is the account's address.";

/** Says when, in UTC (`Saturday, December 5, 2026 at 21:14 UTC`), and how; links only to sign-in. */
export const passwordChangedMail = (
  to: string,
  signInUrl: string,
  change: { at: Date; via: 'reset' | 'change'; othersSignedOut: boolean },
  origin: string,
): Mail =>
  mail(to, 'Your WikiStow password changed', origin, {
    heading: 'Your password changed',
    message: [
      `The password for your WikiStow account was ` +
        `${change.via === 'reset' ? 'reset with an emailed link' : 'changed while signed in'} ` +
        `on ${utcWhen(change.at)}. ` +
        (change.othersSignedOut
          ? 'Your other sessions were signed out.'
          : 'Your other sessions stay signed in.'),
      MADE_IT,
    ],
    link: { url: signInUrl, label: SIGN_IN_LABEL },
    aside: [
      'If you didn\'t, use "Forgot password" on that page to set a new password, ' +
        'and ask your WikiStow administrator for help.',
    ],
    reason: ACCOUNT_ADDRESS,
  });

/** A change to how an account signs in, other than its password (#964). */
export type SignInChange =
  | { kind: 'two-factor-on' | 'two-factor-off' | 'backup-codes' }
  | { kind: 'passkey-added' | 'passkey-removed'; name: string | null };

/** Longest passkey name quoted in a notice; the rest is cut. */
export const PASSKEY_NAME_LIMIT = 64;
/** How much of a name is read at most, in UTF-16 units: plenty for the limit. */
const NAME_READ_LIMIT = PASSKEY_NAME_LIMIT * 8;

/**
 * Names a notice leaves out: ones a mail app could turn into a link (a
 * scheme, a slash, an @, or a dot before a letter, as in a domain), or a
 * phone number (seven digits or more).
 */
const LINK_LIKE = /\/|@|\.\p{L}|(?:\p{Nd}\D*){7}/u;

/**
 * A passkey's name as a notice quotes it: on one line, without characters
 * that reorder text, and cut short. Anyone who adds a passkey names it, so a
 * name that could become a link in the notice is left out.
 */
function quotedName(name: string | null): string | null {
  if (name === null) return null;
  // Only the start is read; the rest would be cut anyway. Never half a pair.
  const start = name.slice(0, NAME_READ_LIMIT).replace(/[\uD800-\uDBFF]$/, '');
  const plain = start
    .replace(/[\p{Cc}\p{Bidi_Control}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!plain || LINK_LIKE.test(plain)) return null;
  // Cut between characters as people see them, so an emoji stays whole.
  const chars: string[] = [];
  for (const { segment } of new Intl.Segmenter('en').segment(plain)) {
    if (chars.length === PASSKEY_NAME_LIMIT) return `"${chars.join('').trimEnd()}…"`;
    chars.push(segment);
  }
  return name.length > NAME_READ_LIMIT ? `"${plain}…"` : `"${plain}"`;
}

/** Subject, heading and what happened, for each change. */
function signInChangeWords(change: SignInChange, when: string) {
  switch (change.kind) {
    case 'two-factor-on':
      return {
        subject: 'Two-factor sign-in turned on for your WikiStow account',
        heading: 'Two-factor sign-in turned on',
        what:
          `Two-factor sign-in was turned on for your WikiStow account on ${when}. ` +
          'Signing in with the password now also needs a code from an authenticator app, or ' +
          'one of the backup codes.',
      };
    case 'two-factor-off':
      return {
        subject: 'Two-factor sign-in turned off for your WikiStow account',
        heading: 'Two-factor sign-in turned off',
        what:
          `Two-factor sign-in was turned off for your WikiStow account on ${when}. ` +
          'Signing in with the password no longer needs a code, and the backup codes no longer work.',
      };
    case 'backup-codes':
      return {
        subject: 'New backup codes for your WikiStow account',
        heading: 'New backup codes',
        what:
          `New backup codes for two-factor sign-in were made for your WikiStow account on ` +
          `${when}. The old ones no longer work.`,
      };
    case 'passkey-added': {
      const name = quotedName(change.name);
      return {
        subject: 'A passkey was added to your WikiStow account',
        heading: 'Passkey added',
        what:
          `${name ? `A passkey named ${name}` : 'A passkey'} was added to your WikiStow ` +
          `account on ${when}. It signs in on its own, without the password or a code.`,
      };
    }
    case 'passkey-removed': {
      const name = quotedName(change.name);
      return {
        subject: 'A passkey was removed from your WikiStow account',
        heading: 'Passkey removed',
        what:
          `${name ? `The passkey named ${name}` : 'A passkey'} was removed from your WikiStow ` +
          `account on ${when}. It no longer signs in.`,
      };
    }
  }
}

/**
 * Tells the account's address that two-factor sign-in or a passkey changed:
 * what, when (UTC), and what to do if it wasn't them. Links only to sign-in.
 */
export const signInChangedMail = (
  to: string,
  signInUrl: string,
  change: SignInChange & { at: Date },
  origin: string,
): Mail => {
  const { subject, heading, what } = signInChangeWords(change, utcWhen(change.at));
  return mail(to, subject, origin, {
    heading,
    message: [what, MADE_IT],
    link: { url: signInUrl, label: SIGN_IN_LABEL },
    aside: [
      "If you didn't, someone else may be able to sign in to your account. Sign in, then in " +
        "Settings → Sign-in remove any passkey you don't recognize and change your password.",
      'Ask your WikiStow administrator for help.',
    ],
    reason: ACCOUNT_ADDRESS,
  });
};

export const testMail = (to: string, origin: string): Mail =>
  mail(to, 'WikiStow test email', origin, {
    heading: 'Test email',
    message: [`This is a test from the WikiStow at ${origin}. Mail from it reaches you.`],
    reason: 'You got this email because an administrator sent a test to this address.',
  });
