// What a device went on without, as it couldn't be read for good (#1613): an
// item each beside the queue of changes made offline, as the settings waiting
// are (`kept-settings.ts`), until the person dismisses it. The queue never
// sends or counts them, and signing out deletes them with the rest.
// Everything that writes here holds `queueExclusive`.
import { z } from 'zod';
import { decodeUtf8, utf8 } from './encoding.ts';
import { listOrFail, type KeptSealer, type KeptStore } from './kept-store.ts';

/** What each one's name starts with, as no other item's in the queue does. */
const LOST = 'x';

const Lost = z.object({
  /** The name of the item lost, so one is told once. */
  item: z.string(),
  at: z.number(),
  what: z.discriminatedUnion('kind', [
    /** The pages kept for offline use, which the server has. */
    z.object({ kind: z.literal('pages') }),
    /** A file added offline to a page. */
    z.object({ kind: z.literal('file'), name: z.string(), page: z.string() }),
    /**
     * A change made offline: which kind, and the name of its page, folder or
     * space, null where the device has none; null where nothing on it tells what it was for.
     */
    z.object({
      kind: z.literal('change'),
      change: z
        .object({
          kind: z.enum(['page', 'folder', 'rename', 'delete', 'move', 'publish', 'order']),
          name: z.string().nullable(),
        })
        .nullable(),
    }),
  ]),
});
/** Something the device went on without. */
export type Lost = z.output<typeof Lost>;

type Queue = Pick<KeptStore, 'queue'>;

const nameOf = (sealer: Pick<KeptSealer, 'name'>, item: string) =>
  LOST + sealer.name(`lost ${item}`);

// One as it opens, or null for another key's, or a damaged one.
function opened(sealer: KeptSealer, name: string, sealed: Uint8Array): Lost | null {
  const plaintext = sealer.open(name, sealed);
  if (!plaintext) return null;
  try {
    return Lost.parse(JSON.parse(decodeUtf8(plaintext, 'lost item')));
  } catch {
    return null;
  }
}

/** Keep `lost` for the person to see, before any of it goes. */
export async function noteLost(store: Queue, sealer: KeptSealer, lost: readonly Lost[]) {
  for (const each of lost) {
    const name = nameOf(sealer, each.item);
    await store.queue.write(name, sealer.seal(name, utf8(JSON.stringify(each))));
  }
}

/** What was lost and not dismissed, in the order lost. Fails where that can't be listed for now. */
export async function readLost(store: Queue, sealer: KeptSealer): Promise<Lost[]> {
  const names = (await listOrFail(store.queue)).map((item) => item.name);
  const lost = await Promise.all(
    names
      .filter((name) => name.startsWith(LOST))
      .map(async (name) => {
        const sealed = await store.queue.read(name).catch(() => null);
        return sealed && opened(sealer, name, sealed);
      }),
  );
  return lost.filter((each) => each !== null).sort((a, b) => a.at - b.at);
}

/** Of `items`, read after all, as a run cut short left them: nothing of them was lost. `listed` is what the queue holds. */
export async function foundAgain(
  store: Queue,
  sealer: KeptSealer,
  items: readonly string[],
  listed: ReadonlySet<string>,
) {
  if (![...listed].some((name) => name.startsWith(LOST))) return;
  const told = items.map((item) => nameOf(sealer, item)).filter((name) => listed.has(name));
  if (told.length > 0) await store.queue.remove(told);
}

/** The person saw `lost`. One noted again since stays. */
export async function dismissLost(store: Queue, sealer: KeptSealer, lost: readonly Lost[]) {
  for (const { item, at } of lost) {
    const name = nameOf(sealer, item);
    const sealed = await store.queue.read(name).catch(() => null);
    const now = sealed && opened(sealer, name, sealed);
    if (!now || now.at === at) await store.queue.remove([name]);
  }
}

/**
 * Seal what was lost under `from`, one of the person's earlier keys, again
 * under `to`, their current key (section 4.6). `listed` is what the queue
 * holds, and takes the new names in.
 */
export async function sealLostAgain(
  store: Queue,
  { from, to }: { from: KeptSealer; to: KeptSealer },
  listed: Set<string>,
): Promise<void> {
  for (const old of [...listed].filter((name) => name.startsWith(LOST))) {
    // One that can't be read now holds up no other, and waits for a later unlock.
    const sealed = await store.queue.read(old).catch(() => null);
    const lost = sealed && opened(from, old, sealed);
    if (!lost) continue;
    await noteLost(store, to, [lost]);
    listed.add(nameOf(to, lost.item));
    await store.queue.remove([old]);
  }
}
