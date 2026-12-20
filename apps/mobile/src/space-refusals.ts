// The spaces the server refused this person since (#1354): gone, or closed
// to them, as after another owner removed them or the space was deleted.
// Members and owners, Groups and a group's screen show nothing of a space
// marked so, as the web goes home. Only the server's own reads mark and
// clear it, each by when it was asked (`tick`): a refusal stands until a
// read asked after it succeeds, and a read asked before it, or what's
// kept standing in offline, never lifts it. As `withdrawals.ts` notes
// pages. Pure, so Node's tests run it.
import type { ClientContext } from '@wikistow/client';
import { tick } from './access';

type Mark = { refused: number; served: number };

const marks = new WeakMap<ClientContext, Map<string, Mark>>();
let changes = 0;
const listeners = new Set<() => void>();

function markOf(ctx: ClientContext, spaceId: string): Mark {
  let spaces = marks.get(ctx);
  if (!spaces) marks.set(ctx, (spaces = new Map()));
  let mark = spaces.get(spaceId);
  if (!mark) spaces.set(spaceId, (mark = { refused: 0, served: 0 }));
  return mark;
}

function told(before: boolean, ctx: ClientContext, spaceId: string) {
  if (spaceRefused(ctx, spaceId) === before) return;
  changes += 1;
  for (const listener of [...listeners]) listener();
}

/** The server refused a read of `spaceId` asked at `asked`. */
export function noteSpaceRefused(ctx: ClientContext, spaceId: string, asked: number): void {
  const before = spaceRefused(ctx, spaceId);
  const mark = markOf(ctx, spaceId);
  mark.refused = Math.max(mark.refused, asked);
  told(before, ctx, spaceId);
}

/** The server answered a read of `spaceId` asked at `asked`. */
export function noteSpaceServed(ctx: ClientContext, spaceId: string, asked: number): void {
  const before = spaceRefused(ctx, spaceId);
  const mark = markOf(ctx, spaceId);
  mark.served = Math.max(mark.served, asked);
  told(before, ctx, spaceId);
}

/** Whether the server refused `spaceId` since its last answer asked after that. */
export function spaceRefused(ctx: ClientContext, spaceId: string): boolean {
  const mark = marks.get(ctx)?.get(spaceId);
  return mark !== undefined && mark.refused > mark.served;
}

/**
 * `read`, a read of `spaceId` from the server itself, noted as it ends: a
 * refusal (`refused`) marks the space, an answer clears a mark from before
 * it was asked. Any other failure, offline or a busy server, notes nothing.
 */
export async function servedRead<T>(
  ctx: ClientContext,
  spaceId: string,
  read: () => Promise<T>,
  refused: (error: unknown) => boolean,
): Promise<T> {
  const asked = tick();
  try {
    const answer = await read();
    noteSpaceServed(ctx, spaceId, asked);
    return answer;
  } catch (error) {
    if (refused(error)) noteSpaceRefused(ctx, spaceId, asked);
    throw error;
  }
}

export const onSpaceRefusals = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** Changes with each space refused or cleared, for `useSyncExternalStore`. */
export const spaceRefusalCount = () => changes;
