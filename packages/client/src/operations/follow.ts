// Following other people's rotations (protocol sections 4.6 and 8.4): a pin
// moves along a valid chain of statements to the person's new key, with a
// notice, and the person can decline it (**Not them?**). Earlier keys on the
// chain open what those people signed and sealed before, and count for
// nothing else.
import { identityRoutes, ownerRoutes, type IdentityId, type SpaceId } from '@wikistow/contracts';
import { ApiError, noAnswer, outcomeUnknown, refusedForNow } from '../api/client.ts';
import type { ContactsChange } from '../contacts.ts';
import { CryptoError } from '../errors.ts';
import { followedIn, type FollowedEntry } from '../followed.ts';
import { keyHash, sameKeys, type PublicIdentity } from '../identity.ts';
import type { DirectoryEntry } from '../trust.ts';
import { chainFrom } from './chains.ts';
import { saveContacts, type ClientContext } from './session.ts';

// Take a confirmed change that didn't hold out of what waits to be written.
const drop = (ctx: ClientContext, change: ContactsChange) => {
  ctx.contacts.pending = ctx.contacts.pending.filter((pending) => pending !== change);
};

// Whether a failure is the chain's, which doesn't check out, or a request's:
// the key stays a key change, unless the request says nothing of it (`undecided`).
const notFollowed = (error: unknown) => error instanceof CryptoError || error instanceof ApiError;

// Whether a request's failure says nothing of the key, and may not come again:
// no answer or one that can't be read, or the server refused it for now (429
// or 5xx) or gave up waiting for it (408).
const undecided = (error: unknown) =>
  outcomeUnknown(error) ||
  refusedForNow(error) ||
  (error instanceof ApiError && error.status === 408);

/**
 * What a load that goes by people's keys fails on, rather than go on as if a
 * key hadn't been followed: with `answered`, a request that got no answer
 * (#1724); with `settled`, also one the server refused for now. Only working
 * out a share's rotation is `settled`: it would leave people out for it
 * (#1757), where any other load does better to go on without them.
 */
export type KeysNeeded = { answered?: boolean; settled?: boolean };

const failsOn = (error: unknown, { answered = false, settled = false }: KeysNeeded) =>
  settled ? undecided(error) : answered && noAnswer(error);

/**
 * Follow the rotations the directory shows in `entries` (section 8.4): for
 * each person pinned at a lower key version than the one listed, fetch the
 * chain from the pin, and if it checks out, move the pin along it in a
 * confirmed contacts write, keeping the keys before as earlier keys. A
 * chain that doesn't check out, a fork, a decline or a removed key on the
 * way leaves the key a key change, with today's warning. Returns whom it
 * followed. An agent follows nobody: its person's record does (section 9.3).
 *
 * A follow that got no answer, or was refused for now, leaves the key a key
 * change too, for a lookup, whose people are there to show. A load that goes
 * by these keys at once fails instead, by what it `needs` (`KeysNeeded`).
 */
export async function followRotations(
  ctx: ClientContext,
  entries: readonly DirectoryEntry[],
  needs: KeysNeeded = {},
): Promise<PublicIdentity[]> {
  if (ctx.agent) return [];
  const followed: PublicIdentity[] = [];
  const seen = new Set<string>();
  try {
    for (const { identity } of entries) {
      if (seen.has(identity.id)) continue;
      seen.add(identity.id);
      const pin = ctx.trust.pinOf(identity.id);
      if (!pin || identity.kind !== 'human') continue;
      if (pin.identity.keyVersion >= identity.keyVersion) continue;
      if (ctx.trust.isDeclined(pin.identity)) continue;
      // Lookups running side by side follow one person once, in one write.
      const running = following(ctx);
      const key = `${identity.id} ${keyHash(identity)}`;
      let follow = running.get(key);
      if (!follow) {
        follow = followOne(ctx, pin.identity, identity);
        running.set(key, follow);
        void follow.finally(() => running.delete(key)).catch(() => {});
      }
      const to = await follow.catch((error: unknown) => {
        if (!undecided(error) || failsOn(error, needs)) throw error;
        return null;
      });
      if (to) followed.push(to);
    }
  } finally {
    // What each space's owners were worked out under changed.
    if (followed.length > 0) ctx.spaces.clear();
  }
  return followed;
}

const followingBy = new WeakMap<
  ClientContext['contacts'],
  Map<string, Promise<PublicIdentity | null>>
>();
const following = (ctx: ClientContext) => {
  let running = followingBy.get(ctx.contacts);
  if (!running) followingBy.set(ctx.contacts, (running = new Map()));
  return running;
};

// Follow one person from `pinned` to `listed`, if the chain checks out: the
// key followed to, or null when it stays a key change. A request that says
// nothing of the key (`undecided`) fails it: the caller decides, as one
// follow may serve several (`followRotations`).
async function followOne(
  ctx: ClientContext,
  pinned: PublicIdentity,
  listed: PublicIdentity,
): Promise<PublicIdentity | null> {
  try {
    const chain = await chainFrom(ctx.api, ctx.installationId, pinned);
    // The directory listed one key, and the chain ends at another.
    if (!chain || !sameKeys(chain.last, listed)) return null;
    const change = ctx.trust.followChange(chain);
    if (!change) return null;
    await saveContacts(ctx, [change], { confirm: true }).catch((error: unknown) => {
      // Not held, as when another device declined meanwhile: the key stays a
      // key change, and the follow isn't left to fail every later write.
      drop(ctx, change);
      throw error;
    });
    // The record now holds the follow, and the pin moved with it (`load`).
    ctx.trust.addEarlierKeys(chain);
    return chain.last;
  } catch (error) {
    // Refused as the write was read back, it is the write's cause (`writeContacts`).
    const failure =
      error instanceof CryptoError && error.code === 'contacts-unconfirmed'
        ? (error.cause ?? error)
        : error;
    if (!notFollowed(failure) || undecided(failure)) throw failure;
    return null;
  }
}

/**
 * Make sure the trust store holds the earlier keys these references name,
 * for opening what was signed or sealed with them (section 4.6, **Using an
 * earlier key**): for each person pinned above the key version named,
 * fetch their chain from key version 1 to the pin and take it. One that
 * doesn't check out, or can't be fetched, leaves what that key signed
 * unopened: the next load asks again. With `settled`, a request that says
 * nothing of the key fails it (#1756).
 */
export async function takeEarlierKeys(
  ctx: ClientContext,
  refs: readonly { id: IdentityId; keyVersion: number }[],
  { settled = false }: Pick<KeysNeeded, 'settled'> = {},
): Promise<void> {
  const wanted = new Set<IdentityId>();
  for (const { id, keyVersion } of refs) {
    const pinned = ctx.trust.pinOf(id)?.identity;
    if (!pinned || keyVersion >= pinned.keyVersion || keyVersion < 1) continue;
    try {
      ctx.trust.requireForOpening(id, keyVersion);
    } catch {
      wanted.add(id);
    }
  }
  for (const id of wanted) {
    const pin = ctx.trust.pinOf(id);
    if (!pin) continue;
    try {
      const { identity: first } = await ctx.api.call(identityRoutes.version, {
        params: { identityId: id, keyVersion: 1 },
      });
      const chain = await chainFrom(ctx.api, ctx.installationId, first, pin.identity);
      if (chain) ctx.trust.addEarlierKeys(chain);
    } catch (error) {
      if (!notFollowed(error) || failsOn(error, { settled })) throw error;
    }
  }
}

/** The follows whose notice the person hasn't seen yet, as the record holds them. */
export const unseenFollows = (ctx: ClientContext): FollowedEntry[] =>
  followedIn(ctx.contacts.book.payloads.private.extensions).filter((entry) => !entry.seen);

/**
 * The follows not confirmed or declined yet, seen or not: for each, the key
 * it started from, which a decline restores and contact details show.
 */
export const followsOf = (ctx: ClientContext): FollowedEntry[] =>
  followedIn(ctx.contacts.book.payloads.private.extensions);

/** The person saw the notice that `id` replaced their keys. */
export async function seeFollow(ctx: ClientContext, follow: FollowedEntry): Promise<void> {
  await saveContacts(ctx, [{ kind: 'seen-follow', id: follow.to.id, keyHash: follow.to.keyHash }]);
}

/**
 * **Not them?** (section 8.4): put every key the chain from `follow.from`
 * reached into `removed`, move the pin back, and record the decline, in a
 * confirmed write. From then on nothing is sealed to that person and no
 * rotation of theirs is followed, until the person confirms a key. Returns
 * the spaces where the person's record accepted a declined key as an
 * owner, for the warning (`declinedOwnerSpaces`). `landed` is told once the
 * decline is saved, before they are read, which asks the server.
 */
export async function declineFollow(
  ctx: ClientContext,
  follow: FollowedEntry,
  { landed }: { landed?: () => void } = {},
): Promise<DeclinedOwnerSpace[]> {
  const { from } = follow;
  const pin = ctx.trust.pinOf(from.identity.id);
  if (!pin) throw new CryptoError('unknown-identity', `${from.identity.id} isn’t pinned`);
  // Every key from the restored pin up to the pin now: by a valid chain, and
  // at least the keys this app knows, the pin itself included, so a server
  // that stops serving the chain can't stop the decline.
  const chain = await chainFrom(ctx.api, ctx.installationId, from.identity, pin.identity).catch(
    (error: unknown) => {
      if (!notFollowed(error)) throw error;
      return null;
    },
  );
  const known = ctx.trust
    .earlierKeys(from.identity.id)
    .filter((key) => key.keyVersion > from.identity.keyVersion);
  const hashes = [
    ...(chain ? chain.keys.map((key) => keyHash(key)) : []),
    ...known.map((key) => keyHash(key)),
    keyHash(pin.identity),
    follow.to.keyHash,
  ].filter((hashed, i, all) => hashed !== keyHash(from.identity) && all.indexOf(hashed) === i);
  const change: ContactsChange = {
    kind: 'decline-follow',
    from,
    chain: hashes,
    removedAt: new Date().toISOString(),
  };
  await saveContacts(ctx, [change], { confirm: true }).catch((error: unknown) => {
    drop(ctx, change);
    throw error;
  });
  ctx.spaces.clear();
  landed?.();
  return declinedOwnerSpaces(ctx, from.identity.id);
}

/**
 * A space where the person's record accepted, as an owner, a key of `id`
 * they declined, or where an owner it accepts named such a key in a
 * statement (section 8.4, **An owner's key the person declined**): the
 * owners whose statements named it (`addedBy`), none where the app took it
 * by first sight, and `known` false when the server couldn't say. The app
 * warns, names them, and says what the person can do; it closes nothing.
 */
export type DeclinedOwnerSpace = {
  spaceId: SpaceId;
  addedBy: IdentityId[];
  /** Whether the server's statements could be read, so `addedBy` is the whole list. */
  known: boolean;
  /**
   * They couldn't be read, and the record alone doesn't say an owner
   * accepted a declined key there: whether one did isn't known (#1349).
   */
  unchecked: boolean;
  /** Whether the server lists this person as an owner there, who can remove them, then leave; null when it couldn't say. */
  owner: boolean | null;
  /** Whether the server still lists the declined person as an owner there; null when it couldn't say. */
  stillOwner: boolean | null;
};

// The server's word that a space is gone, or closed to this person, who
// saves nothing there any more: an answer, not a failure to read.
const closed = (error: unknown) =>
  error instanceof ApiError && (error.code === 'not-found' || error.code === 'forbidden');

/**
 * The spaces where the record accepts a key of `id` it removed as an
 * owner, or where an owner it accepts there names one in a statement the
 * server serves, as a co-owner's add after this device last looked. And
 * those where that couldn't be told, as the statements couldn't be read
 * (`unchecked`), so the warning is never taken for complete. Read again,
 * what was found `before` stands where it can't be read now.
 */
export async function declinedOwnerSpaces(
  ctx: ClientContext,
  id: IdentityId,
  before: readonly DeclinedOwnerSpace[] = [],
): Promise<DeclinedOwnerSpace[]> {
  const { shared } = ctx.contacts.book.payloads;
  const removed = new Set(shared.removed.filter((r) => r.id === id).map((r) => r.keyHash));
  if (removed.size === 0) return [];
  const out: DeclinedOwnerSpace[] = [];
  for (const entry of shared.spaceOwners) {
    const accepted = entry.owners.some((o) => o.id === id && removed.has(o.keyHash));
    // Signers the record accepted there, even ones this person removed since.
    const owners = new Set<string>(entry.owners.map((o) => o.id));
    let unread = false;
    const statements = await ctx.api
      .call(ownerRoutes.statements, { params: { spaceId: entry.spaceId } })
      .then((answer) => answer.statements)
      .catch((error: unknown) => {
        if (!notFollowed(error)) throw error;
        unread = !closed(error);
        return null;
      });
    const naming = (statements ?? []).filter(
      (s) =>
        s.installationId === ctx.installationId &&
        s.spaceId === entry.spaceId &&
        s.owner.id === id &&
        removed.has(s.owner.keyHash) &&
        owners.has(s.signerId),
    );
    const { spaceId } = entry;
    const found = before.find((space) => space.spaceId === spaceId);
    if (unread && found?.known) {
      out.push(found);
      continue;
    }
    if (!accepted && naming.length === 0) {
      if (unread) {
        out.push({
          spaceId,
          addedBy: [],
          known: false,
          unchecked: true,
          owner: null,
          stillOwner: null,
        });
      }
      continue;
    }
    const served = await ctx.api
      .call(ownerRoutes.owners, { params: { spaceId: entry.spaceId } })
      .then((answer) => answer.owners.map((owner) => owner.identity.id as string))
      .catch((error: unknown) => {
        if (!notFollowed(error)) throw error;
        return null;
      });
    out.push({
      spaceId: entry.spaceId,
      addedBy: [...new Set(naming.map((s) => s.signerId))],
      known: statements !== null,
      unchecked: false,
      owner: served && served.includes(ctx.identity.public.id),
      stillOwner: served && served.includes(id),
    });
  }
  return out;
}
