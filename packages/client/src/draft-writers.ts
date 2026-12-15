/**
 * Who wrote a draft's changes since its publication (#945), for **Discard
 * changes** to say whose changes go. Pure but for `open`, which reads one
 * draft.
 */
import { LINKS_NAMESPACE, LinkTable, linkTableOf } from './link-table.ts';
import type { PagePayload } from './payload.ts';

/** One draft as the walk reads it: its signer, the draft it is based on, and who a live session's draft says edited with them. */
export type DraftStep<Id extends string> = {
  authorId: string;
  basedOn: Id | null;
  /** `wikistow.live`'s `with`, on the saver's word (protocol section 5.5); empty outside a session. */
  with: readonly string[];
  /**
   * It holds what the publication does (`readsAsPublished`), as an earlier
   * discard leaves it: no change from before it is in the draft now.
   */
  asPublished: boolean;
};

/**
 * Parts of a payload a save works out or carries for itself, compared
 * apart if at all: the link table is worked out afresh for each audience,
 * so only the pages its links go to count (`sameLinks`).
 */
const WORKED_OUT = new Set([
  'wikistow.live',
  'wikistow.links',
  'wikistow.overlaps',
  'wikistow.change',
]);

/**
 * What sealing a file again for the draft changes in its reference, as a
 * restore does (`resealAll`): its key, the encrypted blob's hash, and a
 * plaintext hash it may add. Its `size`, the plaintext's, stays. Compared
 * apart: `plainHash` where both have one.
 */
const RESEALED = new Set(['key', 'blobHash', 'plainHash']);

/** `value` as JSON with every object's keys in order, so two saves' key orders compare alike. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, inner: unknown) =>
    inner && typeof inner === 'object' && !Array.isArray(inner)
      ? Object.fromEntries(
          Object.entries(inner as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : inner,
  );

/** What a draft or publication holds, as far as `readsAsPublished` compares it. */
export type Compared = {
  title: string;
  markdown: string;
  attachments: readonly ({ id: string; plainHash?: string | undefined } & Record<
    string,
    unknown
  >)[];
  extensions: Record<string, unknown>;
};

/**
 * Whether `draft` holds what `published` does: its title, text, files
 * (each by everything but what sealing it again for the draft changes, so
 * a new name or file type under the same ID counts), where its links go, and every other
 * extension but those a save works out for itself. The two link tables
 * must name the same pages by the same keys, both ways, and one this app
 * can't read counts as a change: a link pointed elsewhere, or left for
 * readers to find by title, may be someone's change. A restore that wrote a link's newer title doesn't
 * count as the publication, so a walk goes on past it and may name more
 * people, never fewer.
 */
export function readsAsPublished(draft: Compared, published: Compared): boolean {
  const extensions = (payload: Compared) =>
    canonical(
      Object.fromEntries(
        Object.entries(payload.extensions).filter(([key]) => !WORKED_OUT.has(key)),
      ),
    );
  const files = (payload: Compared) =>
    canonical(
      payload.attachments
        .map((ref) => Object.fromEntries(Object.entries(ref).filter(([key]) => !RESEALED.has(key))))
        .sort((a, b) => (String(a['id']) < String(b['id']) ? -1 : 1)),
    );
  // The same file's plaintext hash, where both have one: a restore keeps it, scoped to the page.
  const plain = new Map(published.attachments.map((ref) => [ref.id, ref.plainHash]));
  const sameBytes = draft.attachments.every((ref) => {
    const theirs = plain.get(ref.id);
    return ref.plainHash === undefined || theirs === undefined || ref.plainHash === theirs;
  });
  // Key → page, or null for a table this app can't read.
  const tableOf = ({ extensions }: Compared) => {
    const raw = extensions[LINKS_NAMESPACE];
    if (raw !== undefined && !LinkTable.safeParse(raw).success) return null;
    return linkTableOf({ extensions } as Pick<PagePayload, 'extensions'>);
  };
  const drafted = tableOf(draft);
  const readers = tableOf(published);
  const sameLinks =
    drafted !== null &&
    readers !== null &&
    drafted.size === readers.size &&
    [...drafted].every(([key, pageId]) => readers.get(key) === pageId);
  return (
    draft.title === published.title &&
    draft.markdown === published.markdown &&
    files(draft) === files(published) &&
    sameBytes &&
    extensions(draft) === extensions(published) &&
    sameLinks
  );
}

/** Who else wrote the drafts walked, and whether the walk reached the publication's draft. */
export type DraftWriters = { others: string[]; complete: boolean };

/**
 * Drafts read before the walk stops as incomplete: few enough that, read
 * one by one, they leave the account's revision requests a minute (120)
 * room for the restore itself.
 */
export const WALK_LIMIT = 50;

/**
 * The people other than `me` who wrote a draft from `head` back to
 * `until`, the draft the publication was made from, not counting that one:
 * each one's signer, and those its `wikistow.live` names. It stops at a
 * draft that reads as the publication (`asPublished`), not counting it, as
 * what came before was undone there. A walk that reads
 * `limit` drafts without getting there, or can't read one, is incomplete,
 * and lists who it found. One whose drafts end before `until` (a page whose
 * publication came from no draft of its chain) has read them all.
 */
export async function draftWriters<Id extends string>({
  head,
  until,
  me,
  open,
  limit = WALK_LIMIT,
}: {
  head: Id;
  until: Id | null;
  me: string;
  open: (revisionId: Id) => Promise<DraftStep<Id>>;
  limit?: number;
}): Promise<DraftWriters> {
  const found = new Set<string>();
  const walked = new Set<Id>();
  const result = (complete: boolean): DraftWriters => {
    found.delete(me);
    return { others: [...found].sort(), complete };
  };
  let at: Id | null = head;
  while (at !== null && at !== until) {
    // A loop in the chain is a server's doing: what was read so far is all there is.
    if (walked.has(at) || walked.size >= limit) return result(false);
    walked.add(at);
    let step: DraftStep<Id>;
    try {
      step = await open(at);
    } catch {
      return result(false);
    }
    if (step.asPublished) break;
    found.add(step.authorId);
    for (const id of step.with) found.add(id);
    at = step.basedOn;
  }
  return result(true);
}
