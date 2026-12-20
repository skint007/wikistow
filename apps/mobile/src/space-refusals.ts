// The spaces the server refused this person since (#1354): gone, or closed
// to them, as after another owner removed them or the space was deleted.
// Members and owners, Groups and a group's screen show nothing of a space
// marked so, as the web goes home. Only the server's own reads mark and
// clear it, by when each was asked (`tick`): a refusal stands until a read
// asked after it came is answered. A read asked before then, even one
// answered later, or what's kept standing in offline, never lifts it; and
// a refusal of a read asked before an answer already taken changes
// nothing. As `withdrawals.ts` notes pages. Pure, so Node's tests run it.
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

/** The server refused a read of `spaceId` asked at `asked`, just now. */
export function noteSpaceRefused(ctx: ClientContext, spaceId: string, asked: number): void {
  const before = spaceRefused(ctx, spaceId);
  const mark = markOf(ctx, spaceId);
  // A newer read was answered already: this refusal is from before it.
  if (asked < mark.served) return;
  mark.refusedAt = tick();
  if (!before) mark.drops += 1;
  told(before, ctx, spaceId);
}

/** The server answered a read of `spaceId` asked at `asked`. */
export function noteSpaceServed(ctx: ClientContext, spaceId: string, asked: number): void {
  const before = spaceRefused(ctx, spaceId);
  const mark = markOf(ctx, spaceId);
  mark.served = Math.max(mark.served, asked);
  told(before, ctx, spaceId);
}

/** Whether the server refused `spaceId` since it last answered a read asked after that. */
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

/**
 * `read`, a read of `spaceId` from the server itself, noted as it ends: a
 * refusal (`refused`) marks the space, an answer clears a mark that came
 * before it was asked. Any other failure, offline or a busy server, notes
 * nothing.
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
