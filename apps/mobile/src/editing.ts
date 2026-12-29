import type {
  AttachmentRef,
  Autosave,
  CoverChanges,
  OpenedPayload,
  Pace,
  PageId,
  PagePayload,
  PayloadChanges,
  Region,
  RevisionId,
  SaveStatus,
} from '@wikistow/client';
import type { pageOperations } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';

type Written = Awaited<ReturnType<typeof pageOperations.saveDraft>>;

/** The client library's calls editing makes, once libsodium is ready (`device.ts`). */
export interface EditLibrary {
  Autosave: typeof Autosave;
  revisePayload(previous: OpenedPayload, changes: PayloadChanges): PagePayload;
  /** A new version's ID, made here so a save whose answer was lost can be sent again under it. */
  newRevisionId(): RevisionId;
  /** Refuse (`PageTooLarge`) a payload larger than a version may hold. */
  checkPayloadSize(payload: PagePayload): void;
  withoutLinkTable(payload: PagePayload): PagePayload;
  /** The most files a version may list (`MAX_ATTACHMENTS`). */
  maxAttachments: number;
  /** A payload as JSON read strictly, as the editor's page hands back a merge (`parsePayload`). */
  parsePayload(json: unknown): OpenedPayload;
  /** A payload's link table, key → page (`linkTableOf`). */
  linkTableOf(payload: Pick<PagePayload, 'extensions'>): ReadonlyMap<string, PageId>;
  /** The links theirs chose a page for since a merge's base (`pageMerge.linksChosen`). */
  linksChosen: typeof import('@wikistow/client').pageMerge.linksChosen;
  /** A version's cover as shown (`coverOf`), and one changed (`reviseCover`), as the cover's pickers change it (#1244). */
  coverOf: typeof import('@wikistow/client').coverOf;
  reviseCover: typeof import('@wikistow/client').reviseCover;
}

/**
 * The draft an edit builds on: the version saved last, in its region (null
 * where it is to be opened afresh, as after a change sent from this phone's
 * queue landed), with its payload.
 */
export type EditBase = { revisionId: RevisionId; region: Region | null; payload: PagePayload };

/** Save a new draft on top of `basedOn` under `revisionId` (`pageOperations.saveDraft`, for this page). */
export type SaveDraft = (input: {
  basedOn: RevisionId;
  basedOnRegion?: Region;
  /** The region the payload's link table was worked out for, where it differs from the base's. */
  tableRegion?: Region;
  payload: PagePayload;
  revisionId: RevisionId;
  /**
   * Sent under `revisionId` before, its answer lost or unreadable: into the
   * queue, it waits as being sent under it, so it reads as landed if it did (#1049).
   */
  sent?: boolean;
  /** The pages picked for links, by key (`chooseLink`), until a saved table holds them. */
  linkChoices?: ReadonlyMap<string, PageId>;
}) => Promise<Written>;

/** A save sent and not yet answered. */
type Attempt = Parameters<SaveDraft>[0];

/** The version saved under `revisionId`, read back, as after an answer that was lost. */
export type Reopen = (revisionId: RevisionId) => Promise<EditBase>;

/**
 * Whether a save that failed so may have landed all the same: no answer
 * came, the server failed, or its answer couldn't be read. Anything else it refused, or never sent (as
 * too large), so it is never sent again.
 */
const mayHaveLanded = (error: unknown) =>
  error instanceof ApiError &&
  (error.status === 0 ||
    error.status >= 500 ||
    // Answered, but in a way that can't be read: landed, for all the app knows.
    (error.code === 'unreadable-response' && error.status < 300));

/**
 * A page's text being edited on the phone, saved as drafts as the web
 * saves them (`Autosave`): a second after typing stops, and at least every
 * ten seconds while it goes on, one save at a time, each on top of the
 * last. Not in a live session (ADR 0015 decision 8): someone else's save
 * meanwhile is a conflict (`stale-head`), which stops saving, keeping the
 * text; so does any other failure, as offline, until `retry`. A save whose
 * answer was lost is sent again under its own ID before anything newer, so
 * one that landed reads as saved (`duplicate`), not as someone else's.
 */
export class EditSession {
  #base: EditBase;
  /** A save sent whose answer never came, sent again first. */
  #attempt: Attempt | null = null;
  #closed = false;
  /** Files added since the last save, which the next lists. */
  #added: AttachmentRef[] = [];
  /** Files the person removed from the list (Remove), which no save lists again. */
  #removed = new Set<string>();
  /** The title as typed in the editor, or null while it is the draft's. */
  #title: string | null = null;
  /** The cover's changes chosen here (#1244), each part as last chosen, or null while it is the draft's. */
  #cover: CoverChanges | null = null;
  // Those whose link the text has had: no room is kept for them after.
  #placed = new Set<string>();
  /** The text as the editor last said it, which an added file is saved with. */
  #latest: string | null = null;
  /**
   * The pages picked for links, by key, sent with every save until a saved
   * table holds them, as the web's. Each pick counts (`#pickCount`) until a
   * save that worked its links out lands with it (`#picksSaved`): till
   * then the next save goes even with the text unchanged.
   */
  #picks = new Map<string, PageId>();
  #pickCount = 0;
  #picksSaved = 0;
  /** Whether the last save went into this phone's queue, to be sent once online. */
  #onDevice = false;
  /**
   * The region the base's link table was worked out for, kept apart from
   * the base's own as the web's session keeps it: after a change sent from
   * the queue landed, the base's is opened afresh, while its table is still
   * the one worked out where the change was made.
   */
  #tableRegion: Region | null;
  /** The pick count the save in `#attempt` went with, saved once it lands. */
  #attemptPicks = 0;
  /**
   * A merge the person saved (`saveMerged`), whole, which the next save
   * sends, with the text as typed since, until one lands.
   */
  #merged: PagePayload | null = null;
  /** The merge the save in `#attempt` was made from, if it was: in the draft once that lands. */
  #attemptMerged: PagePayload | null = null;
  readonly #save: SaveDraft;
  readonly #reopen: Reopen;
  readonly #library: EditLibrary;
  readonly #autosave: Autosave<string>;

  constructor(
    library: EditLibrary,
    base: EditBase,
    save: SaveDraft,
    reopen: Reopen,
    onStatus: (status: SaveStatus, error?: unknown) => void,
    pace?: Pace,
  ) {
    this.#library = library;
    this.#base = base;
    this.#tableRegion = base.region;
    this.#save = save;
    this.#reopen = reopen;
    this.#autosave = new library.Autosave<string>(
      (markdown) => this.#write(markdown),
      (status, error) => {
        if (!this.#closed) onStatus(status, error);
      },
      ...(pace ? [pace] : []),
    );
  }

  /** True if it landed with its links worked out, false if they were carried as they were (`linksKept`). */
  async #send(attempt: Attempt): Promise<boolean> {
    this.#attempt = attempt;
    const before = this.#base;
    let base: EditBase;
    let worked = true;
    let queued = false;
    try {
      const written = await this.#save(attempt);
      // Into this phone's queue, which comes back on its base, as typed: its
      // picks go with it, worked out once it is sent.
      queued = written.revisionId === attempt.basedOn;
      this.#onDevice = queued;
      worked = queued || !written.linksKept;
      // The next builds on this one, with the link table entries its links use.
      base = { revisionId: written.revisionId, region: written.region, payload: written.inUse };
      // Its table as the server worked it out, for that region; a change
      // kept on the phone keeps the table it had, and its region.
      if (!queued) this.#tableRegion = written.region;
      this.#retire(attempt.linkChoices, written.inUse);
    } catch (error) {
      if (!(error instanceof ApiError && error.code === 'duplicate')) {
        // Refused, or never sent: nothing of it can land, so it isn't sent
        // again. Otherwise it goes again as one that may have landed.
        this.#attempt = mayHaveLanded(error) ? { ...attempt, sent: true } : null;
        throw error;
      }
      // Sent before, and landed then: it is the draft now, as the server
      // keeps it, link table and region included.
      base = await this.#reopen(attempt.revisionId);
      this.#tableRegion = base.region;
      this.#retire(attempt.linkChoices, base.payload);
      // Its links worked out, as far as its table shows: no pick it went
      // with lost to an entry carried from before.
      const table = this.#library.linkTableOf(base.payload);
      worked = [...(attempt.linkChoices ?? [])].every(
        ([key, pageId]) => !table.has(key) || table.get(key) === pageId,
      );
    }
    this.#attempt = null;
    // A merge it was made from is in the draft now, sent again or not: what
    // follows builds on what landed, never on the merge again.
    if (this.#merged !== null && this.#merged === this.#attemptMerged) this.#merged = null;
    // Kept on the phone while its change landed meanwhile (`landed`): what
    // landed stays the base, as the web's session keeps it, with this text.
    this.#base =
      queued && this.#base !== before
        ? { revisionId: this.#base.revisionId, region: this.#base.region, payload: base.payload }
        : base;
    return worked;
  }

  async #write(markdown: string): Promise<void> {
    if (this.#closed) return;
    if (this.#attempt) {
      const picks = this.#attemptPicks;
      if (await this.#send(this.#attempt)) this.#picksSaved = Math.max(this.#picksSaved, picks);
    }
    // Closed while that was sent: nothing newer goes.
    if (this.#closed) return;
    const base = this.#base;
    const merged = this.#merged;
    const picks = this.#pickCount;
    const picked = picks !== this.#picksSaved;
    const payload = this.#payload(markdown);
    if (!merged && !picked && sameContent(payload, base.payload)) return;
    this.#attemptPicks = picks;
    this.#attemptMerged = merged;
    const worked = await this.#send({
      basedOn: base.revisionId,
      ...(base.region ? { basedOnRegion: base.region } : {}),
      ...(this.#tableRegion ? { tableRegion: this.#tableRegion } : {}),
      payload,
      revisionId: this.#library.newRevisionId(),
      ...(this.#picks.size > 0 ? { linkChoices: new Map(this.#picks) } : {}),
    });
    // Picks are saved once a save took them into its links; carried, they go again.
    if (worked) this.#picksSaved = Math.max(this.#picksSaved, picks);
  }

  /** Picks a save sent that its table now holds, unless picked again since: the table carries them. */
  #retire(sent: ReadonlyMap<string, PageId> | undefined, saved: Pick<PagePayload, 'extensions'>) {
    if (!sent) return;
    const table = this.#library.linkTableOf(saved);
    for (const [key, pageId] of sent) {
      if (this.#picks.get(key) === pageId && table.get(key) === pageId) this.#picks.delete(key);
    }
  }

  /**
   * Links written `key` mean this page from the next save on, as the web's
   * `chooseLink`: the caller checks a link here may name it.
   */
  chooseLink(key: string, pageId: PageId) {
    if (this.#closed) return;
    this.#picks.set(key, pageId);
    this.#pickCount += 1;
    this.#autosave.schedule(this.#latest ?? this.#base.payload.markdown);
  }

  /**
   * The link table the next save starts from, with the picks it will send
   * that a link here may still name (`allowed`), as the web's shows it.
   */
  links(allowed: ReadonlySet<PageId> | null): Map<string, PageId> {
    const holding = [...this.#picks].filter(([, pageId]) => allowed?.has(pageId));
    return new Map([...this.#library.linkTableOf(this.#merged ?? this.#base.payload), ...holding]);
  }
  /**
   * The files the next save lists: the draft's, and those added since, but
   * those the person removed, as the web's session lists them.
   */
  #files(): AttachmentRef[] {
    const from = this.#merged ?? this.#base.payload;
    const listed = new Set(from.attachments.map((ref) => ref.id));
    return [...from.attachments, ...this.#added.filter((ref) => !listed.has(ref.id))].filter(
      (ref) => !this.#removed.has(ref.id),
    );
  }

  /**
   * The draft the next save sends with `markdown`: built on the merge or
   * the base, with the title typed and the files as listed now. Only what
   * changed is given (`revisePayload`), so the rest stays as saved.
   */
  #payload(markdown: string): PagePayload {
    const from = this.#merged ?? this.#base.payload;
    const files = this.#files();
    const title = this.#title ?? from.title;
    return this.#library.revisePayload(
      { kind: 'current', payload: from },
      {
        markdown,
        ...(title !== from.title && { title }),
        ...(!sameFiles(files, from.attachments) && { attachments: files }),
        ...(this.#cover && { extensions: this.#library.reviseCover(from.extensions, this.#cover) }),
      },
    );
  }

  /**
   * What a merge of a conflict reads (ADR 0013, decision 2), as the web's
   * session gives it: the draft this text is based on, and the person's
   * own, as typed and not saved, with the files added since.
   */
  mergeVersions(): { base: EditBase; yours: PagePayload } {
    const from = this.#merged ?? this.#base.payload;
    const yours = this.#payload(this.#latest ?? from.markdown);
    return { base: this.#base, yours };
  }

  /**
   * Save `merged`, a merge the person reviewed, on top of `over`, the draft
   * the merge read as theirs (ADR 0013, decision 7), as the web's
   * `saveMerged`: the whole payload, so theirs' banner or data isn't put
   * back to the base's. Its text is what the editor holds from now on. If
   * someone saved again meanwhile, it stops at the conflict as usual, with
   * theirs the base. The `links` theirs chose a page for since the merge's
   * base (`pageMerge.linksChosen`) keep theirs, as the merge's table has
   * them, over a pick here that no save took in (#1296). Resolves once it is
   * saved, or saving failed.
   */
  saveMerged(over: EditBase, merged: PagePayload, links: ReadonlySet<string>): Promise<void> {
    if (this.#closed) return Promise.resolve();
    for (const key of links) this.#picks.delete(key);
    this.#base = over;
    this.#tableRegion = over.region;
    this.#merged = merged;
    // The merge lists the files it keeps, and has the title it chose; a save
    // of the old base's, lost, is in the merge's text, so it isn't sent again over theirs.
    this.#added = [];
    this.#removed.clear();
    this.#title = null;
    this.#cover = null;
    this.#placed.clear();
    this.#attempt = null;
    this.#attemptMerged = null;
    this.#latest = merged.markdown;
    this.#autosave.resume();
    this.#autosave.schedule(merged.markdown);
    return this.#autosave.flush();
  }

  /**
   * A plugin's change (#1270) as the person's next edit, as the web's
   * draft view takes one (`revise`): on top of what this session holds
   * now, saved whole at once, as a merge the person saved is, so a change
   * to its data alone is saved too. Refused (`PageTooLarge`) before
   * anything changes if it can't be saved. Resolves once it is saved, or
   * saving failed.
   */
  revise(changes: PayloadChanges): Promise<void> {
    if (this.#closed) return Promise.resolve();
    const { base } = this.mergeVersions();
    return this.saveMerged(base, this.fits(changes), new Set());
  }

  /** The draft `revise` would save with `changes`; refused (`PageTooLarge`) if it can't be saved. */
  fits(changes: PayloadChanges): PagePayload {
    const { yours } = this.mergeVersions();
    const next = this.#library.revisePayload({ kind: 'current', payload: yours }, changes);
    this.#library.checkPayloadSize(this.#library.withoutLinkTable(next));
    return next;
  }

  /** Whether another file may be listed: under the count, and the draft still small enough to save. */
  canAttach(ref?: AttachmentRef): boolean {
    if (this.#closed) return false;
    const files = this.#files();
    if (files.length + 1 > this.#library.maxAttachments) return false;
    if (!ref) return true;
    // With its link, and those of files added before it that the text
    // doesn't have yet, as the editor puts them in (`attachmentLink`), at the most.
    const text = this.#latest ?? this.#base.payload.markdown;
    const links = [...this.#added, ref]
      .filter(
        (file) =>
          !this.#removed.has(file.id) &&
          !this.#placed.has(file.id) &&
          !text.includes(`(attachment:${file.id})`),
      )
      .map((file) => `\n\n![${file.name.replace(/[[\]\\]/g, '\\$&')}](attachment:${file.id})\n`);
    const markdown = text + links.join('');
    const payload = this.#library.revisePayload(
      { kind: 'current', payload: this.#payload(text) },
      { markdown, attachments: [...files, ref] },
    );
    try {
      this.#library.checkPayloadSize(this.#library.withoutLinkTable(payload));
      return true;
    } catch {
      return false;
    }
  }

  /**
   * A file uploaded for the page (`uploadAttachment`): listed in the next
   * save, with the text as it is then, as the web's session adds one.
   */
  attach(ref: AttachmentRef) {
    if (this.#closed) return;
    this.#added = [...this.#added, ref];
    this.#autosave.schedule(this.#latest ?? this.#base.payload.markdown);
  }

  /**
   * A file taken out of the page's list (the Attachments panel's Remove),
   * as the web's `removeAttachment`: no save lists it again. Its link stays
   * in the text, as the web leaves it.
   */
  removeAttachment(id: string) {
    if (this.#closed || !this.#files().some((ref) => ref.id === id)) return;
    this.#removed.add(id);
    this.#autosave.schedule(this.#latest ?? this.#base.payload.markdown);
  }

  /** The title typed in the editor, saved with the next draft, as the web's `setTitle`. */
  setTitle(title: string) {
    if (this.#closed) return;
    this.#title = title;
    this.#autosave.schedule(this.#latest ?? this.#base.payload.markdown);
  }

  /** The title as the next save gives it: as typed, or the draft's. */
  get title(): string {
    return this.#title ?? (this.#merged ?? this.#base.payload).title;
  }

  /** The extensions of the draft the next save builds on, with the cover as chosen here. */
  get extensions(): PagePayload['extensions'] {
    const { extensions } = this.#merged ?? this.#base.payload;
    return this.#cover
      ? { ...extensions, ...this.#library.reviseCover(extensions, this.#cover) }
      : extensions;
  }

  /** The cover as the next save gives it, its images among the files listed. */
  get cover() {
    return this.#library.coverOf({ extensions: this.extensions, attachments: this.#files() });
  }

  /**
   * Change the cover, saved with the next draft, as the web's cover pickers
   * revise it (`useCoverEditor`): `added`, an image uploaded for it, is
   * listed with it. An image the cover no longer shows stays in the
   * draft's files, where the Attachments panel shows it and Remove takes it
   * out: the text, as the editor holds it, may show it too, in ways a check
   * here can't see. Throws on a cover that isn't valid (`reviseCover`),
   * changing nothing.
   */
  setCover(changes: CoverChanges, added?: AttachmentRef) {
    if (this.#closed) return;
    const next = { ...this.#cover, ...changes };
    // Checked before anything changes: an emoji or banner that isn't valid is refused.
    this.#library.reviseCover(this.extensions, next);
    if (added) this.#added = [...this.#added, added];
    this.#cover = next;
    this.#autosave.schedule(this.#latest ?? (this.#merged ?? this.#base.payload).markdown);
  }

  /** The files the next save lists, as the Attachments panel shows them. */
  get files(): AttachmentRef[] {
    return this.#files();
  }

  edit(markdown: string) {
    this.#latest = markdown;
    for (const file of this.#added) {
      if (markdown.includes(`(attachment:${file.id})`)) this.#placed.add(file.id);
    }
    if (!this.#closed) this.#autosave.schedule(markdown);
  }

  /** Save what's waiting now; resolves once it is saved, or saving failed. */
  flush(): Promise<void> {
    return this.#autosave.flush();
  }

  /** After a failure, as offline: send again what didn't land, then what's waiting. */
  retry(): Promise<void> {
    if (this.#closed || this.#autosave.status === 'conflict') return Promise.resolve();
    this.#autosave.resume();
    if (this.#autosave.unsaved() === null && this.#attempt) {
      // Only the lost save is left: sent again as its own edit.
      this.#autosave.schedule(this.#attempt.payload.markdown);
    } else if (this.#autosave.unsaved() === null && this.#pickCount !== this.#picksSaved) {
      // Only a pick is left, with the text as it was.
      this.#autosave.schedule(this.#latest ?? this.#base.payload.markdown);
    }
    return this.#autosave.flush();
  }

  /** Nothing more is saved, as when the editor is gone: what's waiting is dropped. */
  close() {
    this.#closed = true;
    this.#autosave.discard();
  }

  /**
   * It opened on the page's change waiting on this phone, with the pages
   * picked for its links: sent with the next saves, as saved, until a
   * saved table holds them.
   */
  openedWaiting(picks: ReadonlyMap<string, PageId>) {
    for (const [key, pageId] of picks) this.#picks.set(key, pageId);
    this.#onDevice = true;
  }

  /**
   * `revisionId`, this draft's change sent from this phone's queue, landed:
   * the next save goes on top of it, its region opened afresh, as the web's
   * session takes it. Not one with text the editor never showed (`shown`
   * false), as a tick saved as it opened (#1784): the next save, on the draft
   * before it, meets it as a conflict, never going over it.
   */
  landed(revisionId: RevisionId, { shown = true }: { shown?: boolean } = {}) {
    if (this.#closed || !shown || this.#base.revisionId === revisionId) return;
    this.#base = { revisionId, region: null, payload: this.#base.payload };
    this.#onDevice = false;
  }

  /** Whether the last save went into this phone's queue, not yet sent. */
  get onDevice(): boolean {
    return this.#onDevice;
  }

  /** Whether the page has a change waiting on this phone, as the queue says now. */
  set onDevice(waiting: boolean) {
    this.#onDevice = waiting;
  }

  /** Whether it was closed: nothing more is saved, or said. */
  get closed(): boolean {
    return this.#closed;
  }

  get status(): SaveStatus {
    return this.#autosave.status;
  }

  /** The text not yet saved, as the editor last said it, if any. */
  unsaved(): string | null {
    return this.#autosave.unsaved() ?? this.#attempt?.payload.markdown ?? null;
  }

  /** Whether everything the editor said is saved. */
  get done(): boolean {
    return (
      this.unsaved() === null &&
      this.#autosave.status === 'saved' &&
      this.#pickCount === this.#picksSaved
    );
  }

  /**
   * The version the editor's text is on the server now, as a comment's
   * passage names it (ADR 0014, decision 5): once everything said is saved
   * and nothing of it waits on this phone; null otherwise.
   */
  savedVersion(): { revisionId: RevisionId; region: EditBase['region'] } | null {
    if (this.#closed || this.#onDevice || this.#attempt || !this.done) return null;
    return { revisionId: this.#base.revisionId, region: this.#base.region };
  }

  /** The text of the version the next save builds on. */
  get saved(): string {
    return this.#base.payload.markdown;
  }

  /** The title of the version the next save builds on: a title typed, or merged, differs until saved. */
  get savedTitle(): string {
    return this.#base.payload.title;
  }

  /** The version the next save builds on. */
  get base(): RevisionId {
    return this.#base.revisionId;
  }
}

/** Whether two lists hold the same files, in the same order. */
const sameFiles = (a: readonly AttachmentRef[], b: readonly AttachmentRef[]) =>
  a.length === b.length && a.every((ref, at) => ref.id === b[at]?.id);

/** Whether a save of `next` would change nothing of `saved` that the phone edits. */
const sameContent = (next: PagePayload, saved: PagePayload) =>
  next.markdown === saved.markdown &&
  next.title === saved.title &&
  sameFiles(next.attachments, saved.attachments) &&
  JSON.stringify(next.extensions[COVER]) === JSON.stringify(saved.extensions[COVER]);

/** The extension a page's cover is kept in (`COVER_NAMESPACE`). */
const COVER = 'wikistow.cover';
