// The offers an owner ticks in a rotation's review (protocol section 4.6):
// members only an earlier key gave access, or who replaced their keys,
// listed unticked, as readers unless raised.
import {
  rotatedShareOperations,
  type RotationOffer,
  type sharingOperations,
} from '@wikistow/client';
import { raisable, tickedRole } from '@wikistow/client/sharing-model';
import { useState } from 'react';
import type { Ticks } from './rotation-review';

type PlannedRotation = sharingOperations.PlannedRotation;

export { raisable, tickedRole };

/** The ticks of one review, cleared with `reset` when it is shown again. */
export function useTicks() {
  const [ticks, setTicks] = useState<Ticks>(new Map());
  const onTick = (shareId: string, offer: RotationOffer, role: 'reader' | 'editor' | null) =>
    setTicks((current) => {
      const next = new Map(current);
      const share = new Map(next.get(shareId));
      if (role) share.set(offer.identityId, role);
      else share.delete(offer.identityId);
      next.set(shareId, share);
      return next;
    });
  // Only offers the plans still make count: one gone since isn't sent.
  const chosen = (plans: readonly PlannedRotation[]) =>
    rotatedShareOperations.chosenTicks(ticks, plans);
  return { ticks, onTick, chosen, reset: () => setTicks(new Map()) };
}

/** The rotations to send for what the owner confirmed (`rotatedShareOperations.withTicks`). */
export const withTicks = rotatedShareOperations.withTicks;
