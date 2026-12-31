// What this person's own ticks made of a page since the app read it (#700,
// #1920): the versions of its draft waiting on the device, and its
// publications, whether the page's flush sent them or the device's queue did,
// from this tab or another. A change made on what the page showed before the
// app heard of them still goes on top of them. Module-level, so every queue
// of a page, in this tab or on this phone, sees the others'. IDs and
// counters only, never page text.

import type { RevisionId } from '@wikistow/contracts';
import type { PageHeads } from './page-view.ts';

type Moves<T> = Map<T | null, T | null>;
type Heads = Pick<PageHeads, 'draftHead' | 'publishedHead' | 'draftChanges'>;

const saves = new Map<string, Moves<number>>();
const publications = new Map<string, Moves<string>>();
// By page, the versions of its draft entry the queue saved and published.
const sent = new Map<string, Set<number>>();
// By publication one of the queue's went over, the heads it left the page with.
const landed = new Map<string, Heads>();

function movesOf<T>(all: Map<string, Moves<T>>, pageId: string): Moves<T> {
  let moves = all.get(pageId);
  if (!moves) all.set(pageId, (moves = new Map()));
  return moves;
}

/** The versions of `pageId`'s draft entry this app's own reading saves and Undo made, by the one each replaced (null for none). */
export const ownSaves = (pageId: string) => movesOf(saves, pageId);

/** The publications of `pageId` this person's ticks made, by the one each replaced. */
export const ownPublications = (pageId: string) => movesOf(publications, pageId);

/** Whether `from`, as a change was made on it, is `to` now, or became it only through `own`. */
export function reaches<T>(own: Moves<T>, from: T | null, to: T | null): boolean {
  const seen = new Set<T | null>();
  for (let at = from; !seen.has(at); at = own.get(at) ?? null) {
    if (at === to) return true;
    seen.add(at);
    if (!own.has(at)) return false;
  }
  return false;
}

/** A publish of ticks, and nothing else, that the queue sent, and that landed. */
export type TicksPublished = {
  pageId: string;
  revisionId: RevisionId;
  /** The draft it was of, the page's as it landed: the server takes a publish of no other. */
  draftHead: RevisionId;
  /** What it may have gone over: the publication the ticks were made on, and those sent over it since. */
  over: RevisionId[];
  /** The version of the page's entry that draft was saved from, where known. */
  version: number | null;
};

/** What the queue published of the person's ticks is their own (#1920). Told again, it changes nothing. */
export function ticksPublished(published: TicksPublished): void {
  const { pageId, revisionId, draftHead, over, version } = published;
  for (const each of over) {
    ownPublications(pageId).set(each, revisionId);
    landed.set(each, { draftHead, publishedHead: revisionId, draftChanges: false });
  }
  if (version === null) return;
  // Apart from `ownSaves`, by which Undo tells ticks taken back from ticks sent.
  const versions = sent.get(pageId) ?? new Set();
  sent.set(pageId, versions.add(version));
}

/** Whether version `version` of `pageId`'s draft entry went as the queue published it, not as someone took it back. */
export const wasPublished = (pageId: string, version: number): boolean =>
  sent.get(pageId)?.has(version) ?? false;

/** Whether the version `from` of `pageId`'s draft entry became `to` only through this app's saves, and the queue's sends. */
export function savedHere(pageId: string, from: number | null, to: number | null): boolean {
  const gone = [...(sent.get(pageId) ?? [])].map((version) => [version, null] as const);
  // One saved over since went on as that save, not as sent.
  return reaches(new Map<number | null, number | null>([...gone, ...ownSaves(pageId)]), from, to);
}

/**
 * `heads`, a page's as the app read them, or as the queue's publishes of
 * ticks left them since. No publication comes back once another took its
 * place, so heads that name one of those gone over are from before.
 */
export function headsSince(heads: Heads): Heads {
  const seen = new Set<string>();
  let now = heads;
  while (now.publishedHead !== null && !seen.has(now.publishedHead)) {
    seen.add(now.publishedHead);
    now = landed.get(now.publishedHead) ?? now;
  }
  return now;
}
