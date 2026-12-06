/**
 * Who wrote a draft's changes since its publication (#945), for **Discard
 * changes** to say whose changes go. Pure but for `open`, which reads one
 * draft.
 */

/** One draft as the walk reads it: its signer, the draft it is based on, and who a live session's draft says edited with them. */
export type DraftStep<Id extends string> = {
  authorId: string;
  basedOn: Id | null;
  /** `wikistow.live`'s `with`, on the saver's word (protocol section 5.5); empty outside a session. */
  with: readonly string[];
};

/** Who else wrote the drafts walked, and whether the walk reached the publication's draft. */
export type DraftWriters = { others: string[]; complete: boolean };

/** Drafts read before the walk stops as incomplete. */
export const WALK_LIMIT = 200;

/**
 * The people other than `me` who wrote a draft from `head` back to
 * `until`, the draft the publication was made from, not counting that one:
 * each one's signer, and those its `wikistow.live` names. A walk that reads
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
    found.add(step.authorId);
    for (const id of step.with) found.add(id);
    at = step.basedOn;
  }
  return result(true);
}
