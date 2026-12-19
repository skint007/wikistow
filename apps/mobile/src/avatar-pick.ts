// An avatar change (#1263) for the account it was made for: the image
// chosen and not saved yet, and what a pick, save or removal came to. It
// outlives the Avatar row, as the web keeps it while Settings is open
// (`useKeptInSettings`). Android's photo picker is a screen of the
// phone's, so with "Lock when you leave the app" on, the vault locks while
// it is open, and the You tab goes with it; an upload can end while the
// vault is locked too. Whatever came of either shows in the row once the
// vault is open again. In memory only.
import type { PickedImage } from './account-settings';
import type { Words } from './words';

/** What a pick, save or removal came to, worded as it is drawn. */
export type AvatarStatus =
  | { kind: 'idle' }
  | { kind: 'uploading' }
  | { kind: 'removing' }
  | { kind: 'done'; say: (words: Words) => string }
  | { kind: 'failed'; say: (words: Words) => string };

export type AvatarChange = { chosen: PickedImage | null; status: AvatarStatus };

const NONE: AvatarChange = { chosen: null, status: { kind: 'idle' } };

let held: { accountId: string; change: AvatarChange } | null = null;
const listeners = new Set<() => void>();

/** `accountId`'s change, the same object until it changes. */
export const avatarChange = (accountId: string): AvatarChange =>
  held?.accountId === accountId ? held.change : NONE;

export function onAvatarChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Changes `accountId`'s: another account's is let go. */
export function changeAvatar(accountId: string, change: Partial<AvatarChange>): void {
  held = { accountId, change: { ...avatarChange(accountId), ...change } };
  for (const listener of listeners) listener();
}

/**
 * What an upload or removal for `accountId` came to: only while the change
 * held is still that account's, so one that ends after another account
 * signed in and chose changes nothing of theirs.
 */
export function settleAvatar(accountId: string, change: Partial<AvatarChange>): void {
  if (held?.accountId === accountId) changeAvatar(accountId, change);
}

/** Whether `accountId`'s upload or removal is under way: another doesn't start. */
export const avatarBusy = (accountId: string): boolean => {
  const { kind } = avatarChange(accountId).status;
  return kind === 'uploading' || kind === 'removing';
};
