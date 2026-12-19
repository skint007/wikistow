// You → Administration (#1267): accounts, invitations, and the server's
// registration, mail and AI settings, for an administrator, as the web's
// admin pages (`packages/ui/src/routes/_app/admin/*`) have them. Every
// admin route needs an administrator, and each that changes something a
// recent sign-in (`reauth-required`, which `useReauth` answers).
import { createApiClient, ApiError } from '@wikistow/client/api';
import { accountRoutes, adminRoutes, type aiRoutes } from '@wikistow/contracts';
import type { z } from 'zod';
import { isolated, shown } from './pages';
import { sessionFetch, type Session } from './session';
import { filled, type Words } from './words';

/**
 * How long an admin request waits for its answer. A test email waits for
 * the mail server (up to 35 seconds of its own limits), and a check of the
 * AI provider for the provider, so it is longer than other requests.
 */
export const ADMIN_WAIT_MS = 60_000;

/** The admin routes, sent with the session's cookie as it is at each request. */
export function adminApi(session: Session, send: typeof fetch) {
  const signedIn = sessionFetch(session, send);
  return createApiClient({
    baseUrl: session.server,
    fetch: (url, init) => signedIn(url, { ...init, signal: AbortSignal.timeout(ADMIN_WAIT_MS) }),
  });
}
export type AdminApi = ReturnType<typeof adminApi>;

export type AdminAccount = z.output<typeof adminRoutes.AdminAccount>;
export type Invitation = z.output<typeof adminRoutes.PendingInvitation>;
export type Mail = z.output<typeof adminRoutes.AdminMailSettings>;
export type Ai = z.output<typeof adminRoutes.AdminAiSettings>;
export type SmtpSecurity = z.output<typeof adminRoutes.SmtpSecurity>;

type AdminWords = Words['admin'];

/**
 * What an admin request threw, in the phone's words, as the web's
 * `errorMessage`: the app's own text for a code it knows, else the
 * server's own message (as for `mail-failed`, which says why the mail
 * server refused), else the generic one.
 */
export function adminMessage(words: Words, error: unknown): string {
  if (error instanceof ApiError) {
    const w = words.admin;
    if (error.code === 'forbidden') return w.forbidden;
    if (error.code === 'invitation-exists') return w.errorInvitationExists;
    if (error.code === 'invitation-not-found') return w.errorInvitationNotFound;
    if (error.code === 'mail-off')
      return filled(w.errorMailOff, { administration: w.title, adminSettings: w.settings });
    const known = (words.authErrors as Record<string, string | undefined>)[error.code];
    if (known) return known;
    // Only WikiStow's own answers carry a message meant for people.
    if (error.status < 500 && error.message) return error.message;
  }
  return words.authErrors.generic;
}

/** What to call an account: its name, or its address until its owner sets it up. */
export const called = (account: Pick<AdminAccount, 'name' | 'email'>) =>
  account.name || account.email;

/** An action on an account, as the web's menu has them, and what it says once done. */
export type AccountAction = {
  id: 'role' | 'suspend' | 'revoke' | 'resend';
  label: string;
  /** Asked first, as the web asks before revoking: the question and what it means. */
  confirm?: { title: string; body: string };
  run: (api: AdminApi) => Promise<unknown>;
  done: string;
};

/**
 * The actions on `account`, in the web's order: its role, suspending or
 * reactivating it, revoking its sessions and agents (asked first), and a
 * new verification email while its address isn't verified. The
 * administrator's own account has none, as on the web.
 */
export function accountActions(
  w: AdminWords,
  account: AdminAccount,
  ownId: string | null,
): AccountAction[] {
  if (account.id === ownId) return [];
  const params = { id: account.id };
  // Shown safely, and kept apart from the sentence around it: the name and
  // address are the account owner's own text, in any direction.
  const name = isolated(shown(called(account)));
  const actions: AccountAction[] = [
    account.role === 'admin'
      ? {
          id: 'role',
          label: w.removeAdmin,
          run: (api) => api.call(adminRoutes.setRole, { params, body: { role: 'user' } }),
          done: filled(w.removedAdmin, { name }),
        }
      : {
          id: 'role',
          label: w.makeAdmin,
          run: (api) => api.call(adminRoutes.setRole, { params, body: { role: 'admin' } }),
          done: filled(w.madeAdmin, { name }),
        },
    account.suspended
      ? {
          id: 'suspend',
          label: w.reactivate,
          run: (api) => api.call(adminRoutes.reactivate, { params }),
          done: filled(w.reactivated, { name }),
        }
      : {
          id: 'suspend',
          label: w.suspend,
          run: (api) => api.call(adminRoutes.suspend, { params }),
          done: filled(w.suspended, { name }),
        },
    {
      id: 'revoke',
      label: w.revoke,
      confirm: { title: w.revokeTitle, body: filled(w.revokeConfirm, { name }) },
      run: (api) => api.call(adminRoutes.revokeSessions, { params }),
      done: filled(w.revoked, { name }),
    },
  ];
  if (!account.emailVerified) {
    actions.push({
      id: 'resend',
      label: w.resend,
      run: (api) => api.call(adminRoutes.resendVerification, { params }),
      done: filled(w.resent, { email: isolated(shown(account.email)) }),
    });
  }
  return actions;
}

/** The marks beside an account, as the web's badges: administrator, suspended, unverified, two-factor. */
export function accountMarks(w: AdminWords, account: AdminAccount): string[] {
  return [
    account.role === 'admin' && w.adminBadge,
    account.suspended && w.suspendedBadge,
    !account.emailVerified && w.unverifiedBadge,
    account.twoFactorEnabled && w.twoFactorBadge,
  ].filter((mark): mark is string => typeof mark === 'string');
}

/**
 * An invitation's address as typed, checked as the web's form checks it:
 * nothing at all for a link anyone can use, or an address by the server's
 * own rule. Null when it is neither, as for spaces alone.
 */
export function invitationEmail(typed: string): string | null {
  if (typed === '') return '';
  const email = typed.trim();
  return accountRoutes.Email.safeParse(email).success ? email : null;
}

/** A saved secret stays unless it's replaced or removed, as the web's admin fields. */
export type Secret = { kind: 'keep' } | { kind: 'remove' } | { kind: 'enter'; value: string };

/** A secret field's start: Saved if one is, else empty. */
export const secretFrom = (saved: boolean): Secret =>
  saved ? { kind: 'keep' } : { kind: 'enter', value: '' };

/** What a form sends for a secret: null removes it, undefined keeps what is saved. */
export function secretValue(secret: Secret): string | null | undefined {
  if (secret.kind === 'remove') return null;
  return secret.kind === 'enter' && secret.value !== '' ? secret.value : undefined;
}

/** A port as typed: null when empty, undefined when it isn't 1 to 65535. */
export function portOf(text: string): number | null | undefined {
  if (text.trim() === '') return null;
  const value = Number(text.trim());
  return Number.isInteger(value) && value >= 1 && value <= 65535 ? value : undefined;
}

/** A whole number of at least 1 as typed, null when empty, or undefined when it isn't one. */
export function countOf(text: string): number | null | undefined {
  if (text.trim() === '') return null;
  const value = Number(text.trim());
  return Number.isInteger(value) && value >= 1 && value <= 1_000_000 ? value : undefined;
}

/** Whether a base URL as typed isn't an http or https address (empty is fine). */
export const urlInvalid = (text: string) =>
  text.trim() !== '' && !/^https?:\/\/[^\s/]+/i.test(text.trim());

/** The mail form's values; the server ignores fields the environment sets. */
export function mailForm(form: {
  host: string;
  port: string;
  security: SmtpSecurity;
  username: string;
  password: Secret;
  from: string;
}) {
  return {
    host: form.host.trim() || null,
    port: portOf(form.port) ?? null,
    security: form.security,
    username: form.username.trim() || null,
    from: form.from.trim() || null,
    password: secretValue(form.password),
  };
}

/** The AI form's values; the server ignores fields the environment sets. */
export function aiForm(form: {
  style: aiRoutes.AiStyle | null;
  baseUrl: string;
  apiKey: Secret;
  model: string;
  maxOutputTokens: string;
  requestsPerMinute: string;
}) {
  return {
    style: form.style,
    baseUrl: form.baseUrl.trim() || null,
    apiKey: secretValue(form.apiKey),
    model: form.model.trim() || null,
    maxOutputTokens: countOf(form.maxOutputTokens) ?? null,
    requestsPerMinute: countOf(form.requestsPerMinute) ?? null,
  };
}

const FAILURES: Record<aiRoutes.AiProviderFailure, keyof AdminWords> = {
  'key-rejected': 'aiFailureKeyRejected',
  'model-unknown': 'aiFailureModelUnknown',
  'rate-limited': 'aiFailureRateLimited',
  unavailable: 'aiFailureUnavailable',
  failed: 'aiFailureFailed',
  'too-long': 'aiFailureFailed',
};

/** A failed check of the AI provider in an administrator's words, with the provider's own if it gave any. */
export function aiFailure(
  w: AdminWords,
  code: aiRoutes.AiProviderFailure,
  detail: string | undefined,
): string {
  const failure = w[FAILURES[code] ?? 'aiFailureFailed'];
  return detail ? `${failure} ${filled(w.aiProviderSaid, { detail })}` : failure;
}

/** A request sent behind a recent sign-in (`useReauth`'s `withReauth`). */
export type Reauth = <T>(action: () => Promise<T>) => Promise<T>;

/**
 * `withReauth` for requests that may ask at the same time, as a model list
 * looked up while Save runs (#1376): one prompt for them all. A prompt and
 * its answer cover every request under way while it was open: each that
 * is refused for want of a recent sign-in, then or later, goes again if
 * the person confirmed and fails as refused if they cancelled, never
 * asking again. A request started after a prompt was answered is asked
 * afresh, if it needs to be.
 */
export function sharedReauth(withReauth: Reauth, needsReauth: (error: unknown) => boolean): Reauth {
  // Requests by when they started, and the prompts by the requests they cover:
  // those started up to the prompt's answer (`until`, null while open).
  let started = 0;
  let prompts: { until: number | null; answer: Promise<boolean> }[] = [];
  const promptFor = (request: number, error: unknown) => {
    const covering = prompts.find((each) => each.until === null || request <= each.until);
    if (covering) return covering.answer;
    // The prompt, asked through `withReauth` once, by a request that needs it.
    let asked = false;
    const prompt: (typeof prompts)[number] = {
      until: null,
      answer: withReauth(async () => {
        if (asked) return true;
        asked = true;
        throw error;
      }).then(
        () => true,
        () => false,
      ),
    };
    void prompt.answer.then(() => {
      prompt.until = started;
    });
    prompts = [...prompts.slice(-9), prompt];
    return prompt.answer;
  };
  return async (action) => {
    const request = ++started;
    try {
      return await action();
    } catch (error) {
      if (!needsReauth(error)) throw error;
      if (!(await promptFor(request, error))) throw error;
      return action();
    }
  };
}
