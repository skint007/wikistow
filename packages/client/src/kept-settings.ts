// The changes to the account's settings (`account-settings.ts`) that wait on
// a device to be sent (section 8.6): one sealed item beside the queue of
// changes made offline, there only while any wait, so that signing out can
// count it before a vault opens. The queue itself never reads it, nor does
// an app from before it. Everything that writes here holds `queueExclusive`.
import { z } from 'zod';
import { NumberedChange } from './account-settings.ts';
import { decodeUtf8, utf8 } from './encoding.ts';
import { newId } from './ids.ts';
import { listOrFail, type KeptSealer, type KeptStore } from './kept-store.ts';

/** What the item's name starts with, as no other item's in the queue does. */
export const WAITING_SETTINGS = 's';
// This device's own ID and next number, kept once nothing waits too.
const SENDER = 'n';

type Queue = Pick<KeptStore, 'queue'>;

const waitingName = (sealer: Pick<KeptSealer, 'name'>) =>
  WAITING_SETTINGS + sealer.name('account settings waiting');
const senderName = (sealer: Pick<KeptSealer, 'name'>) =>
  SENDER + sealer.name('account settings sender');

const Waiting = z.object({ changes: z.array(z.json()) });
const Sender = z.object({
  sender: NumberedChange.shape.sender,
  next: z.number().int().positive(),
});

// An item listed that reads as nothing failed to read, as the desktop app's
// files read every failure so: never taken for nothing waiting.
async function readItem(store: Queue, name: string): Promise<Uint8Array | null> {
  const sealed = await store.queue.read(name);
  if (sealed !== null) return sealed;
  if ((await listOrFail(store.queue)).some((item) => item.name === name)) {
    throw new Error('The settings waiting on this device could not be read');
  }
  return null;
}

async function open<T>(
  store: Queue,
  sealer: KeptSealer,
  name: string,
  schema: z.ZodType<T, unknown>,
): Promise<T | null> {
  const sealed = await readItem(store, name);
  const plaintext = sealed && sealer.open(name, sealed);
  if (!plaintext) return null;
  try {
    return schema.parse(JSON.parse(decodeUtf8(plaintext, 'waiting settings')));
  } catch {
    return null;
  }
}

const seal = (store: Queue, sealer: KeptSealer, name: string, value: unknown) =>
  store.queue.write(name, sealer.seal(name, utf8(JSON.stringify(value))));

type Stored = z.infer<typeof Waiting>['changes'];
const read = async (store: Queue, sealer: KeptSealer): Promise<Stored> =>
  (await open(store, sealer, waitingName(sealer), Waiting))?.changes ?? [];
const write = (store: Queue, sealer: KeptSealer, changes: Stored) =>
  changes.length === 0
    ? store.queue.remove([waitingName(sealer)])
    : seal(store, sealer, waitingName(sealer), { changes });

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

/** Add `change` to those waiting, under this device's next number. All those waiting then. */
export async function keepSetting(
  store: Queue,
  sealer: KeptSealer,
  change: NumberedChange['change'],
): Promise<NumberedChange[]> {
  const stored = await read(store, sealer);
  const own = (await open(store, sealer, senderName(sealer), Sender)) ?? {
    sender: newId(NumberedChange.shape.sender),
    next: 1,
  };
  // The number is used up first: a change that then isn't kept leaves a gap, never one number twice.
  await seal(store, sealer, senderName(sealer), { ...own, next: own.next + 1 });
  const changes = [...stored, { sender: own.sender, seq: own.next, change }];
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

/**
 * Seal the changes waiting under `from`, one of the person's earlier keys,
 * again under `to`, their current key, before any made since (section 4.6).
 * Each keeps its number, so one a run that stopped left in both counts once.
 * `listed` is what the queue holds, so with nothing there it costs nothing.
 */
export async function sealSettingsAgain(
  store: Queue,
  { from, to }: { from: KeptSealer; to: KeptSealer },
  listed: ReadonlySet<string>,
): Promise<void> {
  // Under `to` the device takes a new ID with its next change.
  const old = [waitingName(from), senderName(from)].filter((name) => listed.has(name));
  if (old.length === 0) return;
  const earlier = await read(store, from);
  if (earlier.length > 0) {
    const held = new Set(earlier.map(keyOf));
    const since = (await read(store, to)).filter((change) => !held.has(keyOf(change)));
    await write(store, to, [...earlier, ...since]);
  }
  // One that doesn't open under `from` is damaged: nothing is lost with it.
  await store.queue.remove(old);
}
