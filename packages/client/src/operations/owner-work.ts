// What each space a person owns still waits on from them (protocol sections
// 6.5, 7.6 and 7.9), worked out once per unlock by every app alike: the web's
// note after unlocking and the phone's card read it from here.
import type { SpaceId } from '@wikistow/contracts';
import type { DirectoryEntry } from '../trust.ts';
import { loadWaiting, type Waiting } from './groups.ts';
import { spaceKeys } from './keys.ts';
import { ownerToConfirm, removalPending, transferPending } from './owners.ts';
import { ownersToAddAgain } from './rotated-shares.ts';
import type { ClientContext } from './session.ts';
import { listShares } from './sharing.ts';

/** One kind of work a space waits on from its owner. */
export type Work =
  | 'confirm-owner'
  | 'finish-removal'
  | 'renew-keys'
  | 'rotate-for-agents'
  | 'give-access'
  | 'add-again';

/** What one owned space waits on, with who waits for keys and whom to add again. */
export type SpaceWork = {
  spaceId: SpaceId;
  work: Work[];
  /** Who waits for keys there, as `loadWaiting` lists them. */
  waiting: Waiting[];
  /** Co-owners who replaced their keys, to add again (`ownersToAddAgain`). */
  addAgain: DirectoryEntry[];
};

/**
 * The work each of `spaces` the person owns waits on from them: a co-owner
 * to confirm, an owner removal that didn't go through, a transfer's key
 * renewal, an agent that still holds keys it lost, people waiting for keys,
 * or a co-owner to add again. Spaces with none are left out. `unchecked`
 * counts the spaces that couldn't be worked out, and the list of who waits
 * if the server didn't give it: one space that fails mustn't hide the others.
 */
export async function pendingOwnerWork(
  ctx: ClientContext,
  spaces: readonly { id: SpaceId; role: string }[],
): Promise<{ spaces: SpaceWork[]; unchecked: number }> {
  // The server's list of who waits, for every space this person owns.
  const waiting = await loadWaiting(ctx).catch(() => null);
  const found = await Promise.all(
    spaces
      .filter((space) => space.role === 'owner')
      .map(async (space): Promise<SpaceWork | null> => {
        try {
          // Works the space out afresh, so `spaceKeys` below reuses it.
          const adder = await ownerToConfirm(ctx, space.id);
          const keys = await spaceKeys(ctx, space.id);
          const work: Work[] = [];
          if (adder) work.push('confirm-owner');
          if (removalPending(ctx, keys).length > 0) work.push('finish-removal');
          if (transferPending(ctx, keys)) work.push('renew-keys');
          // An agent revoked, or its pick removed, still holds the keys (section 9.7).
          const shares = await listShares(ctx, space.id);
          if (shares.some((share) => share.formerAgents.length > 0)) {
            work.push('rotate-for-agents');
          }
          const waits = waiting?.filter((w) => w.spaceId === space.id) ?? [];
          if (waits.length > 0) work.push('give-access');
          // A co-owner who replaced their keys is an owner again once added again.
          const addAgain = adder ? [] : ownersToAddAgain(ctx, keys);
          if (addAgain.length > 0) work.push('add-again');
          return { spaceId: space.id, work, waiting: waits, addAgain };
        } catch {
          return null;
        }
      }),
  );
  return {
    spaces: found.filter((space): space is SpaceWork => space !== null && space.work.length > 0),
    unchecked: found.filter((space) => space === null).length + (waiting ? 0 : 1),
  };
}
