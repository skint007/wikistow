// What a session's queue published of the person's ticks (#1920), from this
// tab or another: a tick made before the page heard of it still goes on top
// of it, not left out as made before someone else's change. IDs and counters
// only, never page text, and gone with the session: another account on this
// device has neither the drafts nor the ticks.

import type { PageId, RevisionId } from '@wikistow/contracts';
import type { PageHeads } from './page-view.ts';

type Heads = Pick<PageHeads, 'draftHead' | 'publishedHead' | 'draftChanges'>;

/** A publish of ticks, and nothing else, that the queue sent, and that landed. */
export type TicksPublished = {
  pageId: PageId;
  revisionId: RevisionId;
  /** The draft it was of, the page's as it landed: the server takes a publish of no other. */
  draftHead: RevisionId;
  /** What it may have gone over: the publication the ticks were made on, and those sent over it since. */
  over: RevisionId[];
  /** The version of the page's entry that draft was saved from, where known. */
  version: number | null;
};

export class TicksSent {
  // By publication one went over, the heads it left the page with.
  readonly #landed = new Map<string, Heads>();
  // By page, the versions of its draft entry that went.
  readonly #versions = new Map<string, Set<number>>();

  /** Told again, it changes nothing. */
  add({ pageId, revisionId, draftHead, over, version }: TicksPublished): void {
    for (const each of over) {
      this.#landed.set(each, { draftHead, publishedHead: revisionId, draftChanges: false });
    }
    if (version === null) return;
    const versions = this.#versions.get(pageId) ?? new Set();
    this.#versions.set(pageId, versions.add(version));
  }

  /** Whether version `version` of `pageId`'s draft entry went as it was published, not as someone took it back. */
  has(pageId: string, version: number): boolean {
    return this.#versions.get(pageId)?.has(version) ?? false;
  }

  /**
   * `own`, the versions of `pageId`'s draft entry the app's saves made, with
   * those sent, none after them. One saved over since went on as that save.
   * Never kept in `own` itself, by which Undo tells ticks taken back.
   */
  saves(pageId: string, own: ReadonlyMap<number | null, number | null>) {
    const sent = [...(this.#versions.get(pageId) ?? [])].map((version) => [version, null] as const);
    return new Map<number | null, number | null>([...sent, ...own]);
  }

  /** `own`, the publications a page's own flushes made, with those the queue made. */
  publications(own: ReadonlyMap<string | null, string | null>) {
    const sent = [...this.#landed].map(
      ([from, { publishedHead }]) => [from, publishedHead] as const,
    );
    return new Map<string | null, string | null>([...own, ...sent]);
  }

  /**
   * `heads`, a page's as the app read them, as the queue left them since. No
   * publication comes back once another took its place, but by a restored
   * backup (`clear`), so heads naming one gone over are from before.
   */
  headsSince(heads: Heads): Heads {
    const seen = new Set<string>();
    let now = heads;
    while (now.publishedHead !== null && !seen.has(now.publishedHead)) {
      seen.add(now.publishedHead);
      now = this.#landed.get(now.publishedHead) ?? now;
    }
    return now;
  }

  /** The server was restored from a backup, where a page may have an earlier publication again. */
  clear(): void {
    this.#landed.clear();
    this.#versions.clear();
  }
}
