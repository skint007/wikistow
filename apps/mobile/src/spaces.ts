// What the phone does with the person's spaces (#1243), as the web's rail
// and space menu do (`packages/ui/src/shell/rail.tsx`, `space-header.tsx`,
// `space-look.tsx`): which actions a space offers, its new order, what Name
// and look… saves, and who a delete takes access from. Kept apart from the
// screens, so it runs in Node's tests.
import { peopleIn } from '@wikistow/client/sharing-model';
import type { groupOperations, MetadataChanges, NodeMetadata } from '@wikistow/client';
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

/** A space's Name and look… choice: its name, and its emoji, or null for its initials. */
export type SpaceLook = { name: string; emoji: string | null };

/** What the space's metadata shows now, to start from. */
export const lookOf = (metadata: NodeMetadata): SpaceLook => ({
  name: metadata.name,
  emoji: metadata.emoji ?? null,
});

// The extensions holding a space's icon of the icon set and its image
// (protocol section 5.5, `SYMBOL_NAMESPACE` and `ICON_NAMESPACE`), which
// choosing an emoji or going back to initials drops, as the web's do.
export const PICTURE_KEYS = ['wikistow.symbol', 'wikistow.icon'] as const;

/** Whether the space shows an icon or image of its own, which the web's Name and look… sets. */
export const hasPicture = (metadata: NodeMetadata) =>
  PICTURE_KEYS.some((key) => metadata.extensions[key] != null);

/**
 * The change Name and look… saves: only what was changed, so the rest stays
 * as another owner may have left it, as the web's does. Choosing an emoji,
 * or going back to initials, drops the space's icon or image as the web's
 * picker does, so the emoji shows; a name alone keeps them. Null when
 * nothing changed, or the name is empty.
 */
export function lookChanges(
  current: NodeMetadata,
  look: SpaceLook,
  /** An emoji was chosen, or Back to initials pressed: the icon or image goes. Removing the emoji alone keeps them. */
  dropPictures: boolean,
): MetadataChanges | null {
  const name = look.name.trim();
  if (!name) return null;
  const emoji = current.emoji ?? null;
  const pictures = PICTURE_KEYS.filter((key) => current.extensions[key] != null);
  const changes: MetadataChanges = {
    ...(name === current.name ? {} : { name }),
    ...(look.emoji === emoji ? {} : { emoji: look.emoji }),
    ...(dropPictures && pictures.length > 0
      ? { extensions: Object.fromEntries(pictures.map((key) => [key, null])) }
      : {}),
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
