// **Discard changes** (#945) as the web's dialog does it
// (`discard-dialog.tsx`): the page's publication made the draft again, once
// the person was told which version comes back and whose changes go. The
// phone's page screen is never in the page's live session, so the restore
// goes from outside any, as the web's does when its draft view isn't in
// one: refused while anyone else is in it, as their typing would go too.
// No screen of its own, so Node's tests run it.
import type {
  ClientContext,
  DraftStep,
  DraftWriters,
  PagePayload,
  pageOperations,
  RestoreConnection,
} from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { LIVE_NAMESPACE, LiveExtension, type RevisionId } from '@wikistow/contracts';
import { filled, type Words } from './words';

type PageRef = pageOperations.PageRef;

/** The client library's calls a discard makes, once libsodium is ready (`device.ts`). */
export type DiscardLibrary = {
  loadPage: typeof pageOperations.loadPage;
  openRevisionOf: typeof pageOperations.openRevisionOf;
  restorePublished: typeof pageOperations.restorePublished;
  draftWriters: typeof import('@wikistow/client').draftWriters;
  readsAsPublished: typeof import('@wikistow/client').readsAsPublished;
  settledRestore: typeof import('@wikistow/client').settledRestore;
  RestoreUnknown: typeof import('@wikistow/client').RestoreUnknown;
  /** What `DiscardSteps.stillOpen` throws, which stops a settling restore at once. */
  RestoreStopped: typeof import('@wikistow/client').RestoreStopped;
  newRevisionId: () => RevisionId;
  /** Whoever else is present in the page's open live session, as the server lists joins. */
  othersInSession: (ctx: ClientContext, pageId: string) => Promise<boolean>;
  /** This person's own name for someone, from their contacts record; null for none. */
  contactName: (ctx: ClientContext, id: string) => string | null;
};

/**
 * Who a live session's draft says edited it (`wikistow.live`'s `with`), as
 * the web's dialog reads it; none from one that doesn't name this draft,
 * or of a format this app doesn't know.
 */
export function liveWith(payload: PagePayload, revisionId: RevisionId): readonly string[] {
  const parsed = LiveExtension.safeParse(payload.extensions[LIVE_NAMESPACE]);
  return parsed.success && parsed.data.revision === revisionId ? parsed.data.with : [];
}

/** The page as the confirmation describes it: what goes back, and whose changes go. */
export type Described = {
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

/** The page changed after the confirmation described it. */
export class ChangedMeanwhile extends Error {}

/** Nothing to discard now (`describeDiscard` found none), or a draft this app can't write over. */
export class NotDiscardable extends Error {
  readonly why: 'nothing' | 'newerFormat';
  constructor(why: 'nothing' | 'newerFormat') {
    super(why);
    this.why = why;
  }
}

/** It can't go now, said in the web's words (offline, a change waiting here, others editing). */
export class DiscardWaits extends Error {}

/**
 * The draft's changes as they are now, described for the person: null when
 * it has none, or isn't published. Every draft from its head back to the
 * one the publication was made from is read, to name whose changes go
 * (`draftWriters`), as the web's dialog names them.
 */
export async function describeDiscard(
  ctx: ClientContext,
  library: DiscardLibrary,
  page: PageRef,
): Promise<Described | null> {
  const { heads } = await library.loadPage(ctx, page.pageId, { restored: true });
  const { draftHead, publishedHead } = heads;
  if (!heads.draftChanges || heads.draftRestored || !draftHead || !publishedHead) return null;
  const version = heads.publishedCount;
  // A draft this app can't read is never written over: an update discards it.
  const head = await library.openRevisionOf(ctx, page, 'draft', draftHead);
  if (head.opened.kind !== 'current') {
    const writers = { others: [], complete: true };
    return { draftHead, publishedHead, version, writers, agents: new Set(), newerFormat: true };
  }
  // Signers whose pinned key is an agent's: named as agents, never by the server's word.
  const agents = new Set<string>();
  const published = await library.openRevisionOf(ctx, page, 'published', publishedHead);
  const readers = published.opened.kind === 'current' ? published.opened.payload : null;
  const writers = await library.draftWriters({
    head: draftHead,
    until: published.record.basedOn,
    me: ctx.identity.public.id,
    open: async (revisionId): Promise<DraftStep<RevisionId>> => {
      const draft = await library.openRevisionOf(ctx, page, 'draft', revisionId);
      const payload = draft.opened.kind === 'current' ? draft.opened.payload : null;
      const { authorId, authorKeyVersion } = draft.record;
      // Opened, so its signer is pinned.
      if (ctx.trust.requireForOpening(authorId, authorKeyVersion).identity.kind === 'agent')
        agents.add(authorId);
      return {
        authorId,
        basedOn: draft.record.basedOn,
        with: payload ? liveWith(payload, revisionId) : [],
        asPublished: !!payload && !!readers && library.readsAsPublished(payload, readers),
      };
    },
  });
  return { draftHead, publishedHead, version, writers, agents, newerFormat: false };
}

/** What the confirmation says, in the web's words (`discard.*`), names given by `name`. */
export function discardText(
  words: Words,
  told: Described,
  name: (id: string) => string,
): { title: string; message: string } {
  const said = words.pageDiscard;
  const parts = [filled(said.description, { n: String(told.version) })];
  if (told.writers.others.length > 0) {
    const names = told.writers.others.map((id) =>
      told.agents.has(id) ? said.anAgent : name(id) || said.someone,
    );
    parts.push(filled(said.byOthers, { names: listed(names) }));
  }
  if (!told.writers.complete) parts.push(said.unknownWriters);
  parts.push(said.noWayBack);
  return { title: said.title, message: parts.join('\n\n') };
}

/** Names joined as a sentence lists them, in the phone's language: "Sam and Rita". */
function listed(names: readonly string[]): string {
  try {
    return new Intl.ListFormat(undefined, { type: 'conjunction' }).format(names);
  } catch {
    return names.join(', ');
  }
}

/** What a discard that failed says, in the web's words. */
export function discardMessage(
  words: Words,
  library: Pick<DiscardLibrary, 'RestoreUnknown'>,
  error: unknown,
): string {
  const said = words.pageDiscard;
  if (error instanceof NotDiscardable) return said[error.why];
  if (error instanceof library.RestoreUnknown) return said.unknown;
  if (error instanceof DiscardWaits) return error.message;
  if (error instanceof ChangedMeanwhile) return said.changed;
  if (error instanceof ApiError && error.code === 'stale-head') return said.changed;
  return words.pagePublish.generic;
}

/** What a discard needs of the phone as it goes. */
export type DiscardSteps = {
  connection: RestoreConnection;
  /** Online, and the session confirmed: what reads and writes the server go by. */
  live: () => boolean;
  /** Whether anything of the page waits in this phone's queue, read now. */
  waiting: () => Promise<boolean>;
  /** Throws `RestoreStopped` once the session is gone (locked, signed out): nothing more is sent. */
  stillOpen: () => void;
};

/**
 * Discard what `told` described: the publication restored as the draft,
 * on top of the draft described, refused (nothing written) if the page
 * changed since, a change of it waits on this phone, the phone is
 * offline, or anyone else is in its live session, checked again as the
 * restore is written. A restore whose answer is lost is settled
 * (`settledRestore`): `RestoreUnknown` when that can't be learned.
 */
export async function discardChanges(
  ctx: ClientContext,
  library: DiscardLibrary,
  page: PageRef,
  told: Described,
  steps: DiscardSteps,
  words: Words,
): Promise<void> {
  const { draftHead, publishedHead } = told;
  const allowed = async (where: 'first' | 'outside') => {
    steps.stillOpen();
    if (!steps.live()) throw new DiscardWaits(words.pagePublish.needsConnection);
    if (await steps.waiting()) throw new DiscardWaits(words.pageDiscard.sendsFirst);
    // Nothing goes that the person wasn't told of: the publication restored
    // is still the one readers see, and the draft the one described.
    const { heads } = await library.loadPage(ctx, page.pageId);
    if (heads.publishedHead !== publishedHead || heads.draftHead !== draftHead)
      throw new ChangedMeanwhile();
    // Asked last, nearest the write: anyone else in the page's live session.
    if (where === 'outside' && (await library.othersInSession(ctx, page.pageId)))
      throw new DiscardWaits(words.pageDiscard.othersEditing);
    steps.stillOpen();
  };
  await allowed('first');
  // Its own ID, which an answer lost on the way back is settled by.
  const revisionId = library.newRevisionId();
  const check = () => allowed('outside');
  await check();
  await library.settledRestore(
    ctx,
    steps.connection,
    (onSend) =>
      library.restorePublished(ctx, page, publishedHead, {
        revisionId,
        basedOn: draftHead,
        onSend,
      }),
    check,
  );
}
