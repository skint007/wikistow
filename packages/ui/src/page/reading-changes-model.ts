import {
  applyChange as applyChangeIn,
  applyChanges as applyChangesIn,
  flushChanges as flushChangesIn,
  type Flushed,
  type FlushOperations,
  type ReadingChange,
  type ReadingState,
  type ReadingWords,
} from '@wikistow/client/reading-changes';
import type { TaskItem } from '@wikistow/client';
import { errorMessage } from '../errors';
import { i18n } from '../i18n';
import { availability, type Waiting } from '../shell/availability';
import type { PageHeads, View, Viewer } from './view-model';

// Changes made while reading a page (#212), as the web makes them: the
// queue, the flush and how changes apply are the client's
// (`@wikistow/client/reading-changes`), shared with the phone's reader;
// who may make them, and what the page says of them, are this app's, in
// its words.
export {
  FLUSH_TRIES,
  flushesUnderway,
  holding,
  inTurn,
  leftOut,
  leftOutcome,
  madeIn,
  onlyTicked,
  pageFlushing,
  ReadingQueue,
  showing,
  ShownBodies,
  tickedBack,
  type Dropped,
  type Flushed,
  type FlushOperations,
  type MadeOn,
  type Queued,
  type ReadingChange,
  type ReadingState,
  type Told,
} from '@wikistow/client/reading-changes';

// What this file says is the `page` catalog's `reading.*`, in the language shown.
const say = i18n.getFixedT(null, 'page', 'reading');

/**
 * Who may make changes while reading, or why not: `hint` says it beside a
 * checkbox that can't be ticked, and is null where nothing needs saying.
 */
export type ReadingRights = { allowed: true } | { allowed: false; hint: string | null };

/** The hint on a page with a public link, which a change made while reading would end. */
export const publicLinkHint = () => say('hint.publicLink');

/**
 * Rights refused with the hint `key`, read in the language shown each time
 * it's drawn, so rights kept across a change of language say it in the new one.
 */
const hinted = (
  key:
    | 'copy'
    | 'older'
    | 'pinned'
    | 'cantPublish'
    | 'publicLink'
    | 'draftChanges'
    | 'draftRestored',
): ReadingRights => ({
  allowed: false,
  get hint() {
    return say(`hint.${key}`);
  },
});

/**
 * Whether `viewer` may change the page while reading the version
 * `revision` of `view`: an editor who can publish, on the latest
 * publication of a page with a draft, while the draft has no changes
 * (`draftChanges`, even where a discard left it as the publication), and
 * the page has no public link (`publicLink`, null until that's
 * known). A version its address names (`?rev=`, `pinned`) isn't the latest
 * even when it is now, as it stays that one once a tick publishes. Each
 * publish ends a public page's copy, which Publish asks about first (ADR
 * 0005), so a tick there would end it without asking. Readers are told
 * nothing, as nothing would let them. A tick publishes: `offline` it waits
 * on this device, as an offline draft and its publish, and while another
 * change made offline waits (`waiting`), it waits as `availability` says
 * (ADR 0009, decisions 7 and 8; #695).
 */
export function readingRights({
  viewer,
  heads,
  view,
  revision,
  pinned = false,
  publicLink,
  offline = false,
  waiting = 'none',
}: {
  viewer: Viewer;
  heads: PageHeads;
  view: View;
  revision: string;
  pinned?: boolean;
  publicLink: boolean | null;
  offline?: boolean;
  waiting?: Waiting;
}): ReadingRights {
  if (view !== 'published' || viewer.role === 'reader') return { allowed: false, hint: null };
  const now = availability('tick', { offline, waiting });
  if (!now.allowed) return now;
  if (heads.draftHead === null) return hinted('copy');
  if (revision !== heads.publishedHead) return hinted('older');
  if (pinned) return hinted('pinned');
  if (!viewer.canPublish) return hinted('cantPublish');
  // Offline, links not known are checked as the publish is sent, as a publish waiting is (#331).
  if (publicLink === null && !offline) return { allowed: false, hint: null };
  if (publicLink) return hinted('publicLink');
  // Refused on `draftChanges` alone, as a tick would publish the whole
  // draft; `draftRestored` only says why without claiming changes the page
  // no longer shows after a discard (#978).
  if (heads.draftChanges) return hinted(heads.draftRestored ? 'draftRestored' : 'draftChanges');
  return { allowed: true };
}

/** What the changes say, in the language shown when said. */
export const readingWords: ReadingWords = {
  cantChange: (key, reason) => say('cantChange', { key, reason }),
  noDraft: () => say('error.noDraft'),
};

/**
 * `markdown` with `change` made, or why it can't be. A property is the
 * key exactly as written, else the first whose name matches it as a
 * reference's does, else a new key (`propertyKeyFor`).
 */
export const applyChange = (
  markdown: string,
  change: ReadingChange,
  /** Its task items, as `setTask` takes them. */
  items?: () => ReadonlyMap<number, TaskItem>,
) => applyChangeIn(markdown, change, items, readingWords);

/** `markdown` with each of `changes` made, in order, and those that no longer apply. */
export const applyChanges = (markdown: string, changes: readonly ReadingChange[]) =>
  applyChangesIn(markdown, changes, readingWords);

/** Save `changes` in the page's draft, and publish it if it had no changes of its own (`flushChanges`). */
export const flushChanges = (
  operations: FlushOperations,
  changes: readonly ReadingChange[],
): Promise<Flushed> => flushChangesIn(operations, changes, readingWords);

/** What the queue says on the page: saving, how the last flush went, or why it failed. */
export function readingNotices(
  { changes, saving, last, error, before }: ReadingState,
  offline = false,
): string[] {
  const notices: string[] = [];
  if (error !== null) notices.push(failed(error));
  else if (saving || changes.length > 0)
    notices.push(offline ? say('notice.savingHere') : say('notice.publishing'));
  else if (last?.outcome === 'published') notices.push(say('notice.published'));
  if (!saving) notices.push(...settled(last));
  // A flush from before this visit's, after what this visit's says, each thing once.
  if (before) {
    if (before.error !== null) notices.push(failed(before.error));
    else if (before.last?.outcome === 'published') notices.push(say('notice.published'));
    notices.push(...settled(before.last));
  }
  return [...new Set(notices)];
}

const failed = (error: unknown) => say('notice.failed', { reason: errorMessage(error) });

/** What a settled flush says beyond whether it published: into the draft, and what it left out. */
function settled(last: Flushed | null): string[] {
  const notices: string[] = [];
  if (last?.outcome === 'in-draft')
    notices.push(last.publicLink ? say('notice.inDraftPublicLink') : say('notice.inDraft'));
  for (const { reason } of last?.dropped ?? []) notices.push(say('notice.leftOut', { reason }));
  return notices;
}
