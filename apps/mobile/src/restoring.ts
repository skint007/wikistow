// A published version made the draft again, as the web does it in two
// places (`restore-draft.ts`): History's **Restore as draft** (#1258) and
// **Discard changes** (#945, #1255), which restores the publication. The
// phone's page is never in the page's live session (its editor saves from
// outside one, ADR 0015 decision 8), so a restore always goes from outside
// any, as the web's does when its draft view isn't in one. A restore whose
// answer is lost is settled as the web settles it (`settledRestore`, #971).
// No screen of its own, so Node's tests run it; the sheets that ask for it
// are `HistorySheet` and `DiscardSheet`.
import type {
  ClientContext,
  DiscardDescribed,
  pageOperations,
  RestoreConnection,
} from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import type { PageId, RevisionId } from '@wikistow/contracts';
import { filled, type Words } from './words';

type PageRef = pageOperations.PageRef;

/** The client library's calls a restore makes, once libsodium is ready (`device.ts`). */
export type RestoreLibrary = {
  loadPage: typeof pageOperations.loadPage;
  restorePublished: typeof pageOperations.restorePublished;
  settledRestore: typeof import('@wikistow/client').settledRestore;
  RestoreUnknown: typeof import('@wikistow/client').RestoreUnknown;
  /** What a check throws once the sheet is gone, which stops a settling restore at once. */
  RestoreStopped: typeof import('@wikistow/client').RestoreStopped;
  newRevisionId: () => RevisionId;
  /** The draft's changes described, as the web's dialog describes them (`describeDiscard`). */
  describeDiscard: (ctx: ClientContext, page: PageRef) => Promise<DiscardDescribed | null>;
  /** Whoever else is present in the page's open live session, as the server lists joins. */
  othersInSession: (ctx: ClientContext, pageId: PageId) => Promise<boolean>;
  /** This person's own name for someone, from their contacts record; null for none. */
  contactName: (ctx: ClientContext, id: string) => string | null;
};

/** What a restore needs of the phone as it goes. */
export type RestoreSteps = {
  connection: RestoreConnection;
  /** Online, and the session confirmed: what reads and writes the server go by. */
  live: () => boolean;
  /**
   * Whether anything of the page waits in this phone's queue, read
   * strictly (`OfflineQueue.waitingNow`): one that can't be read throws.
   */
  waiting: () => Promise<boolean>;
  /** Throws `RestoreStopped` once the sheet that asked is gone: nothing more is sent, nor sent again. */
  stillOpen: () => void;
};

/** It can't go now, said in the web's words (offline, a change waiting here, others editing). */
export class RestoreWaits extends Error {}

/** The page changed after the sheet described it. */
export class ChangedMeanwhile extends Error {}

/**
 * What every restore holds to as it is written, as the web's History
 * restore waits for (`availability('restore')`): the sheet still open, the
 * connection, and nothing of the page waiting on this phone, which would
 * be sent on top of the restore, or under it.
 */
async function mayRestore(steps: RestoreSteps, words: Words): Promise<void> {
  steps.stillOpen();
  if (!steps.live()) throw new RestoreWaits(words.pagePublish.needsConnection);
  if (await steps.waiting()) throw new RestoreWaits(words.pagePublish.sendsFirst);
  steps.stillOpen();
}

/**
 * The published version `publishedId` restored as the draft from outside
 * any live session, under its own revision ID, on top of `basedOn` if
 * given, else the draft head as it is when the save is made. `check` runs
 * first, and again before each resend of a save whose answer was lost.
 */
async function restoreOutside(
  ctx: ClientContext,
  library: RestoreLibrary,
  page: PageRef,
  publishedId: RevisionId,
  {
    basedOn,
    check,
    connection,
    stillOpen,
  }: { basedOn?: RevisionId; check: () => Promise<void> } & Pick<
    RestoreSteps,
    'connection' | 'stillOpen'
  >,
): Promise<void> {
  // Its own ID, which an answer lost on the way back is settled by.
  const revisionId = library.newRevisionId();
  await check();
  await library.settledRestore(
    ctx,
    connection,
    (onSend) =>
      library.restorePublished(ctx, page, publishedId, {
        revisionId,
        ...(basedOn && { basedOn }),
        // Once more as the save goes, after its preparation: a sheet or
        // screen left meanwhile sends nothing.
        onSend: (sent) => {
          stillOpen();
          onSend(sent);
        },
      }),
    check,
  );
}

/**
 * History's **Restore as draft**: the published version `revisionId` made
 * the draft, on top of the draft as it is now, as the web's does from
 * outside a live session. Someone in the page's session is told by it,
 * which folds the restore in (ADR 0015, outside writers).
 */
export async function restoreVersion(
  ctx: ClientContext,
  library: RestoreLibrary,
  page: PageRef,
  revisionId: RevisionId,
  steps: RestoreSteps,
  words: Words,
): Promise<void> {
  await restoreOutside(ctx, library, page, revisionId, {
    connection: steps.connection,
    stillOpen: steps.stillOpen,
    check: () => mayRestore(steps, words),
  });
}

/**
 * **Discard changes**: the publication `told` described restored as the
 * draft, on top of the draft described, refused (nothing written) if the
 * page changed since, or anyone else is in its live session, as their
 * typing would go too, checked again as the restore is written.
 */
export async function discardChanges(
  ctx: ClientContext,
  library: RestoreLibrary,
  page: PageRef,
  told: Pick<DiscardDescribed, 'draftHead' | 'publishedHead'>,
  steps: RestoreSteps,
  words: Words,
): Promise<void> {
  const { draftHead, publishedHead } = told;
  const check = async () => {
    await mayRestore(steps, words);
    // Nothing goes that the person wasn't told of: the publication restored
    // is still the one readers see, and the draft the one described.
    const { heads } = await library.loadPage(ctx, page.pageId);
    if (heads.publishedHead !== publishedHead || heads.draftHead !== draftHead)
      throw new ChangedMeanwhile();
    // Asked last, nearest the write: anyone else in the page's live session.
    if (await library.othersInSession(ctx, page.pageId))
      throw new RestoreWaits(words.pageDiscard.othersEditing);
    steps.stillOpen();
  };
  await restoreOutside(ctx, library, page, publishedHead, {
    basedOn: draftHead,
    connection: steps.connection,
    stillOpen: steps.stillOpen,
    check,
  });
}

const codeOf = (error: unknown) => (error instanceof ApiError ? error.code : null);

/** What a failed restore says, as the web's History says it (`errorMessage`). */
export function restoreMessage(
  words: Words,
  library: Pick<RestoreLibrary, 'RestoreUnknown'>,
  error: unknown,
): string {
  if (error instanceof library.RestoreUnknown) return words.pageHistory.restoreUnknown;
  if (error instanceof RestoreWaits) return error.message;
  switch (codeOf(error)) {
    case 'stale-head':
      return words.pagePublish.staleHead;
    case 'permission-version':
      return words.pagePublish.permissionVersion;
    case 'forbidden':
      return words.pagePublish.forbidden;
    case 'not-found':
      return words.pagePublish.notFound;
    case 'storage-full':
      return words.pagePublish.storageFull;
    default:
      return words.pagePublish.generic;
  }
}

/** What a failed discard says, in the web's words for a page changed meanwhile (`discardMessage`). */
export function discardMessage(
  words: Words,
  library: Pick<RestoreLibrary, 'RestoreUnknown'>,
  error: unknown,
): string {
  if (error instanceof library.RestoreUnknown) return words.pageDiscard.unknown;
  if (error instanceof ChangedMeanwhile || codeOf(error) === 'stale-head')
    return words.pageDiscard.changed;
  return restoreMessage(words, library, error);
}

/** Who else changed the draft, as the sheet names them: "This includes changes by Sam and an agent." */
export function byOthers(
  words: Words,
  told: Pick<DiscardDescribed, 'writers' | 'agents'>,
  name: (id: string) => string | null,
): string | null {
  const { others } = told.writers;
  if (others.length === 0) return null;
  const said = words.pageDiscard;
  const names = others.map((id) => (told.agents.has(id) ? said.anAgent : name(id) || said.someone));
  return filled(said.byOthers, { names: listed(names) });
}

/** Names joined as a sentence lists them, in the phone's language: "Sam and Rita". */
function listed(names: readonly string[]): string {
  try {
    return new Intl.ListFormat(undefined, { type: 'conjunction' }).format(names);
  } catch {
    return names.join(', ');
  }
}
