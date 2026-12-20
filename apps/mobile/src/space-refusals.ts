// The spaces the server refused this person since (#1354): gone, or closed
// to them, as after another owner removed them or the space was deleted.
// Members and owners, Groups and a group's screen show nothing of a space
// marked so, as the web goes home. Only the space's tree marks or clears
// it, as the one read that says what this person is in the space (`role`):
// its read's refusal marks the space as it comes, and only a tree the
// server gave to a read asked after that came (`tick`) clears it, once its
// query (`['tree', spaceId]`) settles with it in React Query's cache
// (`followTrees`), so the tree the screens go by is the new answer. A tree
// read under way as it came, even one answered after it, or what's kept
// standing in offline, never lifts it; and a refusal of a tree read asked
// before an answer already taken changes nothing. Reads of other kinds are
// never ordered against it: an owner's read the server refuses
// (`noteOwnerRefused`) only tells the space's screens, which hide what
// only an owner sees until a newer tree (`treeServedAt`). Pure but for
// React Query's cache, so Node's tests run it.
import type { QueryCache } from '@tanstack/react-query';
import type { ClientContext } from '@wikistow/client';
import { tick } from './access';

type Mark = {
  /** When the standing refusal came (`tick`), or 0. */
  refusedAt: number;
  /** When the newest read the server answered was asked. */
  served: number;
  /** How many times the space came to be refused, for what was started before (`spaceDrops`). */
  drops: number;
};

const marks = new WeakMap<ClientContext, Map<string, Mark>>();
let changes = 0;
const listeners = new Set<() => void>();
// Each tree the server gave, for what waits on a newer one (`treeServedAt`).
let served = 0;
const servedListeners = new Set<() => void>();

function markOf(ctx: ClientContext, spaceId: string): Mark {
  let spaces = marks.get(ctx);
  if (!spaces) marks.set(ctx, (spaces = new Map()));
  let mark = spaces.get(spaceId);
  if (!mark) spaces.set(spaceId, (mark = { refusedAt: 0, served: 0, drops: 0 }));
  return mark;
}

function told(before: boolean, ctx: ClientContext, spaceId: string) {
  if (spaceRefused(ctx, spaceId) === before) return;
  changes += 1;
  for (const listener of [...listeners]) listener();
}

/** The server refused a read of `spaceId`'s tree asked at `asked`, just now. */
export function noteSpaceRefused(ctx: ClientContext, spaceId: string, asked: number): void {
  const before = spaceRefused(ctx, spaceId);
  const mark = markOf(ctx, spaceId);
  // A newer read was answered already: this refusal is from before it.
  if (asked < mark.served) return;
  mark.refusedAt = tick();
  if (!before) mark.drops += 1;
  told(before, ctx, spaceId);
}

/** The server gave `spaceId`'s tree to a read asked at `asked`. */
export function noteSpaceServed(ctx: ClientContext, spaceId: string, asked: number): void {
  const before = spaceRefused(ctx, spaceId);
  const mark = markOf(ctx, spaceId);
  if (asked > mark.served) {
    mark.served = asked;
    served += 1;
    for (const listener of [...servedListeners]) listener();
  }
  told(before, ctx, spaceId);
}

/** When the newest read of `spaceId`'s tree the server answered was asked (`tick`), or 0. */
export const treeServedAt = (ctx: ClientContext, spaceId: string): number =>
  marks.get(ctx)?.get(spaceId)?.served ?? 0;

export const onTreeServed = (listener: () => void) => {
  servedListeners.add(listener);
  return () => void servedListeners.delete(listener);
};

/** Changes with each tree the server gave, for `useSyncExternalStore`. */
export const treeServedCount = () => served;

const ownerListeners = new Set<(ctx: ClientContext, spaceId: string) => void>();
// When an owner's read of each space was last refused (`tick`), by session.
const ownerRefusals = new WeakMap<ClientContext, Map<string, number>>();

/**
 * The server refused an owner's read of `spaceId` (its keys, shares or
 * groups, or one inside a step): noted with when (`ownerRefusedAt`), and
 * the space's screens are told (`onOwnerRefused`). It marks nothing of the
 * space (`spaceRefused`): the space's tree alone says what this person is
 * in it. What only an owner sees waits, on every screen of the space, one
 * opened since included, for a tree the server gives to a read asked
 * after it (`ownerWaits`).
 */
export function noteOwnerRefused(ctx: ClientContext, spaceId: string): void {
  let spaces = ownerRefusals.get(ctx);
  if (!spaces) ownerRefusals.set(ctx, (spaces = new Map()));
  spaces.set(spaceId, tick());
  for (const listener of [...ownerListeners]) listener(ctx, spaceId);
}

/** When an owner's read of `spaceId` was last refused (`tick`), or 0. */
export const ownerRefusedAt = (ctx: ClientContext, spaceId: string): number =>
  ownerRefusals.get(ctx)?.get(spaceId) ?? 0;

/** Whether what only an owner sees of `spaceId` waits for a newer tree (`noteOwnerRefused`). */
export const ownerWaits = (ctx: ClientContext, spaceId: string): boolean =>
  ownerRefusedAt(ctx, spaceId) > treeServedAt(ctx, spaceId);

export const onOwnerRefused = (listener: (ctx: ClientContext, spaceId: string) => void) => {
  ownerListeners.add(listener);
  return () => void ownerListeners.delete(listener);
};

/** Whether the server refused `spaceId` since it last gave its tree to a read asked after that. */
export function spaceRefused(ctx: ClientContext, spaceId: string): boolean {
  const mark = marks.get(ctx)?.get(spaceId);
  return mark !== undefined && mark.refusedAt > mark.served;
}

/**
 * How many times `spaceId` came to be refused in this session: what a
 * screen started before the latest is let go of, its answer unheard.
 */
export const spaceDrops = (ctx: ClientContext, spaceId: string): number =>
  marks.get(ctx)?.get(spaceId)?.drops ?? 0;

// When the read that gave each tree, or each refusal, was asked: only
// those from the server itself are noted (`noteAsked`).
const askedOf = new WeakMap<object, number>();

/**
 * `answer`, a tree the server gave or its refusal, came from a read asked
 * at `asked`: noted with it for `followTrees`. Not what's kept.
 */
export function noteAsked(answer: unknown, asked: number): void {
  if (typeof answer === 'object' && answer !== null) askedOf.set(answer, asked);
}

/** `kept`, what React Query keeps for a tree it was given as `next`, came from `next`'s read. */
export function carryAsked(next: unknown, kept: unknown): void {
  if (typeof next !== 'object' || next === null) return;
  const asked = askedOf.get(next);
  if (asked !== undefined) noteAsked(kept, asked);
}

/**
 * Follow each space's tree query (`['tree', spaceId]`) in `cache` as it
 * settles: an answer from the server clears what was refused before it
 * was asked, once it is the tree the screens go by. Refusals are marked
 * as they come (`noteSpaceRefused`), by the tree's reads alone,
 * so one from a load given up since still counts. Returns the way to stop.
 */
export function followTrees(cache: Pick<QueryCache, 'subscribe'>, ctx: ClientContext): () => void {
  return cache.subscribe((event) => {
    if (event.type !== 'updated') return;
    const [kind, spaceId, ...more] = event.query.queryKey as unknown[];
    if (kind !== 'tree' || typeof spaceId !== 'string' || more.length > 0) return;
    const { action } = event;
    if (action.type === 'success' && !action.manual) {
      const asked = askedOf.get(action.data as object);
      if (asked !== undefined) noteSpaceServed(ctx, spaceId, asked);
    }
  });
}

export const onSpaceRefusals = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** Changes with each space refused or cleared, for `useSyncExternalStore`. */
export const spaceRefusalCount = () => changes;
