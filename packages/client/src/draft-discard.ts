// **Discard changes** (#945) as both apps describe it before it goes: which
// publication comes back, and whose changes go (`draftWriters`). The web's
// dialog and the phone's sheet each ask for it as they open, so what they
// say is about the page they are bound to.
import {
  LIVE_NAMESPACE,
  LiveExtension,
  liveRoutes,
  type PageId,
  type RevisionId,
} from '@wikistow/contracts';
import { ApiError } from './api/client.ts';
import { draftWriters, readsAsPublished, type DraftWriters } from './draft-writers.ts';
import type { loadPage, openRevisionOf, PageRef } from './operations/pages.ts';
import type { ClientContext } from './operations/session.ts';
import { showsDraftChanges } from './page-view.ts';
import type { PagePayload } from './payload.ts';

/** The reads a description makes, as each app gives them: the operations themselves, or stand-ins in tests. */
export type DiscardReads = { loadPage: typeof loadPage; openRevisionOf: typeof openRevisionOf };

/** The page as a discard describes it: what goes back, and whose changes go. */
export type DiscardDescribed = {
  draftHead: RevisionId;
  publishedHead: RevisionId;
  /** The publication's number, as the Published pill gives it. */
  version: number;
  writers: DraftWriters;
  /** Those of `writers.others` whose pinned key is an agent's, signed so. */
  agents: ReadonlySet<string>;
  /** The draft is of a newer format: this app must not write over it (protocol section 3.2). */
  newerFormat: boolean;
};

/**
 * Who a live session's draft says edited it (`wikistow.live`'s `with`),
 * read here without loading the live module; none from one that doesn't
 * name this draft, or of a format this app doesn't know.
 */
export function liveWith(payload: PagePayload, revisionId: RevisionId): readonly string[] {
  const parsed = LiveExtension.safeParse(payload.extensions[LIVE_NAMESPACE]);
  return parsed.success && parsed.data.revision === revisionId ? parsed.data.with : [];
}

/**
 * The draft's changes as the server has them now, described for the
 * person: null when it shows none (`showsDraftChanges`), or the page isn't
 * published. Every draft from its head back to the one the publication was
 * made from is read, to name whose changes go (`draftWriters`); a draft
 * this app can't read is `newerFormat`, never written over. Read with
 * `reads`, `pageOperations`' own.
 */
export async function describeDiscard(
  ctx: ClientContext,
  page: PageRef,
  { loadPage, openRevisionOf }: DiscardReads,
): Promise<DiscardDescribed | null> {
  const { heads } = await loadPage(ctx, page.pageId, { restored: true });
  const { draftHead, publishedHead } = heads;
  if (!showsDraftChanges(heads) || !draftHead || !publishedHead) return null;
  const version = heads.publishedCount;
  // A draft this app can't read is never written over: an update discards it.
  const head = await openRevisionOf(ctx, page, 'draft', draftHead);
  if (head.opened.kind !== 'current') {
    const writers = { others: [], complete: true };
    return { draftHead, publishedHead, version, writers, agents: new Set(), newerFormat: true };
  }
  // Signers whose pinned key is an agent's: named as agents, never by the server's word.
  const agents = new Set<string>();
  const published = await openRevisionOf(ctx, page, 'published', publishedHead);
  const readers = published.opened.kind === 'current' ? published.opened.payload : null;
  const writers = await draftWriters({
    head: draftHead,
    until: published.record.basedOn,
    me: ctx.identity.public.id,
    open: async (revisionId) => {
      const draft = await openRevisionOf(ctx, page, 'draft', revisionId);
      const payload = draft.opened.kind === 'current' ? draft.opened.payload : null;
      const { authorId, authorKeyVersion } = draft.record;
      // Opened, so its signer is pinned.
      if (ctx.trust.requireForOpening(authorId, authorKeyVersion).identity.kind === 'agent')
        agents.add(authorId);
      return {
        authorId,
        basedOn: draft.record.basedOn,
        with: payload ? liveWith(payload, revisionId) : [],
        asPublished: !!payload && !!readers && readsAsPublished(payload, readers),
      };
    },
  });
  return { draftHead, publishedHead, version, writers, agents, newerFormat: false };
}

/**
 * Whether anyone else is present in the page's open live session, as the
 * server lists joins; none from a server without sessions.
 */
export async function othersInLiveSession(ctx: ClientContext, pageId: PageId): Promise<boolean> {
  try {
    const { open } = await ctx.api.call(liveRoutes.getLive, { params: { pageId } });
    const me = ctx.identity.public.id;
    return !!open && open.joins.some((join) => join.present && join.senderId !== me);
  } catch (caught) {
    if (caught instanceof ApiError && caught.code === 'not-found') return false;
    throw caught;
  }
}
