// Naming someone a sharing screen shows, the way the protocol allows
// (section 8.2), for every app alike; each app gives its own words.
import type { ContactsPayloads } from './contacts.ts';
import { isUsableLabel, normalizeEmail, pinLabel } from './contacts.ts';
import { fingerprint } from './identity.ts';
import type { DirectoryEntry, Lookup, TrustStore } from './trust.ts';
import type { PublicIdentity } from '@wikistow/contracts';

/** Someone a sharing screen shows, named the way the protocol allows (section 8.2). */
export type Person = {
  id: string;
  /**
   * Their contact label, which the server can't change. For someone this
   * app hasn't pinned yet, the directory's name, marked `new`. Without a
   * usable one of either, the start of their key's fingerprint.
   */
  name: string;
  /**
   * Named by fingerprint: a pin with no usable label, or someone new whose
   * directory name can't be a label. They can't be chosen in a dialog.
   */
  nameless: boolean;
  email: string | null;
  self: boolean;
  /** As the directory lists them now, for sealing to them or confirming a key. */
  entry: Lookup | null;
  /**
   * `pinned`: their key is the one this app pinned. `new`: never seen.
   * `changed`: it differs from the pin, `pinnedKey` (section 8.4).
   * `declined`: a key the person declined. `missing`: the directory doesn't list them.
   */
  status: 'pinned' | 'new' | 'changed' | 'declined' | 'missing';
  pinnedKey: PublicIdentity | null;
  /** When this app pinned them, and whether that was a key someone checked or first sight. */
  pinned: { at: string; checked: boolean } | null;
};

/** What naming someone reads from the session: whose it is, their contacts, and their pins. */
export type PersonViewer = {
  identity: { public: { id: string } };
  contacts: { book: { payloads: ContactsPayloads } };
  trust: Pick<TrustStore, 'check'>;
};

/**
 * The words a person is named in where there is no name: this person
 * themselves, someone the directory doesn't list, and someone shown by the
 * start of their key's fingerprint.
 */
export type PersonNames = {
  you: string;
  unknown: string;
  unnamed: (fingerprint: string) => string;
};

/**
 * How `entry` compares with this app's pins. A pinned person is named only
 * by their label, never by the directory; someone new by the directory's
 * name, if it could be their label. `foundBy` is the email the person
 * typed, or the one the list of people showed, when they found someone by
 * email: a label for that email naming another key is a key change too.
 */
export function describePerson(
  ctx: PersonViewer,
  id: string,
  entry: DirectoryEntry | null,
  foundBy: string | null,
  names: PersonNames,
): Person {
  const self = id === ctx.identity.public.id;
  const { shared, private: own } = ctx.contacts.book.payloads;
  const pin = shared.contacts.find((c) => c.identity.id === id) ?? null;
  const checked = entry ? ctx.trust.check(entry.identity, foundBy ?? undefined) : null;
  const pinnedKey =
    checked?.kind === 'changed'
      ? checked.pinned
      : checked?.kind === 'pinned'
        ? checked.identity
        : (pin?.identity ?? null);
  const label = pin ? pinLabel(pin, own.labels) : null;
  const listed =
    !pin &&
    entry &&
    isUsableLabel({ name: entry.name, email: normalizeEmail(foundBy ?? entry.email) })
      ? entry
      : null;
  const status: Person['status'] = !checked
    ? 'missing'
    : checked.kind === 'removed'
      ? 'declined'
      : checked.kind === 'unknown'
        ? 'new'
        : checked.kind;
  const shownKey = pin?.identity ?? entry?.identity ?? null;
  // Someone shown by fingerprint, as section 8.2 asks when there is no usable name.
  const name = self
    ? names.you
    : (label?.name ??
      listed?.name ??
      (shownKey ? names.unnamed(fingerprint(shownKey).slice(0, 14)) : names.unknown));
  return {
    id,
    name,
    nameless: !self && !label && !listed,
    // A pin's email comes from its label too; the server's only for someone new.
    email: label?.email ?? foundBy ?? listed?.email ?? null,
    self,
    entry: entry && { ...entry, foundBy },
    status,
    pinnedKey,
    pinned: pin && { at: pin.verifiedAt, checked: pin.method === 'confirmed' },
  };
}

/** Whether sharing with `person` waits on the key-change warning (section 8.4). */
export const needsKeyReview = (person: Pick<Person, 'status'>) =>
  person.status === 'changed' || person.status === 'declined';
