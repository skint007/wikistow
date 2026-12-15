import type { ClientContext, SpaceId, SpaceKeys } from '@wikistow/client';
import { useQuery } from '@tanstack/react-query';
import { standingFrom, type OwnerStanding } from '@wikistow/client/sharing-model';
import { useSyncExternalStore } from 'react';
import { requirementsHere } from '../commands/ui-commands';
import { ownerToConfirmQuery, spacesQuery } from '../data/queries';
import { useClient } from '../vault/store';

export type { OwnerStanding };

/**
 * Whether this person may delete in the space: as an owner, or offline
 * while the check waits for the server. A delete made offline waits on this
 * device, and goes to the trash, where an owner can restore it (#330).
 */
export const mayDelete = (standing: OwnerStanding, offline: boolean) =>
  standing === 'owner' || (standing === 'checking' && offline);

/**
 * Whether this person may move things as an owner of the space: as an
 * owner, or offline while the check waits for the server. Offline, a move
 * stays in its share, changing no keys, and waits on this device (#331).
 */
export const movesAsOwner = (standing: OwnerStanding, offline: boolean) =>
  standing === 'owner' || (standing === 'checking' && offline);

export function useOwnerStanding(spaceId: SpaceId): OwnerStanding {
  return useOwnerCheck(spaceId).standing;
}

/**
 * Where this person stands as an owner of the space (`useOwnerStanding`),
 * with the space's keys the check worked it out from, for an owner: one
 * read for both, which what shows beside the check takes from here rather
 * than read again as it appears (#943).
 */
export function useOwnerCheck(spaceId: SpaceId): {
  standing: OwnerStanding;
  keys: SpaceKeys | undefined;
} {
  const ctx = useClient();
  const { data: spaces } = useQuery(spacesQuery(ctx));
  const owner = spaces?.find((s) => s.id === spaceId)?.role === 'owner';
  const check = useQuery({ ...ownerToConfirmQuery(ctx, spaceId), enabled: owner });
  if (!owner) return { standing: null, keys: undefined };
  const { status, error, data } = check;
  return { standing: standingFrom({ status, error, data: data?.adder }), keys: data?.keys };
}

export { standingFrom };

/** What a command run in this space satisfies: `space-owner` only for an owner who may act. */
export const useOwnerRequirements = (spaceId: SpaceId) =>
  requirementsHere({ owner: useOwnerStanding(spaceId) === 'owner' });

// Spaces whose confirmation the person put off, per session: asked again
// after the next unlock, or sooner when they ask for it (`askAgain`).
const putOff = new WeakMap<ClientContext, ReadonlySet<SpaceId>>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

function setPutOff(ctx: ClientContext, spaceId: SpaceId, later: boolean) {
  const spaces = new Set(putOff.get(ctx));
  if (later) spaces.add(spaceId);
  else spaces.delete(spaceId);
  putOff.set(ctx, spaces);
  for (const listener of listeners) listener();
}

/** Whether the person put off confirming who added them to this space. */
export const usePutOff = (ctx: ClientContext, spaceId: SpaceId): boolean =>
  useSyncExternalStore(subscribe, () => putOff.get(ctx)?.has(spaceId) ?? false);

/** Put the question off until the next unlock. */
export const putOffConfirming = (ctx: ClientContext, spaceId: SpaceId) =>
  setPutOff(ctx, spaceId, true);

/** Ask who added them again now, without locking first. */
export const askAgain = (ctx: ClientContext, spaceId: SpaceId) => setPutOff(ctx, spaceId, false);
