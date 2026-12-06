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

/** Says when, in UTC (`Saturday, 5 December 2026 at 21:14 UTC`), and how; links only to sign-in. */
export const passwordChangedMail = (
  to: string,
  signInUrl: string,
  change: { at: Date; via: 'reset' | 'change'; othersSignedOut: boolean },
  origin: string,
): Mail => {
  const utc = { timeZone: 'UTC' } as const;
  const day = change.at.toLocaleDateString('en-GB', {
    ...utc,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  const time = change.at.toLocaleTimeString('en-GB', {
    ...utc,
    hour: '2-digit',
    minute: '2-digit',
  });
  return mail(to, 'Your WikiStow password changed', origin, {
    heading: 'Your password changed',
    message: [
      `The password for your WikiStow account was ` +
        `${change.via === 'reset' ? 'reset with an emailed link' : 'changed while signed in'} ` +
        `on ${day} at ${time} UTC. ` +
        (change.othersSignedOut
          ? 'Your other sessions were signed out.'
          : 'Your other sessions stay signed in.'),
      "If you made this change, there's nothing more to do. You can sign in here:",
    ],
    link: { url: signInUrl, label: 'Open the sign-in page' },
    aside: [
      'If you didn\'t, use "Forgot password" on that page to set a new password, ' +
        'and ask your WikiStow administrator for help.',
    ],
    reason: "You got this email because this is the account's address.",
  });
};

export const testMail = (to: string, origin: string): Mail =>
  mail(to, 'WikiStow test email', origin, {
    heading: 'Test email',
    message: [`This is a test from the WikiStow at ${origin}. Mail from it reaches you.`],
    reason: 'You got this email because an administrator sent a test to this address.',
  });
