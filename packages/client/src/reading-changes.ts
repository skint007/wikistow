// Changes made while reading a page (#212): a task ticked, or a value a
// plugin block sets in the frontmatter. Each shows at once, and joins the
// page's queue; once changes pause, the queue is saved as one draft and
// published together, so ticking a whole list makes one version. Only an
// editor who can publish makes them, on the latest publication, while the
// draft has no changes of its own: a publish never takes anyone's draft
// edits with it. The web's page and the phone's reader both make them
// (`packages/ui/src/page/reading-changes.tsx`, `apps/mobile`); who may make
// them, and what the page says of them, is each app's own, in its words.
//
// Each change says what to set, never what to toggle, so applying one
// again changes nothing more. It is applied to the newest text as a
// targeted edit, one character for a task (`setTask`) and one value for a
// property (`setPageProperty`), so changes made meanwhile are never
// overwritten. One that no longer applies is left out, and the page says why.

import { ApiError } from './api/client.ts';
import { summarizeChange, withoutChange, withoutLiveState, type ChangeSummary } from './change.ts';
import { splitFrontmatter } from './markdown/frontmatter.ts';
import { propertyKeyFor, setPageProperty, type PropertyValue } from './markdown/properties.ts';
import {
  marksIgnored,
  setTask,
  taskIndex,
  tasksWithLine,
  type TaskChange,
  type TaskItem,
} from './markdown/tasks.ts';
import type { RevisionId } from '@wikistow/contracts';
import type { OfflineQueue, QueueEntry } from './operations/queue.ts';
import type { PageRef } from './operations/pages.ts';
import { paced, type Pace, type Paced } from './paced.ts';

// What the phone's reader reads a tick by, and says it changed, beside the rest.
export { summarizeChange } from './change.ts';
export { forgetTaskItems, taskAt, taskIndex } from './markdown/tasks.ts';
import type { PageHeads, View, Viewer } from './page-view.ts';
import { revisePayload, type OpenedPayload, type PagePayload } from './payload.ts';
import type { Region } from './regions.ts';

/** What the changes say in the app's own words, read when said: the app's language may change meanwhile. */
export type ReadingWords = {
  /** Why the property `key` couldn't be set, for `reason`. */
  cantChange: (key: string, reason: string) => string;
  /** Why a flush stopped: the page has no draft to make them in. */
  noDraft: () => string;
};

/** English, where an app gives no words of its own. */
export const ENGLISH: ReadingWords = {
  cantChange: (key, reason) => `${key} couldn’t be changed: ${reason}`,
  noDraft: () => 'This page has no draft to change.',
};

/** A change made while reading: a task ticked or not, or a property set. */
export type ReadingChange =
  | ({ kind: 'task' } & TaskChange)
  | { kind: 'property'; key: string; value: PropertyValue };

/**
 * What a change was made on, as the page showed it at the click (#700): the
 * version of the page's draft waiting on this device, null for none, and
 * the publication. On the device, a change made on another is left out.
 */
export type MadeOn = { version: number | null; publishedOn: string };

/**
 * `change` as made in `shown`, the page as the person saw it: a tick keeps
 * that text, and whether more than one task had its line there (#703).
 * They're counted in `read`, the text `shown` is made from by the changes
 * queued, which has the same tasks, as ticks and properties move none
 * between lines, and which is parsed once however many ticks are made.
 * A tick that already says what it was made in keeps that: one made on
 * the body as it showed while a newer text was read (#728).
 */
export function madeIn(change: ReadingChange, shown: string, read: string): ReadingChange {
  if (change.kind !== 'task' || change.madeIn !== undefined) return change;
  const repeated = tasksWithLine(read, change.line) > 1;
  return { ...change, madeIn: { markdown: shown, repeated } };
}

/** A change left out, as it no longer applies, and why. */
export type Dropped = { change: ReadingChange; reason: string };

/**
 * `change` left out for `reason` (this app's own words as a function, read
 * when said): a tick without the text it was made in
 * (`madeIn`), as what a flush left out is kept to be said after the page
 * is left, and the page's whole text mustn't stay with it.
 */
export function leftOut(change: ReadingChange, reason: string | (() => string)): Dropped {
  let kept = change;
  if (change.kind === 'task' && change.madeIn !== undefined) {
    const { madeIn: _, ...rest } = change;
    kept = rest;
  }
  if (typeof reason === 'string') return { change: kept, reason };
  // This app's own reason, said in the language shown whenever it's read.
  return {
    change: kept,
    get reason() {
      return reason();
    },
  };
}

/**
 * Who may make changes while reading, or why not: `hint` says it beside a
 * checkbox that can't be ticked, and is null where nothing needs saying.
 */
export type ReadingRights = { allowed: true } | { allowed: false; hint: string | null };

/** Why a change can't be made while reading, each said in the app's words (`readingRights`). */
export type RightsHint =
  | 'copy'
  | 'older'
  | 'pinned'
  | 'cantPublish'
  | 'publicLink'
  | 'draftChanges'
  | 'draftRestored';

/**
 * Whether `viewer` may change the page while reading the version
 * `revision` of `view`: an editor who can publish, on the latest
 * publication of a page with a draft, while the draft has no changes
 * (`draftChanges`, even where a discard left it as the publication), and
 * the page has no public link (`publicLink`, null until that's
 * known). A version its address names (`?rev=`, `pinned`) isn't the latest
 * even when it is now, as it stays that one once a tick publishes. Each
 * publish ends a public page's copy, which Publish asks about first (ADR
 * 0005), so a tick there would end it without asking. Readers are told
 * nothing, as nothing would let them. A tick publishes: `offline` it waits
 * on this device, as an offline draft and its publish, and while another
 * change made offline waits it waits, as the app's `available` says
 * (ADR 0009, decisions 7 and 8; #695). Each hint is `hint`'s, read in the
 * app's language each time it's said.
 */
export function readingRights({
  viewer,
  heads,
  view,
  revision,
  pinned = false,
  publicLink,
  offline = false,
  available,
  hint,
}: {
  viewer: Viewer;
  heads: Pick<PageHeads, 'draftHead' | 'publishedHead' | 'draftChanges' | 'draftRestored'>;
  view: View;
  revision: string;
  pinned?: boolean;
  publicLink: boolean | null;
  offline?: boolean;
  /** Whether a tick can be made now, with what's waiting on the device and offline or not. */
  available: ReadingRights;
  hint: (key: RightsHint) => string;
}): ReadingRights {
  if (view !== 'published' || viewer.role === 'reader') return { allowed: false, hint: null };
  if (!available.allowed) return available;
  const hinted = (key: RightsHint): ReadingRights => ({
    allowed: false,
    get hint() {
      return hint(key);
    },
  });
  if (heads.draftHead === null) return hinted('copy');
  if (revision !== heads.publishedHead) return hinted('older');
  if (pinned) return hinted('pinned');
  if (!viewer.canPublish) return hinted('cantPublish');
  // Offline, links not known are checked as the publish is sent, as a publish waiting is (#331).
  if (publicLink === null && !offline) return { allowed: false, hint: null };
  if (publicLink) return hinted('publicLink');
  // Refused on `draftChanges` alone, as a tick would publish the whole
  // draft; `draftRestored` only says why without claiming changes the page
  // no longer shows after a discard (#978).
  if (heads.draftChanges) return hinted(heads.draftRestored ? 'draftRestored' : 'draftChanges');
  return { allowed: true };
}

/**
 * `markdown` with `change` made, or why it can't be. A property is the
 * key exactly as written, else the first whose name matches it as a
 * reference's does, else a new key (`propertyKeyFor`).
 */
export function applyChange(
  markdown: string,
  change: ReadingChange,
  /** Its task items, as `setTask` takes them. */
  items?: () => ReadonlyMap<number, TaskItem>,
  words: ReadingWords = ENGLISH,
): { ok: true; markdown: string } | { ok: false; reason: string } {
  if (change.kind === 'task') return setTask(markdown, change, items);
  const key = propertyKeyFor(splitFrontmatter(markdown).frontmatter, change.key);
  const edit = setPageProperty(markdown, key, change.value);
  return edit.ok
    ? edit
    : {
        ok: false,
        // Said in the language shown whenever it's read: a change left out is told later.
        get reason() {
          return words.cantChange(change.key, edit.reason);
        },
      };
}

const BOX_MARKS = new Set([' ', 'x', 'X']);

/**
 * The bodies a page showed on this device as this person's changes were
 * made in it, since a text not of their making came (#728). A body drawn
 * from one of them has the tasks of the text shown, where it has them, as
 * ticks and properties move no task in the body; another, though it
 * differs only in what is ticked, may have two same-named tasks swapped.
 * A flush of this person's changes keeps them: the text it published is
 * one of them. Each is kept as where its boxes differ from the first, so
 * however many are kept, they hold no page text but that one.
 */
export class ShownBodies {
  #first: string | null = null;
  #shown = new Set<string>();
  // The text read last, and what of it was made since: only changes queued after those are made again.
  #read: string | null = null;
  #made: readonly ReadingChange[] = [];
  #markdown = '';
  #parsed = '';

  /** The page shows `read` with `changes` made: each body on the way is kept. */
  see(read: string, changes: readonly ReadingChange[]) {
    if (read !== this.#read) {
      const body = splitFrontmatter(read).body;
      const key = this.#key(body);
      if (key === null || !this.#shown.has(key)) {
        this.#first = body;
        this.#shown = new Set(['']);
      }
      this.#read = read;
      this.#made = [];
    }
    const more =
      changes.length >= this.#made.length &&
      this.#made.every((change, at) => change === changes[at]);
    if (!more || this.#made.length === 0) {
      this.#made = [];
      this.#markdown = read;
      this.#parsed = read;
    }
    for (const change of changes.slice(this.#made.length)) {
      const made = applyChange(this.#markdown, change, () => taskIndex(this.#parsed));
      if (!made.ok) continue;
      this.#markdown = made.markdown;
      if (change.kind === 'property') this.#parsed = made.markdown;
      else {
        const key = this.#key(splitFrontmatter(made.markdown).body);
        if (key !== null) this.#shown.add(key);
      }
    }
    this.#made = changes;
  }

  /** Whether the page showed `body` as this person's changes were made. */
  has(body: string): boolean {
    const key = this.#key(body);
    return key !== null && this.#shown.has(key);
  }

  /** Where `body`'s boxes differ from the first body's, or null where more than boxes do. */
  #key(body: string): string | null {
    const first = this.#first;
    if (first === null || first.length !== body.length) return null;
    if (first === body) return '';
    let key = '';
    for (let at = 0; at < body.length; at++) {
      const was = first[at]!;
      const is = body[at]!;
      if (was === is) continue;
      if (!BOX_MARKS.has(was) || !BOX_MARKS.has(is)) return null;
      key += `${at}${is},`;
    }
    return key;
  }
}

/** `markdown` with each of `changes` made, in order, and those that no longer apply. */
export function applyChanges(
  markdown: string,
  changes: readonly ReadingChange[],
  words: ReadingWords = ENGLISH,
): { markdown: string; dropped: Dropped[] } {
  const dropped: Dropped[] = [];
  // Ticks move no block, so the task items found in the text before them
  // hold after them, the page parsed once; a property changed moves them.
  let parsed = markdown;
  const items = () => taskIndex(parsed);
  for (const change of changes) {
    const made = applyChange(markdown, change, items, words);
    if (!made.ok) dropped.push(leftOut(change, () => made.reason));
    else {
      markdown = made.markdown;
      if (change.kind === 'property') parsed = markdown;
    }
  }
  return { markdown, dropped };
}

/**
 * Whether `after` is `before` with only tasks ticked or unticked: an
 * offline draft made of what was ticked while reading, which more ticks
 * may go into and publish, as it holds nothing the person typed (#695).
 */
export function onlyTicked(before: PagePayload, after: PagePayload): boolean {
  const plain = (payload: PagePayload) => {
    const kept = withoutLiveState(withoutChange(payload));
    return JSON.stringify({ ...kept, markdown: marksIgnored(kept.markdown) });
  };
  return plain(before) === plain(after);
}

/**
 * Whether `after`, made from `before` by ticks alone, is `before` as it
 * was: each box as `before` has it, though one written `[X]` and ticked
 * again comes back as `[x]` (#700), and nothing else changed. Compared
 * as text, never parsed: a tick changes only a box's mark.
 */
export function tickedBack(before: PagePayload, after: PagePayload): boolean {
  const rest = (payload: PagePayload) =>
    JSON.stringify({ ...withoutLiveState(withoutChange(payload)), markdown: '' });
  return sameTicks(before.markdown, after.markdown) && rest(before) === rest(after);
}

/** Whether `after`, made from `before` by ticks alone, has every box as `before` has it. */
function sameTicks(before: string, after: string): boolean {
  if (before.length !== after.length) return false;
  for (let i = 0; i < before.length; i++) {
    const was = before[i];
    const is = after[i];
    if (was !== is && !((was === 'X' && is === 'x') || (was === 'x' && is === 'X'))) return false;
  }
  return true;
}

/**
 * Whether `after` is `before` with only tasks' boxes ticked or unticked:
 * the same length, and every character that differs one of `before`'s
 * task boxes (`taskIndex`, parsed once for each text). A reader drawn from
 * `before` shows `after` by its boxes alone.
 */
export function onlyBoxesDiffer(before: string, after: string): boolean {
  if (before.length !== after.length) return false;
  if (before === after) return true;
  let marks: Set<number> | null = null;
  for (let at = 0; at < before.length; at++) {
    if (before[at] === after[at]) continue;
    if (!BOX_MARKS.has(before[at]!) || !BOX_MARKS.has(after[at]!)) return false;
    marks ??= new Set([...taskIndex(before).values()].map((item) => item.mark));
    if (!marks.has(at)) return false;
  }
  return true;
}

/** What a flush needs of the page, so it can be tried without a server. */
export type FlushOperations = {
  /** The page's heads as they are now. */
  heads: () => Promise<Pick<PageHeads, 'draftHead' | 'publishedHead' | 'draftChanges'>>;
  /** The Markdown of the draft `revisionId`. */
  openDraft: (revisionId: string) => Promise<string>;
  /** Save `markdown` as the draft on top of `basedOn`, opened before; the revision written. */
  saveDraft: (basedOn: string, markdown: string) => Promise<string>;
  /**
   * Publish the draft `expected.draftHead`, saying what it changed
   * (`change`), if the page's heads are still `expected`; the revision written.
   */
  publish: (
    expected: { draftHead: string; publishedHead: string | null },
    change: ChangeSummary,
  ) => Promise<string>;
  /** Whether the page has a public link now, looked up afresh. */
  publicLink: () => Promise<boolean>;
};

/**
 * How a flush went: `published` as one version; saved `in-draft` only, as
 * the draft had changes of its own or someone published meanwhile; or
 * `unchanged`, the page already as asked, or every change left out.
 */
export type Flushed = {
  /** `on-device`: saved on this device as the page's draft, with its publish waiting (#695). */
  outcome: 'published' | 'in-draft' | 'unchanged' | 'on-device';
  dropped: Dropped[];
  /** Left in the draft as the page had a public link by then, which a publish would end. */
  publicLink?: true;
};

/** How many times a flush starts again when someone saved the draft meanwhile. */
export const FLUSH_TRIES = 3;

const stale = (error: unknown) => error instanceof ApiError && error.code === 'stale-head';

/**
 * Save `changes` in the page's draft, and publish it if the draft had no
 * changes of its own: the heads loaded afresh, the draft opened, each
 * change made in its Markdown, and the result saved on top of it. If
 * someone saved meanwhile, it all starts again from the top, up to
 * `FLUSH_TRIES` times. The draft is published only if it was the
 * publication when loaded, and only if neither head moved since
 * (`expected`), and the page has no public link by then, which the
 * publish would end without asking; otherwise the changes stay in the
 * draft. The publication says what the flush changed (`summarizeChange`),
 * so history can label it (ADR 0008). A draft already as asked but with changes of its own, as one
 * a flush saved and then failed to publish leaves it, isn't known to be
 * published: the changes are said to be in the draft.
 */
export async function flushChanges(
  operations: FlushOperations,
  changes: readonly ReadingChange[],
  words: ReadingWords = ENGLISH,
): Promise<Flushed> {
  for (let tries = 1; ; tries++) {
    const heads = await operations.heads();
    if (heads.draftHead === null) throw new Error(words.noDraft());
    const before = await operations.openDraft(heads.draftHead);
    const { markdown, dropped } = applyChanges(before, changes, words);
    // Told by text only where ticks alone made it: a property set to `x` from `X` is a change.
    const ticks = changes.every((change) => change.kind === 'task');
    if (markdown === before || (ticks && sameTicks(before, markdown))) {
      const kept = dropped.length < changes.length;
      return { outcome: heads.draftChanges && kept ? 'in-draft' : 'unchanged', dropped };
    }
    let saved: string;
    try {
      saved = await operations.saveDraft(heads.draftHead, markdown);
    } catch (error) {
      if (stale(error) && tries < FLUSH_TRIES) continue;
      throw error;
    }
    if (heads.draftChanges) return { outcome: 'in-draft', dropped };
    // A link made since the page was shown: publishing would end its copy without asking.
    if (await operations.publicLink()) return { outcome: 'in-draft', dropped, publicLink: true };
    try {
      await operations.publish(
        { draftHead: saved, publishedHead: heads.publishedHead },
        summarizeChange(before, markdown),
      );
      return { outcome: 'published', dropped };
    } catch (error) {
      if (stale(error)) return { outcome: 'in-draft', dropped };
      throw error;
    }
  }
}

/**
 * A session's flushes under way. `flushing` has each page's last one, by
 * page: a page's next flush starts once it has settled, even from another
 * queue, as one made on returning to the page while the one left behind
 * still saves. `leaving` has those started as pages were left, each until
 * every batch it chains, the ones that start only once the one before has
 * settled, is done.
 */
type Underway = { flushing: Map<string, Promise<unknown>>; leaving: Set<Promise<unknown>> };

// By session, each only while it has any: one that never gets an answer
// outlives its session, and holds up nothing of the next one's (#1654).
const underway = new Map<object, Underway>();

function underwayIn(session: object): Underway {
  let own = underway.get(session);
  if (!own) underway.set(session, (own = { flushing: new Map(), leaving: new Set() }));
  return own;
}

/** Forgets `session` once nothing of it runs. */
function settledIn(session: object, own: Underway) {
  if (own.flushing.size === 0 && own.leaving.size === 0 && underway.get(session) === own) {
    underway.delete(session);
  }
}

/**
 * The page's flushes under way in `session`, from any queue, settled once
 * all are: as one the queue left behind still saves when the person turns
 * to the draft. Undefined while none runs.
 */
export const pageFlushing = (session: object, pageId: string): Promise<unknown> | undefined =>
  underway.get(session)?.flushing.get(pageId);

/** `work`, a queue's flush as its page is left, held among those `flushesUnderway` waits for until it settles. */
export function holding<T>(session: object, work: Promise<T>): Promise<T> {
  const own = underwayIn(session);
  own.leaving.add(work);
  const done = () => {
    own.leaving.delete(work);
    settledIn(session, own);
  };
  work.then(done, done);
  return work;
}

/**
 * Every page's flushes under way in `session`, settled once none is, or
 * null while none runs: locking the vault waits for them, the pages left
 * included, whose own guards went with them. A batch a flush chains behind
 * itself counts, as do flushes started meanwhile. Without a session, every
 * one's, as closing the app asks.
 */
export function flushesUnderway(session?: object): Promise<void> | null {
  const now = () => {
    const own = session ? underway.get(session) : undefined;
    const all = session ? (own ? [own] : []) : [...underway.values()];
    return all.flatMap(({ flushing, leaving }) => [...flushing.values(), ...leaving]);
  };
  const first = now();
  if (first.length === 0) return null;
  return (async () => {
    for (let all = first; all.length > 0; all = now()) await Promise.allSettled(all);
  })();
}

/** `flush` run after the page's flushes before it in `session` have settled. */
export function inTurn<T>(session: object, pageId: string, flush: () => Promise<T>): Promise<T> {
  const own = underwayIn(session);
  const run = (own.flushing.get(pageId) ?? Promise.resolve()).then(flush);
  const settled = run.then(
    () => {},
    () => {},
  );
  own.flushing.set(pageId, settled);
  void settled.then(() => {
    if (own.flushing.get(pageId) === settled) own.flushing.delete(pageId);
    settledIn(session, own);
  });
  return run;
}

/** A change in the queue, with an id of its own so a flush takes out just those it saved. */
export type Queued = { id: number; change: ReadingChange; on: MadeOn | null };

/**
 * A page's queue: the changes waiting, those being saved among them;
 * whether a flush is running; how the last one went, until the next is
 * done; why the last failed, until another starts; and how a flush made
 * before this visit went (`told`), until one of this visit starts.
 */
export type ReadingState = {
  changes: readonly Queued[];
  saving: boolean;
  last: Flushed | null;
  error: unknown;
  before: Told | null;
};

/**
 * One page's changes made while reading, and when they're saved: about
 * three seconds after the last one, and at most fifteen after the first
 * waiting, as autosave paces a draft's; at once with `flush()`, as the
 * person leaves. One flush runs at a time (`paced`), with the changes
 * waiting when it starts; those made during it wait for their own timer,
 * and follow it at once if that runs out first. A change stays in
 * the queue, and so on the page, until its flush is done, `flush` there
 * including showing the new version; if it fails, they stay, and the next
 * change or flush tries them again.
 */
export class ReadingQueue {
  #state: ReadingState = { changes: [], saving: false, last: null, error: null, before: null };
  #next = 0;
  /** The changes the flush under way took, by id. */
  #taking: ReadonlySet<number> = new Set();
  /** The changes the last failed flush took, by id, until one saves them. */
  #failed: ReadonlySet<number> = new Set();
  readonly #listeners = new Set<() => void>();
  readonly #flush: (
    changes: readonly ReadingChange[],
    on: readonly (MadeOn | null)[],
  ) => Promise<Flushed>;
  readonly #paced: Paced;

  /** `flush` is given the changes, and what each was made on, in the same order. */
  constructor(
    flush: (changes: readonly ReadingChange[], on: readonly (MadeOn | null)[]) => Promise<Flushed>,
    pace: Pace = { quietMs: 3000, atMostMs: 15_000 },
  ) {
    this.#flush = flush;
    this.#paced = paced(pace, () => this.#run());
  }

  /** The queue as it is now: the same object until it changes, for `useSyncExternalStore`. */
  get = (): ReadingState => this.#state;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  #set(state: Partial<ReadingState>) {
    this.#state = { ...this.#state, ...state };
    for (const listener of this.#listeners) listener();
  }

  /** `change` made, on `on`: shown at once, and saved once changes pause. */
  add = (change: ReadingChange, on: MadeOn | null = null) => {
    this.#set({ changes: [...this.#state.changes, { id: this.#next++, change, on }] });
    this.#paced.schedule();
  };

  /** Save what waits now; true if changes made meanwhile wait, for a flush to save too. */
  async #run(): Promise<boolean> {
    const taken = this.#state.changes;
    if (taken.length === 0) return false;
    const ids = new Set(taken.map(({ id }) => id));
    this.#taking = ids;
    this.#set({ saving: true, error: null, before: null });
    let failed = false;
    await this.#flush(
      taken.map(({ change }) => change),
      taken.map(({ on }) => on),
    ).then(
      (last) => {
        this.#taking = new Set();
        this.#failed = new Set([...this.#failed].filter((id) => !ids.has(id)));
        this.#set({
          changes: this.#state.changes.filter(({ id }) => !ids.has(id)),
          saving: false,
          last,
        });
      },
      (error: unknown) => {
        failed = true;
        this.#taking = new Set();
        this.#failed = ids;
        this.#set({ saving: false, error });
      },
    );
    return !failed && this.#state.changes.length > 0;
  }

  /** Save every change waiting now, as the person leaves; resolves once they're saved (or failed). */
  flush(): Promise<void> {
    return this.#paced.flush();
  }

  /** Whether a change waits, or is being saved: one leaving now would lose. */
  busy(): boolean {
    return this.#state.changes.length > 0 || this.#state.saving;
  }

  /** Drop the changes waiting, as the person turns to the draft after they failed to save. */
  discard() {
    if (this.#state.saving || this.#state.changes.length === 0) return;
    this.#paced.cancel();
    this.#set({ changes: [] });
  }

  /**
   * Drop only the changes `which` names, of those waiting, never one the
   * flush under way took: it decides those, and a change made after the
   * ones meant is never caught, however late the drop runs.
   */
  discardWhere(which: (queued: Queued) => boolean) {
    const kept = this.#state.changes.filter(
      (queued) => this.#taking.has(queued.id) || !which(queued),
    );
    if (kept.length === this.#state.changes.length) return;
    if (kept.length === 0 && !this.#state.saving) this.#paced.cancel();
    this.#set({ changes: kept });
  }

  /**
   * Drop the changes the last failed flush took that wait still, as the
   * person turns to the draft (the web's `failedBeforeDraft`): not one made
   * since, which no flush has tried yet.
   */
  discardFailed() {
    const failed = this.#failed;
    if (failed.size > 0) this.discardWhere(({ id }) => failed.has(id));
  }

  /**
   * How a flush of this page from a queue left behind went: said beside
   * what this queue says, even while it saves, until a flush of its own
   * starts after it.
   */
  told(told: Told) {
    this.#set({ before: told });
  }

  /**
   * Forget how this visit's last flush went, so the page says only what
   * comes next. How one before it went (`told`) stays, as the person who
   * comes back to the page's draft at once still needs to hear it, unless
   * `told` is set: a queue that outlasts its views forgets that too, once
   * it has been said.
   */
  forget({ told = false }: { told?: boolean } = {}) {
    if (this.#state.last !== null || this.#state.error !== null)
      this.#set({ last: null, error: null });
    if (told && this.#state.before !== null) this.#set({ before: null });
  }
}

/** How a flush went, as a queue says it: its outcome, or why it failed. */
export type Told = { last: Flushed | null; error: unknown };

// The queue showing each page now, and how a flush of a page nobody shows
// went, kept until the page shows again.
const showingQueues = new Map<string, ReadingQueue>();
const leftWith = new Map<string, Told>();

/**
 * `queue` shows the page `pageId`: it is told how a flush made after the
 * page was left went, now if that's known, or as it settles. Returns what
 * ends it, as the page goes.
 */
export function showing(pageId: string, queue: ReadingQueue): () => void {
  showingQueues.set(pageId, queue);
  const kept = leftWith.get(pageId);
  leftWith.delete(pageId);
  if (kept) queue.told(kept);
  return () => {
    if (showingQueues.get(pageId) === queue) showingQueues.delete(pageId);
  };
}

/**
 * How a flush made by a queue whose page was left went: told to the queue
 * showing the page now, or kept until one does, so the page still says
 * so, a failure included.
 */
export function leftOutcome(pageId: string, told: Told) {
  const queue = showingQueues.get(pageId);
  if (queue) queue.told(told);
  else leftWith.set(pageId, told);
}

// For each page, the versions of its draft entry this app's own reading
// saves and Undo made, by the one each replaced (null for none), and the
// publications its own online flushes made: so a change made on what this
// app had before it heard of its own save, in this visit to the page or
// one before, still goes on top of it (#700). Module-level, so every
// queue of a page, in this tab or on this phone, sees the others'.
const ownSaveMoves = new Map<string, Map<number | null, number | null>>();
const ownPublicationMoves = new Map<string, Map<string | null, string | null>>();

function ownMoves<T>(all: Map<string, Map<T | null, T | null>>, pageId: string) {
  let moves = all.get(pageId);
  if (!moves) all.set(pageId, (moves = new Map()));
  return moves;
}

/** The versions of `pageId`'s draft entry this app's own reading saves made, by the one each replaced. */
export const ownSaves = (pageId: string) => ownMoves(ownSaveMoves, pageId);

/** The publications of `pageId` this app's own flushes made, by the one each replaced. */
export const ownPublications = (pageId: string) => ownMoves(ownPublicationMoves, pageId);

/** Whether `from`, as a change was made on it, is `to` now, or became it only through `own`. */
export function reaches<T>(own: Map<T | null, T | null>, from: T | null, to: T | null): boolean {
  const seen = new Set<T | null>();
  for (let at = from; !seen.has(at); at = own.get(at) ?? null) {
    if (at === to) return true;
    seen.add(at);
    if (!own.has(at)) return false;
  }
  return false;
}

/**
 * Whether `to` is `from`, or a publication this app's own flushes of
 * `pageId` made from it, one after another: what a dialog opened on `from`
 * may act on, as the person's own ticks moved the page on (#820).
 */
export const publishedHere = (pageId: string, from: string | null, to: string | null) =>
  reaches(ownPublications(pageId), from, to);

/** Null for the queue's refusal (`stale-head`) of a save of what was read before another window changed the page. */
function refusedHere(error: unknown): null {
  if (error instanceof ApiError && error.code === 'stale-head') return null;
  throw error;
}

/** What saving changes on the device needs: the page, its queue, and what the app knows of it. */
export type DeviceTicks = {
  page: PageRef;
  /** The page's name, for the publish its ticks queue, read as they're saved. */
  title: () => string;
  /** The device's queue of changes waiting to be sent (`OfflineQueue`); none, none saved here. */
  queue: OfflineQueue | undefined;
  /** Whether the app takes itself to be online now. */
  online: () => boolean;
  /** The page's heads as the app last loaded them, if it has. */
  heads: () => Pick<PageHeads, 'draftHead' | 'publishedHead' | 'draftChanges'> | undefined;
  /** The draft `head` as the device keeps it, opened (`openRevisionOf`). */
  openDraft: (head: RevisionId) => Promise<{ opened: OpenedPayload; region: Region }>;
  /** The queue shown again, as the page's draft opens from it, before the flush settles. */
  queueChanged: () => Promise<unknown>;
  /** What it says, in the app's words, read when said. */
  words: ReadingWords & {
    /** A change made before another window, or person, changed the page. */
    elsewhere: () => string;
    /** A change made while another change to the page waits on this device. */
    waiting: () => string;
    /** The page has no publication to change. */
    noPublication: () => string;
  };
};

/**
 * The publish `waiting`, a page's entries in the queue, holds of what was
 * ticked, with no change of the page's beside it: its draft is on the
 * server, `draftHead`, and it may have landed itself, its answer lost
 * (#1913). `over`, the publications the page may have by then that are the
 * ticks' own: the one they were made on, and those sent over it.
 */
export function publishAlone(
  waiting: readonly QueueEntry[],
): { draftHead: RevisionId; over: RevisionId[] } | null {
  const publish = waiting.find((each) => each.kind === 'publish');
  if (publish?.kind !== 'publish' || waiting.some((each) => each.kind === 'page')) return null;
  const { draft, draftHead, publishedOn, orOn, sending, change, failure } = publish;
  if (draft || !draftHead || !publishedOn || !change || failure) return null;
  return {
    draftHead,
    over: [publishedOn, ...(orOn ?? []), ...(sending ? [sending.revisionId] : [])],
  };
}

/**
 * Save `changes` on the device, as an ordinary offline draft of the page and
 * its publish (#695), where they go there: offline, or online while a change
 * to the page waits on this device (or `unanswered`, the server didn't
 * answer, though the app still took itself to be online). Null where they
 * go to the server instead. Made in the page's change waiting, or else the
 * draft this device kept, saved there, and published as just saved, over the
 * publication they were made on, a publish again taking the place of one
 * waiting. A draft with anything else in it takes them unpublished, as
 * online, and so do values set by plugin blocks, which change what a draft
 * holds besides its tasks. Sent with the rest, someone's edit meanwhile
 * comes back as the usual conflict, which Merge… settles.
 *
 * The queue may send what waits between these being read here and saved:
 * then it is read again (`again`), and they go on top of what landed.
 */
export async function ticksOnDevice(
  input: DeviceTicks,
  changes: readonly ReadingChange[],
  on: readonly (MadeOn | null)[],
  unanswered = false,
  /** Tried before: how often, whether what waited last was a publish alone, and else the version of the page's change, if one did. */
  again: { tries: number; alone: boolean; version: number | null } | null = null,
): Promise<Flushed | null> {
  const { queue, page, words } = input;
  const { pageId } = page;
  if (!queue) return null;
  const online = input.online() && !unanswered;
  // Nothing waits any more, as where another window took it back: what was
  // made on it is left out. A publish alone went as it was answered, and a
  // change of ticks the queue published went with its publish (#1920).
  const waiting = await queue.waiting(pageId);
  const went =
    again?.alone || (again?.version != null && queue.ticksSent.has(pageId, again.version));
  const undone = again !== null && !went;
  if (online && !undone && waiting.length === 0) return null;
  const read = input.heads();
  const entry = waiting.find((each) => each.kind === 'page');
  const change = entry?.kind === 'page' && entry.basedOn ? entry : null;
  const found = waiting.find((each) => each.kind === 'publish');
  const publish = found?.kind === 'publish' ? found : null;
  // Only as the page allowed them (`ticksOnly`): its draft and the publish
  // its ticks queued, or nothing, waiting; never the kept draft behind a
  // change already on its way, which would leave out what it holds
  // (#695), nor a draft the person published themselves (#700).
  const others = waiting.filter((each) => each !== entry && each !== publish);
  // More ticks go into its draft, and are published in its place, over
  // whichever publication the page has by then (`orOn`, #1913).
  const alone = publishAlone(waiting);
  // Its publish of the draft as it is: one saved over since, as from the
  // draft view, would publish the version before.
  const stalePublish =
    publish && !alone && (!publish.publishedOn || publish.draft?.version !== change?.version);
  // A draft waiting with no publish its ticks queued, as one whose Publish
  // was cancelled, or one ticked in while the draft had changes: not the
  // ticks' own, which more go on top of (`ticksOnly`), whatever the page
  // showed as the tick was made. Checked here, as the change is saved, so a
  // tick made on a page shown from before can't queue a Publish again.
  const unpublished = change !== null && publish === null;
  // Left out, not kept to try again: tried once nothing waits, they would
  // go online over whatever the change waiting made of the page (#700).
  if (
    others.length > 0 ||
    (publish && !change && !alone) ||
    unpublished ||
    stalePublish ||
    change?.failure
  ) {
    return {
      outcome: 'unchanged',
      dropped: changes.map((made) => leftOut(made, words.waiting)),
    };
  }
  // Nothing waits: the page as the queue's publishes of ticks left it since
  // it was read, where this device can open the draft it has then. Sent by
  // another tab, it may not yet: then as if they weren't heard of (#1920).
  const since = read && queue.ticksSent.headsSince(read);
  const sentDraft =
    !change && !alone && !undone && since?.draftHead
      ? await input.openDraft(since.draftHead as RevisionId).catch(() => null)
      : null;
  const known = sentDraft !== null || change !== null || alone !== null;
  const heads = known ? since : read;
  // Over the publication the first of them was ticked on, not one their own publish made.
  const publishedOn = publish?.publishedOn ?? heads?.publishedHead;
  const head = change?.basedOn ?? alone?.draftHead ?? heads?.draftHead;
  if (!head || !publishedOn) throw new Error(words.noPublication());
  // Each only where it was made: on this draft as it is now, or as this
  // app's own saves left it, and on this publication (#700). One made
  // before another window changed the draft may have been made on a task
  // that has moved.
  const mine = ownSaves(pageId);
  const own = ownPublications(pageId);
  const saves = known ? queue.ticksSent.saves(pageId, mine) : mine;
  const ownPublished = known ? queue.ticksSent.publications(own) : own;
  const version = change?.version ?? null;
  // Or on what a publish of theirs without an answer made of it (#1913).
  const orOn = alone ? alone.over.slice(1) : publish?.orOn;
  const over = [publishedOn, ...(orOn ?? [])];
  const madeHere = (index: number) => {
    const made = on[index];
    return (
      !made ||
      // Alone, the draft its publish is of is what ticks on `publishedOn` made,
      // whichever version of it the page showed.
      ((alone !== null || reaches(saves, made.version, version)) &&
        over.some((each) => reaches<string>(ownPublished, made.publishedOn, each)))
    );
  };
  // Those after a property left out were made in text that held it, its
  // frontmatter longer or shorter: left out too, as their places moved
  // with it. A tick moves nothing.
  const kept: ReadingChange[] = [];
  const moved: ReadingChange[] = [];
  let cut = false;
  changes.forEach((made, index) => {
    const here = !cut && madeHere(index);
    (here ? kept : moved).push(made);
    if (!here && made.kind === 'property') cut = true;
  });
  const left = moved.map((made) => leftOut(made, words.elsewhere));
  // Refused by the queue, as another window changed the page since it was read
  // here: left out, never kept to go online later over that change (#700).
  const everyChangeLeftOut = changes.map((made) => leftOut(made, words.elsewhere));
  if (undone && waiting.length === 0) return { outcome: 'unchanged', dropped: everyChangeLeftOut };
  const refused = async (): Promise<Flushed | null> =>
    again && again.tries >= FLUSH_TRIES
      ? { outcome: 'unchanged', dropped: everyChangeLeftOut }
      : ticksOnDevice(input, changes, on, unanswered, {
          tries: (again?.tries ?? 0) + 1,
          alone: alone !== null,
          version,
        });
  if (kept.length === 0) return { outcome: 'unchanged', dropped: left };
  const draft = sentDraft ?? (await input.openDraft(head as RevisionId));
  const based = revisePayload(draft.opened, {});
  const now = change?.payload ?? based;
  const made = applyChanges(now.markdown, kept, words);
  const dropped = [...left, ...made.dropped];
  const ticked = { ...now, markdown: made.markdown };
  // Back as the draft was: what waits goes, as nothing is left to publish,
  // unless it is on its way, when it may have landed already.
  const sending = change?.sending || publish?.sending;
  // Told by text only where ticks alone made it: a property set to `x` from `X` is a change.
  const onlyTicks = kept.every((each) => each.kind === 'task');
  // Nor in place of a publish whose draft the server has, whose ticks this one publishes too.
  const back = !sending && !orOn && onlyTicks && tickedBack(based, ticked);
  if (change && publish && back) {
    if ((await queue.undoTicked(page, change.version).catch(refusedHere)) === null)
      return refused();
    mine.set(change.version, null);
    await input.queueChanged();
    return { outcome: 'unchanged', dropped };
  }
  // Nothing new, `[X]` ticked off and on again in this batch included (#700).
  if (made.markdown === now.markdown || (onlyTicks && tickedBack(now, ticked))) {
    return { outcome: 'unchanged', dropped };
  }
  // Never over a draft with changes of its own, which publishing would publish
  // too. One on its way goes first, under its ID, and this on top of it: the
  // draft the server names may be that one, landed already (#1910).
  // So is any draft it names where a publish of ticks waits whose draft the
  // server has, whichever of theirs the page heard of last: someone else's
  // since refuses the save, as it is sent (#1913).
  const landed =
    !!orOn || (heads?.draftHead !== undefined && heads.draftHead === change?.sending?.revisionId);
  const clean =
    (!heads?.draftChanges || landed) && (!change || onlyTicked(based, change.payload)) && onlyTicks;
  // Saved and published at once, so another window can't type in between (#700).
  const saved = await queue
    .saveTicked(
      {
        page,
        basedOn: head as RevisionId,
        region: change?.region ?? draft.region,
        payload: ticked,
        seen: version,
      },
      clean
        ? {
            page,
            title: input.title(),
            draftHead: head as RevisionId,
            publishedOn: publishedOn as RevisionId,
            ...(orOn && { orOn }),
            // Said in history as a flush online says it (ADR 0008).
            change: summarizeChange(based.markdown, made.markdown),
          }
        : null,
    )
    .catch(refusedHere);
  if (saved === null) return refused();
  mine.set(version, saved);
  if (alone) for (const made of on) if (made) mine.set(made.version, saved);
  // Shown from the queue before they leave this one, as the draft opens from it.
  await input.queueChanged();
  return { outcome: clean ? 'on-device' : 'in-draft', dropped };
}
