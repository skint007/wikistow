// What a person's app works out about one space before it opens or writes
// anything there (protocol sections 6.4 and 6.5): the owners it accepts, and
// the folder keys it holds, opened from the envelopes addressed to it.
import {
  ownerRoutes,
  peopleRoutes,
  sharingRoutes,
  type FolderKeyEnvelope,
  type IdentityId,
  type OwnerStatement,
  type ShareId,
  type SpaceId,
} from '@wikistow/contracts';
import { fetchToSettle, settleShareChanges } from './share-changes.ts';
import { applyContactsChange, type ContactsChange, type SpaceOwners } from '../contacts.ts';
import { CryptoError, type CryptoErrorCode } from '../errors.ts';
import { openFolderKeys } from '../folder-keys.ts';
import { keyHash, type PublicIdentity } from '../identity.ts';
import { markOpened } from '../key-versions.ts';
import { opensFor, type OpensOwner } from '../owner-predicates.ts';
import { acceptOwners, agentOwners, type AcceptedOwners } from '../owners.ts';
import type { DirectoryEntry } from '../trust.ts';
import { followRotations, takeEarlierKeys, type KeysNeeded } from './follow.ts';
import { saveContacts, type ClientContext } from './session.ts';

/** One space as this app sees it. */
export type SpaceKeys = {
  spaceId: SpaceId;
  owners: AcceptedOwners;
  /** The owners the server lists, as the directory names them. */
  listed: readonly DirectoryEntry[];
  /** The space's permission version, which owner changes carry. */
  permissionVersion: number;
  statements: readonly OwnerStatement[];
  /** Every folder key envelope addressed to this person in the space, as served. */
  envelopes: readonly FolderKeyEnvelope[];
  /** Envelopes addressed to this person that it refused, and why: possibly an attack. */
  refused: readonly { shareId: ShareId; keyVersion: number; code: CryptoErrorCode }[];
};

/**
 * The space as this app sees it, worked out once per session and again
 * after anything that could change it: an owner action, a contacts write,
 * or `refresh`. Pass `confirmedAdder` once the person confirms the co-owner
 * dialog for `owners.adderToConfirm` (section 6.5, step 2). With `settled`,
 * for working out a rotation, it is worked out again, and fails where the
 * server refused for now to say what key someone has (`KeysNeeded`).
 */
export function spaceKeys(
  ctx: ClientContext,
  spaceId: SpaceId,
  {
    refresh = false,
    confirmedAdder,
    settled = false,
  }: { refresh?: boolean; confirmedAdder?: PublicIdentity; settled?: boolean } = {},
): Promise<SpaceKeys> {
  const cached = ctx.spaces.get(spaceId);
  // Changes left pending that a fetch may settle make the app fetch again,
  // at most once per grace period.
  if (cached && !refresh && !confirmedAdder && !settled && !fetchToSettle(ctx, spaceId)) {
    return cached;
  }
  const loading = ctx.agent
    ? loadAgentSpaceKeys(ctx, spaceId, ctx.agent.person)
    : loadSpaceKeys(ctx, spaceId, confirmedAdder, { settled }).then(async (keys) => {
        // Changes left pending by a lost answer settle once the shares
        // are fetched again with this app's envelopes opened (section 6.8).
        await settleShareChanges(ctx, spaceId).catch(() => {});
        return keys;
      });
  if (settled) {
    // Nobody else waits on this load, as it fails where theirs would go on.
    // Loaded, it takes the place of what was there, unless that was dropped.
    return loading.then((keys) => {
      if (cached && ctx.spaces.get(spaceId) === cached) ctx.spaces.set(spaceId, loading);
      return keys;
    });
  }
  ctx.spaces.set(spaceId, loading);
  loading.catch(() => {
    if (ctx.spaces.get(spaceId) === loading) ctx.spaces.delete(spaceId);
  });
  return loading;
}

// The owner each space's first sight accepted in this session, which a
// contacts record, keeping accepted owners as a set, doesn't record.
const firstSights = new WeakMap<ClientContext['contacts'], Map<SpaceId, PublicIdentity>>();
const firstSeen = (ctx: ClientContext) => {
  let seen = firstSights.get(ctx.contacts);
  if (!seen) firstSights.set(ctx.contacts, (seen = new Map()));
  return seen;
};

/** The owner this session's app accepted in `spaceId` by first sight (section 6.5, step 2), if any. */
export const firstSightIn = (ctx: ClientContext, spaceId: SpaceId): PublicIdentity | null =>
  firstSeen(ctx).get(spaceId) ?? null;

/** Forget what was worked out for every space, so the next operation works it out again. */
export function forgetSpaces(ctx: ClientContext): void {
  ctx.spaces.clear();
}

async function loadSpaceKeys(
  ctx: ClientContext,
  spaceId: SpaceId,
  confirmedAdder: PublicIdentity | undefined,
  { settled }: { settled: boolean },
): Promise<SpaceKeys> {
  const [served, { statements }, { envelopes }] = await Promise.all([
    ctx.api.call(ownerRoutes.owners, { params: { spaceId } }),
    ctx.api.call(ownerRoutes.statements, { params: { spaceId } }),
    ctx.api.call(sharingRoutes.myEnvelopes, { params: { spaceId } }),
  ]);
  const listed = served.owners;
  const named = new Set<IdentityId>();
  for (const statement of statements) {
    named.add(statement.signerId);
    named.add(statement.owner.id);
  }
  for (const envelope of envelopes) named.add(envelope.sealerId);
  for (const owner of listed) named.delete(owner.identity.id);
  // Owners the server lists who replaced their keys are followed first, as
  // the people looked up are (`lookupDirectory`).
  const needs = { answered: true, settled };
  await followRotations(ctx, listed, needs);
  const others = await lookupDirectory(ctx, [...named], needs);
  const directory = [...listed, ...others.people];
  // What owners signed and sealed with keys they have since replaced.
  await takeEarlierKeys(
    ctx,
    [
      ...statements.map((s) => ({ id: s.signerId, keyVersion: s.signerKeyVersion })),
      ...envelopes.map((e) => ({ id: e.sealerId, keyVersion: e.sealerKeyVersion })),
    ],
    needs,
  );
  const owners = acceptOwners({
    installationId: ctx.installationId,
    spaceId,
    self: ctx.identity.public,
    trust: ctx.trust,
    entry: ownersEntry(ctx, spaceId),
    nameRecords: served.nameRecords,
    statements,
    envelopes,
    listedOwners: listed.map((owner) => owner.identity),
    directory,
    ...(confirmedAdder
      ? { confirmedAdder: { id: confirmedAdder.id, keyHash: keyHash(confirmedAdder) } }
      : {}),
  });
  if (owners.firstSight) firstSeen(ctx).set(spaceId, owners.firstSight);
  // Owners accepted, and keys pinned on the way, are recorded before
  // anything is opened with them (section 6.5, step 5).
  await saveContacts(ctx, owners.changes, { confirm: true });
  return {
    spaceId,
    owners,
    listed,
    permissionVersion: served.permissionVersion,
    statements,
    envelopes,
    refused: openEnvelopes(ctx, spaceId, owners, envelopes, owners.opens),
  };
}

/**
 * The space as an agent sees it (sections 6.4 and 9.3): owners only as its
 * person's contacts record accepts them, and folder keys only from the
 * envelopes its person sealed to it. It reads no owner list or statements,
 * and accepts no owner of its own.
 */
async function loadAgentSpaceKeys(
  ctx: ClientContext,
  spaceId: SpaceId,
  person: PublicIdentity,
): Promise<SpaceKeys> {
  const { envelopes } = await ctx.api.call(sharingRoutes.myEnvelopes, { params: { spaceId } });
  const owners = agentOwners({ entry: ownersEntry(ctx, spaceId), person });
  const sealedBy = keyHash(person);
  // What its person sealed before replacing their keys opens too, and only opens.
  const byPerson = opensFor(
    (sealer) =>
      sealer.id === person.id && (keyHash(sealer) === sealedBy || ctx.trust.opensOnly(sealer)),
  );
  return {
    spaceId,
    owners,
    listed: [],
    // Owner actions carry it, and agents take none.
    permissionVersion: 0,
    statements: [],
    envelopes,
    refused: openEnvelopes(ctx, spaceId, owners, envelopes, byPerson),
  };
}

// Open every envelope addressed to this app into the keyring, sealed by
// someone `sealers` accepts (an accepted owner, or an agent's own person),
// and raise each share's No going back mark. One that fails doesn't stop
// the others; it is reported.
function openEnvelopes(
  ctx: ClientContext,
  spaceId: SpaceId,
  owners: AcceptedOwners,
  envelopes: readonly FolderKeyEnvelope[],
  sealers: OpensOwner,
): SpaceKeys['refused'] {
  const refused: { shareId: ShareId; keyVersion: number; code: CryptoErrorCode }[] = [];
  const shares = new Set<ShareId>();
  for (const envelope of envelopes) {
    try {
      ctx.keyring.add(
        openFolderKeys({
          reader: ctx.identity,
          trust: ctx.trust,
          installationId: ctx.installationId,
          envelope,
          expect: { spaceId, shareId: envelope.shareId },
          sealers,
        }),
      );
      shares.add(envelope.shareId);
    } catch (error) {
      if (!(error instanceof CryptoError)) throw error;
      refused.push({
        shareId: envelope.shareId,
        keyVersion: envelope.keyVersion,
        code: error.code,
      });
    }
  }
  for (const shareId of shares) {
    markOpened({ keyring: ctx.keyring, marks: ctx.marks, spaceId, shareId, writes: owners.writes });
  }
  return refused;
}

/**
 * The space's entry in the person's contacts record, with the owner changes
 * this session made that aren't written yet.
 */
export function ownersEntry(ctx: ClientContext, spaceId: SpaceId): SpaceOwners | undefined {
  const pending = ctx.contacts.pending.filter(isOwnerChange);
  const payloads = pending.reduce(applyContactsChange, ctx.contacts.book.payloads);
  return payloads.shared.spaceOwners.find((entry) => entry.spaceId === spaceId);
}

const isOwnerChange = (change: ContactsChange) =>
  change.kind === 'accept-owner' ||
  change.kind === 'remove-owner' ||
  change.kind === 'add-co-owner';

/** The directory's entries for these identities, in batches the route takes. */
export async function lookupPeople(
  ctx: ClientContext,
  ids: readonly string[],
): Promise<DirectoryEntry[]> {
  return (await lookupDirectory(ctx, ids)).people;
}

/**
 * The directory's people for these identities, and its agents among them,
 * each with the enrollment its person signed (section 9.5). People who
 * replaced their keys are followed along their chain first
 * (`followRotations`, which goes by what the caller `needs`).
 */
export async function lookupDirectory(
  ctx: ClientContext,
  ids: readonly string[],
  needs: KeysNeeded = {},
): Promise<{ people: DirectoryEntry[]; agents: peopleRoutes.DirectoryAgent[] }> {
  const unique = [...new Set(ids)];
  const people: DirectoryEntry[] = [];
  const agents: peopleRoutes.DirectoryAgent[] = [];
  for (let i = 0; i < unique.length; i += 100) {
    const found = await ctx.api.call(peopleRoutes.directory, {
      query: { ids: unique.slice(i, i + 100).join(',') },
    });
    people.push(...found.people);
    agents.push(...found.agents);
  }
  await followRotations(ctx, people, needs);
  return { people, agents };
}

/**
 * Pin, seen for the first time, the authors of records about to be opened
 * whom this app hasn't pinned yet (section 8.3), so their signatures can be
 * checked, and record the pins in a confirmed contacts write, so the next
 * session warns if a key changes. An agent author is pinned only from the
 * enrollment its person signed, once that person is pinned (section 9.5).
 * An author the directory can't give, or whose key changed, stays unpinned,
 * and their records fail to open on their own. A lookup or follow that
 * gets no answer fails: that says nothing of a key (#1724).
 */
export async function pinAuthors(
  ctx: ClientContext,
  authors: readonly { authorId: IdentityId; authorKeyVersion: number }[],
  envelopes: readonly { granterId: IdentityId; granterKeyVersion: number }[] = [],
): Promise<void> {
  // Authors who wrote, and granters who sealed, with a key they have since
  // replaced.
  await takeEarlierKeys(ctx, [
    ...authors.map((author) => ({ id: author.authorId, keyVersion: author.authorKeyVersion })),
    ...envelopes.map((e) => ({ id: e.granterId, keyVersion: e.granterKeyVersion })),
  ]);
  const unpinned = authors.filter(({ authorId, authorKeyVersion }) => {
    try {
      ctx.trust.requireForOpening(authorId, authorKeyVersion);
      return false;
    } catch {
      return true;
    }
  });
  if (unpinned.length === 0) return;
  const { people, agents } = await lookupDirectory(
    ctx,
    unpinned.map((author) => author.authorId),
    { answered: true },
  );
  const tryTo = (pin: () => void) => {
    try {
      pin();
    } catch (error) {
      if (!(error instanceof CryptoError)) throw error;
    }
  };
  for (const entry of people) tryTo(() => ctx.trust.use({ ...entry, foundBy: null }));
  // Now that they are pinned: what authors, and agents' persons, signed with
  // keys they have since replaced.
  await takeEarlierKeys(ctx, [
    ...authors.map((author) => ({ id: author.authorId, keyVersion: author.authorKeyVersion })),
    ...agents.map(({ enrollment }) => ({
      id: enrollment.ownerId,
      keyVersion: enrollment.ownerKeyVersion,
    })),
  ]);
  for (const { enrollment } of agents) tryTo(() => ctx.trust.pinEnrolledAgent(enrollment));
  await saveContacts(ctx, [], { confirm: true });
}
