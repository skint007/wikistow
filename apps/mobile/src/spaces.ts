// What the phone does with the person's spaces (#1243), as the web's rail
// and space menu do (`packages/ui/src/shell/rail.tsx`, `space-header.tsx`,
// `space-look.tsx`): which actions a space offers, its new order, what Name
// and look… saves, and who a delete takes access from. Kept apart from the
// screens, so it runs in Node's tests.
import { peopleIn } from '@wikistow/client/sharing-model';
import type { groupOperations, MetadataChanges, NodeMetadata } from '@wikistow/client';
import { folderSymbolChange, folderSymbolOf, ICON_NAMESPACE } from '@wikistow/client/pictures';
import type { SpaceId } from '@wikistow/contracts';

/** What a space's sheet offers. */
export type SpaceAction = 'moveUp' | 'moveDown' | 'look' | 'moveInto' | 'copyInto' | 'delete';

/** An action offered, and why it can't run now, if it can't: everything a space does needs the server. */
export type SpaceOffer = { action: SpaceAction; held: 'needsConnection' | null };

/**
 * Move up and Move down for the space at `index` of the person's list, as
 * the rail's tile menu offers them: nothing goes above the home space,
 * which the list always puts first, and the home space doesn't move.
 */
export function orderOffers({
  index,
  count,
  homeFirst,
  offline,
}: {
  index: number;
  count: number;
  /**
   * Whether the list's first space is the home space; null while that isn't
   * known, as just after access changed, when nothing moves to or from the
   * first place.
   */
  homeFirst: boolean | null;
  offline: boolean;
}): SpaceOffer[] {
  const first = homeFirst === false ? 0 : 1;
  const held: SpaceOffer['held'] = offline ? 'needsConnection' : null;
  if (index < first) return [];
  return [
    ...(index > first ? [{ action: 'moveUp' as const, held }] : []),
    ...(index < count - 1 ? [{ action: 'moveDown' as const, held }] : []),
  ];
}

/**
 * What the space's own "…" offers, as the web's space menu: for an owner
 * who has confirmed who added them, Name and look…, Move space into… and
 * Copy space into… (#1368) where its name opens, and Delete space… once
 * the home space is known, unless this is it.
 */
export function spaceOffers({
  owner,
  named,
  homeId,
  spaceId,
  offline,
}: {
  /** An owner who has confirmed who added them (`standing === 'owner'`). */
  owner: boolean;
  /** Its name opened, so Name and look… has something to change. */
  named: boolean;
  /** The person's home space: null for none, undefined until known. */
  homeId: SpaceId | null | undefined;
  spaceId: SpaceId;
  offline: boolean;
}): SpaceOffer[] {
  if (!owner) return [];
  const held: SpaceOffer['held'] = offline ? 'needsConnection' : null;
  return [
    ...(named
      ? (['look', 'moveInto', 'copyInto'] as const).map((action) => ({ action, held }))
      : []),
    ...(homeId !== undefined && homeId !== spaceId ? [{ action: 'delete' as const, held }] : []),
  ];
}

/** `ids` with the one at `from` moved to sit before what was at `to` (or last, at its length), as the rail moves a tile. */
export function moved<T>(ids: readonly T[], from: number, to: number): T[] {
  const next = [...ids];
  next.splice(to > from ? to - 1 : to, 0, ...next.splice(from, 1));
  return next;
}

/**
 * A space's Name and look… choice, as the web's: its name, its emoji, or
 * null for its initials, its icon of the icon set by name, or null, and
 * whether its own image stays.
 */
export type SpaceLook = {
  name: string;
  emoji: string | null;
  symbol: string | null;
  image: boolean;
};

/** What the space's metadata shows now, to start from. */
export const lookOf = (metadata: NodeMetadata): SpaceLook => ({
  name: metadata.name,
  emoji: metadata.emoji ?? null,
  symbol: folderSymbolOf(metadata),
  image: metadata.extensions[ICON_NAMESPACE] != null,
});

/**
 * What the person changed in Name and look…, part by part; the rest shows
 * the space as it is. A change of its picture (emoji, icon or image)
 * carries `head`, the version of the space's metadata it was made on.
 */
export type LookEdits = Partial<SpaceLook> & { head?: string };

const PICTURE_PARTS = ['emoji', 'symbol', 'image'] as const;

/** The look shown: `edits` over the space as it is now. */
export function shownLook(current: NodeMetadata, edits: LookEdits | null): SpaceLook {
  const { head: _head, ...parts } = edits ?? {};
  return { ...lookOf(current), ...parts };
}

/**
 * `edits` with what differs between `next` and the look shown added; a
 * picture changed first here is marked as made on `head`.
 */
export function edited(
  current: NodeMetadata,
  edits: LookEdits | null,
  next: SpaceLook,
  head: string,
): LookEdits {
  const shown = shownLook(current, edits);
  const added = (Object.keys(next) as (keyof SpaceLook)[]).filter(
    (key) => next[key] !== shown[key],
  );
  const picture = added.some((key) => (PICTURE_PARTS as readonly string[]).includes(key));
  return {
    ...edits,
    ...Object.fromEntries(added.map((key) => [key, next[key]])),
    ...(picture && edits?.head === undefined && { head }),
  };
}

/**
 * `edits` as they stand on the space's metadata at `head`: a picture
 * chosen on another version goes, as the folder's look does, so a save
 * never writes it over what another owner changed; a name typed stays.
 * Null for none left. `dropped` says a picture went.
 */
export function editsAt(
  edits: LookEdits | null,
  head: string,
): { edits: LookEdits | null; dropped: boolean } {
  if (!edits || edits.head === undefined || edits.head === head) return { edits, dropped: false };
  return { edits: edits.name === undefined ? null : { name: edits.name }, dropped: true };
}

/**
 * The change Name and look… saves: only the parts the person changed, and
 * only where they differ from `current`, so the rest stays as another
 * owner may have left it, even one who changed it while the form was
 * open: the name, the emoji, the icon, and the image dropped. Null when
 * nothing changed, or the name is empty.
 */
export function lookChanges(current: NodeMetadata, edits: LookEdits): MetadataChanges | null {
  const now = lookOf(current);
  const name = edits.name?.trim();
  if (name === '') return null;
  const changed = <K extends keyof SpaceLook>(key: K) =>
    edits[key] !== undefined && edits[key] !== now[key];
  const extensions = {
    ...(changed('symbol') ? folderSymbolChange(edits.symbol ?? null) : {}),
    ...(changed('image') && !edits.image ? { [ICON_NAMESPACE]: null } : {}),
  };
  const changes: MetadataChanges = {
    ...(name !== undefined && name !== current.name ? { name } : {}),
    ...(changed('emoji') ? { emoji: edits.emoji ?? null } : {}),
    ...(Object.keys(extensions).length === 0 ? {} : { extensions }),
  };
  return Object.keys(changes).length === 0 ? null : changes;
}

/**
 * Whether what was typed confirms the delete, as the web's: the space's
 * name as it opened, or the word for delete where it doesn't, spaces at
 * either end not counted.
 */
export const confirmsDelete = (typed: string, name: string | null, word: string) =>
  typed.trim() === (name ?? word).trim();

type Grantee = { identityId: string };
type ShareOf = {
  members: readonly Grantee[];
  agents: readonly { personId: string }[];
};
type GroupOf = Pick<groupOperations.Group, 'groupId' | 'shares' | 'members'>;

/**
 * Who a delete takes access from, as the web's Delete this space lists
 * them: the other owners, the groups that hold folders and have people in
 * them, everyone else given a folder or in such a group, and whether
 * other people's agents were given folders. Nobody is listed twice.
 */
export function whoLoses<Group extends GroupOf>({
  self,
  owners,
  shares,
  groups,
}: {
  self: string;
  /** The space's owners' identity IDs, as its keys list them. */
  owners: readonly string[];
  shares: readonly ShareOf[];
  groups: readonly Group[];
}) {
  const coOwners = owners.filter((id) => id !== self);
  const sharedGroups = groups.filter((g) => g.shares.length > 0 && peopleIn(g).length > 0);
  const members = [
    ...new Set([
      ...shares.flatMap((s) => s.members.map((m) => m.identityId)),
      ...sharedGroups.flatMap((g) => peopleIn(g).map((m) => m.identity.id)),
    ]),
  ].filter((id) => id !== self && !coOwners.includes(id));
  const agents = shares.some((s) => s.agents.some((a) => a.personId !== self));
  return {
    coOwners,
    groups: sharedGroups,
    members,
    agents,
    /** Anyone but this person loses access. */
    shared: coOwners.length + members.length + sharedGroups.length > 0,
  };
}

// The load running for each session, so two loads at once make one Personal.
const loading = new WeakMap<object, Promise<unknown[]>>();

/**
 * The person's spaces, Personal made first when there are none, as the
 * web's home does each time it opens (`/_app/_vault/index.tsx`): `make`
 * makes it, `made` is told its ID, and the list is loaded again. Loads at
 * once, for the same `session`, share one run, its listing, making and
 * listing again; one after it asks afresh, so a person left with no space,
 * as after handing their only one over, gets Personal again.
 */
export function personalFirst<Space>(
  session: object,
  {
    load,
    make,
    made,
  }: {
    load: () => Promise<Space[]>;
    make: () => Promise<SpaceId>;
    made: (spaceId: SpaceId) => void;
  },
): Promise<Space[]> {
  const running = loading.get(session) as Promise<Space[]> | undefined;
  if (running) return running;
  const run: Promise<Space[]> = (async () => {
    const spaces = await load();
    if (spaces.length > 0) return spaces;
    made(await make());
    return load();
  })().finally(() => {
    if (loading.get(session) === run) loading.delete(session);
  });
  loading.set(session, run);
  return run;
}
