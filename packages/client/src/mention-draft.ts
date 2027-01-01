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
 * A draft, and the text the box still has where that isn't the draft's:
 * what the person types before it is drawn again changes that (`box`), not
 * the draft. Each character of it is a mention's, or none's.
 */
export type WrittenDraft = { draft: MentionDraft; box: BoxText | null };
type Placed = MentionDraft['at'][number];
type BoxText = { text: string; of: readonly (Placed | null)[] };

export const written = (draft: MentionDraft): WrittenDraft => ({ draft, box: null });

/**
 * `written` after the box's text became `next`, with its cursor at `cursor`
 * there, and where the cursor is in the draft's own text. A mention acts as
 * one thing: taking away any of its name takes all of it, text put inside
 * it goes after it, and a name written over, as by the keyboard's
 * suggestion, is only the text that is there now. So the draft's text may
 * not be `next`, and the box is then to show the draft's.
 */
export function editDraft(
  { draft, box }: WrittenDraft,
  next: string,
  cursor: number | null,
): { written: WrittenDraft; cursor: number } {
  const drawn = boxOf(draft);
  let base = drawn;
  let change = changeIn(drawn.text, next, cursor);
  if (box) {
    // From what it had before the draft was drawn in it, when that is the lesser change.
    // None at all is no change from it: it has the draft by now.
    const before = changeIn(box.text, next, cursor);
    if (sizeOf(before) > 0 && sizeOf(before) < sizeOf(change)) [base, change] = [box, before];
  }
  const { from, to, added } = change;
  const over = added === '' ? [] : base.of.slice(from, to);
  const now: BoxText = {
    text: next,
    of: [
      ...base.of.slice(0, from),
      ...Array<null>(added.length).fill(null),
      ...base.of.slice(to),
    ].map((placed) => (over.includes(placed) ? null : placed)),
  };
  const whole = wholeNames(now, from + added.length);
  const same = whole.draft.text === next;
  return { written: { draft: whole.draft, box: same ? null : now }, cursor: whole.cursor };
}

/** The text of a box that shows `draft`. */
function boxOf({ text, at }: MentionDraft): BoxText {
  const of = Array.from<Placed | null>({ length: text.length }).fill(null);
  for (const placed of at) of.fill(placed, placed.start, placed.end);
  return { text, of };
}

type Change = { from: number; to: number; added: string };
const sizeOf = ({ from, to, added }: Change) => to - from + added.length;

/**
 * What of `text` became `next`: from `from` to `to`, `added` in its place.
 * All after the cursor is as it was, which tells which of two same letters
 * is the new one. Without a cursor that fits, whatever both start and end
 * with is taken as unchanged.
 */
function changeIn(text: string, next: string, cursor: number | null): Change {
  let tail = cursor === null ? -1 : next.length - cursor;
  if (tail < 0 || tail > text.length || !text.endsWith(next.slice(next.length - tail))) {
    const most = Math.min(text.length, next.length);
    let head = 0;
    while (head < most && text[head] === next[head]) head++;
    tail = 0;
    while (tail < most - head && text.at(-1 - tail) === next.at(-1 - tail)) tail++;
  }
  const [to, end] = [text.length - tail, next.length - tail];
  let from = 0;
  while (from < Math.min(to, end) && text[from] === next[from]) from++;
  return { from, to, added: next.slice(from, end) };
}

/** The draft in `box`: each name whole, with what is inside it after it, or gone. */
function wholeNames({ text, of }: BoxText, at: number): { draft: MentionDraft; cursor: number } {
  const placed: Placed[] = [];
  // Where the draft has each character of the box's text, or -1 for one of a name that goes.
  const put: number[] = [];
  let out = '';
  for (let i = 0; i < text.length;) {
    const name = of[i];
    if (!name) {
      put[i] = out.length;
      out += text[i++];
      continue;
    }
    const end = of.lastIndexOf(name) + 1;
    const own = of.slice(i, end).filter((each) => each === name).length;
    const start = out.length;
    if (own === name.end - name.start) {
      for (let j = i; j < end; j++) if (of[j] === name) out += text[j];
      placed.push({ start, end: out.length, mention: name.mention });
    }
    for (let j = i; j < end; j++) {
      if (of[j] === name) {
        put[j] = own === name.end - name.start ? out.length - 1 : -1;
      } else {
        put[j] = out.length;
        out += text[j];
      }
    }
    i = end;
  }
  let before = at - 1;
  while (before >= 0 && put[before] === -1) before--;
  return { draft: { text: out, at: placed }, cursor: before < 0 ? 0 : put[before]! + 1 };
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
