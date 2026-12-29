// What a failed move or copy says (protocol section 10, "Copies, and moves
// between spaces"; ADR 0007), as keys of the apps' own catalogs, so the web
// and the phone say the same in their own words, never the server's. Each
// app looks the keys up under its `messages` (the web's `page` catalog) and
// says the rest as its sharing messages do (`other`).
import { ApiError } from './api/client.ts';
import { CryptoError } from './errors.ts';
import { PageTooLarge } from './payload.ts';
import { CopyKept } from './operations/copies.ts';
import { InsideItself } from './operations/queue.ts';

/**
 * What to say: one message by its key, or two joined as the language joins
 * two sentences (the catalog's `join`); a page too large, then what came of
 * it; or, for `other`, what the app's sharing messages say of the error.
 */
export type MoveSaid =
  | { kind: 'said'; keys: readonly [string] | readonly [string, string] }
  | { kind: 'tooLarge'; error: PageTooLarge; then: string }
  | { kind: 'other' };

const one = (key: string): MoveSaid => ({ kind: 'said', keys: [key] });
const two = (first: string, second: string): MoveSaid => ({
  kind: 'said',
  keys: [first, second],
});
const OTHER: MoveSaid = { kind: 'other' };

/** Codes of `codes` the catalogs have a message for. */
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

/** What a failed move of a folder or page within its space says. */
export function moveSaid(error: unknown, kind: 'folder' | 'page'): MoveSaid {
  // A move across a share carries new keys for every saved version, so a big one can't go at once.
  if (error instanceof ApiError && error.code === 'payload-too-large')
    return one(`moveTooBig.${kind}`);
  if (error instanceof ApiError)
    return has(MOVE_REFUSED, error.code) ? one(`move.${error.code}`) : OTHER;
  if (error instanceof CryptoError)
    return has(MOVE_STOPPED, error.code) ? one(`moveStopped.${error.code}`) : OTHER;
  // This device's own refusal, before the move waited here.
  if (error instanceof InsideItself) return one('copy.moved.binding-mismatch');
  return OTHER;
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

/**
 * What a failed `makeCopy` means to the person: a finish that may have
 * made it (`FinishUnknown`), a refusal naming pages (`PagesRefused`), told
 * apart by the source's tree as `sourcePages` lists it now, or the error
 * as it was.
 */
export async function copyFailure(
  caught: unknown,
  sourcePages: () => Promise<
    readonly { id: string; draftHead: string | null; publishedHead: string | null }[]
  >,
): Promise<unknown> {
  // Left for its finish, whose answer was lost or which stayed busy.
  if (caught instanceof CopyKept) return new FinishUnknown();
  const pageIds = namedPages(caught);
  if (!pageIds) return caught;
  // Both refusals naming pages are `forbidden`: a page the source's
  // tree lists with no version has nothing to copy.
  const pages = await sourcePages().catch(() => []);
  const empty = pages.filter((p) => p.draftHead === null && p.publishedHead === null);
  return new PagesRefused(
    pageIds.every((id) => empty.some((p) => p.id === id))
      ? 'nothing-to-copy'
      : 'published-elsewhere',
    pageIds,
  );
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

function copyRefused(
  code: (typeof COPY_REFUSED)[number],
  outcome: Outcome,
  again: Again,
): MoveSaid {
  if (code === 'rate-limited') {
    // A preview has nothing to have come of it.
    if (outcome === 'cantCopy' || outcome === 'cantMove') return one('copy.previewBusy');
    return two(`copy.${outcome}.${code}`, `waitThen.${again}`);
  }
  const refused = `copy.${outcome}.${code}`;
  return THEN_AGAIN.has(code) ? two(refused, `again.${again}`) : one(refused);
}

/**
 * What a failed copy, or move into another space, says (`copy` false). A
 * refusal naming pages (`PagesRefused`) is said here; the app lists them.
 * `tried` is false for a preview that failed, before anything was sent;
 * `'dropped'` is one with nowhere to look at it again, as a drop's, an
 * Undo's, or the phone's, which goes on behind its screen.
 */
export function copySaid(
  error: unknown,
  copy: boolean,
  tried: boolean | 'dropped' = true,
): MoveSaid {
  const done = copy ? 'copied' : 'moved';
  if (error instanceof FinishUnknown) return one(`finishUnknown.${done}`);
  if (error instanceof PagesRefused) {
    return error.reason === 'published-elsewhere'
      ? one(`publishedElsewhere.${done}`)
      : one(`nothingToCopy.${done}`);
  }
  if (error instanceof ApiError && error.code === 'forbidden') {
    return one(`copyForbidden.${done}${tried ? '' : 'Untried'}`);
  }
  if (error instanceof PageTooLarge) {
    return {
      kind: 'tooLarge',
      error,
      then: `nothing.${tried ? done : copy ? 'cantCopy' : 'cantMove'}`,
    };
  }
  const outcome: Outcome = tried ? done : copy ? 'cantCopy' : 'cantMove';
  const again: Again = tried === 'dropped' ? 'try' : 'look';
  if (error instanceof ApiError || error instanceof CryptoError) {
    return has(COPY_REFUSED, error.code) ? copyRefused(error.code, outcome, again) : OTHER;
  }
  return OTHER;
}
