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

/** Whose a change is: an account on a server, as servers restored from one copy share IDs. */
export const avatarOwner = (server: string, accountId: string) => `${server} ${accountId}`;

let held: { owner: string; change: AvatarChange } | null = null;
const listeners = new Set<() => void>();

/** `owner`'s change, the same object until it changes. */
export const avatarChange = (owner: string): AvatarChange =>
  held?.owner === owner ? held.change : NONE;

export function onAvatarChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Changes `owner`'s: another account's is let go. */
export function changeAvatar(owner: string, change: Partial<AvatarChange>): void {
  held = { owner, change: { ...avatarChange(owner), ...change } };
  for (const listener of listeners) listener();
}

/**
 * What an upload or removal for `owner` came to: only while the change
 * held is still that account's, so one that ends after another account
 * signed in and chose changes nothing of theirs.
 */
export function settleAvatar(owner: string, change: Partial<AvatarChange>): void {
  if (held?.owner === owner) changeAvatar(owner, change);
}

/** Whether `owner`'s upload or removal is under way: another doesn't start. */
export const avatarBusy = (owner: string): boolean => {
  const { kind } = avatarChange(owner).status;
  return kind === 'uploading' || kind === 'removing';
};
