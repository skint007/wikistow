// Who can do what in a share, and where shares sit in a tree (protocol
// sections 6.1, 7.4 and 4.6). Pure, with no libsodium behind it, so the
// phone's screens import it as it is and every app decides alike; each
// app says it in its own words.
import { AGENT_ID } from '@wikistow/contracts';
import { ApiError, noAnswer } from './api/client.ts';
import type { FollowedEntry } from './followed.ts';
import type { Group } from './operations/groups.ts';
import type { Finishing } from './operations/rotated-shares.ts';
import type { RotationOffer, RotationPlan } from './rotation.ts';

/** What sharing offers: a reader, an editor, or an editor who can also publish. */
export type Access = 'reader' | 'editor' | 'publisher';

/** Every access, in the order a picker offers them. */
export const ACCESSES: readonly Access[] = ['reader', 'editor', 'publisher'];

export const isAccess = (value: string): value is Access =>
  (ACCESSES as readonly string[]).includes(value);

/** A member's role and publish rights, as the server keeps them. */
export type Grant = { role: 'reader' | 'editor'; canPublish: boolean };

export const accessOf = ({ role, canPublish }: Grant): Access =>
  role === 'reader' ? 'reader' : canPublish ? 'publisher' : 'editor';

export const grantOf = (access: Access): Grant => ({
  role: access === 'reader' ? 'reader' : 'editor',
  canPublish: access === 'publisher',
});

/**
 * What changing a member's access takes (protocol section 7.4). Publish
 * rights change no keys. Making a reader an editor seals them every draft
 * key. Making an editor a reader is a key rotation, so they get no later
 * drafts.
 */
export type AccessChange =
  | { kind: 'none' }
  | { kind: 'publish'; canPublish: boolean }
  | { kind: 'promote'; canPublish: boolean }
  | { kind: 'demote' };

export function accessChange(from: Access, to: Access): AccessChange {
  if (from === to) return { kind: 'none' };
  if (to === 'reader') return { kind: 'demote' };
  if (from === 'reader') return { kind: 'promote', canPublish: to === 'publisher' };
  return { kind: 'publish', canPublish: to === 'publisher' };
}

/** A share as the tree lists it: a folder, or the whole space for a null root. */
export type ShareRef = { rootId: string | null };

/** Where a folder, or the space for null, stands for sharing. Shares never nest (section 6.1). */
export type ShareTarget<S extends ShareRef> =
  /** It is a share already: manage who has access. */
  | { kind: 'shared'; share: S }
  /** It is inside a share, or in a shared space: share that instead. */
  | { kind: 'inside'; share: S }
  /** A folder inside it is shared, so it can't be. */
  | { kind: 'holds'; share: S }
  /** It can become a share. */
  | { kind: 'new' };

type Folder = { id: string; parentId: string | null };

/**
 * `id`, then each ID above it, nearest first, by `parentOf`, which gives
 * undefined for an ID it doesn't know: the walk ends after that ID. It
 * ends at the top (a null parent), and before an ID it has already passed,
 * as the tree is the server's (A2).
 */
export function idsUp(
  parentOf: (id: string) => string | null | undefined,
  id: string | null,
): string[] {
  const chain: string[] = [];
  const seen = new Set<string>();
  for (let at = id; at !== null && !seen.has(at); at = parentOf(at) ?? null) {
    seen.add(at);
    chain.push(at);
  }
  return chain;
}

type Link = { id: string; parentId: string | null };

/** `folders` by ID, for the walks below. */
export const foldersById = <F extends Link>(folders: Iterable<F>): Map<string, F> =>
  new Map([...folders].map((f) => [f.id, f] as const));

/**
 * The folders from the top down to `folderId`, those in `folders`: a
 * parent missing from them ends the walk there, so the first one's
 * `parentId` is null only when the chain reaches the top of the space.
 */
export function folderChain<F extends Link>(
  folders: ReadonlyMap<string, F>,
  folderId: string | null,
): F[] {
  const chain: F[] = [];
  for (const id of idsUp((at) => folders.get(at)?.parentId, folderId)) {
    const folder = folders.get(id);
    if (!folder) break;
    chain.unshift(folder);
  }
  return chain;
}

/** The folders above `folderId`, nearest first, those in `folders`. */
export function ancestorsOf<Id extends string>(
  folders: readonly { id: Id; parentId: string | null }[],
  folderId: Id | null,
): Id[] {
  return folderChain(foldersById(folders), folderId)
    .reverse()
    .slice(1)
    .map((f) => f.id);
}

/** The folders from `folderId` up to the top, nearest first. */
function ancestry(folders: readonly Folder[], folderId: string | null): string[] {
  const parents = new Map(folders.map((f) => [f.id, f.parentId]));
  return idsUp((id) => parents.get(id), folderId);
}

export function shareTarget<S extends ShareRef>(
  { shares, folders }: { shares: readonly S[]; folders: readonly Folder[] },
  rootId: string | null,
): ShareTarget<S> {
  const own = shares.find((share) => share.rootId === rootId);
  if (own) return { kind: 'shared', share: own };
  if (rootId === null) {
    const [any] = shares;
    return any ? { kind: 'holds', share: any } : { kind: 'new' };
  }
  const around = shareCovering({ shares, folders }, rootId);
  if (around) return { kind: 'inside', share: around };
  const below = shares.find(
    (share) => share.rootId !== null && ancestry(folders, share.rootId).includes(rootId),
  );
  return below ? { kind: 'holds', share: below } : { kind: 'new' };
}

/**
 * The share a node under `parentId` is in (null for a top-level node): the
 * nearest share root at or above it, or the space's share. Null when it is
 * in no share.
 */
export function shareCovering<S extends ShareRef>(
  { shares, folders }: { shares: readonly S[]; folders: readonly Folder[] },
  parentId: string | null,
): S | null {
  for (const id of ancestry(folders, parentId)) {
    const share = shares.find((s) => s.rootId === id);
    if (share) return share;
  }
  return shares.find((s) => s.rootId === null) ?? null;
}

/**
 * The shares that stand in the way of sharing anything, as the server has
 * it: a space share, or one whose root folder the tree still lists. One
 * rooted in the trash is in nobody's way.
 */
export const liveShares = <S extends ShareRef>(
  shares: readonly S[],
  folders: readonly { id: string }[],
): S[] =>
  shares.filter((share) => share.rootId === null || folders.some((f) => f.id === share.rootId));

/** Whether `error` means someone else changed access first, so the plan should be made again. */
export const isStale = (error: unknown): boolean =>
  error instanceof ApiError &&
  (error.code === 'stale-head' ||
    error.code === 'key-version' ||
    error.code === 'permission-version');

/**
 * Whether sharing with someone waits on the key-change warning (section
 * 8.4): their key differs from the one this app pinned, or is one declined.
 */
export const needsKeyReview = (person: { status: string }) =>
  person.status === 'changed' || person.status === 'declined';

/** A group's people. Its agents are left to their person (section 9.4). */
export const peopleIn = (group: Pick<Group, 'members'>): Group['members'] =>
  group.members.filter((m) => !AGENT_ID.test(m.identity.id));

/**
 * Where this person stands as an owner of a space: `owner`, who may act as
 * one; `unconfirmed`, an owner who hasn't confirmed who added them yet
 * (protocol section 6.5), so takes no owner action; `checking` while that
 * is worked out; null for anyone else. Owner controls show for `owner` only.
 */
export type OwnerStanding = 'owner' | 'unconfirmed' | 'checking' | null;

/**
 * An owner's standing from the check for an adder they haven't confirmed.
 * Only a check that came back with nobody to confirm makes them `owner`; a
 * failed one can't show they confirmed, so leaves them `unconfirmed`. One
 * the server gave no answer to, as offline, is still `checking`: owner
 * actions wait for the server anyway (ADR 0009, decision 8), and there is
 * nothing to confirm until it answers.
 */
export function standingFrom(adder: {
  status: 'pending' | 'error' | 'success';
  data: unknown;
  error: unknown;
}): Exclude<OwnerStanding, null> {
  switch (adder.status) {
    case 'pending':
      return 'checking';
    case 'error':
      return noAnswer(adder.error) ? 'checking' : 'unconfirmed';
    case 'success':
      return adder.data ? 'unconfirmed' : 'owner';
  }
}

/**
 * Whether an offer may be ticked as an editor (section 4.6): never where
 * the change makes them a reader, or the send would be refused as changed
 * every time.
 */
export const raisable = (plan: RotationPlan, offer: RotationOffer) =>
  offer.role === 'editor' && !plan.demoted.includes(offer.identityId);

/** The role a tick gives now, as the current plan allows: a stored editor's may no longer be. */
export const tickedRole = (
  plan: RotationPlan,
  offer: RotationOffer,
  role: 'reader' | 'editor' | null | undefined,
) => (!role ? null : role === 'editor' && !raisable(plan, offer) ? 'reader' : role);

/**
 * The folders left to finish after replacing one's keys (section 4.6),
 * counted from `planFinishing`, for a note: `null` while unknown.
 */
export const leftToFinish = (finishing: readonly Finishing[] | undefined) =>
  finishing === undefined
    ? null
    : finishing.reduce((count, space) => count + space.rotations.length + space.failed.length, 0);

/** One follow (section 8.4): whom, and the key it reached. */
export const followKey = (entry: FollowedEntry) => `${entry.from.identity.id} ${entry.to.keyHash}`;

/**
 * The follows a person's record holds, seen or not, as one string, which
 * owner work keeps to be worked out again once they change: an owner who
 * replaced their keys is one to add again only once the app follows them.
 */
export const followsNow = (follows: readonly FollowedEntry[]) =>
  follows.map(followKey).sort().join('\n');

/**
 * The spaces a person owns, sorted for what replacing their keys does there
 * (section 4.6), as Settings and the phone name them before and after:
 * owned alone with somebody else in a shared folder (one nobody else is in
 * changes for nobody), owned with others, and those whose owners couldn't
 * be read. `toCopy` are those owned alone that the person owned at an
 * earlier key, which the app offers to copy into a new space once the
 * rotation landed; a space made since needs no copy. `sharing` is whether
 * anyone else is in the space, unknown counting as yes.
 */
export function ownedGroups<
  S extends { checked: boolean; alone: boolean; earlierKey: boolean; sharing: boolean },
>(owned: readonly S[]): { alone: S[]; shared: S[]; unchecked: S[]; toCopy: S[] } {
  const alone = owned.filter((space) => space.checked && space.alone && space.sharing);
  return {
    alone,
    shared: owned.filter((space) => space.checked && !space.alone),
    unchecked: owned.filter((space) => !space.checked),
    toCopy: alone.filter((space) => space.earlierKey),
  };
}
