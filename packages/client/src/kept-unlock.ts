// What a device keeps to unlock with no answer from the server (ADR 0009,
// decision 5): the last `/api/me` answer, the vault wrapper with its version,
// and the installation ID. Kept unsealed beside the sealed items, as they are
// read before any vault opens; they hold no page content. The wrapper is
// what the server keeps: with it, someone who has the device can guess the
// passphrase offline, as someone with the server's database can.
import { accountRoutes, InstallationId, PublicIdentity, vaultRoutes } from '@wikistow/contracts';
import { z } from 'zod';
import { decodeUtf8, utf8 } from './encoding.ts';
import type { KeptStore } from './kept-store.ts';

/** The signed-in account, as `GET /api/me` answers. */
export type MeAnswer = z.infer<typeof accountRoutes.me.response>;

/** The vault wrapper as the server last served it to this device, and when. */
export const KeptVault = vaultRoutes.getVault.response.extend({ keptAt: z.iso.datetime() });
export type KeptVault = z.infer<typeof KeptVault>;

/** The version of the contacts record kept that is noted as this device's newest (`keepContactsNote`). */
const ContactsNote = z.strictObject({ version: z.number().int().nonnegative() });
const CONTACTS = 'contacts';
/** That this device notes it at all, kept from the first note on. */
const CONTACTS_NOTED = 'contacts-noted';

const Installation = z.strictObject({ installationId: InstallationId });

/**
 * The public key of the identity this device last unlocked with, its
 * anchor (section 4.6, **When someone else rotated**), and the key the
 * directory showed it was replaced by, once a valid chain from the anchor
 * said so: until the device unlocks at that key or after it, it opens
 * nothing (`replacedElsewhere`).
 */
export const KeptAnchor = z.strictObject({
  anchor: PublicIdentity,
  successor: PublicIdentity.nullable(),
});
export type KeptAnchor = z.infer<typeof KeptAnchor>;

/**
 * The hash of the rotation statement this device is sending, kept from
 * just before it sends until it has a definite answer (section 4.6), so a
 * reload in the middle knows the statement as its own (`rotationHash`).
 */
export const SentRotation = z.strictObject({ statementHash: z.string().min(1).max(100) });
export type SentRotation = z.infer<typeof SentRotation>;

/**
 * The keys this device replaced itself (`from`) as its anchor moved to the
 * new ones (`to`), kept until it opens a session with the new ones: what it
 * keeps is sealed under the old keys until then, so the old vault it kept
 * may still open it with no answer from the server (#1924).
 */
export const ReplacedKeys = z.strictObject({ from: PublicIdentity, to: PublicIdentity });
export type ReplacedKeys = z.infer<typeof ReplacedKeys>;

/**
 * The person's public key whose session last sealed what the device keeps
 * again (`sealKeptAgain`), kept from before anything moves: an older session
 * of theirs, in a window still open, then lets go of nothing (#1967).
 */
export const SealedFor = z.strictObject({ identity: PublicIdentity });

async function read<T>(store: KeptStore, name: string, schema: z.ZodType<T, unknown>) {
  return parsed(await store.unlock.read(name).catch(() => null), schema);
}

function parsed<T>(bytes: Uint8Array | null, schema: z.ZodType<T, unknown>): T | null {
  if (!bytes) return null;
  try {
    return schema.parse(JSON.parse(decodeUtf8(bytes, 'kept item')));
  } catch {
    return null;
  }
}

const write = (store: KeptStore, name: string, value: unknown) =>
  store.unlock.write(name, utf8(JSON.stringify(value)));

/** Read and keep what unlocking offline needs, in `store`. Nothing readable counts as nothing kept. */
export const keptUnlock = (store: KeptStore) => ({
  me: () => read(store, 'me', accountRoutes.me.response),
  keepMe: (me: MeAnswer) => write(store, 'me', me),
  /** After the server said the session ended: an offline start goes no further. */
  forgetMe: () => store.unlock.remove('me'),
  vault: () => read(store, 'vault', KeptVault),
  /**
   * The same, read before the server is asked for one (`keepWrapper`'s
   * `before`): undefined where it can't be read for now, never null, which
   * would have the one kept count as kept since.
   */
  vaultBefore: () =>
    store.unlock.read('vault').then(
      (bytes) => parsed(bytes, KeptVault),
      () => undefined,
    ),
  keepVault: (vault: KeptVault) => write(store, 'vault', vault),
  /** Nothing opens offline then, until a vault is kept again. */
  forgetVault: () => store.unlock.remove('vault'),
  installationId: async () => (await read(store, 'installation', Installation))?.installationId,
  keepInstallationId: (installationId: InstallationId) =>
    write(store, 'installation', { installationId }),
  anchor: () => read(store, 'anchor', KeptAnchor),
  keepAnchor: (anchor: KeptAnchor) => write(store, 'anchor', anchor),
  sentRotation: () => read(store, 'sent-rotation', SentRotation),
  keepSentRotation: (sent: SentRotation) => write(store, 'sent-rotation', sent),
  forgetSentRotation: () => store.unlock.remove('sent-rotation'),
  replacedKeys: () => read(store, 'replaced-keys', ReplacedKeys),
  keepReplacedKeys: (keys: ReplacedKeys) => write(store, 'replaced-keys', keys),
  forgetReplacedKeys: () => store.unlock.remove('replaced-keys'),
  sealedFor: async () => (await read(store, 'sealed-for', SealedFor))?.identity ?? null,
  keepSealedFor: (identity: PublicIdentity) => write(store, 'sealed-for', { identity }),
  /**
   * The version of the contacts record this device kept, noted as the newest
   * it knew (#1560): null once the note was forgotten, as the record kept is
   * out of date, and undefined where none was ever made, as by an app from
   * before it.
   */
  contactsNote: async (): Promise<number | null | undefined> => {
    const note = await read(store, CONTACTS, ContactsNote);
    if (note) return note.version;
    return (await store.unlock.read(CONTACTS_NOTED).catch(() => null)) ? null : undefined;
  },
  keepContactsNote: async (version: number) => {
    await write(store, CONTACTS_NOTED, true);
    await write(store, CONTACTS, { version });
  },
  /**
   * The record kept is out of date from now on. Forgotten, rather than
   * noted, as a device with no room left still deletes.
   */
  forgetContactsNote: () => store.unlock.remove(CONTACTS),
  /**
   * The record kept is older than `version`: a note of an older one is
   * forgotten. With `begin`, a device that made none yet does from now on.
   */
  outdateContactsNote: async (version: number, { begin }: { begin: boolean }) => {
    const note = await keptUnlock(store).contactsNote();
    if (typeof note === 'number' && note >= version) return;
    await store.unlock.remove(CONTACTS);
    if (begin && note === undefined) await write(store, CONTACTS_NOTED, true);
  },
});
