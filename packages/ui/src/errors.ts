import {
  ChangesHeld,
  CryptoError,
  keptOperations,
  PublishSending,
  QueueReadFailed,
  SendsFirst,
} from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { i18n } from './i18n';
import { shellText } from './lib/shell-text';
import english from './locales/en/shell.json';

// Each map's text is the `shell` catalog's, by code: `errors.auth` for
// Better Auth's codes and the app's own, `errors.server` for the server's
// answers (`ApiError`), `errors.stopped` for what this app stopped
// (`CryptoError`).
//
// `errors.server`: the server's answers in this app's words, since its own,
// when it sends any, are written for developers. Only for an ApiError: a
// CryptoError uses some of the same codes, such as key-version, for a stop
// that may mean an attack. Each request is all or nothing, so a refusal
// means nothing changed. `not-found` the server says both for what is gone
// and for what you can't see, so neither gives the other away.
//
// `errors.stopped`: what this app refused of what the server sent, before
// sending a write: the stops any write can meet, such as sharing a folder
// or saving a draft. Several mean the server may be misbehaving, and say so.
//
// Both two-factor locks (`two-factor-locked`, `ACCOUNT_TEMPORARILY_LOCKED`)
// last 15 minutes (TWO_FACTOR_LOCKOUT on the server), as their text says.
type Group = 'auth' | 'server' | 'stopped';

const CODES: Record<Group, ReadonlySet<string>> = {
  auth: new Set(Object.keys(english.errors.auth)),
  server: new Set(Object.keys(english.errors.server)),
  stopped: new Set(Object.keys(english.errors.stopped)),
};

/** The text for `code` in `group`, in the language shown; undefined for a code it has none for. */
function textOf(group: Group, code: string): string | undefined {
  if (!CODES[group].has(code)) return undefined;
  // The key is made from a code, which the catalog's types can't follow.
  return shellText(`errors.${group}.${code}` as 'errors.generic', places());
}

const generic = () => shellText('errors.generic');

/** Places in the app a message sends people to, as their screens name them. */
const places = () => ({
  administration: i18n.t('admin.nav', { ns: 'routes' }),
  adminSettings: i18n.t('admin.settingsTab', { ns: 'routes' }),
});

/**
 * This app's own message for an error code, or for an error carrying one
 * (as Better Auth's do); undefined when it has none.
 */
export function knownMessage(error: unknown): string | undefined {
  if (typeof error === 'string') return textOf('auth', error);
  if (error instanceof QueueReadFailed) return shellText('errors.queueUnread');
  if (error instanceof ChangesHeld) return shellText('errors.changesHeld');
  if (error instanceof SendsFirst) return shellText('availability.sendsFirst');
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return typeof error.code === 'string' ? textOf('auth', error.code) : undefined;
  }
  return undefined;
}

/** This app's own message for a write it stopped (a `CryptoError`); undefined when it has none. */
export const stopMessage = (error: unknown): string | undefined =>
  error instanceof CryptoError ? textOf('stopped', error.code) : undefined;

/** A short message for anything the API or Better Auth throws. */
export function errorMessage(error: unknown): string {
  if (error instanceof ApiError)
    return textOf('server', error.code) ?? textOf('auth', error.code) ?? error.message;
  if (error instanceof keptOperations.NotKept) return shellText('errors.notKept');
  // Offline, someone else's page, by contacts this device couldn't keep up to date (#1560).
  if (error instanceof CryptoError && error.code === 'contacts-outdated')
    return shellText('errors.contactsOutdated');
  if (error instanceof PublishSending) return shellText('errors.publishSending');
  if (error instanceof QueueReadFailed) return shellText('errors.queueUnread');
  if (error instanceof ChangesHeld) return shellText('errors.changesHeld');
  if (error instanceof SendsFirst) return shellText('availability.sendsFirst');
  if (typeof error === 'object' && error !== null) {
    const code = 'code' in error && typeof error.code === 'string' ? error.code : undefined;
    const known = code && textOf('auth', code);
    if (known) return known;
    // Our own answers on /api/auth/* reach Better Auth's client as
    // { error: { code, message } }, one level down.
    const inner = 'error' in error ? error.error : undefined;
    if (typeof inner === 'object' && inner !== null && inner !== error) {
      const nested = errorMessage(inner);
      if (nested !== generic()) return nested;
    }
    if ('status' in error && error.status === 429) return shellText('errors.auth.rate-limited');
    if ('message' in error && typeof error.message === 'string' && error.message)
      return error.message;
  }
  return generic();
}

/**
 * A short message for a page that couldn't be opened. It reads the same
 * whether the page doesn't exist or wasn't shared, as the server's answer does.
 */
export function pageOpenMessage(
  error: unknown,
  /** Whether choosing Every page would keep it: Pages I open, where pages are kept between launches. */
  { everyPageWouldKeep = false } = {},
): string {
  if (error instanceof ApiError && error.code === 'not-found') {
    return shellText('errors.pageNotFound');
  }
  // Offline, a page not kept here (ADR 0009, decision 4).
  if (error instanceof keptOperations.NotKept) {
    return everyPageWouldKeep
      ? shellText('errors.pageNotKeptEveryPage', {
          // As Settings names it, in the language it shows.
          setting: i18n.t('rows.keep-for-offline.name', { ns: 'settings' }),
        })
      : shellText('errors.pageNotKept');
  }
  return errorMessage(error);
}

/** Better Auth answers `{ data, error }`; turn its error into a thrown one. */
export function unwrap<T>(result: { data: T | null; error: unknown }): T {
  if (result.error !== null && result.error !== undefined) throw result.error;
  if (result.data === null) throw new Error('Empty response');
  return result.data;
}
