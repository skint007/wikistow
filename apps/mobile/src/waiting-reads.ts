// Lists of the changes waiting on this phone (its queue), for what shows
// them. A queue that can't be listed for now is never taken for an empty
// one: the last list stays, and it is read again until that works (#1671),
// as on the web (#1600). Types only from the client library's root, as the
// tabs load this before libsodium is ready.
import type { ClientContext, queueOperations } from '@wikistow/client';
import { READ_AGAIN_MS } from '@wikistow/client/unread-changes';

type Entries = queueOperations.QueueEntry[];

/** The changes waiting on this phone; fails while they can't be listed. */
const listed = async (ctx: ClientContext): Promise<Entries> =>
  (await ctx.keptContent?.queue.entriesOrFail()) ?? [];

/**
 * The changes waiting on this phone, for React Query. A read that fails
 * keeps the last list, if there is one, and is tried again while a screen
 * shows it.
 */
export const waitingQuery = (ctx: ClientContext) => ({
  queryKey: ['queue'],
  queryFn: () => listed(ctx),
  refetchInterval: (query: { state: { status: string } }) =>
    query.state.status === 'error' ? READ_AGAIN_MS : (false as const),
});

/** What this phone went on without, as it couldn't be read for good, until dismissed (#1613), for React Query. */
export const lostQuery = (ctx: ClientContext) => ({
  queryKey: ['queue', 'lost'],
  queryFn: async () => (await ctx.keptContent?.queue.lostItems()) ?? [],
  refetchInterval: (query: { state: { status: string } }) =>
    query.state.status === 'error' ? READ_AGAIN_MS : (false as const),
});

// By the queue itself, so a list goes with its session, and by when its
// read began, so an older one that ends later replaces none.
const last = new WeakMap<object, { entries: Entries; read: number }>();
let reads = 0;

/** The changes waiting on this phone, or while they can't be listed, `unread` with those last read here. */
export async function waitingOrLast(
  ctx: ClientContext,
): Promise<{ entries: Entries; unread: boolean }> {
  const queue = ctx.keptContent?.queue;
  reads += 1;
  const read = reads;
  try {
    const entries = await listed(ctx);
    if (queue && (last.get(queue)?.read ?? 0) < read) last.set(queue, { entries, read });
    return { entries, unread: false };
  } catch {
    return { entries: (queue && last.get(queue)?.entries) ?? [], unread: true };
  }
}

/**
 * Reads the changes waiting on this phone every few seconds until they can
 * be listed, then runs `then`, once. Returns its end. A read that hangs
 * holds up no other.
 */
export function onceListed(ctx: ClientContext, then: () => void): () => void {
  let ended = false;
  const stop = () => {
    ended = true;
    clearInterval(timer);
  };
  const timer = setInterval(() => {
    // Kept as last read, for a load after that can't list them again.
    void waitingOrLast(ctx).then(({ unread }) => {
      if (ended || unread) return;
      stop();
      then();
    });
  }, READ_AGAIN_MS);
  return stop;
}
