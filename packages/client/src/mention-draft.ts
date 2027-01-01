// A message with mentions in a box that holds only text (#1982), as the
// phone's: each is `@` and its name in the text, kept whole as one thing
// through whatever the box says its text became.
import { mentionQuery, type ChatMessage, type Mention } from './mentions.ts';

/** A message being written as text, and where in it each mention's name is, in order. */
export type MentionDraft = {
  text: string;
  at: readonly { start: number; end: number; mention: Mention }[];
};

export const EMPTY_DRAFT: MentionDraft = { text: '', at: [] };

/** `message` as a draft, each mention shown as `label` has it. */
export function draftOf(message: ChatMessage, label: (mention: Mention) => string): MentionDraft {
  let text = '';
  const at: MentionDraft['at'][number][] = [];
  for (const part of message) {
    const start = text.length;
    text += typeof part === 'string' ? part : label(part);
    if (typeof part !== 'string') at.push({ start, end: text.length, mention: part });
  }
  return { text, at };
}

/** A draft as the message it is. */
export function messageOfDraft({ text, at }: MentionDraft): ChatMessage {
  const message: (string | Mention)[] = [];
  let from = 0;
  for (const { start, end, mention } of at) {
    if (start > from) message.push(text.slice(from, start));
    message.push(mention);
    from = end;
  }
  if (from < text.length) message.push(text.slice(from));
  return message;
}

/**
 * `draft` after the box's text became `next`, and where the cursor then is.
 * A change that takes away or replaces any of a mention's name takes the
 * whole of it, as one Backspace does; text put inside a name goes after it.
 * So the draft's text may not be `next`: the box is to show the draft's.
 */
export function editDraft(
  draft: MentionDraft,
  next: string,
): { draft: MentionDraft; cursor: number } {
  const { text } = draft;
  // What changed is between what both start with and what both end with.
  const most = Math.min(text.length, next.length);
  let from = 0;
  while (from < most && text[from] === next[from]) from++;
  let same = 0;
  while (same < most - from && text.at(-1 - same) === next.at(-1 - same)) same++;
  let to = text.length - same;
  const added = next.slice(from, next.length - same);
  for (const { start, end } of draft.at) {
    // Only put in: after the name it is inside of.
    if (from === to && from > start && from < end) from = to = end;
    else if (from < to && from < end && to > start) {
      from = Math.min(from, start);
      to = Math.max(to, end);
    }
  }
  return spliced(draft, from, to, added);
}

/**
 * The name being typed after an `@` up to `cursor`, and where that is, as
 * `mentionQuery` has it on the cursor's own line: never a mention already chosen.
 */
export function typedInDraft(
  draft: MentionDraft,
  cursor: number,
): { from: number; to: number; query: string } | null {
  let { text } = draft;
  for (const { start, end } of draft.at) {
    text = text.slice(0, start) + '\ufffc'.repeat(end - start) + text.slice(end);
  }
  const line = cursor === 0 ? 0 : text.lastIndexOf('\n', cursor - 1) + 1;
  const found = mentionQuery(text.slice(line, cursor));
  return found && { from: line + found.at, to: cursor, query: found.query };
}

/** `draft` with `mention` chosen for the name typed from `from` to `to`, and a space after it. */
export function chooseInDraft(
  draft: MentionDraft,
  { from, to }: { from: number; to: number },
  mention: Mention,
  label: string,
): { draft: MentionDraft; cursor: number } {
  const spaced = /^\s/u.test(draft.text.slice(to));
  const { draft: put } = spliced(draft, from, to, spaced ? label : `${label} `);
  const end = from + label.length;
  const at = [...put.at, { start: from, end, mention }].sort((a, b) => a.start - b.start);
  return { draft: { ...put, at }, cursor: end + 1 };
}

// `draft` with its text from `from` to `to` replaced, which no mention is partly in.
function spliced(draft: MentionDraft, from: number, to: number, added: string) {
  const by = added.length - (to - from);
  return {
    draft: {
      text: draft.text.slice(0, from) + added + draft.text.slice(to),
      at: draft.at.flatMap((placed) => {
        if (placed.end <= from) return [placed];
        if (placed.start < to) return [];
        return [{ ...placed, start: placed.start + by, end: placed.end + by }];
      }),
    },
    cursor: from + added.length,
  };
}
