import { CryptoError, PageTooLarge } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { errorMessage } from '../errors';
import { i18n } from '../i18n';
import { bytes } from '../lib/format';
import { sharingMessage } from '../sharing/messages';

// Every message here is the `page` catalog's `messages.*`, read when it's
// made, in the language shown then: a fixed `t` with no language follows
// the one shown at each call.
const say = i18n.getFixedT(null, 'page', 'messages');
/** Two sentences, one after the other, as the language writes them. */
const both = (first: string, second: string) => say('join', { first, second });

/** Codes of `codes` the catalog has a message for. */
const has = <C extends string>(codes: readonly C[], code: string): code is C =>
  (codes as readonly string[]).includes(code);

// The server's refusals of a move. A move is all or nothing, so a refusal
// always means nothing moved.
const MOVE_REFUSED = [
  'stale-head',
  'permission-version',
  'key-version',
  'forbidden',
  'share-nesting',
  'too-deep',
  'not-found',
  'binding-mismatch',
] as const;

// What this app refused before sending a move.
// Honest changes meanwhile come back as stale-head, so binding-mismatch is unexplained.
const MOVE_STOPPED = ['binding-mismatch', 'region-mismatch'] as const;

/** A short message for a failed move of a folder or page: this app's own words, never the server's. */
export function moveMessage(error: unknown, kind: 'folder' | 'page'): string {
  // A move across a share carries new keys for every saved version, so a big one can't go at once.
  if (error instanceof ApiError && error.code === 'payload-too-large')
    return say(`moveTooBig.${kind}`);
  if (error instanceof ApiError)
    return has(MOVE_REFUSED, error.code) ? say(`move.${error.code}`) : sharingMessage(error);
  if (error instanceof CryptoError)
    return has(MOVE_STOPPED, error.code) ? say(`moveStopped.${error.code}`) : sharingMessage(error);
  return sharingMessage(error);
}

/** What `PageTooLarge` says, in the language shown. */
export function tooLargeMessage(error: PageTooLarge): string {
  return say(`tooLarge.${error.part}`, { size: bytes(error.bytes), limit: bytes(error.limit) });
}

/**
 * The pages a copy's refusal names, by source ID, or null for any other
 * failure: pages published here from other pages, which their publishers
 * detach first (ADR 0007, decision 3), or pages with neither a draft nor a
 * published version, which have nothing to copy. Both are `forbidden`;
 * the source's tree tells them apart (`PagesRefused`).
 */
export function namedPages(error: unknown): string[] | null {
  if (!(error instanceof ApiError) || error.code !== 'forbidden') return null;
  const nodeIds = error.detail?.nodeIds;
  return nodeIds && nodeIds.length > 0 ? nodeIds : null;
}

/** A copy refused for the pages it names (`namedPages`), and why. */
export class PagesRefused extends Error {
  readonly reason: 'published-elsewhere' | 'nothing-to-copy';
  readonly pageIds: string[];
  constructor(reason: PagesRefused['reason'], pageIds: string[]) {
    super(reason);
    this.name = 'PagesRefused';
    this.reason = reason;
    this.pageIds = pageIds;
  }
}

/**
 * A copy whose finish may have made it: its answer was lost, or the server
 * stayed too busy and keeps it for a later finish. It isn't cancelled.
 */
export class FinishUnknown extends Error {
  constructor() {
    super('It may have finished');
    this.name = 'FinishUnknown';
  }
}

// A copy or move between spaces that fails is undone in full, the server,
// or the app, deleting what it made, unless it may have finished
// (`FinishUnknown`). The words differ only in what came of it (`Outcome`):
// nothing, or before it was tried, as a preview fails, that it can't go
// there. A failed copy is never sent again unseen, so the way on is Look
// again, or after a drop, which has no dialog, dropping it again (`Again`).
type Outcome = 'copied' | 'moved' | 'cantCopy' | 'cantMove';
type Again = 'look' | 'try';
const COPY_REFUSED = [
  'stale-head',
  'permission-version',
  'key-version',
  'not-found',
  'binding-mismatch',
  'too-deep',
  'page-limit',
  'folder-limit',
  'storage-full',
  'missing-blob',
  'rate-limited',
  'region-mismatch',
  'missing-key',
  'unsupported-format',
] as const;
// The refusals whose way on is to look again, or try again.
const THEN_AGAIN = new Set<string>([
  'stale-head',
  'permission-version',
  'key-version',
  'missing-blob',
]);

function copyRefused(code: (typeof COPY_REFUSED)[number], outcome: Outcome, again: Again): string {
  if (code === 'rate-limited') {
    // A preview has nothing to have come of it.
    if (outcome === 'cantCopy' || outcome === 'cantMove') return say('copy.previewBusy');
    return both(say(`copy.${outcome}.${code}`), say(`waitThen.${again}`));
  }
  const refused = say(`copy.${outcome}.${code}`);
  return THEN_AGAIN.has(code) ? both(refused, say(`again.${again}`)) : refused;
}

/**
 * A short message for a failed copy, or move into another space (`copy`
 * false): this app's own words, never the server's. A refusal for the
 * pages it names (`PagesRefused`) is said here; the dialog lists them.
 * `tried` is false for a preview that failed, before anything was sent;
 * `'dropped'` is a drop's or an Undo's, which have no dialog to look at it again in.
 */
export function copyMessage(
  error: unknown,
  copy: boolean,
  tried: boolean | 'dropped' = true,
): string {
  const done = copy ? 'copied' : 'moved';
  if (error instanceof FinishUnknown) return say(`finishUnknown.${done}`);
  if (error instanceof PagesRefused) {
    return error.reason === 'published-elsewhere'
      ? say(`publishedElsewhere.${done}`)
      : say(`nothingToCopy.${done}`);
  }
  if (error instanceof ApiError && error.code === 'forbidden') {
    return say(`copyForbidden.${done}${tried ? '' : 'Untried'}`);
  }
  if (error instanceof PageTooLarge) {
    return both(
      tooLargeMessage(error),
      say(`nothing.${tried ? done : copy ? 'cantCopy' : 'cantMove'}`),
    );
  }
  const outcome: Outcome = tried ? done : copy ? 'cantCopy' : 'cantMove';
  const again: Again = tried === 'dropped' ? 'try' : 'look';
  if (error instanceof ApiError || error instanceof CryptoError) {
    return has(COPY_REFUSED, error.code)
      ? copyRefused(error.code, outcome, again)
      : sharingMessage(error);
  }
  return sharingMessage(error);
}

const UNPUBLISH_REFUSED = ['stale-head', 'permission-version', 'forbidden', 'not-found'] as const;

/** A short message for a failed unpublish. */
export function unpublishMessage(error: unknown): string {
  if (error instanceof ApiError)
    return has(UNPUBLISH_REFUSED, error.code)
      ? say(`unpublish.${error.code}`)
      : sharingMessage(error);
  return sharingMessage(error);
}

// The server's refusals of a publication into another space. Each request
// is all or nothing; one that opened the destination leaves nothing anyone
// sees, and the next try picks it up. A `rate-limited` means someone held
// the source page, as a delete or draft retention does.
const PUBLICATION_REFUSED = [
  'stale-head',
  'permission-version',
  'key-version',
  'forbidden',
  'not-found',
  'too-deep',
  'storage-full',
  'missing-blob',
  'rate-limited',
] as const;

// What this app refused before publishing anything.
const PUBLICATION_STOPPED = ['binding-mismatch', 'region-mismatch', 'unsupported-format'] as const;

/** A short message for a failed publication into another space. */
export function publicationMessage(error: unknown): string {
  if (error instanceof PageTooLarge) return both(tooLargeMessage(error), say('nothing.published'));
  if (error instanceof ApiError)
    return has(PUBLICATION_REFUSED, error.code)
      ? say(`publication.${error.code}`)
      : sharingMessage(error);
  if (error instanceof CryptoError)
    return has(PUBLICATION_STOPPED, error.code)
      ? say(`publicationStopped.${error.code}`)
      : sharingMessage(error);
  return sharingMessage(error);
}

const END_REFUSED = ['forbidden', 'not-found'] as const;

/** A short message for a failed end of a page's copy in another space. */
export function endMessage(error: unknown): string {
  if (error instanceof ApiError)
    return has(END_REFUSED, error.code) ? say(`end.${error.code}`) : sharingMessage(error);
  return sharingMessage(error);
}

const DETACH_REFUSED = ['stale-head', 'permission-version', 'forbidden', 'not-found'] as const;

/** A short message for a failed detach. */
export function detachMessage(error: unknown): string {
  if (error instanceof PageTooLarge) return both(tooLargeMessage(error), say('nothing.changed'));
  if (error instanceof ApiError)
    return has(DETACH_REFUSED, error.code) ? say(`detach.${error.code}`) : sharingMessage(error);
  return sharingMessage(error);
}

/**
 * A short message for a failed attachment upload. The server answers
 * `rate-limited` when too many uploads run at once or come within a minute,
 * neither of them about attempts, and both clear soon.
 */
export function uploadMessage(error: unknown): string {
  if (error instanceof ApiError && error.code === 'rate-limited') return say('uploadBusy');
  if (error instanceof PageTooLarge) return tooLargeMessage(error);
  return errorMessage(error);
}

// A `not-found` is also what an upload gets when the page was published again partway.
const PUBLIC_LINK_REFUSED = [
  'not-found',
  'forbidden',
  'stale-head',
  'payload-too-large',
  'storage-full',
  'request-timeout',
  'missing-blob',
] as const;

/** A short message for a public link that failed to turn on, off, or update. */
export function publicLinkMessage(error: unknown): string {
  if (error instanceof ApiError)
    return has(PUBLIC_LINK_REFUSED, error.code)
      ? say(`publicLink.${error.code}`)
      : errorMessage(error);
  if (error instanceof CryptoError && error.code === 'unsupported-format') {
    return say('publicLinkNewer');
  }
  return errorMessage(error);
}
