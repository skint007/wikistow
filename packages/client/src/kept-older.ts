// Where the base of a change waiting on this device stands among its page's
// drafts (#1844): those it goes on from, and one known to be saved since. One
// sealed item beside the queue of changes made offline, as the pages opened
// lately are (`kept-recent.ts`). What's kept of a page may be from before its
// last saves, as the keeper follows them a little later. The revision cache
// tells such a draft from someone else's newer one, but is gone once the app
// loads again, and another window has its own. The server takes each draft on
// top of the one before, so what is noted stays true.
// The queue never reads it, and signing out deletes it with the rest.
// Everything that writes here holds `queueExclusive`.
import { PageId, RevisionId } from '@wikistow/contracts';
import { z } from 'zod';
import { decodeUtf8, utf8 } from './encoding.ts';
import { readQueueItem } from './kept-settings.ts';
import type { KeptSealer, KeptStore } from './kept-store.ts';

/** What the item's name starts with, as no other item's in the queue does. */
const OLDER = 'o';

/** How many bases are noted, the latest first, and how many drafts of each. */
const MAX_NOTES = 50;
export const MAX_OLDER = 64;

const OlderDrafts = z.object({
  pageId: PageId,
  /** The draft a change of the page is based on. */
  base: RevisionId,
  /** Those it goes on from, the newest first. */
  older: z.array(RevisionId),
  /** One saved since, on top of it, if any is known. */
  newer: RevisionId.nullable(),
});
export type OlderDrafts = z.infer<typeof OlderDrafts>;

const Noted = z.object({ drafts: z.array(OlderDrafts) });

type Queue = Pick<KeptStore, 'queue'>;

const olderName = (sealer: Pick<KeptSealer, 'name'>) => OLDER + sealer.name('older drafts');

/** What is noted; nothing from an item that is damaged. Fails where it can't be read for now. */
export async function readOlder(store: Queue, sealer: KeptSealer): Promise<OlderDrafts[]> {
  const name = olderName(sealer);
  const sealed = await readQueueItem(store, name);
  const plaintext = sealed && sealer.open(name, sealed);
  if (!plaintext) return [];
  try {
    return Noted.parse(JSON.parse(decodeUtf8(plaintext, 'older drafts'))).drafts;
  } catch {
    return [];
  }
}

/**
 * Note `note` beside what was noted of its base before, and of the page's
 * earlier bases, where this one goes on from them: all they go on from is
 * older than it too. Nothing where there is nothing to say.
 */
export async function noteOlder(store: Queue, sealer: KeptSealer, note: OlderDrafts) {
  const { pageId, base } = note;
  const noted = await readOlder(store, sealer);
  const same = noted.find((each) => each.pageId === pageId && each.base === base);
  const all = new Set([...note.older, ...(same?.older ?? [])]);
  for (const before of noted) {
    if (before === same || before.pageId !== pageId) continue;
    if (!all.has(before.base) && before.newer !== base) continue;
    for (const draft of [before.base, ...before.older]) all.add(draft);
  }
  const older = [...all].slice(0, MAX_OLDER);
  const newer = same?.newer ?? note.newer;
  if (older.length === 0 && !newer) return;
  if (same && same.newer === newer && same.older.join() === older.join()) return;
  const others = noted.filter((each) => each !== same);
  const drafts = [{ pageId, base, older, newer }, ...others].slice(0, MAX_NOTES);
  const name = olderName(sealer);
  await store.queue.write(name, sealer.seal(name, utf8(JSON.stringify({ drafts }))));
}

/**
 * Let go of what was noted under `from`, one of the person's earlier keys.
 * Keys are replaced online, where the keeper soon has the newest drafts.
 * `listed` is what the queue holds, so with nothing there it costs nothing.
 */
export async function dropOlder(store: Queue, from: KeptSealer, listed: ReadonlySet<string>) {
  const name = olderName(from);
  if (listed.has(name)) await store.queue.remove([name]);
}
