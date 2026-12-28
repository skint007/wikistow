// Daily notes (#1734): the page for a day, titled by it as `2026-12-27`, in
// the one folder the person chose (`DailyNotes`). What is worked out from a
// tree alone is here; it imports nothing that needs libsodium, as the phone
// loads it before that is ready (`apps/mobile/src/sodium.ts`).
// `operations/daily-notes.ts` finds or makes today's.
import type { DailyNotes } from './account-settings.ts';
import { splitFrontmatter } from './markdown/frontmatter.ts';
import type { TodaysNoteAsked } from './operations/daily-notes.ts';
import { shareCovering } from './sharing-model.ts';
import { formatDate } from './templates.ts';

/** The title of the note for the day `now` falls on where the person is. */
export const dayTitle = (now: Date): string => formatDate(now, 'YYYY-MM-DD');

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

// Counted in UTC, so a change to summer time never skips or repeats a day.
function utcDay(day: string): Date | null {
  const found = DAY.exec(day);
  if (!found) return null;
  const at = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === day ? at : null;
}

/** The day a page titled `title` is the note for, or null for any other title. */
export function dayOf(title: string | null): string | null {
  const day = title?.trim() ?? '';
  return utcDay(day) ? day : null;
}

/** The day `by` days after `day`, before it where negative. */
export function dayBeside(day: string, by: number): string {
  const at = utcDay(day);
  if (!at) throw new Error(`Not a day: ${day}`);
  at.setUTCDate(at.getUTCDate() + by);
  return at.toISOString().slice(0, 10);
}

type Listed = { parentId: string | null; title: string | null };

/** The pages right in `folderId`, the top of the space for null, that are the note for `day`. */
export const notesFor = <P extends Listed>(
  pages: readonly P[],
  folderId: string | null,
  day: string,
): P[] => pages.filter((page) => page.parentId === folderId && dayOf(page.title) === day);

/** What a daily note is beside: each list empty where there is none, and more than one for a day made twice. */
export type NotesBeside<P> = {
  day: string;
  /** The notes for the day before. */
  before: P[];
  /** The notes for the day after. */
  after: P[];
  /** Other notes for the same day, as two devices that were both offline make. */
  same: P[];
};

/** The notes beside page `pageId` of `spaceId`, or null if it isn't a daily note. */
export function notesBeside<P extends Listed & { id: string }>(
  pages: readonly P[],
  choice: Pick<DailyNotes, 'spaceId' | 'folderId'> | null,
  { spaceId, pageId }: { spaceId: string; pageId: string },
): NotesBeside<P> | null {
  if (choice?.spaceId !== spaceId) return null;
  const page = pages.find(({ id }) => id === pageId);
  const day = page && page.parentId === choice.folderId ? dayOf(page.title) : null;
  if (day === null) return null;
  const on = (each: string) => notesFor(pages, choice.folderId, each);
  return {
    day,
    before: on(dayBeside(day, -1)),
    after: on(dayBeside(day, 1)),
    same: on(day).filter(({ id }) => id !== pageId),
  };
}

/**
 * What to ask again with once the person answered a question that didn't
 * name its day, pressed at `now`: `answer` on top of what was asked, or, on
 * another day by then, that day's note, asked for afresh. Values filled in
 * keep their day, which the form they were typed in named.
 */
export const goOn = (
  asked: TodaysNoteAsked,
  now: Date,
  answer: TodaysNoteAsked['anyway'] = {},
): TodaysNoteAsked =>
  asked.asked || dayTitle(now) === dayTitle(asked.now)
    ? { ...asked, anyway: { ...asked.anyway, ...answer } }
    : { now };

type Role = 'reader' | 'editor' | 'owner';

/** Whether the person can add pages in `folderId`, the top of the space for null: by the share it is in, or the space. */
export function canAddPages(
  tree: {
    space: { role: Role } | null;
    shares: readonly { rootId: string | null; role: Role }[];
    folders: readonly { id: string; parentId: string | null }[];
  },
  folderId: string | null,
): boolean {
  const role = (shareCovering(tree, folderId) ?? tree.space)?.role;
  return role === 'editor' || role === 'owner';
}

/** The first words of a note under its properties, as one line, for telling two of a day apart. Empty for an empty one. */
export const firstWords = (markdown: string): string =>
  splitFrontmatter(markdown)
    .body.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_`~|]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
