/** A code fence's opening line: up to three spaces, then three or more backticks or tildes. */
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
/** A line that starts a block of its own: a list item, heading, quote or table row. */
const BLOCK = /^ {0,3}(?:[-*+] |\d{1,9}[.)] |#{1,6}(?: |$)|>|\|)/;
/** A thematic break, which `***` already is. */
const BREAK = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;

/**
 * A reply's text while it streams in, read as it will be once the rest
 * arrives (#879): emphasis (`*`, `**`), strikethrough (`~~`) or a code span
 * left open in its last paragraph is closed, and one just opened, with
 * nothing after it yet, is left out. Nothing changes inside a code fence
 * left open, which already reads as code to the end. Without this, `**Note`
 * would show its asterisks until the closing pair arrived, then jump to bold.
 * Only for the reply still arriving: a finished one reads as written.
 */
export function streamingMarkdown(text: string): string {
  const lines = text.split('\n');
  let fence: { char: string; length: number } | null = null;
  // Where the last paragraph starts: after a blank line or a fence, or at a block's first line.
  let start = 0;
  lines.forEach((line, index) => {
    const found = FENCE.exec(line);
    if (fence) {
      if (
        found &&
        found[1]![0] === fence.char &&
        found[1]!.length >= fence.length &&
        found[2]!.trim() === ''
      ) {
        fence = null;
        start = index + 1;
      }
      return;
    }
    // A backtick fence's info string can't hold a backtick.
    if (found && !(found[1]![0] === '`' && found[2]!.includes('`'))) {
      fence = { char: found[1]![0]!, length: found[1]!.length };
      start = index + 1;
    } else if (line.trim() === '') start = index + 1;
    else if (BLOCK.test(line)) start = index;
  });
  if (fence) return text;

  const before = lines.slice(0, start).join('\n');
  const last = lines.slice(start).join('\n');
  if (BREAK.test(last)) return text;
  const closed = closeInline(last);
  if (closed === last) return text;
  return start === 0 ? closed : `${before}\n${closed}`;
}

const space = (char: string | undefined) => char !== undefined && /\s/.test(char);

/** The paragraph with its open marks closed, innermost first, or its dangling opener dropped. */
function closeInline(paragraph: string): string {
  // Each open mark and where it starts.
  const open: { mark: string; at: number }[] = [];
  let i = 0;
  while (i < paragraph.length) {
    const char = paragraph[i]!;
    if (char === '\\') {
      i += 2;
      continue;
    }
    let run = 1;
    while (paragraph[i + run] === char) run++;
    if (char === '`') {
      // A code span runs to the next run of exactly as many backticks; inside it nothing is a mark.
      let close = -1;
      for (let j = i + run; j < paragraph.length;) {
        if (paragraph[j] !== '`') {
          j++;
          continue;
        }
        let other = 1;
        while (paragraph[j + other] === '`') other++;
        if (other === run) {
          close = j;
          break;
        }
        j += other;
      }
      if (close === -1) {
        open.push({ mark: '`'.repeat(run), at: i });
        break;
      }
      i = close + run;
      continue;
    }
    // `*`, `**` and `***` runs, and `~~` (a lone `~` is too often "about" to close).
    if (char === '*' || (char === '~' && run === 2)) {
      const marks = char === '~' ? ['~~'] : ['*', '**'];
      // Closes only after a word, opens only before one (or at the end, where its word is yet to come).
      const canClose = i > 0 && !space(paragraph[i - 1]);
      const canOpen = !space(paragraph[i + run]);
      let left = run;
      while (canClose && left > 0) {
        const index = open.findLastIndex((item) => marks.includes(item.mark));
        if (index === -1 || open[index]!.mark.length > left) break;
        left -= open[index]!.mark.length;
        open.length = index;
      }
      if (canOpen && left > 0) {
        const at = i + run - left;
        if (left >= 2) open.push({ mark: char.repeat(2), at });
        if (left % 2 === 1) open.push({ mark: char, at: at + left - 1 });
      }
      i += run;
      continue;
    }
    i += run;
  }
  if (open.length === 0) return paragraph;

  const body = paragraph.trimEnd();
  // An opener with nothing after it yet: leave it out until its text arrives.
  const lastOpen = open.at(-1)!;
  if (lastOpen.at + lastOpen.mark.length >= body.length) {
    return closeInline(paragraph.slice(0, lastOpen.at));
  }
  const closers = open
    .map((item) => item.mark)
    .reverse()
    .join('');
  return body + closers + paragraph.slice(body.length);
}
