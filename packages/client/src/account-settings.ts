// Settings that follow the person's account to every device (#1733, #1734):
// what they are, how they are read from the contacts record, and how a
// change to them is applied to it. Only contracts and Zod are imported at
// run time: the phone app loads this before libsodium is ready
// (`apps/mobile/src/sodium.ts`). `operations/account-settings.ts` reads,
// keeps and sends them for a session.
import { FolderId, PageId, SpaceId } from '@wikistow/contracts';
import { z } from 'zod';
import type { PrivateContacts } from './contacts.ts';

/**
 * Where a person's contacts record keeps them, in the private payload, which
 * only the person can open: neither the server nor their agents can.
 */
export const ACCOUNT_SETTINGS_NAMESPACE = 'wikistow.accountSettings';

/** A page or folder the person starred, and the space it was in then. */
export const Favourite = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('page'), id: PageId, spaceId: SpaceId }),
  z.object({ kind: z.literal('folder'), id: FolderId, spaceId: SpaceId }),
]);
export type Favourite = z.infer<typeof Favourite>;

/** Where daily notes go, the top of the space for a null `folderId`, and the template they start from. */
export const DailyNotes = z.object({
  spaceId: SpaceId,
  folderId: FolderId.nullable(),
  template: z.object({ spaceId: SpaceId, pageId: PageId }).nullable(),
});
export type DailyNotes = z.infer<typeof DailyNotes>;

export type AccountSettings = {
  /** In the person's order, each page or folder once. */
  favourites: readonly Favourite[];
  /** Null until the person chose a folder. */
  dailyNotes: DailyNotes | null;
};

/**
 * How many favourites a person can add: the whole record is sent with every
 * change to it, and must stay well within what the server takes. Two devices
 * adding at once may end a few over, and every one is kept.
 */
export const MAX_FAVOURITES = 200;

/** Adding one more than `MAX_FAVOURITES`: nothing changed. */
export class FavouritesFull extends Error {
  constructor() {
    super(`There are ${MAX_FAVOURITES} favourites already`);
    this.name = 'FavouritesFull';
  }
}

const NodeId = z.union([PageId, FolderId]);
// Beside which favourite one goes: right after `after`, or first for null.
// With that one gone by the time it is applied, right before `before`, which
// `placed` fills in.
const Place = {
  after: NodeId.nullable().exactOptional(),
  before: NodeId.nullable().exactOptional(),
};

/**
 * One change, as the person meant it, so that it can be applied on top of
 * whatever other devices wrote. A change to something no longer in the list
 * changes nothing.
 */
export const AccountSettingsChange = z.discriminatedUnion('kind', [
  /** Star it, last in the list unless `after` says where. One starred already stays where it is. */
  z.object({ kind: z.literal('favourite-add'), favourite: Favourite, ...Place }),
  z.object({ kind: z.literal('favourite-remove'), id: NodeId }),
  /** Put it right after the favourite `after`, or first for null. */
  z.object({
    kind: z.literal('favourite-move'),
    id: NodeId,
    after: NodeId.nullable(),
    before: Place.before,
  }),
  /** It has another ID now, as after a move to another space: `with` takes its place. */
  z.object({ kind: z.literal('favourite-replace'), id: NodeId, with: Favourite }),
  /** The whole choice, the last write standing; null for none. */
  z.object({ kind: z.literal('daily-notes'), dailyNotes: DailyNotes.nullable() }),
]);
export type AccountSettingsChange = z.infer<typeof AccountSettingsChange>;

/**
 * A change with its number: `sender` names the session that made it, by a
 * random ID of its own, and `seq` counts up with each it makes. Never one a
 * device keeps for its next session: a device restored from a backup, or
 * copied, would number its next changes as others it sent already.
 */
export const NumberedChange = z.object({
  sender: z.string().min(1).max(64),
  seq: z.number().int().positive(),
  change: AccountSettingsChange,
});
export type NumberedChange = z.infer<typeof NumberedChange>;

/** Changes to the settings, as `ContactsChange` merges them (section 8.6). */
export type AccountSettingsWrite = {
  kind: 'account-settings';
  changes: readonly NumberedChange[];
};

/** The last change of one session the record holds. */
const Applied = z.looseObject({
  sender: NumberedChange.shape.sender,
  seq: NumberedChange.shape.seq,
});

/** How many sessions' numbers the record keeps, those that wrote last: about 9 kB of them. */
const MAX_APPLIED = 200;

type Json = PrivateContacts['extensions'][string];
type JsonObject = { [key: string]: Json };

const isObject = (value: Json | undefined): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const storedIn = (own: PrivateContacts): JsonObject => {
  const stored = own.extensions[ACCOUNT_SETTINGS_NAMESPACE];
  return isObject(stored) ? stored : {};
};
const listIn = (stored: JsonObject, key: string): Json[] => {
  const list = stored[key];
  return Array.isArray(list) ? list : [];
};
const idOf = (entry: Json) => (isObject(entry) ? entry['id'] : undefined);

/** The settings in a private payload. What this app can't read of them is left out, not fatal. */
export function accountSettingsIn(own: PrivateContacts): AccountSettings {
  const stored = storedIn(own);
  const seen = new Set<string>();
  const favourites = listIn(stored, 'favourites').flatMap((entry) => {
    const favourite = Favourite.safeParse(entry);
    if (!favourite.success || seen.has(favourite.data.id)) return [];
    seen.add(favourite.data.id);
    return [favourite.data];
  });
  const dailyNotes = DailyNotes.safeParse(stored['dailyNotes']);
  return { favourites, dailyNotes: dailyNotes.success ? dailyNotes.data : null };
}

/** Whether the record holds `change`, or a later one of the same session. */
export function holdsChange(
  own: PrivateContacts,
  { sender, seq }: Pick<NumberedChange, 'sender' | 'seq'>,
): boolean {
  return listIn(storedIn(own), 'applied').some((entry) => {
    const applied = Applied.safeParse(entry);
    return applied.success && applied.data.sender === sender && applied.data.seq >= seq;
  });
}

/**
 * The private payload with `changes` applied, in order, each at most once:
 * one it holds already (`holdsChange`), as when the answer to the write that
 * brought it was lost, is skipped, so it never undoes what came after it.
 * The same object if it holds them all. It works on the settings as stored,
 * so what a newer app wrote there survives.
 */
export function withAccountSettings(
  own: PrivateContacts,
  { changes }: Pick<AccountSettingsWrite, 'changes'>,
): PrivateContacts {
  return changes.reduce((held, numbered) => {
    if (holdsChange(held, numbered)) return held;
    const { sender, seq, change } = numbered;
    const stored = storedIn(held);
    const others = listIn(stored, 'applied').filter(
      (entry) => !isObject(entry) || entry['sender'] !== sender,
    );
    return {
      ...held,
      extensions: {
        ...held.extensions,
        [ACCOUNT_SETTINGS_NAMESPACE]: {
          ...stored,
          ...changed(stored, change),
          applied: [...others, { sender, seq }].slice(-MAX_APPLIED),
        },
      },
    };
  }, own);
}

/** What `change` sets of the settings as stored. */
function changed(stored: JsonObject, change: AccountSettingsChange): JsonObject {
  if (change.kind === 'daily-notes') return { dailyNotes: change.dailyNotes };
  const entries = listIn(stored, 'favourites');
  const at = (id: string) => entries.findIndex((entry) => idOf(entry) === id);
  switch (change.kind) {
    case 'favourite-add':
      return at(change.favourite.id) === -1
        ? { favourites: put(entries, change.favourite, change) }
        : {};
    case 'favourite-remove':
      return { favourites: entries.filter((entry) => idOf(entry) !== change.id) };
    case 'favourite-move': {
      const entry = entries[at(change.id)];
      if (entry === undefined || change.after === change.id) return {};
      const others = entries.filter((other) => idOf(other) !== change.id);
      // With neither of those it went between there now, it stays.
      const known =
        change.after === null ||
        [change.after, change.before].some((id) => others.some((other) => idOf(other) === id));
      return known ? { favourites: put(others, entry, change) } : {};
    }
    case 'favourite-replace': {
      const index = at(change.id);
      if (index === -1) return {};
      const listed = change.with.id !== change.id && at(change.with.id) !== -1;
      return {
        favourites: listed
          ? entries.toSpliced(index, 1)
          : entries.with(index, { ...(entries[index] as JsonObject), ...change.with }),
      };
    }
  }
}

function put(
  entries: readonly Json[],
  entry: Json,
  { after, before }: { after?: string | null; before?: string | null },
): Json[] {
  if (after === null) return [entry, ...entries];
  const at = (id: string | null | undefined) =>
    id == null ? -1 : entries.findIndex((other) => idOf(other) === id);
  const previous = at(after);
  if (previous !== -1) return entries.toSpliced(previous + 1, 0, entry);
  const next = at(before);
  return next === -1 ? [...entries, entry] : entries.toSpliced(next, 0, entry);
}

/** `change` noting, where it says after which favourite it goes, the one it goes before in `shown`. */
export function placed(
  change: AccountSettingsChange,
  { favourites }: AccountSettings,
): AccountSettingsChange {
  if (change.kind !== 'favourite-add' && change.kind !== 'favourite-move') return change;
  if (change.after == null) return change;
  const own = change.kind === 'favourite-move' ? change.id : change.favourite.id;
  const others = favourites.filter(({ id }) => id !== own);
  const index = others.findIndex(({ id }) => id === change.after);
  return index === -1 ? change : { ...change, before: others[index + 1]?.id ?? null };
}
