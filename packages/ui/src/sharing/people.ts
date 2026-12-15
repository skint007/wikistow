import {
  describePerson as describeWith,
  lookupPeople,
  type ClientContext,
  type DirectoryEntry,
  type Person as ClientPerson,
  type PersonNames,
  type PersonViewer,
} from '@wikistow/client';
import { peopleRoutes, type accountRoutes } from '@wikistow/contracts';
import { queryOptions } from '@tanstack/react-query';
import { PLAIN } from '../vault/store';
import { sharingT } from './text';

/** Someone a sharing dialog shows (`describePerson` in the client), with their avatar. */
export type Person = ClientPerson & {
  /**
   * Their avatar as the server has it, or null for initials. The server
   * chooses it, so it is decoration: nothing names or picks a person by it.
   */
  avatar: accountRoutes.AvatarId | null;
};

// Where there is no name, in the language shown (section 8.2).
const names = (): PersonNames => ({
  you: sharingT()('people.you'),
  unknown: sharingT()('people.unknown'),
  unnamed: (fingerprint) => sharingT()('people.unnamed', { fingerprint }),
});

/**
 * How `entry` compares with this app's pins, as the client names someone
 * (`describePerson`), in this app's words. `foundBy` is the email the
 * person typed, or the one the list of people showed.
 */
export const describePerson = (
  ctx: PersonViewer,
  id: string,
  entry: DirectoryEntry | null,
  foundBy: string | null = null,
): Person => ({ ...describeWith(ctx, id, entry, foundBy, names()), avatar: null });

/**
 * The avatars of the people with these identity IDs, by ID. Avatars are
 * decoration, so a server that can't say (one from before avatars) leaves
 * everyone with initials rather than failing the list.
 */
async function avatarsOf(ctx: ClientContext, ids: readonly string[]) {
  const found = new Map<string, accountRoutes.AvatarId>();
  try {
    for (let i = 0; i < ids.length; i += 100) {
      const { avatars } = await ctx.api.call(peopleRoutes.avatars, {
        query: { ids: ids.slice(i, i + 100).join(',') },
      });
      for (const { identityId, avatar } of avatars) found.set(identityId, avatar);
    }
  } catch {
    return new Map<string, accountRoutes.AvatarId>();
  }
  return found;
}

/** The people with these identity IDs, by ID, as `describePerson` names them. */
export const peopleQuery = (ctx: ClientContext, ids: readonly string[]) => {
  const unique = [...new Set(ids)].sort();
  return queryOptions({
    queryKey: [PLAIN, 'people', ...unique],
    queryFn: async () => {
      const [entries, avatars] = await Promise.all([
        lookupPeople(ctx, unique),
        avatarsOf(ctx, unique),
      ]);
      const found = new Map<string, DirectoryEntry>(entries.map((e) => [e.identity.id, e]));
      return new Map(
        unique.map((id) => [
          id,
          { ...describePerson(ctx, id, found.get(id) ?? null), avatar: avatars.get(id) ?? null },
        ]),
      );
    },
  });
};
