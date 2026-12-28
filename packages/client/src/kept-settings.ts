// The changes to the account's settings (`account-settings.ts`) that wait on
// a device to be sent (section 8.6): one sealed item beside the queue of
// changes made offline, there only while any wait, so that signing out can
// count it before a vault opens. The queue itself never reads it, nor does
// an app from before it. Everything that writes here holds `queueExclusive`.
import { z } from 'zod';
import { NumberedChange } from './account-settings.ts';
import { decodeUtf8, utf8 } from './encoding.ts';
import { listOrFail, type KeptSealer, type KeptStore } from './kept-store.ts';

/** What the item's name starts with, as no other item's in the queue does. */
export const WAITING_SETTINGS = 's';

type Queue = Pick<KeptStore, 'queue'>;

const waitingName = (sealer: Pick<KeptSealer, 'name'>) =>
  WAITING_SETTINGS + sealer.name('account settings waiting');

const Waiting = z.object({ changes: z.array(z.json()) });

/**
 * An item of the queue's, or null if it isn't there. One listed that reads as
 * nothing failed to read, as the desktop app's files read every failure so:
 * never taken for nothing kept.
 */
export async function readQueueItem(store: Queue, name: string): Promise<Uint8Array | null> {
  const sealed = await store.queue.read(name);
  if (sealed !== null) return sealed;
  if ((await listOrFail(store.queue)).some((item) => item.name === name)) {
    throw new Error('Something kept on this device could not be read');
  }
  return null;
}

type Stored = z.infer<typeof Waiting>['changes'];

// What an item opened to, or null if it doesn't open, or isn't one.
function opened(sealer: KeptSealer, sealed: Uint8Array): Stored | null {
  const plaintext = sealer.open(waitingName(sealer), sealed);
  if (!plaintext) return null;
  try {
    return Waiting.parse(JSON.parse(decodeUtf8(plaintext, 'waiting settings'))).changes;
  } catch {
    return null;
  }
}

async function read(store: Queue, sealer: KeptSealer): Promise<Stored> {
  const sealed = await readQueueItem(store, waitingName(sealer));
  return (sealed && opened(sealer, sealed)) ?? [];
}

async function write(store: Queue, sealer: KeptSealer, changes: Stored): Promise<void> {
  const name = waitingName(sealer);
  if (changes.length === 0) return store.queue.remove([name]);
  await store.queue.write(name, sealer.seal(name, utf8(JSON.stringify({ changes }))));
}

// Those this app reads, up to the first it doesn't, as one a newer app made:
// a later one sent before it would count as holding it (`holdsChange`).
function readable(stored: Stored): NumberedChange[] {
  const changes: NumberedChange[] = [];
  for (const entry of stored) {
    const change = NumberedChange.safeParse(entry);
    if (!change.success) break;
    changes.push(change.data);
  }
  return changes;
}

/** The changes waiting, in the order made. Fails where they can't be read for now. */
export const waitingSettings = async (store: Queue, sealer: KeptSealer) =>
  readable(await read(store, sealer));

/**
 * Add `change` to those waiting. All those waiting then. Refused behind one
 * this app can't read, as it would neither show nor be sent from here.
 */
export async function keepSetting(
  store: Queue,
  sealer: KeptSealer,
  change: NumberedChange,
): Promise<NumberedChange[]> {
  const stored = await read(store, sealer);
  if (readable(stored).length < stored.length) {
    throw new Error('A newer version of the app left a change waiting on this device');
  }
  const changes = [...stored, change];
  await write(store, sealer, changes);
  return readable(changes);
}

const keyOf = (change: unknown) => {
  const { sender, seq } = change as Partial<NumberedChange>;
  return `${sender} ${seq}`;
};

/** Drop `sent` from those waiting. Those left. */
export async function dropSettings(
  store: Queue,
  sealer: KeptSealer,
  sent: readonly NumberedChange[],
): Promise<NumberedChange[]> {
  const stored = await read(store, sealer);
  const gone = new Set(sent.map(keyOf));
  const left = stored.filter((change) => !gone.has(keyOf(change)));
  if (left.length < stored.length) await write(store, sealer, left);
  return readable(left);
}

// Each session's changes in the order it made them, in the places they have:
// one still under the earlier key may have made some after others were moved,
// and an earlier one that comes after counts as held (`holdsChange`).
function inOrder(changes: Stored): Stored {
  const seqOf = (change: unknown) => Number((change as Partial<NumberedChange>).seq) || 0;
  const senderOf = (change: unknown) => (change as Partial<NumberedChange>).sender;
  // (Not `Map.groupBy`, which the phone's Hermes may lack.)
  const bySender = new Map<unknown, Stored>();
  for (const change of changes.toSorted((a, b) => seqOf(a) - seqOf(b))) {
    const own = bySender.get(senderOf(change));
    if (own) own.push(change);
    else bySender.set(senderOf(change), [change]);
  }
  return changes.map((change) => bySender.get(senderOf(change))!.shift()!);
}

/**
 * Seal the changes waiting under `from`, one of the person's earlier keys,
 * again under `to`, their current key, before any made since (section 4.6).
 * Each keeps its number, so one a run that stopped left in both counts once.
 * What doesn't open is left as it is, as it wouldn't once the keys were
 * wiped, as by a lock meanwhile; sealing with wiped keys throws. `listed` is
 * what the queue holds, so with nothing there it costs nothing.
 */
export async function sealSettingsAgain(
  store: Queue,
  { from, to }: { from: KeptSealer; to: KeptSealer },
  listed: ReadonlySet<string>,
): Promise<void> {
  const old = waitingName(from);
  if (!listed.has(old)) return;
  const sealed = await readQueueItem(store, old);
  const earlier = sealed && opened(from, sealed);
  if (!earlier || earlier.length === 0) return;
  const held = new Set(earlier.map(keyOf));
  const since = (await read(store, to)).filter((change) => !held.has(keyOf(change)));
  await write(store, to, inOrder([...earlier, ...since]));
  await store.queue.remove([old]);
}
