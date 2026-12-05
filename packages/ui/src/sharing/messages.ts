import { CryptoError, sharingOperations } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { knownMessage, stopMessage } from '../errors';
import { plainText } from '../components/name';
import { sharingT } from './text';

// The server's refusals of an owner action. Every sharing request is all or
// nothing, so a refusal always means nothing changed.
const REFUSED = [
  'request-timeout',
  'rate-limited',
  'stale-head',
  'key-version',
  'permission-version',
  'recipients-mismatch',
  'region-mismatch',
  'share-nesting',
  'last-owner',
  'home-space',
  'duplicate',
  'not-found',
  'payload-too-large',
  'storage-full',
  'forbidden',
  'unauthenticated',
  'contacts-invalid',
  'bad-signature',
  'binding-mismatch',
  'invalid-request',
  'missing-blob',
  'blob-label-mismatch',
  'internal',
  'network',
  'unreadable-response',
] as const satisfies readonly ApiError['code'][];

// What this app refused before sending a sharing change, beyond the stops
// any write can meet (`stopMessage`).
const STOPPED = [
  'identity-key-changed',
  'binding-mismatch',
  'contacts-unconfirmed',
  'contacts-conflict',
  'contacts-rollback',
  'contacts-fork',
  'bad-key',
  'fingerprint-mismatch',
  'malformed',
] as const satisfies readonly CryptoError['code'][];

// What the server sent this app that it may not be telling straight. The
// contacts record is where this app keeps who is who, so a stale or forked
// one is the clearest sign of a server misbehaving: `contacts-rollback` and
// `contacts-fork` say so.
const isIn = <T extends string>(list: readonly T[], code: string): code is T =>
  (list as readonly string[]).includes(code);

/**
 * What a comment that stops an owner's operation says (ADR 0014, decision
 * 7), naming its page by `title` where the caller knows it. Owners delete
 * it under the message (`UnreadableCommentFix`), or in the page's comments.
 */
export function unreadableCommentMessage(
  error: sharingOperations.UnreadableComment,
  title?: string | null,
): string {
  const t = sharingT();
  if (error.newerFormat)
    return title
      ? t('errors.commentNewerOn', { title: plainText(title) })
      : t('errors.commentNewerHere');
  return title
    ? t('errors.commentBrokenOn', { title: plainText(title) })
    : t('errors.commentBrokenHere');
}

/**
 * A short message for a failed sharing or ownership action: always this
 * app's own words, never the server's or an exception's.
 */
export function sharingMessage(error: unknown): string {
  // A comment stops an owner's operation over its page until it is deleted (ADR 0014, decision 7).
  if (error instanceof sharingOperations.UnreadableComment) return unreadableCommentMessage(error);
  const t = sharingT();
  const generic = t('errors.generic');
  if (error instanceof ApiError) {
    if (isIn(REFUSED, error.code)) return t(`errors.refused.${error.code}`);
    return knownMessage(error.code) ?? generic;
  }
  if (error instanceof CryptoError) {
    if (isIn(STOPPED, error.code)) return t(`errors.stopped.${error.code}`);
    return stopMessage(error) ?? generic;
  }
  return knownMessage(error) ?? generic;
}

/** Whether `error` means someone else changed access first, so the plan should be made again. */
export const isStale = (error: unknown): boolean =>
  error instanceof ApiError &&
  (error.code === 'stale-head' ||
    error.code === 'key-version' ||
    error.code === 'permission-version');
