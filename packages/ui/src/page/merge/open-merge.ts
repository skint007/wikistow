// Opening a merge (ADR 0013, decision 2): the three versions, merged, and
// whose theirs is. For a draft someone else saved (`stale-head`), and for
// a change made offline that came back as one, whose base is kept on this
// device; or for another window's change waiting on this device.
import {
  pageMerge,
  type AttachmentRef,
  type ClientContext,
  type pageOperations,
  type RevisionId,
} from '@wikistow/client';
import type { QueryClient } from '@tanstack/react-query';
import { revisionQuery } from '../../data/queries';
import { peopleQuery } from '../../sharing/people';
import type { DraftSession, MergedOver } from '../draft-session';
import type { Theirs } from './merge-model';
import { said } from '../editor/said';

/** A merge ready to show, and what a save goes on top of. */
export type OpenedMerge = {
  merge: pageMerge.Merge;
  theirs: Theirs;
  /** The version the merge read as theirs. */
  over: MergedOver;
  /** Both sides' attachments, for the pictures a banner or icon overlap shows. */
  attachments: readonly AttachmentRef[];
};

/** Thrown when there is nothing to merge, or theirs can't be read here. */
export class CantMerge extends Error {}

const NOTHING = () => said('merge.nothing');
const NEWER = () => said('merge.newer');

/**
 * The merge of the conflict on screen: with another window's change
 * (`withWindow`, as the save it stopped said), or with someone else's draft.
 */
export const openMerge = async (
  ctx: ClientContext,
  page: pageOperations.PageRef,
  session: DraftSession,
  queryClient: QueryClient,
  withWindow: boolean,
): Promise<OpenedMerge> =>
  (await session.mergesWithWindow(withWindow))
    ? openWindowMerge(ctx, page, session, queryClient)
    : openOnlineMerge(ctx, page, session, queryClient);

/**
 * A merge with the draft someone else saved. The base is the draft the
 * person's text is based on, which the revision cache opens from this
 * device first when it is kept, as an offline change's base is.
 */
async function openOnlineMerge(
  ctx: ClientContext,
  page: pageOperations.PageRef,
  session: DraftSession,
  queryClient: QueryClient,
): Promise<OpenedMerge> {
  const versions = await session.mergeVersions();
  if (!versions) throw new CantMerge(NOTHING());
  const open = (revisionId: RevisionId) =>
    queryClient.fetchQuery(revisionQuery(ctx, page, 'draft', revisionId));
  // Typing put back from a live session merges from the base kept beside it.
  const { kept, basePayload: from } = versions;
  const [base, theirs] = await Promise.all([
    from ? null : open(versions.base),
    open(versions.theirs),
  ]);
  const basePayload = from ?? (base?.opened.kind === 'current' ? base.opened.payload : null);
  if (!basePayload || theirs.opened.kind !== 'current') throw new CantMerge(NEWER());
  // From a kept base, both sides adding at one place is the person's to settle:
  // what they typed may be in theirs already, so both are never kept unasked.
  const theirsPayload = theirs.opened.payload;
  const merged = () => pageMerge.mergePayloads(basePayload, versions.yours, theirsPayload);
  return {
    merge: kept ? pageMerge.addsOverlap(merged) : merged(),
    theirs: await whoseIs(ctx, queryClient, theirs.record.authorId),
    over: {
      kind: 'draft',
      revisionId: versions.theirs,
      region: theirs.region,
      payload: theirsPayload,
      links: pageMerge.linksChosen(basePayload, theirsPayload),
    },
    attachments: [...versions.yours.attachments, ...theirs.opened.payload.attachments],
  };
}

/**
 * A merge with the change another window saved into this device's queue,
 * or with the draft it landed as, if it was sent meanwhile.
 */
async function openWindowMerge(
  ctx: ClientContext,
  page: pageOperations.PageRef,
  session: DraftSession,
  queryClient: QueryClient,
): Promise<OpenedMerge> {
  const versions = await session.windowMergeVersions();
  if (!versions) throw new CantMerge(NEWER());
  const { base, theirs, yours } = versions;
  if (theirs.kind === 'window')
    return {
      merge: pageMerge.mergePayloads(base, yours, theirs.payload),
      theirs: { kind: 'window' },
      over: theirs,
      attachments: [...yours.attachments, ...theirs.payload.attachments],
    };
  const landed = await queryClient.fetchQuery(revisionQuery(ctx, page, 'draft', theirs.revisionId));
  if (landed.opened.kind !== 'current') throw new CantMerge(NEWER());
  return {
    merge: pageMerge.mergePayloads(base, yours, landed.opened.payload),
    theirs: { kind: 'window' },
    over: {
      kind: 'draft',
      revisionId: theirs.revisionId,
      region: landed.region,
      payload: landed.opened.payload,
      links: pageMerge.linksChosen(base, landed.opened.payload),
      window: true,
    },
    attachments: [...yours.attachments, ...landed.opened.payload.attachments],
  };
}

/** Who saved a version, by its author, as the app names people: by their contact label. */
async function whoseIs(
  ctx: ClientContext,
  queryClient: QueryClient,
  authorId: string,
): Promise<Theirs> {
  if (authorId === ctx.identity.public.id) return { kind: 'self' };
  const people = await queryClient.fetchQuery(peopleQuery(ctx, [authorId])).catch(() => null);
  const person = people?.get(authorId);
  return person && !person.nameless ? { kind: 'person', name: person.name } : { kind: 'unknown' };
}

/**
 * Whose an approved chat edit merges onto: "the live page" for a live
 * session's draft (ADR 0015, **Naming the other side**), else its signer.
 */
export async function theirsOf(
  ctx: ClientContext,
  queryClient: QueryClient,
  theirs: { authorId: string; live: boolean },
): Promise<Theirs> {
  return theirs.live ? { kind: 'live' } : whoseIs(ctx, queryClient, theirs.authorId);
}
