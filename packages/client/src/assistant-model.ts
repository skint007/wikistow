// What the assistant's chats show, worked out the same way on the web and
// the phone (#1274): an edit as a line diff, each tool call's answer and
// activity, and a failure's code with the provider's own words. Each app
// says them in its own catalog's words.
import { z } from 'zod';
import type { AiFailure, AiFailureCode, AiMessage } from './ai.ts';

const Fields = z.record(z.string(), z.unknown());

/** A line of a diff: kept, taken out, or put in. */
export type DiffLine = { kind: 'same' | 'removed' | 'added'; text: string };

/** Longest texts, in lines, diffed line by line; past that a diff shows the new text whole. */
const MAX_DIFF_LINES = 2000;

/**
 * `before` and `after` line by line, as the fewest lines removed and added
 * (a longest common subsequence). Null when either is too long to diff.
 */
export function lineDiff(before: string, after: string): DiffLine[] | null {
  const a = before.split('\n');
  const b = after.split('\n');
  if (a.length > MAX_DIFF_LINES || b.length > MAX_DIFF_LINES) return null;
  // At i * width + j: the longest common run of a[i..] and b[j..].
  const width = b.length + 1;
  const common = new Uint16Array((a.length + 1) * width);
  const at = (i: number, j: number) => common[i * width + j] ?? 0;
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      common[i * width + j] =
        a[i] === b[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      out.push({ kind: 'same', text: a[i] ?? '' });
      i++;
      j++;
    } else if (j < b.length && (i === a.length || at(i, j + 1) >= at(i + 1, j))) {
      out.push({ kind: 'added', text: b[j++] ?? '' });
    } else {
      out.push({ kind: 'removed', text: a[i++] ?? '' });
    }
  }
  return out;
}

/** A diff with long runs of unchanged lines folded to a few around each change. */
export function foldDiff(
  lines: readonly DiffLine[],
  around = 2,
): (DiffLine | { kind: 'fold'; count: number })[] {
  const near = lines.map((_, index) =>
    lines
      .slice(Math.max(0, index - around), index + around + 1)
      .some((line) => line.kind !== 'same'),
  );
  const out: (DiffLine | { kind: 'fold'; count: number })[] = [];
  lines.forEach((line, index) => {
    if (near[index]) out.push(line);
    else {
      const last = out.at(-1);
      if (last?.kind === 'fold') last.count++;
      else out.push({ kind: 'fold', count: 1 });
    }
  });
  return out;
}

/** The tools whose activity line the catalogs have, under `chat.tool`. */
export const ACTIVITY_TOOLS = [
  'list_places',
  'list_pages',
  'search',
  'read_page',
  'propose_new_page',
  'propose_page_edit',
  'propose_new_folder',
  'propose_move',
  'list_files',
  'read_file',
  'write_file',
  'delete_file',
  'build_plugin',
  'preview_version',
  'read_preview',
  'write_sample_page',
  'run_command',
  'sdk_reference',
] as const;

export type ActivityTool = (typeof ACTIVITY_TOOLS)[number];
const TOOLS = new Set<string>(ACTIVITY_TOOLS);

/**
 * What a tool call did, as a catalog key and its values, for the chat's
 * activity lines: `tool` under `chat.tool`, or `unnamed` under
 * `chat.toolUnnamed` when what it names wasn't given. Null for a tool the
 * catalogs don't know, which shows its name.
 */
export function toolActivityOf(
  name: string,
  input: unknown,
): {
  tool: ActivityTool;
  unnamed: boolean;
  values: { query: string; title: string; name: string; path: string; command: string };
} | null {
  if (!TOOLS.has(name)) return null;
  const tool = name as ActivityTool;
  const fields = Fields.safeParse(input).data;
  const field = (key: string) => {
    const value = fields?.[key];
    return typeof value === 'string' ? value : null;
  };
  const values = {
    query: field('query') ?? '',
    title: field('title') ?? '',
    name: field('name') ?? '',
    path: field('path') ?? '',
    command: field('command') ?? '',
  };
  switch (tool) {
    case 'read_file':
    case 'write_file':
    case 'delete_file':
      // An empty path is shown as given, as a missing one isn't.
      return { tool, unnamed: field('path') === null, values };
    case 'run_command':
      return { tool, unnamed: field('command') === null, values };
    default:
      return { tool, unnamed: false, values };
  }
}

/** Each tool call in the conversation with its answer, once it came: by call ID. */
export function toolResults(messages: readonly AiMessage[]) {
  const results = new Map<string, { output: string; isError: boolean }>();
  for (const message of messages) {
    if (message.role !== 'tool') continue;
    for (const result of message.results) results.set(result.callId, result);
  }
  return results;
}

/** The provider's own words, which `aiFailureMessage` puts at the end of a message. */
const SAID = / The provider said: “([\s\S]*)”$/;

/** The failures whose message ends with the provider's own words, as `aiFailureMessage` writes them. */
const SAYS_DETAIL = new Set<AiFailureCode>([
  'model-unknown',
  'rate-limited',
  'unavailable',
  'failed',
]);

/**
 * The provider's own words to show after a failure's text, untranslated,
 * for a failure that gives them (`detail`), or null.
 */
export const failureDetail = (code: AiFailureCode, detail?: string): string | null =>
  detail && SAYS_DETAIL.has(code) ? detail : null;

/** `failureDetail` of a failure a session reported, its detail read back from its message. */
export const sessionFailureDetail = (failure: AiFailure): string | null =>
  failureDetail(failure.code, SAID.exec(failure.message)?.[1]);
