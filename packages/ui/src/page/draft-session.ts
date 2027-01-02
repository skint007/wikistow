import {
  byteSize,
  checkPayloadSize,
  linksInUse,
  linkTableOf,
  PageTooLarge,
  revisePayload,
  sameRegion,
  splitFrontmatter,
  withoutLiveState,
  type AttachmentRef,
  type DraftWriter,
  type LinkTree,
  type PageId,
  type pageOperations,
  type PagePayload,
  type PayloadChanges,
  type QueuedPage,
  type KeptLive,
  type Served,
  type ReadWikilinks,
  type Region,
  type RevisionId,
  type WaitingChange,
  withLinkPicks,
  withoutLinkTable,
} from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import type {
  CaughtUp,
  LiveParticipant,
  NotJoined,
  OpenedNote,
  ParticipantState,
  ParticipantStatus,
  PutBack,
} from '@wikistow/client/live';
import { pageMerge } from '@wikistow/client';
import { ATTACHMENT_SCHEME } from './attachments';
import { Autosave, type SaveStatus } from '@wikistow/client';
import type { Pace } from '@wikistow/client';
import { lineBreakOf, type EditorSurfaceHandle, type MarkdownParts } from './editor/surface';
import { joinPage } from './properties';
import { uploadMessage } from './messages';
import { said, type Words } from './editor/said';

// Extensions a save works out or drops, which a live session's document never holds.
const UNHELD = new Set(['wikistow.live', 'wikistow.links', 'wikistow.change', 'wikistow.overlaps']);

/** `extensions` without those the document never holds, as edits made outside a session keep them. */
const held = (extensions: PagePayload['extensions']): PagePayload['extensions'] =>
  Object.fromEntries(Object.entries(extensions).filter(([namespace]) => !UNHELD.has(namespace)));

/**
 * `extensions`, the document's, as changes to `base`'s: each namespace
 * `base` has that they don't, but those the document never holds, is
 * deleted (`undefined`), as a change made outside a session deletes one.
 */
function over(
  base: PagePayload['extensions'],
  extensions: PagePayload['extensions'],
): PagePayload['extensions'] {
  const changes: Record<string, unknown> = { ...extensions };
  for (const namespace of Object.keys(base)) {
    if (!UNHELD.has(namespace) && !Object.hasOwn(extensions, namespace)) {
      changes[namespace] = undefined;
    }
  }
  return changes as PagePayload['extensions'];
}

/** Why `error` refused a draft, in the language shown. */
const tooLargeText =
  ({ part, bytes, limit }: PageTooLarge): Words =>
  () =>
    said(`draft.pageTooLarge.${part}`, { size: byteSize(bytes), limit: byteSize(limit) });

/** What a live session says is too large, in the language shown: as its error says it, if it gave one. */
const liveTooLarge = (status: ParticipantStatus): Words | null =>
  status.tooLargeError
    ? tooLargeText(status.tooLargeError)
    : status.tooLarge === null
      ? null
      : () => status.tooLarge ?? '';

/** Saving stopped at a conflict: someone else saved this draft meanwhile. */
export class DraftConflict extends Error {
  constructor() {
    super(said('draft.conflictError'));
    this.name = 'DraftConflict';
  }
}

/** What a draft session reaches outside itself: the app's own, or fakes in tests. */
export type DraftPorts = {
  saveDraft(
    input: Omit<Parameters<typeof pageOperations.saveDraft>[1], 'page'> & {
      /** Kept beside it if it goes into this device's queue: typing put back from a live session. */
      live?: KeptLive | null;
      /** Whether that base may count another's text as the person's (#1100), kept beside it too. */
      liveInDoubt?: boolean;
    },
  ): Promise<pageOperations.Written>;
  uploadAttachment(
    file: {
      name: string;
      mediaType: string;
      bytes: Uint8Array;
    },
    /** To the server at once, as from within a live session, never behind a change waiting here. */
    options?: { server?: boolean },
  ): Promise<AttachmentRef>;
  /**
   * Files a save that bypassed the draft writer landed, or that no draft
   * will list: what this device kept of them since they were uploaded goes,
   * unless a change waiting here names them (#1048).
   */
  letGo?(refs: readonly AttachmentRef[]): void;
  /**
   * Keep the draft on this device as a change waiting for the page, online
   * too, beside what `live` keeps (ADR 0015 decision 10): its version.
   */
  keep?(input: {
    basedOn: RevisionId;
    region: Region | null;
    payload: PagePayload;
    live: KeptLive;
    /** The texts its session may share with it (`PutBack.served`). */
    served?: readonly Served[];
    /** Whether that base may count another's text as the person's (#1100), kept beside it too. */
    liveInDoubt?: boolean;
    /** Kept stopped as a conflict, sent only once the person merges it. */
    stopped?: boolean;
    /** The pages picked for its links that no saved table holds yet, kept beside it. */
    linkChoices?: ReadonlyMap<string, PageId>;
  }): Promise<number>;
  /** The page's draft change waiting here as it is now, read in turn with the queue's sending. */
  entryNow?(): Promise<QueuedPage | null>;
  /**
   * The page's draft change as a live join puts it in (`entryNow`), and
   * whether the page's publish holds a try of its draft, which the change
   * may yet take on (#1226). Throws while the change can't be read (#1233).
   */
  joinEntry?(): Promise<{ entry: QueuedPage | null; publishTry: boolean }>;
  /** Whether this view's text, on `basedOn`, lacks some of what the page was made with (`DraftWriter.lacksFirst`). */
  lacksFirst?(basedOn: RevisionId): Promise<boolean>;
  /** Whether the base kept beside `entry` may count another's text as the person's (#1199). */
  inDoubt?(entry: QueuedPage): Promise<boolean>;
  /** The texts the session that change was typed in may share with it, where its last request may have arrived (#1988). */
  servedOf?(entry: QueuedPage): Promise<readonly Served[]>;
  /** The change at `version` was put into the page's live session: `live`, with what it went in as. */
  markPutIn?(version: number, live: KeptLive): Promise<void>;
  /** The version of the page's change waiting here this view last saved into or opened, if any. */
  seen?(): number | null;
  /** The version of that change this view last saved into, opened, or merged with. */
  shown?(): number | null;
  /** How much of the page's change at `version`, made at `at`, this view showed (`DraftWriter.showed`). */
  showed?(change: { version: number; at?: number | undefined }): ReturnType<DraftWriter['showed']>;
  /** Withdraw the change at `version`, which a compared draft of the session holds. */
  withdraw?(version: number): Promise<boolean>;
  /** Drop a publish waiting here for the page (#331): whether there was one. */
  dropPublish?(): Promise<boolean>;
  /** A draft of the page, opened, as a change made with no session is merged from. */
  openDraft?(revisionId: RevisionId): Promise<PagePayload | null>;
  /**
   * A draft saved from this device's queue, as it landed, and the region it
   * was written in. Null where it can't be opened, or, where that may pass,
   * as with no connection, what settles once it is worth another try.
   */
  landedDraft?(
    revisionId: RevisionId,
  ): Promise<{ payload: PagePayload; region: Region } | { again: Promise<void> } | null>;
  /**
   * Whether draft `head` is known to be older than `base`, a draft this
   * session of the app saved on top of it (`DraftOrder.isOlder`, #1844).
   */
  isOlder?(head: RevisionId, base: RevisionId): boolean;
  /** The page's draft head as the server has it now. */
  draftHead(): Promise<RevisionId | null>;
  /** The person chose to save theirs on top of `revisionId` (Save mine on top). */
  onTopOf?(revisionId: RevisionId): void;
  /** The page's draft change waiting on this device, as another window may have saved it. */
  waitingChange?(): Promise<WaitingChange | null>;
  /**
   * Whether this device's queue still holds `revisionId`, a try it recorded
   * for the page (`own`), as the page's own (`holdsTry`, #1155).
   */
  queueHolds?(revisionId: RevisionId): Promise<boolean>;
  /**
   * The page's draft head as the server answers now, and nothing else: no
   * change waiting here, no copy kept on this device, and no state of the
   * draft moved on by asking. Throws while the server can't be asked.
   */
  serverHead?(): Promise<RevisionId | null>;
  /** A merge with the waiting change at `version`, made at `at`, is saved next (`DraftWriter.mergedWith`). */
  mergedWith?(version: number, at: number): void;
  /** The draft that draft `revisionId` was saved on, null for a page's first; throws while it can't be read. */
  basedOn?(revisionId: RevisionId): Promise<RevisionId | null>;
  /** The revision cache's generation; a region opened in an earlier one may be stale. */
  generation(): number;
  /** The vault's epoch, which a lock moves on. */
  epoch(): number;
  /** The space's tree on screen, which the link table is worked out from, if it's loaded. */
  tree(): LinkTree | undefined;
  /**
   * The pages a link in this draft, titled `title`, may name in its table
   * (`draftLinkTargets`), or null until the tree loads.
   */
  linkTargets(title: string): ReadonlySet<PageId> | null;
  /**
   * A save landed, with the vault still unlocked since it started: show the
   * version saved (its title, emoji and region) as the page's, and load the
   * page's heads again. `written` is what the server holds (links renamed),
   * and `basedOn` the version saved over.
   */
  saved(saved: {
    revisionId: RevisionId;
    basedOn: RevisionId;
    written: PagePayload;
    region: Region;
  }): Promise<void>;
  /** Someone else saved first: load their draft, so the conflict prompt knows it. */
  overtaken(): void;
  /** How the draft's wikilinks are read as it opens, off the page's thread (`linksInUse`). */
  readLinks: ReadWikilinks;
  /** Editing live with the others who have the draft open (ADR 0015), where this app may. */
  live?: LivePorts;
};

/**
 * Publishing what a press of **Publish** in a live session took: `publish`
 * publishes the draft it is handed, once `check` passes the payload it
 * opened to publish.
 */
export type LivePublish = <T>(
  publish: (draft: RevisionId, check: (payload: PagePayload) => void) => Promise<T>,
) => Promise<T>;

/** How a draft session joins the page's live session. */
export type LivePorts = {
  /**
   * Whether this app may join now: online, not an agent, and in the browser
   * only over HTTP/2 or later (ADR 0015 decision 10).
   */
  allowed(): boolean;
  /**
   * Join the session from the draft opened (`joinLive`); its stream isn't
   * open yet. `caughtUp` hears what catching up from an ended session kept
   * with unsaved changes came to, when joining found one.
   */
  join(
    opening: {
      revisionId: RevisionId;
      payload: PagePayload;
      region: Region;
    },
    caughtUp?: (caught: CaughtUp) => void,
  ): Promise<LiveParticipant | NotJoined>;
  /** Hear of changes that may change access to the page: marks, keys, owners, the tree. */
  watch?(participant: LiveParticipant): () => void;
  /** Run `run` now if the page is visible, else once it is shown; the result stops waiting. */
  whenVisible?(run: () => void): () => void;
  /**
   * Hold the page's live lock while this draft is in, or joining, its
   * session, so this app's queue holds the page's change back meanwhile
   * (ADR 0015 decision 1). The result lets it go; null where nothing can hold it.
   */
  hold?(): (() => void) | null;
  /**
   * Claim the page's waiting change for putting it into the session, so no
   * other tab or window puts it in at once: the release, or null while
   * another holds it.
   */
  claim?(): Promise<(() => void) | null>;
  /** Ask the server now whether it answers, offline, rather than at the app's next check. */
  ask?(): void;
  /** Whether the app is online. */
  online?(): boolean;
  /** Run `run` once the app is offline, now if it is; the result stops waiting. */
  whenOffline?(run: () => void): () => void;
  /** Whether `head`'s signed `basedOn` chain reaches `ancestor`, within a bounded walk. */
  descends?(head: RevisionId, ancestor: RevisionId): Promise<boolean>;
  /** The page's draft head as the server has it now, opened, which a session with a change waiting here starts from. */
  head?(): Promise<{ revisionId: RevisionId; payload: PagePayload; region: Region } | null>;
};

/** What came of binding the view to a session: `#attachQueued` says what each is. */
type Attached = 'in' | 'overlap' | 'send' | 'failed';

/** What a join that is under way holds, for when the view is bound to its session or isn't. */
type Entering = {
  opening: { revisionId: RevisionId; payload: PagePayload };
  /** The page's change waiting here that it puts in, if any. */
  entry: QueuedPage | null;
  /** Lets the page's live lock go. */
  hold: () => void;
  /** Lets go of that, and of the claim on the change. */
  release: () => void;
  /** The claim on the change as it is now. */
  claim: () => (() => void) | null;
};

/** The live session as the draft view shows it. */
export type LiveShown =
  | { kind: 'live'; status: ParticipantStatus }
  /** Not in one, and why: shown only when it is worth saying. */
  | { kind: 'not-joined'; why: NotJoined }
  /** It left one, and why. */
  | { kind: 'left'; why: Words };

/**
 * What a merge was saved on top of: a draft, opened in `region`, or another
 * window's change waiting on this device, as `windowMergeVersions` read it.
 */
export type MergedOver =
  | {
      kind: 'draft';
      revisionId: RevisionId;
      region: Region;
      /** Its payload: what a merge after this one compares against, if another window typed on. */
      payload: PagePayload;
      /**
       * The links it chose a page for since the merge's base
       * (`pageMerge.linksChosen`).
       */
      links?: ReadonlySet<string>;
      /**
       * Another window's change, which landed: the merge's base. Over its
       * links, a pick made in this one since that base stays.
       */
      window?: PagePayload;
    }
  | WindowChange;

/**
 * Another window's change, as a merge read it, and the draft the merged save
 * goes on: the one that change is on, or this view's own where that is newer.
 */
type WindowChange = {
  kind: 'window';
  onto: RevisionId;
  /** The links its table has a page chosen for since the merge's base, beside its `picks`. */
  links: ReadonlySet<string>;
  /** The merge's base. */
  from: PagePayload;
  /**
   * The pages this view's own saved table has for links theirs chose none
   * for since the older draft it is on, or has only a pick for that is told
   * on its own (`picks`): the merge has theirs' for them (#1852).
   */
  saved: ReadonlyMap<string, PageId>;
} & WaitingChange;

/** What the draft view shows. A new object whenever any of it changes. */
export type DraftSnapshot = {
  status: SaveStatus;
  title: string;
  markdown: string;
  attachments: readonly AttachmentRef[];
  /**
   * The link table the next save starts from, key → page: the one the last
   * save wrote, and this session's picks that it will keep.
   */
  links: ReadonlyMap<string, string>;
  uploading: boolean;
  /** Why the last upload failed, said as it's drawn. */
  uploadError: Words | null;
  /** Why the last save was refused as too large (`PageTooLarge`), said as it's drawn; null once one ends otherwise. */
  tooLarge: Words | null;
  /** What refused the save that stopped saving, while `status` is `'error'`. */
  saveError: unknown;
  /** The page's live session, while this session is in one or once it left one. */
  live: LiveShown | null;
  /** Something to tell the person about putting their typing back, once, said as it's drawn. */
  liveNotice: Words | null;
};

/** What a view shows of a change waiting here, and saves into it from. */
type WaitingAs = Pick<QueuedPage, 'basedOn' | 'payload' | 'picks' | 'live'>;

type Content = Pick<PagePayload, 'title' | 'markdown' | 'attachments'>;

/**
 * One person editing one draft, whichever editor surface is on screen.
 * Edits are saved as encrypted drafts shortly after typing stops. Every
 * save names the draft it was based on, so a change made elsewhere in the
 * meantime is a conflict, never an overwrite.
 *
 * It tracks the draft its next save builds on itself, so its own saves
 * never reload the text being typed; a newer draft from anywhere else
 * (`noticeHead`) stops saving until the person chooses what to keep.
 */
export class DraftSession {
  readonly #ports: DraftPorts;
  #surface: { readonly current: EditorSurfaceHandle | null };
  readonly #autosave: Autosave<() => PagePayload>;
  // The draft the next save builds on, every draft this session has seen as
  // its own (the one it opened and those it saved), and the newer draft
  // someone else saved, once a conflict shows it.
  #base: RevisionId;
  readonly #known: Set<RevisionId>;
  // The tries this device's queue recorded for the page (`own`): its own
  // only while the queue still holds them (`queueHolds`), as one discarded
  // in flight lands as anyone else's save (#1155).
  readonly #queued = new Set<RevisionId>();
  // The draft each of them goes on. The server takes one draft on top of
  // another, so what landed on the draft this view builds on, through its
  // own tries alone, is its only successor (`#goesOn`, #1235).
  readonly #sentOn = new Map<RevisionId, RevisionId>();
  // Those that landed without this view's text going on from them: the
  // queue, holding them no more, says nothing of them (`#judgeQueued`).
  readonly #passed = new Set<RevisionId>();
  // How many saves were asked for, so one made while a draft was opened is told from none.
  #saves = 0;
  // A draft that landed from here with text this view never showed, being opened to be shown.
  #taking: RevisionId | null = null;
  // One that couldn't be opened for now, tried again later (#1825): a window
  // may hear of the landing before it knows that it is back online.
  #toTake: { revisionId: RevisionId } | null = null;
  // Those that landed so, in order: which of them the text still lacks, its
  // base says (`#lacking`), as a merge or a live session may take them in (#1784).
  // `saves` is how many of this session's were answered as it was heard, and
  // `onBase` that it is the draft the text grew from: a page made here,
  // whose first draft another window typed on before it went.
  #unshown: {
    revisionId: RevisionId;
    version: number;
    at: number | undefined;
    saves: number;
    onBase: boolean;
  }[] = [];
  // Each head noticed, counted, so a queue's answer about an older one
  // changes nothing, and the last, judged again as the queue changes.
  #noticed = 0;
  #lastHead: RevisionId | null = null;
  /** That head, while it is passed over as older than this draft's own (`isOlder`). */
  #older: RevisionId | null = null;
  #theirs: RevisionId | null = null;
  #saving = false;
  // Settles once the save on its way is answered.
  #inFlight: Promise<void> | null = null;
  #region: { region: Region; generation: number } | null = null;
  // The version the next save revises, the region its link table was worked
  // out for, and what this session changes in it.
  #payload: PagePayload;
  // Its table cut to what its links use, as it opens or saves first, which
  // saving waits for; done once it has.
  #trimming: Promise<void> | 'done' | null = null;
  #tableRegion: Region;
  #content: Content;
  #extensions: PagePayload['extensions'] = {};
  // What a merge took as theirs, another window's change or a draft, until a
  // save lands: what a merge with that window's next change compares
  // against, as both texts grew from it (ADR 0013, decision 7). Until then,
  // `#payload` is.
  #windowBase: PagePayload | null = null;
  // The pages that merge kept from this view's own table, which `#windowBase` lacks (`WindowChange.saved`).
  #windowSaved: ReadonlyMap<string, PageId> = new Map();
  readonly #picks = new Map<string, PageId>();
  // Those of them made in this view, by key, and not known to be older than
  // another window's (`#sharedPicks`). The others came with a change waiting
  // here, and another window's later choice replaces them.
  readonly #ownPicks = new Set<string>();
  // Those a save has sent since they were picked: only these may another window have had.
  readonly #sentPicks = new Set<string>();
  // The picks kept beside the text this view's grew from, whose table lacks
  // them: with them in it, that text's table tells what others chose since.
  // None once that text is a draft the server has, which worked them in.
  #basePicks: ReadonlyMap<string, PageId> = new Map();
  // The live session's choices between pages of one title as this view last read them.
  #shared = new Map<string, string>();
  // Work still uploading, which saving waits for: files attached here, which
  // the draft shows as uploading, and any other (`track`). And whether the
  // draft is still on screen to take them.
  readonly #uploads = new Set<Promise<void>>();
  #attaching = 0;
  #live = true;
  // The surface has an edit it hasn't reported yet, as a visual one's comes
  // late: the draft shows as unsaved until it does.
  #unreported = false;
  #snapshot: DraftSnapshot;
  readonly #listeners = new Set<() => void>();

  constructor(
    /**
     * The draft as opened, and the region it was opened in. With `theirs`,
     * the draft someone else saved over `base` meanwhile, `payload` is an
     * edit not saved over it, as a change made offline that came back as a
     * conflict (ADR 0009, decision 7): the session opens stopped at it.
     */
    opened: {
      base: RevisionId;
      payload: PagePayload;
      region: Region;
      theirs?: RevisionId | null;
      /** Kept beside it, when it was made from a live session's document. */
      live?: KeptLive | null;
      /** The pages picked for its links, when it is a change waiting here (`QueuedPage.picks`). */
      picks?: QueuedPage['picks'];
    },
    ports: DraftPorts,
    surface: { readonly current: EditorSurfaceHandle | null },
    pace?: Pace,
  ) {
    this.#ports = ports;
    this.#surface = surface;
    this.#base = opened.base;
    this.#known = new Set([opened.base]);
    this.#payload = opened.payload;
    this.#tableRegion = opened.region;
    const { title, markdown, attachments } = opened.payload;
    this.#content = { title, markdown, attachments };
    this.#autosave = new Autosave(
      async (build) => {
        if (this.#settling) await this.#settling;
        const trimming = this.#trim();
        if (trimming) await trimming;
        // Stopped meanwhile, as for Merge… once a session left settled: nothing goes.
        if (this.#autosave.isStopped()) return false;
        // Over, its text the queue's or discarded: nothing goes, nor stays for a flush to try again.
        if (this.#dropped) return;
        // Built only now, it takes what was typed while it waited (#661).
        this.#autosave.takeWaiting();
        return this.#save(build());
      },
      (status, saveError) => {
        // In a live session, the session's saver saves (ADR 0015 decision 5).
        if (this.#participant) return;
        this.#set({ status: this.#shown(status), saveError });
        // Saved outside a session: join one, so saves from here aren't someone else's to it.
        if (status === 'saved') this.#joinSoon();
        // Another window's text may have landed while it saved, which this one lacks.
        if (status !== 'saving' && status !== 'error' && status !== 'too-large') {
          this.#lookAtLandings();
        }
      },
      pace,
    );
    this.#snapshot = {
      status: 'saved',
      ...this.#content,
      links: linkTableOf(this.#payload),
      uploading: false,
      uploadError: null,
      tooLarge: null,
      saveError: undefined,
      live: null,
      liveNotice: null,
    };
    this.#bringPicks(opened.picks ?? {});
    this.#snapshot = { ...this.#snapshot, links: this.#table() };
    // Made from a live session's document: its base's text, which Merge… starts from.
    this.#keptLive = opened.live ?? null;
    if (opened.theirs) {
      this.#theirs = opened.theirs;
      this.#autosave.hold(() => this.#current());
    }
  }

  /**
   * Cut the table to what the draft's links use, no old key a rename kept,
   * once: as it opens (`open`), or before its first save. So are the picks
   * that came with it, as one for a link taken out since. A session React
   * makes and drops reads nothing.
   */
  #trim(): Promise<void> | null {
    if (this.#trimming === 'done') return null;
    const trimmed = this.#payload;
    if (this.#trimming) return this.#trimming;
    // Read once, for both.
    let reading: ReturnType<ReadWikilinks> | null = null;
    const read: ReadWikilinks = (markdown) => (reading ??= this.#ports.readLinks(markdown));
    const brought = new Map([...this.#picks].filter(([key]) => !this.#ownPicks.has(key)));
    const picked = withLinkPicks(withoutLinkTable(trimmed), brought);
    const trimming = Promise.all([
      linksInUse(trimmed, read),
      brought.size > 0 ? linksInUse(picked, read) : picked,
    ]).then(([inUse, pickedInUse]) => {
      // Another draft shown meanwhile (`#take`) is trimmed in its turn.
      if (this.#trimming !== trimming) return;
      this.#trimming = 'done';
      // A merge saved meanwhile replaced the payload whole.
      if (this.#payload === trimmed) this.#payload = inUse;
      const used = linkTableOf(pickedInUse);
      for (const key of brought.keys()) {
        if (!used.has(key) && !this.#ownPicks.has(key)) this.#picks.delete(key);
      }
      this.#set({ links: this.#table() });
    });
    return (this.#trimming = trimming);
  }

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  snapshot = (): DraftSnapshot => this.#snapshot;

  #shown(status: SaveStatus): SaveStatus {
    return status === 'saved' && this.#unreported ? 'pending' : status;
  }

  #set(changes: Partial<DraftSnapshot>) {
    this.#snapshot = { ...this.#snapshot, ...changes };
    for (const listener of this.#listeners) listener();
  }

  /** The payload the next save writes: in a live session, the shared document's. */
  #current(): PagePayload {
    if (this.#participant) {
      try {
        return this.#participant.currentPayload();
      } catch {
        // A value the document refused as it was placed: the session leaves.
      }
    }
    // Outside a session, a save never carries what a session draft said it held.
    return withoutLiveState(
      revisePayload(
        { kind: 'current', payload: this.#payload },
        { ...this.#content, extensions: this.#extensions },
      ),
    );
  }

  // A save builds its payload when it runs, not when it's asked for: a save
  // landing before it may change the table and the region it was worked out
  // for, and the two must go together.
  #schedule() {
    this.#autosave.schedule(() => this.#current());
  }

  #change(changes: Partial<Content>) {
    this.#content = { ...this.#content, ...changes };
    this.#set(changes);
    this.#schedule();
  }

  /** The surface's text, if it holds an edit it hasn't reported yet. */
  #pull() {
    const surface = this.#surface.current;
    // In a live session, the parts as the editor holds them, never split again.
    const parts = this.#participant ? surface?.parts?.() : undefined;
    if (parts) return this.editParts(parts);
    const markdown = surface?.read();
    if (markdown !== undefined) this.edit(markdown);
  }

  /**
   * The page editor's frontmatter and body after the person edited them:
   * in a live session, each into its own part of the shared document as
   * the smallest change, as the editor holds them, so body text that reads
   * like frontmatter stays in the body.
   */
  editParts({ frontmatter, body }: MarkdownParts) {
    const participant = this.#participant;
    if (!participant) return this.edit(joinPage(frontmatter, body));
    this.#unreported = false;
    participant.change({ texts: { frontmatter: frontmatter ?? '', body } });
  }

  setTitle(title: string) {
    if (this.#participant) return this.#participant.change({ texts: { title } });
    this.#change({ title });
  }

  /**
   * The draft this session opened or last saved, when everything shown is
   * in it: null while an edit waits to be saved, is saving, or conflicts.
   */
  savedRevision(): RevisionId | null {
    this.#pull();
    if (this.#participant) {
      const status = this.#participant.status();
      return status.saved ? status.head : null;
    }
    return this.#snapshot.status === 'saved' && !this.#saving ? this.#base : null;
  }

  /** The surface's text after the person edited it. */
  edit(markdown: string) {
    this.#unreported = false;
    if (this.#participant) {
      // Into the shared document, as the smallest change to each part: the
      // parts as the page editor holds them, never split again, so body text
      // that reads like frontmatter stays in the body.
      const held = this.#surface.current?.parts?.();
      const parts = held && joinPage(held.frontmatter, held.body) === markdown ? held : null;
      const { frontmatter, body } = parts ?? splitFrontmatter(markdown);
      return this.#participant.change({ texts: { frontmatter: frontmatter ?? '', body } });
    }
    if (markdown !== this.#content.markdown) this.#change({ markdown });
    // Text the draft already has, as an edit undone or already read, changes nothing.
    else if (this.#snapshot.status !== this.#autosave.status)
      this.#set({ status: this.#autosave.status });
  }

  /** The person edited in the surface, which will report the text later. */
  editing() {
    this.#unreported = true;
    if (this.#snapshot.status === 'saved') this.#set({ status: 'pending' });
  }

  /**
   * Change the draft from outside the surface, as the cover pickers do,
   * given the draft as it is now. It saves with the rest. `extensions`
   * replaces only the namespaces it names.
   */
  revise(changes: (current: PagePayload) => PayloadChanges) {
    this.#pull();
    if (this.#participant) return this.#reviseLive(changes(this.#current()));
    const { extensions, ...content } = changes(this.#current());
    if (extensions) this.#extensions = { ...this.#extensions, ...extensions };
    if (content.markdown !== undefined && content.markdown !== this.#content.markdown)
      this.#surface.current?.replace(content.markdown);
    this.#change(content);
  }

  /**
   * In a live session, a change made on an older draft, whose payload was
   * `base`, merged by block from it into the page as it is now, as the
   * person's change (ADR 0015 decision 8). False, changing nothing, where
   * it overlaps what changed since.
   */
  reviseFrom(base: PagePayload, changes: PayloadChanges): boolean {
    if (!this.#participant) return false;
    this.#pull();
    const current = this.#current();
    const yours = revisePayload({ kind: 'current', payload: base }, changes);
    // Within a second, as a fold's: one too large to merge here is refused.
    const merged = mergeByBlock(base, yours, current);
    if (!merged) return false;
    const { title, markdown, attachments } = merged;
    this.#reviseLive(
      {
        title,
        markdown,
        attachments,
        extensions: over(current.extensions, held(merged.extensions)),
      },
      { byLines: true },
    );
    return true;
  }

  removeAttachment(id: string) {
    if (this.#participant) {
      return this.#participant.change({ entries: [{ root: 'attachments', key: id, value: null }] });
    }
    this.#change({ attachments: this.#content.attachments.filter((a) => a.id !== id) });
  }

  /** The pages a link in this draft may name, as it's titled now; null until the tree loads. */
  linkTargets(): ReadonlySet<PageId> | null {
    return this.#ports.linkTargets(this.#content.title);
  }

  /**
   * Links written `key` mean this page, from the next save on, if a link in
   * this draft may name it. Returns whether the pick is recorded: one that
   * saving would refuse isn't, and the link's earlier entry stays.
   */
  chooseLink(key: string, pageId: PageId): boolean {
    if (!this.linkTargets()?.has(pageId)) return false;
    this.#picks.set(key, pageId);
    this.#ownPicks.add(key);
    this.#sentPicks.delete(key);
    if (this.#participant) {
      // The session's saver saves it: not put into a later one again, over a page chosen since.
      this.#sentPicks.add(key);
      this.#participant.change({
        entries: [{ root: 'links', key, value: JSON.stringify(pageId) }],
      });
    }
    this.#set({ links: this.#table() });
    // In a live session, the session's saver saves it.
    if (!this.#participant) this.#schedule();
    return true;
  }

  // The table the last save wrote, and the picks it will keep. Every pick
  // is sent with every save until a saved table holds it; one the audience
  // rule refuses there leaves the link's entry as it was. Those a waiting
  // change came with show before the tree loads, too.
  #table(): ReadonlyMap<string, string> {
    const allowed = this.linkTargets();
    const saved = linkTableOf(this.#participant?.headPayload ?? this.#payload);
    const holding = [...this.#picks].filter(([, pageId]) => allowed?.has(pageId) ?? true);
    const table = new Map<string, string>([...saved, ...holding]);
    const shown = this.#snapshot.links;
    const same = shown.size === table.size && [...table].every(([k, v]) => shown.get(k) === v);
    return same ? shown : table;
  }

  /**
   * This view shows a change waiting here: the pages picked for its links,
   * kept beside it, go with this view's saves from now on, until a saved
   * table holds them (#1765). With `ownFirst`, not over one made here, as
   * in a merge with another window's change.
   */
  #bringPicks(picks: QueuedPage['picks'], { ownFirst = false } = {}) {
    this.#basePicks = new Map(Object.entries(picks));
    for (const [key, pageId] of this.#basePicks) {
      if (ownFirst && this.#picks.has(key) && this.#ownPicks.has(key)) continue;
      this.#picks.set(key, pageId);
      this.#ownPicks.delete(key);
    }
  }

  /**
   * The text this view's grew from, with the picks kept beside it in its
   * table: what choices made elsewhere since are told against, one back to
   * the page the link opened before among them.
   */
  #sharedText(): PagePayload {
    return withLinkPicks(this.#windowBase ?? this.#payload, this.#basePicks);
  }

  /**
   * Both texts of a merge between two windows grew from `base`: a pick saved
   * from here that it holds already is one the other window had, so what
   * that chose since is newer (#1858). One not saved yet is the latest.
   */
  #sharedPicks(base: PagePayload) {
    const held = linkTableOf(base);
    for (const [key, pageId] of this.#picks) {
      if (this.#sentPicks.has(key) && held.get(key) === pageId) this.#ownPicks.delete(key);
    }
  }

  /** Drop the picks a waiting change came with for `links`, which another window chose a page for since. */
  #dropBrought(links: ReadonlySet<string>) {
    for (const key of links) if (!this.#ownPicks.has(key)) this.#picks.delete(key);
  }

  /** The picks to keep beside `payload` on this device: those its table doesn't hold. */
  #picksBeside(payload: PagePayload): { linkChoices?: ReadonlyMap<string, PageId> } {
    const table = linkTableOf(payload);
    const picks = [...this.#picks].filter(([key, pageId]) => table.get(key) !== pageId);
    return picks.length > 0 ? { linkChoices: new Map(picks) } : {};
  }

  /**
   * Drop the picks a save sent (`sent`) that `saved`, the table the next
   * save builds on, now holds, unless picked again since: from then on that
   * table carries them, and a later restore or another's pick replaces them
   * there (#969), never undone by a pick still sent from here.
   */
  #retireSaved(sent: ReadonlyMap<string, PageId>, saved: ReadonlyMap<string, PageId>) {
    for (const [key, pageId] of sent) {
      if (this.#picks.get(key) === pageId && saved.get(key) === pageId) this.#picks.delete(key);
    }
  }

  /**
   * Drop the picks that the draft head this view goes on from, as a session
   * left, holds: sent again from here, one would go over a page chosen in a
   * later session (#969).
   */
  #retireHeld() {
    this.#retireSaved(new Map(this.#picks), linkTableOf(this.#payload));
  }

  async #save(next: PagePayload) {
    this.#saves++;
    this.#saving = true;
    let answered = () => {};
    this.#inFlight = new Promise((resolve) => (answered = resolve));
    const epoch = this.#ports.epoch();
    const generation = this.#ports.generation();
    const previous = this.#region;
    const tree = this.#ports.tree();
    const basedOn = this.#base;
    const sent = new Map(this.#picks);
    let saved: {
      revisionId: RevisionId;
      basedOn: RevisionId;
      written: PagePayload;
      region: Region;
    };
    try {
      const {
        revisionId,
        region,
        payload: written,
        inUse,
      } = await this.#ports.saveDraft({
        basedOn,
        ...(previous?.generation === generation ? { basedOnRegion: previous.region } : {}),
        tableRegion: this.#tableRegion,
        payload: next,
        ...(tree ? { tree } : {}),
        ...(sent.size > 0 ? { linkChoices: sent } : {}),
        // Kept beside it if it goes into this device's queue; none once its base
        // moved on. A put-in's mark is the queue's to turn into a base.
        ...(!this.#keptLive?.putIn && { live: this.#keptLive, ...doubtOf(this.#keptLive) }),
      });
      saved = { revisionId, basedOn, written, region };
      // On the server: what comes next grows from this draft, not from a session's base.
      if (revisionId !== basedOn) {
        this.#keptLive = null;
        this.#putBack = null;
      }
      this.#known.add(revisionId);
      for (const [key, pageId] of sent)
        if (this.#picks.get(key) === pageId) this.#sentPicks.add(key);
      this.#windowBase = null;
      // A save into this device's queue keeps its base, and one sent from
      // there may have landed meanwhile (`landed`): that one stays the base.
      if (this.#base === basedOn) {
        this.#base = revisionId;
        this.#region = { region, generation };
      }
      // A link may now name its page's current title. Show it, unless the
      // person typed on meanwhile: then the next save builds on the table
      // that went with the text on screen, and renames it again.
      this.#pull();
      const renamed = written.markdown !== next.markdown;
      const shown = !renamed || this.#content.markdown === next.markdown;
      this.#payload = shown ? inUse : next;
      // Beside it still, in this device's queue, or not in the table it goes on with.
      this.#basePicks = revisionId === basedOn || !shown ? sent : new Map();
      this.#retireSaved(sent, linkTableOf(this.#payload));
      if (shown) this.#tableRegion = region;
      if (renamed && shown && this.#live) {
        this.#surface.current?.replace(written.markdown);
        this.#content = { ...this.#content, markdown: written.markdown };
      }

      this.#set({ markdown: this.#content.markdown, links: this.#table(), tooLarge: null });
    } catch (error) {
      if (error instanceof ApiError && error.code === 'stale-head') this.#ports.overtaken();
      this.#set({ tooLarge: error instanceof PageTooLarge ? tooLargeText(error) : null });
      throw error;
    } finally {
      this.#saving = false;
      answered();
    }
    if (this.#ports.epoch() === epoch) await this.#ports.saved(saved);
  }

  /**
   * Press **Publish** in the page's live session (ADR 0015 decision 5):
   * what the editor shows now, the edit it hasn't reported yet included, is
   * what gets published, by the function this returns; null when this draft
   * isn't in a session. Throws when it can't be published as it is.
   */
  pressLive(): LivePublish | null {
    const participant = this.#participant;
    if (!participant) return null;
    this.#pull();
    // A file not in yet would go out without it.
    if (this.#uploads.size > 0) throw new Error(said('draft.uploading'));
    const pressed = participant.press(() => this.#surface.current?.behind?.() ?? false);
    return (publish) => participant.publish(publish, pressed);
  }

  /** Save what's typed now, without waiting for files still uploading. */
  async flushSaves(): Promise<void> {
    this.#pull();
    const participant = this.#participant;
    if (participant) {
      await participant.saveNow();
      // Left meanwhile: what it held is saved from outside, once it settles.
      if (this.#participant !== participant) return this.flushSaves();
      return;
    }
    // A session left saves what it held once it settles.
    if (this.#settling) {
      await this.#settling;
      return this.flushSaves();
    }
    await this.#autosave.flush();
  }

  /**
   * Save everything outstanding (`flush`) unless the app is offline, or goes
   * offline first, when a live session has no answer to wait for (#1906).
   * Whether it stayed online.
   */
  async flushOnline(): Promise<boolean> {
    return !(await this.#offlineBefore(this.flush()));
  }

  /**
   * Save what's typed before a lock, or else keep it on this device, to be
   * put back on the next join. In a live session, offline, nothing sent is
   * answered until the session gives up, 25 s after its stream broke: what is
   * typed is kept at once instead (#1896). The session goes on, as the lock
   * may still be refused. What can't be kept waits for that end, as it may
   * be saved from outside then.
   */
  async saveOrKeep(): Promise<void> {
    const saved = this.flushSaves();
    if (this.#participant && (await this.#offlineBefore(saved))) {
      await this.#keepUnsaved();
      if (!this.hasUnsaved()) return;
    }
    await saved;
    await this.#keepUnsaved();
  }

  // Changed while it was being kept, by the person or someone else: kept again, a few times at most.
  async #keepUnsaved(): Promise<void> {
    for (let tries = 0; tries < 3 && this.hasUnsaved(); tries++) {
      if (!(await this.keepOnDevice())) return;
    }
  }

  // Whether the app is offline, or goes offline, before `done` settles.
  async #offlineBefore(done: Promise<void>): Promise<boolean> {
    let stop: (() => void) | undefined;
    const offline = new Promise<true>((resolve) => {
      stop = this.#ports.live?.whenOffline?.(() => resolve(true));
    });
    const settled = done.then(
      () => false,
      () => false,
    );
    try {
      return await Promise.race([settled, offline]);
    } finally {
      stop?.();
    }
  }

  // Leaving the page last kept its typing on this device rather than saving it (`flushOrKeep`).
  #leftKept = false;
  // The page is off screen, this session going on (`goOn`).
  #away = false;

  /**
   * Save everything outstanding (`flush`), as before leaving the page. In a
   * live session, offline, no save is answered until the session gives up:
   * what is typed is kept on this device at once instead, and the session
   * goes on without its editor (`unfinished`, #1906). What can't be kept
   * waits for that end, as before.
   */
  async flushOrKeep(): Promise<void> {
    this.#leftKept = false;
    await Promise.all(this.#uploads);
    const saved = this.flushSaves();
    if (this.#participant && (await this.#offlineBefore(saved))) {
      await this.#keepUnsaved();
      if (!this.hasUnsaved()) {
        this.#leftKept = this.#kept !== null;
        return;
      }
    }
    await saved;
  }

  /**
   * Whether this session, its page left with its typing kept on this device
   * (`flushOrKeep`), still has to save it: it is in its live session, and no
   * draft it compared holds what was kept, or it is on the way back into
   * one. Not once the person has to choose, which the change kept says as
   * the page is opened again.
   */
  unfinished(): boolean {
    if (!this.#leftKept || this.#dropped || this.#autosave.isStopped()) return false;
    if (this.#settling || this.#joining) return true;
    if (this.#participant) return this.#kept !== null || this.#ownUnsaved();
    return (
      this.#rejoinHold !== null || this.#autosave.isSaving() || this.#autosave.unsaved() !== null
    );
  }

  /** The page is on screen, in the editor at `surface`, maybe again (`goOn`). */
  showIn(surface: { readonly current: EditorSurfaceHandle | null }) {
    this.#surface = surface;
    this.#away = false;
    this.#showParts();
  }

  // Shown again in its live session, the editor read the text whole: body
  // text that reads like frontmatter is the body's, as the document has it.
  #showParts() {
    if (this.#participant) this.#fromDocument(true);
  }

  /** The page is off screen, and this session goes on, as it is `unfinished`. */
  goOn() {
    this.#away = true;
    // Typed since it was kept, as the page was going.
    if (this.hasUnsaved()) void this.keepOnDevice();
  }

  /**
   * Whether what this session kept on this device waits there as it was
   * kept: true with nothing kept. Throws where that can't be read for now.
   */
  async asKept(): Promise<boolean> {
    // One being kept now has its version once it is.
    while (this.#keeping) await this.#keeping.catch(() => false);
    const kept = this.#kept;
    if (!kept) return true;
    const entry = (await this.#ports.joinEntry?.())?.entry;
    return this.#kept !== kept || entry?.version === kept.version;
  }

  /** Save everything outstanding, including files still uploading once they're added. */
  async flush() {
    await Promise.all(this.#uploads);
    await this.flushSaves();
  }

  /**
   * `flush`, and throw if anything is still unsaved, so callers don't move on.
   * A conflict is named first: any edit it holds back can't save until the
   * person chooses which draft to keep. A save that failed otherwise keeps
   * its edit, so it is caught as unsaved. Last, what another window wrote
   * that landed and isn't on screen yet: the draft as the server has it isn't
   * what the person acts on then, as with Publish. Shown in a moment, it is;
   * else this is refused, and shown once it can be opened.
   */
  async saveOrThrow() {
    await this.flush();
    if (this.#participant) {
      if (this.#participant.status().saved) return;
      const tooLarge = liveTooLarge(this.#participant.status());
      throw new Error(
        tooLarge ? said('draft.tooLargeFirst', { why: tooLarge() }) : said('draft.notSaved'),
      );
    }
    if (this.#autosave.status === 'conflict') throw new DraftConflict();
    const { status, tooLarge } = this.#snapshot;
    if (this.#autosave.unsaved() !== null)
      throw new Error(
        status === 'too-large' && tooLarge
          ? said('draft.tooLargeFirst', { why: tooLarge() })
          : said('draft.notSaved'),
      );
    // Opened here, though it may be on its way already: nothing may be, as in a live session just left.
    const lacking = this.#lacking();
    if (lacking && !this.#waitsToTake()) await this.#take(lacking);
    if (this.#theirs !== null) throw new DraftConflict();
    if (this.#lacking()) throw new Error(said('draft.notShownYet'));
  }

  /** The page's draft head as last loaded: one this session didn't make means someone else saved. */
  noticeHead(head: RevisionId | null) {
    const noticed = ++this.#noticed;
    this.#lastHead = head;
    // In a live session, the session's stream says what the head is.
    if (this.#participant) return;
    // A session left says, as it settles, which drafts are this draft's own:
    // the page's head heard meanwhile is judged once it has. On the way back
    // into one, what's kept here goes in by block, whatever saved meanwhile:
    // the head heard is judged only if the page's live lock goes without a join.
    // While an editor waits to be bound to the session it is in, that says it too.
    if (this.#settling || this.#rejoinHold || this.#entering) {
      this.#headHeard = { head };
      return;
    }
    // A save in flight may already be the head before its answer arrives.
    if (!head || this.#known.has(head) || this.#saving) return;
    // Offline, what the device kept from before this app's last saves (#1844).
    this.#older = this.#ports.isOlder?.(head, this.#base) ? head : null;
    if (this.#older) return void this.#judgeOlder(head, noticed);
    // Being opened, or to be once it can: `#take` says what it is.
    if (head === this.#taking || (head === this.#toTake?.revisionId && this.#waitsToTake())) return;
    if (this.#queued.has(head) && this.#ports.queueHolds) {
      void this.#judgeQueued(head, noticed);
      return;
    }
    if (this.#queued.has(head)) return;
    if (this.#keptLive && !this.#keptLive.putIn && this.#untouched() && this.#ports.live) {
      // Only while that change still waits, and another tab holds it.
      void this.#keptElsewhere().then((elsewhere) => {
        if (!elsewhere && !this.#participant && !this.#theirs) this.#conflictAt(head);
      });
      return;
    }
    this.#conflictAt(head);
  }

  // `head`, a try the queue recorded, is someone else's save only once the
  // queue holds it no more (#1155) and the server itself still names it
  // its head (`serverHead`): a head loaded before a later landing, as a
  // publish's draft its change went on top of, is no conflict. Either that
  // can't be asked leaves it as its own for now, judged again as the queue
  // next changes. An answer that comes once another head was noticed, the
  // draft closed, or the vault locked, changes nothing.
  async #judgeQueued(head: RevisionId, noticed: number) {
    const epoch = this.#ports.epoch();
    const still = () => noticed === this.#noticed && this.#live && this.#ports.epoch() === epoch;
    const held =
      !this.#passed.has(head) && (await this.#ports.queueHolds?.(head).catch(() => true));
    if (held !== false || !still()) return;
    const now = await this.#ports.serverHead?.().catch(() => undefined);
    if (now !== head || !still() || !this.#queued.delete(head)) return;
    this.noticeHead(head);
  }

  /**
   * The queue changed for this page, as another window saved, discarded or
   * sent its change: a head it held as this session's own is judged again,
   * and so is one passed over as older, as what was sent may have been
   * refused for a newer draft (#1844).
   */
  queueChanged() {
    const head = this.#lastHead;
    if (!head || this.#known.has(head)) return;
    if (this.#queued.has(head) || this.#older === head) this.noticeHead(head);
  }

  // `head`, an older draft than the one the page's change is on, still stands
  // for a newer one once that change came back refused for it, as another tab
  // that sent it knows and this one may not. Looked at each time the head is
  // noticed, as typing or a save on its way leaves an answer for the next.
  async #judgeOlder(head: RevisionId, noticed: number) {
    const epoch = this.#ports.epoch();
    const entry = await this.#ports.entryNow?.().catch(() => null);
    if (entry?.failure?.kind !== 'conflict' || !this.#live) return;
    if (noticed !== this.#noticed || this.#ports.epoch() !== epoch) return;
    if (!this.#participant && !this.#settling && !this.#rejoinHold) this.#conflictAt(head);
  }

  #conflictAt(head: RevisionId) {
    if (this.#known.has(head) || this.#queued.has(head) || this.#saving) return;
    this.#theirs = head;
    this.#autosave.conflict();
  }

  // Whether the change this view shows still waits here and another tab of this app holds it.
  async #keptElsewhere(): Promise<boolean> {
    const live = this.#ports.live;
    const waiting = await this.#ports.waitingChange?.().catch(() => null);
    if (!waiting || !live?.claim || this.#ports.seen?.() !== waiting.version) return false;
    const claim = await live.claim().catch(() => null);
    claim?.();
    return claim === null;
  }

  hasUnsaved() {
    if (this.#settling) return true;
    if (this.#participant) {
      // Only the person's own typing: others' is theirs to save. Kept on
      // this device as it is now, it is put back on the next join.
      return this.#unreported || (this.#ownUnsaved() && !this.#keptFresh);
    }
    return this.#unreported || this.#autosave.unsaved() !== null;
  }

  /**
   * `revisionId`, a version of this draft sent from this device's queue on
   * top of `basedOn`, is this session's own: the page's head naming it isn't
   * a conflict.
   */
  own(revisionId: RevisionId, basedOn?: RevisionId | null) {
    this.#queued.add(revisionId);
    if (basedOn) this.#sentOn.set(revisionId, basedOn);
  }

  /**
   * What the queue said of the page before this session listened, in order
   * (#1235): its tries are this session's own, and a landing counts where it
   * went on top of the draft this view opened on. Any other is no more this
   * view's own than another device's save: a conflict where the server says
   * it is the head, as another draft came between, and nothing where the
   * view opened on a later one.
   */
  sentBefore(
    sent: readonly {
      kind: 'recorded' | 'landed';
      revisionId: RevisionId;
      basedOn?: RevisionId | null | undefined;
      version?: number | undefined;
      at?: number | undefined;
    }[],
    /**
     * Which change waiting here the view opened on (its `at`), or null for
     * the draft itself. One made since what landed went, on the old draft,
     * lacks that text, though its version is the later.
     */
    openedAt: number | null,
  ) {
    for (const { kind, revisionId, basedOn } of sent) {
      if (kind === 'recorded') this.own(revisionId, basedOn);
    }
    const opened = this.#base;
    for (const { kind, revisionId, version, at } of sent) {
      if (kind !== 'landed') continue;
      if (revisionId === this.#base) {
        // The page was made meanwhile, its first draft with the ID it had as
        // it waited: maybe with more than this view opened on (#1817).
        const older = version !== undefined && this.#ports.showed?.({ version, at }) === 'older';
        if (older) this.landed(revisionId, version, at);
        continue;
      }
      // Once that change's landing is taken, or being opened, one made after it went on top of it.
      const taken = this.#base !== opened || this.#taking !== null;
      const own = openedAt === null || openedAt === at || taken;
      if (own && version !== undefined && this.#goesOn(revisionId, this.#base)) {
        this.landed(revisionId, version, at);
      } else this.#passed.add(revisionId);
    }
  }

  // Whether `revisionId` went on top of `from`, with only this device's tries between.
  #goesOn(revisionId: RevisionId, from: RevisionId): boolean {
    let at: RevisionId | undefined = revisionId;
    for (let steps = 0; at !== undefined && steps <= this.#sentOn.size; steps++) {
      at = this.#sentOn.get(at);
      if (at === from) return true;
    }
    return false;
  }

  // The newest draft that landed from here whose text this view lacks: one
  // on top of the draft its text grew from, or that draft itself (`onBase`).
  // Not that one where this view has saved into, or merged with, a change made
  // since: a merge holds it, and a save on a page's first draft, which keeps
  // its ID as it lands, is refused where it lacks that text (#1817).
  #lacking(): RevisionId | null {
    const lacked = this.#unshown.findLast(
      (landing) =>
        !this.#shows(landing) &&
        (landing.revisionId === this.#base
          ? landing.onBase && (this.#ports.shown?.() ?? 0) <= landing.version
          : this.#goesOn(landing.revisionId, this.#base)),
    );
    return lacked?.revisionId ?? null;
  }

  // Whether what couldn't be opened for now is still to be shown: no merge took it in since.
  #waitsToTake(): boolean {
    return this.#toTake !== null && this.#toTake.revisionId === this.#lacking();
  }

  /** Whether the conflict on screen is with what another window of this device wrote, which landed. */
  lacksLanded(): boolean {
    if (this.#theirs === null) return this.#lacking() !== null;
    return this.#unshown.some(({ revisionId }) => revisionId === this.#theirs);
  }

  // Look again at what landed without this view showing it, as once a save
  // is answered or a live session left, which may have taken it in.
  #lookAtLandings() {
    const lacking = this.#lacking();
    if (lacking && lacking !== this.#taking) void this.#take(lacking);
  }

  // The page's change landed as `revisionId` with text this view never
  // showed, as another window typed it (#1784), or as it landed before this
  // view listened (#1235). A view the person changed nothing in shows it.
  // One they typed in meets it as a conflict, as its next save would
  // otherwise go on top of text it lacks.
  async #take(revisionId: RevisionId) {
    // The queue holds it no more: only the server says whether it is the head (`#judgeQueued`).
    this.#passed.add(revisionId);
    // A live session's text comes from its document, which takes the draft
    // in: looked at again once it is left.
    if (this.#participant || this.#settling || this.#rejoinHold) return;
    if (this.#theirs) {
      // Still another window's, which typed on.
      if (this.lacksLanded()) this.#theirs = this.#lacking() ?? this.#theirs;
      return;
    }
    if (this.#lacking() !== revisionId) {
      if (this.#lastHead === revisionId) this.noticeHead(revisionId);
      return;
    }
    const epoch = this.#ports.epoch();
    const base = this.#base;
    // Text saved since it was heard, or on its way then, isn't in what landed:
    // into this device's queue it goes on this base, and counts as saved.
    const landing = this.#unshown.find((each) => each.revisionId === revisionId);
    this.#taking = revisionId;
    this.#toTake = null;
    const landed = await this.#ports.landedDraft?.(revisionId).catch(() => null);
    // Whether that is a page's first draft as it was made whole, not one its
    // files still wait to go on top of, which this view then still lacks (#1817).
    const whole = landing?.onBase === true && (await this.#ports.lacksFirst?.(revisionId)) === true;
    // Another landed on top meanwhile, which is taken in its place.
    if (this.#taking !== revisionId) return;
    this.#taking = null;
    if (!this.#live || this.#ports.epoch() !== epoch) return;
    if (this.#participant || this.#theirs || this.#base !== base) return;
    // Judged once the save on its way is answered (`#lookAtLandings`).
    if (this.#autosave.isSaving()) return;
    this.#pull();
    // Typed, or saved, since the landing was heard.
    const touched = this.#saves !== landing?.saves || !this.#asSaved();
    // Or its text is in a change made since the one that landed, saved before that was heard.
    const apart = (this.#ports.shown?.() ?? 0) > (landing?.version ?? 0);
    if (landed && 'again' in landed && !touched && !apart && !this.#autosave.isStopped()) {
      // Nothing here to choose between: shown once it opens. Typed in
      // meanwhile, it is a conflict then (`#lookAtLandings`).
      const wait = (this.#toTake = { revisionId });
      void landed.again.then(() => {
        if (!this.#live || this.#toTake !== wait) return;
        // Over, also where a live session joined meanwhile leaves it be.
        this.#toTake = null;
        this.#lookAtLandings();
      });
      return;
    }
    if (!landed || 'again' in landed || touched || apart || this.#autosave.isStopped()) {
      this.#queued.delete(revisionId);
      this.#theirs = revisionId;
      return this.#autosave.conflict();
    }
    this.#tookIn(revisionId);
    // Its ID is the one this view was on: only this says its text is in (`lacksFirst`).
    if (whole && landing.at !== undefined) {
      this.#ports.mergedWith?.(landing.version, landing.at);
    }
    // Everything here is saved, so no pick made here is newer than what landed (#1858).
    this.#ownPicks.clear();
    this.#dropBrought(pageMerge.linksChosen(this.#sharedText(), landed.payload));
    this.#payload = landed.payload;
    this.#basePicks = new Map();
    this.#tableRegion = landed.region;
    this.#retireSaved(new Map(this.#picks), linkTableOf(landed.payload));
    // Its table is cut to what its links use before the next save, as one opened is.
    this.#trimming = null;
    this.#region = null;
    this.#keptLive = null;
    this.#putBack = null;
    const { title, markdown, attachments } = landed.payload;
    this.#content = { title, markdown, attachments };
    this.#extensions = {};
    this.#surface.current?.replace(markdown);
    this.#set({ ...this.#content, links: this.#table(), status: 'saved' });
    this.#joinTries = 0;
    this.#joinSoon();
  }

  // This view's text holds the draft `revisionId`, whole, which its next save goes on.
  #tookIn(revisionId: RevisionId) {
    this.#goOnFrom(revisionId);
    this.#unshown = this.#unshown.filter((landing) => landing.revisionId !== revisionId);
  }

  #goOnFrom(revisionId: RevisionId) {
    this.#base = revisionId;
    this.#known.add(revisionId);
  }

  // Whether this view showed the page's change as it is in `change`.
  #shows(change: { version: number; at?: number | undefined }): boolean {
    return (this.#ports.showed?.(change) ?? 'held') === 'held';
  }

  // Whether the view holds nothing its last save, or the draft it opened, lacks: a cover saved since counts as saved.
  #asSaved(): boolean {
    const text = ({ title, markdown, attachments, extensions }: PagePayload) =>
      JSON.stringify([title, markdown, attachments, held(extensions)]);
    return (
      this.#autosave.unsaved() === null &&
      !this.#unreported &&
      text(this.#current()) === text(this.#payload)
    );
  }

  /**
   * `revisionId`, sent from this device's queue, landed: the next save goes
   * on top of it, as after one of this session's own, its region opened
   * afresh. `version` is the page's change's as it went, and `at` which
   * change it was. One whose text this view never showed, as another window
   * typed it, it shows, or meets as a conflict (`#take`, #1784).
   */
  landed(revisionId: RevisionId, version?: number, at?: number) {
    if (version !== undefined && !this.#shows({ version, at })) {
      const onBase = revisionId === this.#base;
      // The draft this view opened from the server, said again: it has that text.
      if (onBase && this.#ports.showed?.({ version, at }) !== 'older') return;
      const saves = this.#saves - Number(this.#saving);
      this.#unshown.push({ revisionId, version, at, saves, onBase });
      return void this.#take(revisionId);
    }
    this.#goOnFrom(revisionId);
    // What comes next grows from what landed, not from a session's base; a
    // change kept from a session was what the view shows, which landed.
    if (this.#keptLive && !this.#participant && this.#autosave.unsaved() === null) {
      this.#payload = this.#current();
    }
    this.#keptLive = null;
    this.#putBack = null;
    this.#region = null;
    // The change waiting on this device is sent: the session can be joined now.
    this.#joinTries = 0;
    // Looked up before the session is joined, which opens on what this view holds.
    const before = this.#retiring;
    const epoch = this.#ports.epoch();
    const run: Promise<void> = (async () => {
      await before;
      await this.#retireLanded(revisionId, epoch);
    })().finally(() => {
      if (this.#retiring === run) this.#retiring = null;
    });
    this.#retiring = run;
    this.#joinSoon();
  }

  // Looking up what a save landed from this device's queue holds: joining waits for it while picks remain.
  #retiring: Promise<void> | null = null;

  /**
   * Drop the picks that `revisionId`, a save landed from this device's
   * queue, holds in its table (#987). The queue answered that save as typed,
   * before its table was worked out, so `#save` couldn't: from now on that
   * table carries them, and a restore through a session replaces them there,
   * never undone by a pick still sent from here. Outside a session and still
   * on that save, the view's table takes them in first, so the link stays
   * put; a pick the table the view shows doesn't hold stays, as before. In
   * a session joined meanwhile on what the view held before, one the session
   * holds no choice for goes into its choices, as a pick made in it does.
   * `epoch` is the vault's as the landing was heard.
   */
  async #retireLanded(revisionId: RevisionId, epoch: number) {
    if (this.#picks.size === 0 || !this.#ports.landedDraft) return;
    if (this.#ports.epoch() !== epoch) return;
    const landed = await this.#ports.landedDraft(revisionId).catch(() => null);
    // A save on its way answers with the payload it sent, which the table taken in goes into.
    while (this.#saving && this.#inFlight) await this.#inFlight;
    if (!landed || 'again' in landed || this.#ports.epoch() !== epoch) return;
    const table = linkTableOf(landed.payload);
    const held = new Map([...this.#picks].filter(([key, pageId]) => table.get(key) === pageId));
    if (held.size === 0) return;
    // Entries go only where they were worked out for: in another region, the picks stay.
    if (
      !this.#participant &&
      this.#base === revisionId &&
      sameRegion(landed.region, this.#tableRegion)
    ) {
      this.#payload = withLinkPicks(this.#payload, held);
    }
    const participant = this.#participant;
    this.#retireSaved(held, linkTableOf(participant?.headPayload ?? this.#payload));
    if (participant) {
      const links = participant.document.map('links');
      const entries = [...held]
        .filter(([key, pageId]) => this.#picks.get(key) === pageId && !links.has(key))
        .map(([key, pageId]) => ({ root: 'links' as const, key, value: JSON.stringify(pageId) }));
      if (entries.length > 0) participant.change({ entries });
    }
    this.#set({ links: this.#table() });
  }

  /** A save is waiting for its answer, or a file is still uploading. What is kept on this device waits for none. */
  isBusy() {
    if (this.#settling) return true;
    if (this.#participant) {
      return (this.#ownUnsaved() && !this.#keptFresh) || this.#uploads.size > 0;
    }
    return this.#autosave.isSaving() || this.#uploads.size > 0;
  }

  isUploading() {
    return this.#uploads.size > 0;
  }

  /** After a failed save: try again on the same draft, so a newer one is still a conflict. */
  async retry() {
    this.#autosave.resume();
    this.#schedule();
    await this.#autosave.flush();
  }

  /** Keep what's on screen, saved on top of the newer draft the prompt was about. */
  async saveMineOnTop() {
    const landed = this.lacksLanded() ? this.#lacking() : null;
    // What another window typed since it landed waits here, and goes too.
    const change = landed && (await this.#ports.waitingChange?.().catch(() => null));
    const target =
      landed && (!change || this.#shows(change))
        ? landed
        : ((landed ? null : this.#theirs) ?? (await this.#ports.draftHead()));
    if (target) {
      this.#tookIn(target);
      this.#ports.onTopOf?.(target);
    }
    // Their draft may be in another region by now: open it fresh.
    this.#region = null;
    this.#theirs = null;
    this.#keptLive = null;
    this.#releaseConflictHold();
    this.#autosave.resume();
    this.#schedule();
    await this.#autosave.flush();
  }

  /**
   * What a merge of the conflict on screen reads (ADR 0013, decision 2):
   * the draft this session's text is based on, the newer draft the prompt
   * is about, and the person's own, unsaved text included. Null when there
   * is no newer draft to merge with.
   */
  async mergeVersions(): Promise<{
    base: RevisionId;
    /** The base's text, when it isn't `base`'s: one kept beside typing from a live session (`kept`), or typed here. */
    basePayload?: PagePayload;
    kept?: boolean;
    theirs: RevisionId;
    yours: PagePayload;
  } | null> {
    // A file still uploading goes in first, so the merge has it.
    await Promise.all(this.#uploads);
    this.#pull();
    const base = this.#base;
    const theirs = this.#theirs ?? (await this.#ports.draftHead());
    if (!theirs || (theirs === base && !this.#keptLive)) return null;
    // Typing put back from a live session: its base holds what others typed
    // that this app took in, so only the person's typing counts as theirs.
    const kept = this.#keptLive?.base;
    const basePayload = kept ?? (await this.#sharedWith(theirs));
    return {
      base,
      ...(basePayload && { basePayload, kept: kept !== undefined }),
      theirs,
      yours: this.#current(),
    };
  }

  // What this view last saved into a change here or merged with, where
  // `theirs` grew from it: another window typed on in that change, which
  // landed. Merged from the draft before it instead, what both windows have
  // would count as added by each. Null where it isn't so, as once this view
  // saved into a change made since, or can't be told.
  async #sharedWith(theirs: RevisionId): Promise<PagePayload | null> {
    const landed = this.#unshown.findLast((each) => this.#ports.showed?.(each) === 'older');
    const shown = this.#ports.shown?.() ?? null;
    if (!landed || shown === null || shown > landed.version) return null;
    const from = landed.revisionId;
    const grew =
      theirs === from ||
      this.#goesOn(theirs, from) ||
      (await this.#olderOf(theirs, from).catch(() => null)) === from;
    return grew ? this.#sharedText() : null;
  }

  /**
   * Whether a merge of the conflict on screen is with another window's text:
   * landed (`lacksLanded`), or waiting here unshown, which comes before a
   * draft from elsewhere. Merged with that draft instead, the save could only
   * be refused, or go into that change over text the merge never read.
   * `refused` says such a conflict stopped the last save, or shows. Typing
   * put back from a live session comes first of all, whoever's draft it
   * meets: only the base kept beside it tells it from others' (#1100).
   */
  async mergesWithWindow(refused: boolean): Promise<boolean> {
    if (this.#keptLive && this.#theirs !== null) return false;
    if (refused) return true;
    const change = await this.#ports.waitingChange?.();
    return (!!change && !this.#shows(change)) || this.lacksLanded();
  }

  /**
   * What a merge with another window's change reads, when the conflict on
   * screen is with that change (ADR 0013, decision 2): the person's own, and
   * theirs, the change as it waits now, or, once it was sent, the draft it
   * landed as. And the payload both grew from: what this session last saved,
   * opened or merged with, or, where the change waiting is on an older draft
   * than this session's, that draft. Null where theirs or that can't be told.
   */
  async windowMergeVersions(): Promise<{
    base: PagePayload;
    theirs: WindowChange | { kind: 'draft'; revisionId: RevisionId };
    yours: PagePayload;
  } | null> {
    await Promise.all(this.#uploads);
    this.#pull();
    const change = (await this.#ports.waitingChange?.()) ?? null;
    // Landed on top of a save of the other window's, it is known as the head alone.
    const landed = this.#lacking() ?? this.#theirs;
    // This view's own, on the draft that what landed went on too, is no window's to merge with.
    const own = change !== null && landed !== null && this.#shows(change);
    const from = change?.head ?? null;
    const older = from !== null && (own || (await this.#grownPast(from)));
    const base = older ? await this.#ports.openDraft?.(from) : this.#sharedText();
    if (!base) return null;
    const yours = this.#current();
    if (!change || own) {
      return { base, theirs: { kind: 'draft', revisionId: landed ?? this.#base }, yours };
    }
    // Not its picks for links this view's saved table chose a page for since: those are this one's own.
    const before = older
      ? base
      : this.#windowBase
        ? withLinkPicks(this.#windowBase, this.#windowSaved)
        : this.#payload;
    const chosen = pageMerge.linksChosen(before, yours);
    const picks = Object.fromEntries(
      Object.entries(change.picks).filter(([key]) => !chosen.has(key)),
    );
    const onto = older || !from ? this.#base : from;
    const links = pageMerge.linksChosen(base, change.payload);
    // Only where that table is a newer draft's does it hold choices the older one lacks. With a
    // pick beside it, theirs may be behind its own draft: an entry other than the base's is no choice.
    const saved = new Map(
      [...linkTableOf(yours)].filter(
        ([key]) => older && chosen.has(key) && (!links.has(key) || key in change.picks),
      ),
    );
    const theirs: WindowChange = {
      kind: 'window',
      ...change,
      picks,
      links,
      from: base,
      saved,
      onto,
    };
    return { base, theirs, yours };
  }

  // Whether this view's text grew from a newer draft than `from`, which a
  // change waiting here is on. Where neither is known to have grown from the
  // other it fails, rather than take text one side never had for deleted.
  async #grownPast(from: RevisionId): Promise<boolean> {
    const base = this.#base;
    if (from === base || this.#goesOn(from, base)) return false;
    if (this.#known.has(from)) return true;
    if (!this.#ports.basedOn) return false;
    const older = await this.#olderOf(from, base);
    if (!older) throw new DraftConflict();
    return older === from;
  }

  // Which of two drafts the other grew from. Walked back from both by turns,
  // so the nearer answer comes first, and a draft the server removed, or this
  // device doesn't keep, ends one side only. Null where neither did.
  async #olderOf(one: RevisionId, other: RevisionId): Promise<RevisionId | null> {
    const sides: { at: RevisionId | null; to: RevisionId }[] = [
      { at: one, to: other },
      { at: other, to: one },
    ];
    let failed: { error: unknown } | null = null;
    for (let steps = 0; steps < 256 && sides.some(({ at }) => at !== null); steps++) {
      for (const side of sides) {
        if (side.at === null) continue;
        try {
          side.at = (await this.#ports.basedOn?.(side.at)) ?? null;
        } catch (error) {
          failed ??= { error };
          side.at = null;
        }
        if (side.at === side.to) return side.to;
      }
    }
    if (failed) throw failed.error;
    return null;
  }

  /**
   * Save `merged`, a merge the person reviewed, on top of what the merge
   * read as theirs (ADR 0013, decision 7): a draft, which was opened in its
   * region, or another window's change waiting on this device. The whole
   * payload is taken, not only its text, so theirs' banner or data isn't
   * put back to the base's. A link another draft chose a page for since the
   * base keeps that page, as the merge's table has it, over a pick here that
   * no save took in (#1296). Between two windows, a pick made in this one
   * stays, and one saved that the base holds, or a waiting change came with,
   * gives way (#1765, #1858). If someone saved again meanwhile, it stops at
   * the conflict as usual, with theirs as read the base: so too, saving
   * nothing, where another window's change landed since with more than the
   * merge read.
   */
  async saveMerged(over: MergedOver, merged: PagePayload) {
    // The merged text grows from theirs, not from a live session's base.
    this.#keptLive = null;
    this.#putBack = null;
    this.#payload = merged;
    this.#extensions = {};
    const { title, markdown, attachments } = merged;
    this.#content = { title, markdown, attachments };
    this.#unreported = false;
    if (this.#live) this.#surface.current?.replace(markdown);
    this.#windowBase = over.payload;
    this.#windowSaved = over.kind === 'window' ? over.saved : new Map();
    if (over.kind === 'draft') {
      const links = over.links ?? new Set<string>();
      if (over.window) {
        this.#sharedPicks(over.window);
        this.#dropBrought(links);
      } else for (const key of links) this.#picks.delete(key);
      this.#basePicks = new Map();
      this.#tableRegion = over.region;
      this.#tookIn(over.revisionId);
      this.#ports.onTopOf?.(over.revisionId);
    } else {
      // Into that change, at the version read, which keeps the draft it is
      // on, unless this view's text grew from a newer one.
      this.#ports.mergedWith?.(over.version, over.at);
      this.#payload = withLinkPicks(merged, over.saved);
      this.#sharedPicks(withLinkPicks(over.from, over.saved));
      this.#dropBrought(over.links);
      this.#bringPicks(over.picks, { ownFirst: true });
      if (over.head && over.onto !== over.head) this.#ports.onTopOf?.(over.onto);
      this.#goOnFrom(over.onto);
      // Its own draft is in it, whichever change that landed from.
      this.#unshown = this.#unshown.filter(
        (landing) => landing.revisionId !== over.head || landing.at === over.at,
      );
      // Landed since: the merge holds it, and what landed before it.
      const landed = this.#unshown.findLast((landing) => this.#shows(landing));
      if (landed && this.#goesOn(landed.revisionId, this.#base)) this.#goOnFrom(landed.revisionId);
    }
    this.#region = null;
    this.#theirs = null;
    this.#releaseConflictHold();
    this.#set({ title, markdown, attachments, links: this.#table() });
    // Another window typed on, and that landed too: still a conflict, with the merged text as this one's.
    const landed = this.#lacking();
    if (landed) {
      this.#theirs = landed;
      return this.#autosave.hold(() => this.#current());
    }
    this.#autosave.resume();
    this.#schedule();
    await this.#autosave.flush();
  }

  /**
   * Upload `files` as attachments of the page, then `place` their links in
   * the text: by default, or if `place` can't, after everything else, each
   * its own paragraph. Settles once that's over, never failing, whether
   * they went in or not: refused, as `uploadError` says, or dropped because
   * the draft left the screen or the vault locked meanwhile.
   */
  attach(files: readonly File[], place?: (links: string[]) => boolean): Promise<void> {
    if (files.length === 0) return Promise.resolve();
    this.#attaching += 1;
    this.#set({ uploading: true, uploadError: null });
    return this.track(
      this.#addFiles(files, (links) => {
        if (!place?.(links)) this.#append(links);
      }).finally(() => {
        this.#attaching -= 1;
        this.#set({ uploading: this.#attaching > 0 });
      }),
    );
  }

  /**
   * Refuse (`PageTooLarge`) a draft too large to save as it is typed now:
   * before a file is uploaded for it, as one saved larger than the limit,
   * before it, can't take one.
   */
  checkSize(changes: PayloadChanges = {}) {
    this.#pull();
    const current = this.#current();
    const next = revisePayload({ kind: 'current', payload: current }, changes);
    checkPayloadSize(withoutLinkTable(next));
  }

  /**
   * Count `work` as an upload in progress, which saves and leaving wait for:
   * a banner image, say. Settles, never failing, once it's no longer counted.
   */
  track(work: Promise<unknown>): Promise<void> {
    const upload: Promise<void> = Promise.allSettled([work]).then(() => {
      this.#uploads.delete(upload);
    });
    this.#uploads.add(upload);
    return upload;
  }

  async #addFiles(files: readonly File[], place: (links: string[]) => void) {
    // An upload that outlives the editor, or the keys, adds nothing: there is
    // no draft on screen to add it to, and no keys to save one with.
    const epoch = this.#ports.epoch();
    const live = () => this.#live && this.#ports.epoch() === epoch;
    const added: AttachmentRef[] = [];
    // Those the draft lists, which its saves let go of here once they land.
    let listed = false;
    try {
      this.checkSize();
      for (const file of files) {
        added.push(
          await this.#ports.uploadAttachment(
            {
              name: file.name,
              mediaType: file.type || 'application/octet-stream',
              bytes: new Uint8Array(await file.arrayBuffer()),
            },
            // In a live session, never behind a change waiting here (ADR 0015 decision 1).
            { server: this.#participant !== null },
          ),
        );
      }
      // No draft on screen to list them: what this device kept of them goes.
      if (!live()) return;
      if (this.#participant) {
        // Its uploader's own save commits the file; only then does it go to the
        // others. Saved by it, or not added, nothing here waits to send it.
        const committed = await this.#participant.commitOwn({
          entries: added.map((ref) => ({
            root: 'attachments' as const,
            key: ref.id,
            value: JSON.stringify(ref),
          })),
        });
        if (!committed) {
          this.#set({ uploadError: () => said('draft.fileNotAdded') });
          return;
        }
        // Locked meanwhile: nothing more is saved here, and the draft holds the files.
        if (this.#ports.epoch() !== epoch) return;
        // Its save landed, and the session stopped before sending it: the
        // draft holds the files, and this view, which may not show them,
        // adds nothing itself.
        if (committed === 'landed') {
          this.#set({
            uploadError: () => said('draft.fileLinkLost'),
          });
          return;
        }
        place(added.map(attachmentLink));
        return;
      }
      this.#change({ attachments: [...this.#content.attachments, ...added] });
      listed = true;
      place(added.map(attachmentLink));
    } catch (caught) {
      this.#set({ uploadError: () => uploadMessage(caught) });
    } finally {
      // Kept on this device since they went up (#1048): the draft's saves
      // let go of those it lists; any other goes now.
      if (!listed && added.length > 0) this.#ports.letGo?.(added);
    }
  }

  // Typing went on during the upload: add to the text as it is now.
  #append(links: string[]) {
    this.#pull();
    const text = this.#content.markdown;
    const markdown = [text.trimEnd(), ...links].filter(Boolean).join(lineBreakOf(text).repeat(2));
    const participant = this.#participant;
    const parts = participant ? this.#surface.current?.parts?.() : undefined;
    if (participant && parts) {
      // The body alone, as the editor holds it: never split again.
      const body = [parts.body.trimEnd(), ...links]
        .filter(Boolean)
        .join(lineBreakOf(parts.frontmatter ?? parts.body).repeat(2));
      participant.change({ texts: { body } });
      // A change of the session's own: the editor shows it as the document took it.
      return this.#fromDocument(true);
    }
    this.#surface.current?.replace(markdown);
    if (participant) return this.edit(markdown);
    this.#change({ markdown });
  }

  /** The draft is on screen; saves and uploads finishing now show in it. */
  open() {
    this.#live = true;
    this.#dropped = false;
    this.#showParts();
    void this.#trim();
    void this.joinLive();
  }

  /** The draft leaves the screen: save what's outstanding, leaving its live session. */
  close() {
    this.#live = false;
    this.#entering?.();
    if (this.#rejoin) clearTimeout(this.#rejoin);
    this.#releaseRejoinHold();
    this.#releaseConflictHold();
    if (this.#joinTimer) clearTimeout(this.#joinTimer);
    this.#unwait?.();
    const participant = this.#participant;
    if (participant) {
      const release = this.#detach();
      // What leaving can't save is kept on this device, put back on the next join;
      // a change kept or put in that the saved draft holds goes.
      void participant
        .leave()
        .then(async (saved) => {
          // One being kept now goes first, so the one withdrawn is the latest.
          await this.#keeping?.catch(() => false);
          if (!saved) await this.#keepNow(participant);
          else this.#withdrawKept();
        })
        .catch(() => {})
        .finally(release);
      return;
    }
    void this.#autosave.flush();
  }

  /**
   * Keep what is typed in the live session on this device, as a change
   * waiting for the page (ADR 0015 decision 10), as before a lock that
   * can't wait for a save. Whether it is kept, or saved already.
   */
  async keepOnDevice(): Promise<boolean> {
    const participant = this.#participant;
    if (!participant) return false;
    if (participant.status().saved && !this.#unreported) return true;
    this.#pull();
    return this.#keepNow(participant);
  }

  /**
   * Restore a version through the page's live session, when this draft is
   * in one (protocol section 5.10, **Restoring**): `write` restores it with
   * the shape and base the session gives. Whether it did; when it didn't,
   * nothing changed, and the restore goes as from outside the session.
   */
  async restoreLive(write: Parameters<LiveParticipant['restoreThrough']>[0]): Promise<boolean> {
    const participant = this.#participant;
    if (!participant) return false;
    this.#pull();
    const restored = await participant.restoreThrough(write);
    if (restored) this.#fromDocument(true);
    return restored;
  }

  // ---- Notes waiting for review (ADR 0015 decision 8) ----

  /** Open a note of the live session for Review; null when it can't be, or this draft isn't in one. */
  async openNote(revision: RevisionId): Promise<OpenedNote | null> {
    return (await this.#participant?.openNote(revision)) ?? null;
  }

  /** The merge Review shows for an opened note. */
  reviewMerge(opened: OpenedNote): pageMerge.Merge | null {
    try {
      return this.#participant?.reviewMerge(opened) ?? null;
    } catch {
      // Too large to merge here (`MergeTooLarge`): it can't be reviewed.
      return null;
    }
  }

  /**
   * Put Review's choices in as the person's change to those parts of the
   * page, and show it in the editor. False when they no longer fit.
   */
  applyReview(
    opened: OpenedNote,
    merge: pageMerge.Merge,
    choices: Readonly<Record<string, pageMerge.Choice>>,
  ): boolean {
    const participant = this.#participant;
    if (!participant) return false;
    this.#pull();
    let applied: boolean;
    try {
      applied = participant.applyReview(opened, merge, choices);
    } catch {
      applied = false;
    }
    if (applied) this.#fromDocument(true);
    return applied;
  }

  /** Dismiss a note: theirs in its parts is dropped for good. */
  dismissNote(revision: RevisionId) {
    this.#participant?.dismissNote(revision);
  }

  // Work under way, as settling a session left, keeps and saves nothing from here on.
  #dropped = false;

  // Whether this session, off screen, is over, as what it kept was discarded
  // or saved into since: then dropped, if nothing told it so yet.
  async #goneAway(): Promise<boolean> {
    if (!this.#away || this.#dropped) return this.#dropped;
    const kept = await this.asKept().catch(() => true);
    // Shown again meanwhile, it goes on with what it shows, as the person may type on.
    if (!kept && this.#away) this.drop();
    return this.#dropped;
  }

  /**
   * The page, left with its session going on (`unfinished`), is over at
   * once, saving and keeping nothing more: what it kept on this device is
   * the queue's now, or was discarded there.
   */
  drop() {
    this.#dropped = true;
    this.#autosave.discard();
    this.lock();
    this.close();
  }

  /** The vault locked: leave the live session at once, its key wiped, saving nothing more. */
  lock() {
    this.#entering?.();
    const participant = this.#participant;
    if (!participant) return;
    this.#detach()();
    participant.close();
  }

  // ---- Live editing (ADR 0015) ----

  #participant: LiveParticipant | null = null;
  #unlive: (() => void)[] = [];
  // Beside typing made from a live session's document, while it is saved
  // outside one: its base's text and where it was typed (ADR 0015 decision 10).
  #keptLive: KeptLive | null = null;
  // What putting the last session's typing back takes, in memory, for
  // joining that session again: a base by what the session serves.
  #putBack: PutBack | null = null;
  // The change kept on this device for the session, or put into it,
  // withdrawn once a compared draft of the session holds it.
  #kept: {
    version: number;
    /** The participant whose document it was kept or put in from, and that document's state then. */
    participant: LiveParticipant;
    state: ReturnType<LiveParticipant['document']['state']>;
    /** What waits at that version, shown again where it can't be read as the session is left (#1772). */
    change: WaitingAs;
  } | null = null;
  #keepTimer: ReturnType<typeof setTimeout> | null = null;
  // The page's live lock while a waiting change that overlapped the session waits for Merge….
  #conflictHold: (() => void) | null = null;

  #releaseConflictHold() {
    const release = this.#conflictHold;
    this.#conflictHold = null;
    release?.();
  }
  // Recording the change put in from the queue, and the claim held on it until then.
  #markedPutIn: Promise<void> | null = null;
  #claimed: (() => void) | null = null;
  #keeping: Promise<boolean> | null = null;
  // The page's live lock, while in or joining its session.
  #release: (() => void) | null = null;
  // Joining again, once saved outside a session: when, and whether never.
  #joinTimer: ReturnType<typeof setTimeout> | null = null;
  #joinTries = 0;
  #liveOff = false;

  #unwait: (() => void) | null = null;

  // Run `run` while the page is visible: a hidden tab joins again when shown.
  #whenVisible(run: () => void) {
    this.#unwait?.();
    this.#unwait = this.#ports.live?.whenVisible?.(run) ?? (run(), null);
  }

  // Join the page's session soon, once what this draft holds is saved, at
  // a pace that slows with each try in a row that didn't join.
  #joinSoon() {
    if (this.#liveOff || this.#joinTimer || this.#participant || !this.#live) return;
    if (!this.#ports.live || this.#joinTries >= 30) return;
    const wait = Math.min(1_000 * 2 ** this.#joinTries, 60_000);
    this.#joinTimer = setTimeout(() => {
      this.#joinTimer = null;
      if (this.#participant || !this.#live) return;
      if (this.#autosave.status !== 'saved' || this.#autosave.unsaved() !== null) return;
      this.#joinTries++;
      this.#whenVisible(() => void this.joinLive());
    }, wait);
  }
  // What this draft held as it joined: what it goes back to if it leaves having changed nothing.
  #beforeLive: {
    base: RevisionId;
    payload: PagePayload;
    content: Content;
    extensions: PagePayload['extensions'];
  } | null = null;

  /** The page's live session this draft is in, if any, for the editor's binding. */
  get participant(): LiveParticipant | null {
    return this.#participant;
  }
  #joining = false;
  // While the editor waits to be bound to a session this app takes part in
  // already (`lacks`): gives that up, leaving the session.
  #entering: (() => void) | null = null;
  #rejoin: ReturnType<typeof setTimeout> | null = null;
  #rejoins = 0;

  /**
   * Join the page's live session, where this app may (ADR 0015 decision
   * 1): from the draft this session is on, as the editor opened it, or,
   * with a change of the page waiting on this device, from the draft head,
   * putting that change in as the person's own. Not while a conflict waits
   * for the person, nor once an edit typed before the session was joined
   * can't go into it.
   */
  async joinLive(): Promise<void> {
    const live = this.#ports.live;
    if (!live || !this.#live || this.#participant || this.#joining) return;
    // Not while leaving the last session settles: it may still change the text.
    if (this.#settling) return void this.#settling.then(() => this.#joinSoon());
    // Nor while what a save landed from the queue holds is looked up (#987).
    if (this.#retiring && this.#picks.size > 0) {
      return void this.#retiring.then(() => this.#joinSoon());
    }
    // Nor while a draft that landed from here is opened, to join from (`#take`).
    if (this.#taking || this.#waitsToTake()) return;
    if (!live.allowed() || this.#theirs || this.#autosave.isStopped()) return;
    if (this.#autosave.isSaving() || this.#uploads.size > 0) return;
    this.#joining = true;
    // Held first: the queue then sends nothing of the page's that this join reads below.
    const hold = live.hold?.() ?? (() => {});
    // And the claim on a change waiting here, once taken: one tab puts it in at a time.
    let claim: (() => void) | null = null;
    // A claim this view kept for getting back in stays its own if this try fails.
    let kept: (() => void) | null = null;
    const release = () => {
      hold();
      if (claim && claim === kept && this.#rejoinHold && !this.#participant) {
        this.#claimed = claim;
      } else claim?.();
      claim = null;
    };
    const epoch = this.#ports.epoch();
    let entry: QueuedPage | null = null;
    // Whether the base kept beside it may count another's text as the person's (#1199).
    let doubt = false;
    // The texts that session may share with it, for what this one turns out to hold (#1988).
    let served: readonly Served[] = [];
    let basedOn: PagePayload | null = null;
    let opening: { revisionId: RevisionId; payload: PagePayload; region: Region };
    let joined: LiveParticipant | NotJoined;
    try {
      // One that can't be read for now fails the join, tried again soon: it is
      // never none, or the join would open on its text as its base's (#1233).
      const waiting = this.#ports.joinEntry
        ? (await this.#ports.joinEntry()).entry
        : ((await this.#ports.waitingChange?.()) ?? null);
      // Another tab or window of this app holds the change, putting it in or
      // keeping it for its session: a view showing that change waits; one
      // that opened the draft instead joins without it.
      // One this view holds already, kept through a join that lapsed, is its own.
      const own = this.#claimed;
      if (waiting && own) {
        this.#claimed = null;
        kept = own;
      } else if (own && !waiting) {
        // What it was kept for is gone: nothing to hold other tabs off for.
        this.#releaseClaim();
      }
      claim = waiting ? (own ?? (live.claim ? await live.claim() : () => {})) : null;
      const theirs = waiting && !claim;
      if (theirs && this.#ports.seen?.() === waiting.version) throw new Error('claimed');
      if (waiting && !theirs) {
        // The page's change waiting here goes into the session as the person's own.
        const read = this.#ports.joinEntry
          ? await this.#ports.joinEntry().catch(() => null)
          : {
              entry: (await this.#ports.entryNow?.().catch(() => null)) ?? null,
              publishTry: false,
            };
        entry = read?.entry ?? null;
        // Being sent, made offline or stopped: it lands, and the saver folds
        // it in, or comes back as a conflict, which the person settles first.
        // So while its publish holds a try of its draft, which this change
        // may take on, to send with what was typed after (#1226).
        const head =
          entry &&
          !read?.publishTry &&
          !entry.sending &&
          !entry.failure &&
          !entry.newPage &&
          live.head;
        if (!head) throw new Error('not now');
        const opened = await live.head!();
        if (!opened) throw new Error('no head');
        // Only onto a head that descends from the change's base: an older one
        // the server serves would take what was saved since for deleted (A2).
        const from = entry!.basedOn;
        const descends =
          from !== null &&
          (opened.revisionId === from || (await live.descends?.(opened.revisionId, from)) === true);
        if (!descends) {
          release();
          this.#joining = false;
          // Not over typing done meanwhile: that waits for the next try.
          const holds = this.#ports.seen?.() === entry!.version;
          if (this.#theirs || this.#autosave.isStopped() || (!holds && !this.#untouched())) {
            return this.#joinSoon();
          }
          return this.#overlapping(entry!, opened.revisionId);
        }
        // Read as it waits: a read that fails for now fails the join, tried again soon.
        if (entry!.live) doubt = (await this.#ports.inDoubt?.(entry!)) ?? false;
        if (entry!.live) served = (await this.#ports.servedOf?.(entry!)) ?? [];
        // A change made with no session is merged from the version it was based on.
        if (!entry!.live && entry!.basedOn) {
          basedOn = (await this.#ports.openDraft?.(entry!.basedOn).catch(() => null)) ?? null;
          if (!basedOn) throw new Error('no base');
        }
        opening = opened;
      } else {
        // The session would take this view's text for the page's first draft,
        // which another window typed in before it was made: heard of in a moment (#1817).
        if (await this.#ports.lacksFirst?.(this.#base)) throw new Error('not heard yet');
        opening = { revisionId: this.#base, payload: this.#payload, region: this.#tableRegion };
      }
      joined = await live.join(opening, (caught) => this.#caughtUpNote(caught));
    } catch {
      release();
      this.#joining = false;
      this.#joinSoon();
      return;
    } finally {
      this.#joining = false;
    }
    if (!('start' in joined)) {
      release();
      if (joined.kind === 'caught-up') return this.#caughtUp(joined, opening, epoch, entry);
      this.#set({ live: { kind: 'not-joined', why: joined } });
      // No sessions on this server, or this app is too old for this one: it edits as before.
      if (joined.kind === 'older-server' || joined.kind === 'update-app') this.#liveOff = true;
      else this.#joinSoon();
      return;
    }
    const attach = () =>
      !this.#live || this.#liveOff || this.#ports.epoch() !== epoch || this.#settling
        ? 'failed'
        : entry
          ? this.#attachQueued(joined, entry, basedOn, doubt, served)
          : this.#attach(joined, opening.payload)
            ? 'in'
            : 'failed';
    const entered = { opening, entry, hold, release, claim: () => claim };
    if (this.#live && joined.lacks(opening)) {
      return this.#enterLater(joined, attach, entered);
    }
    const attached = attach();
    if (attached !== 'in') return this.#notEntered(joined, attached, entered);
    this.#entered(entered);
    joined.start();
    // Unless it stopped as it was taken in, and has gone already.
    if (this.#participant !== joined) return;
    const unwatch = live.watch?.(joined);
    if (unwatch) this.#unlive.push(unwatch);
  }

  /**
   * Take part through `participant` with the editor left as it is, outside
   * the session, until its document holds the draft the view shows (#1994):
   * bound at once, the editor would go back to older text, and stay there
   * where the connection drops. The participant says when, and always
   * before it saves (`Waiting`), so what the person types meanwhile never
   * meets a draft of its own. Offline first, the view goes on as it is, and
   * joins again once back.
   */
  #enterLater(participant: LiveParticipant, attach: () => Attached, entered: Entering) {
    const live = this.#ports.live;
    this.#joining = true;
    let unwatch: (() => void) | undefined;
    let stop: (() => void) | undefined;
    const over = () => {
      this.#entering = null;
      this.#joining = false;
      stop?.();
    };
    const giveUp = (attached: Exclude<Attached, 'in'>) => {
      over();
      unwatch?.();
      this.#notEntered(participant, attached, entered);
      // Heard as it waited: judged now, as outside a session, unless something else holds it still.
      const heard = this.#headHeard;
      if (!heard || this.#settling || this.#rejoinHold) return;
      this.#headHeard = null;
      if (this.#live) this.noticeHead(heard.head);
    };
    this.#entering = () => giveUp('failed');
    participant.start({
      draft: entered.opening.revisionId,
      bind: (last) => {
        if (!this.#entering) return false;
        // Nothing typed goes into a session that is over: the view saves it itself.
        const attached = participant.status().state.kind === 'live' ? attach() : 'failed';
        if (attached !== 'in') {
          if (last) giveUp(attached);
          return false;
        }
        over();
        // In the session, whose stream says what the head is.
        this.#headHeard = null;
        this.#entered(entered);
        // Stopped already, it has gone again.
        if (this.#participant !== participant) unwatch?.();
        else if (unwatch) this.#unlive.push(unwatch);
        return true;
      },
    });
    if (!this.#entering) return;
    unwatch = live?.watch?.(participant);
    stop = live?.whenOffline?.(() => {
      if (!this.#entering) return;
      giveUp('failed');
      this.#rejoinWhenSaved();
    });
    // Offline already: given up as it was asked.
    if (!this.#entering) stop?.();
  }

  // In the session: the page's live lock is kept, and the claim goes once the change put in is recorded.
  #entered({ hold, claim }: Entering) {
    this.#release = hold;
    const claimed = claim();
    if (!claimed) return;
    this.#claimed = claimed;
    void (this.#markedPutIn ?? Promise.resolve()).finally(() => {
      // Let go already, as on leaving: nothing to do.
      if (this.#claimed !== claimed) return;
      // Still kept, in the session or on the way back in: held on until withdrawn.
      if (this.#kept || this.#rejoinHold) return;
      this.#claimed = null;
      claimed();
    });
  }

  // Not bound to the session after all: out of it, having saved nothing for anyone.
  #notEntered(
    participant: LiveParticipant,
    attached: Exclude<Attached, 'in'>,
    { opening, entry, release }: Entering,
  ) {
    participant.close();
    release();
    // A change made with no session, on the head it was based on, or with
    // files kept here: the queue sends it, and the saver folds it in.
    const onBase = opening.revisionId === entry?.basedOn && !entry?.live;
    if (attached === 'send' || (attached === 'overlap' && onBase)) {
      this.#releaseRejoinHold();
      return;
    }
    if (attached === 'overlap' && entry) return this.#overlapping(entry, opening.revisionId);
    if (this.#live) {
      this.#set({ live: { kind: 'not-joined', why: { kind: 'typed-meanwhile' } } });
      this.#joinSoon();
    }
  }

  // What catching up from an ended session came to, said once (section 5.10, **Ending**).
  #caughtUpNote(caught: CaughtUp) {
    const notice: Words | null =
      caught.kind === 'saved'
        ? caught.overlapped > 0
          ? () => said('live.caughtUp.overlapped', { count: caught.overlapped })
          : () => said('live.caughtUp.saved')
        : caught.kind === 'cant'
          ? () => said('live.caughtUp.cant', { why: caught.why })
          : caught.kind === 'lost'
            ? () => said('live.caughtUp.lost')
            : null;
    // Said once: the same outcome again isn't, whatever language says it.
    const outcome =
      caught.kind === 'saved'
        ? `saved ${caught.revisionId} ${caught.overlapped}`
        : caught.kind === 'cant'
          ? `cant ${caught.why}`
          : caught.kind;
    if (notice && outcome !== this.#shownCatchUp) {
      this.#shownCatchUp = outcome;
      this.#set({ liveNotice: notice });
    }
  }
  #shownCatchUp: string | null = null;

  // The draft caught up from an ended session is the head now: a view that
  // still holds the draft it joined from goes on from it, and joins again.
  // One the person typed in meanwhile meets it as someone else's save.
  #caughtUp(
    caught: Extract<NotJoined, { kind: 'caught-up' }>,
    opening: { revisionId: RevisionId },
    epoch: number,
    entry: QueuedPage | null,
  ) {
    if (!this.#live || this.#ports.epoch() !== epoch) return;
    // The page may have heard of that save first, and taken it for someone else's.
    const mine = this.#theirs === null || this.#theirs === caught.revisionId;
    if (
      !entry &&
      !this.#saving &&
      mine &&
      this.#base === opening.revisionId &&
      caught.basedOn === opening.revisionId &&
      this.#untouched()
    ) {
      if (this.#theirs) {
        this.#theirs = null;
        this.#releaseConflictHold();
        this.#autosave.resume();
      }
      this.#base = caught.revisionId;
      this.#known.add(caught.revisionId);
      this.#payload = caught.payload;
      this.#basePicks = new Map();
      const { title, markdown, attachments } = caught.payload;
      this.#content = { title, markdown, attachments };
      this.#extensions = {};
      this.#region = null;
      this.#surface.current?.replace(markdown);
      this.#set({ ...this.#content, links: this.#table(), status: 'saved' });
    }
    this.#joinTries = 0;
    this.#joinSoon();
  }

  // Take part through `participant`: the person's edit made before it
  // joined goes in, if the session holds the text it was made on, and the
  // pages they picked for links on the way (#2007).
  #attach(participant: LiveParticipant, opening: PagePayload): boolean {
    if (this.#theirs || this.#autosave.isStopped()) return false;
    // A save of this draft's own landed meanwhile: the session holds the draft before it.
    if (this.#payload !== opening || this.#autosave.isSaving()) return false;
    this.#pull();
    let shared: PagePayload;
    try {
      shared = participant.currentPayload();
    } catch {
      return false;
    }
    const mine = this.#current();
    const sameAttachments = (a: readonly AttachmentRef[], b: readonly AttachmentRef[]) =>
      a.length === b.length && a.every((ref) => b.some((other) => other.id === ref.id));
    // Extensions the person changed, but those the document never holds.
    const namespaces = new Set([
      ...Object.keys(mine.extensions),
      ...Object.keys(opening.extensions),
    ]);
    const changed = [...namespaces].filter(
      (namespace) =>
        !UNHELD.has(namespace) &&
        JSON.stringify(mine.extensions[namespace]) !==
          JSON.stringify(opening.extensions[namespace]),
    );
    const typed =
      mine.title !== opening.title ||
      mine.markdown !== opening.markdown ||
      !sameAttachments(mine.attachments, opening.attachments) ||
      changed.length > 0;
    if (typed) {
      // Files uploaded meanwhile aren't committed yet, and text needs the text it was typed on.
      if (!sameAttachments(mine.attachments, opening.attachments)) return false;
      if (shared.title !== opening.title || shared.markdown !== opening.markdown) return false;
    }
    const parts = this.#surface.current?.parts?.() ?? splitFrontmatter(mine.markdown);
    // Not one sent already, or brought by a change waiting here: another window
    // may have put that in, or chosen again since.
    const links = this.#picksInto(
      participant,
      opening,
      (key) => this.#ownPicks.has(key) && !this.#sentPicks.has(key),
    );
    this.#bind(participant);
    if (links.length > 0) {
      for (const { key } of links) this.#sentPicks.add(key);
      participant.change({ entries: links });
    }
    if (typed) {
      participant.change({
        texts: { title: mine.title, frontmatter: parts.frontmatter ?? '', body: parts.body },
        entries: changed.map((namespace) => {
          const value = mine.extensions[namespace];
          return {
            root: 'extensions' as const,
            key: namespace,
            value: value === undefined ? null : JSON.stringify(value),
          };
        }),
      });
    }
    this.#fromDocument(true);
    this.#liveStatus();
    return true;
  }

  /**
   * Take part through `participant`, putting the page's change waiting on
   * this device in as the person's own change, merged by block (section
   * 5.10, **Putting typing back**): from the base kept beside it, the base
   * this app's last join of the same session left in memory, or, for a
   * change made with no session, the version it was based on (`basedOn`).
   * `overlap` where it overlaps what the session holds, which **Merge…**
   * settles outside the session; nothing went in then. Never merged on its
   * own from a kept base that may count another's text as the person's
   * (`doubt`, #1199): **Merge…** then.
   */
  #attachQueued(
    participant: LiveParticipant,
    entry: QueuedPage,
    basedOn: PagePayload | null,
    doubt: boolean,
    served: readonly Served[],
  ): Attached {
    if (this.#theirs || this.#autosave.isStopped() || this.#autosave.isSaving()) return 'failed';
    this.#pull();
    // The view must hold the change as it waits: one saved into from elsewhere
    // since is theirs. A view that opened the draft instead, and changed
    // nothing, puts in the change as it waits (a tab that kept it went).
    const seen = this.#ports.seen?.();
    const holds = seen === undefined || seen === entry.version;
    if (!holds && !(seen === null && this.#untouched())) return 'failed';
    // The person's text: the change as it waits, and whatever they typed since the view opened.
    const ours = holds ? this.#current() : entry.payload;
    let current: PagePayload;
    try {
      current = participant.currentPayload();
    } catch {
      return 'failed';
    }
    const kept = entry.live ?? null;
    const memory =
      this.#putBack?.sessionId === participant.sessionId &&
      (!kept || kept.joinId === this.#putBack.joinId)
        ? this.#putBack
        : null;
    // Of a join's own messages, those up to the highest `seq` this newcomer's
    // document placed are in the session (section 5.10, **Putting typing
    // back**): null when a snapshot covers some it never placed, as it can't
    // say which it holds, and the change overlaps, for Merge… (#1205).
    const placed = (joinId: Parameters<LiveParticipant['placedThrough']>[0]) =>
      participant.placedThrough(joinId);
    let base: PagePayload | null;
    if (kept?.putIn) {
      // Put in already, unchanged since: the session holds it, and only what came after is new.
      const { putIn } = kept;
      const through = putIn.sessionId === participant.sessionId ? placed(putIn.joinId) : null;
      base = through !== null && through >= putIn.seq ? entry.payload : null;
      if (!base) return 'overlap';
    } else if (memory) {
      // None when it may count another's text as the person's (#1100): Merge….
      const through = placed(memory.joinId);
      base = through === null ? null : memory.inSession(through);
      if (!base) return 'overlap';
    } else if (kept && kept.sessionId === participant.sessionId) {
      // The whole of its join's typing, exactly what the base holds of it, or
      // what a request without an answer left it holding (#1988): else Merge….
      const through = placed(kept.joinId);
      base =
        through === null
          ? null
          : kept.seq !== null && through >= kept.seq
            ? kept.typed
            : through === kept.baseSeq && !doubt
              ? kept.base
              : (served.find(({ seq }) => seq === participant.placedExactly(kept.joinId))?.base ??
                null);
      if (!base) return 'overlap';
    } else {
      if (kept && doubt) return 'overlap';
      base = kept?.base ?? basedOn;
    }
    if (!base) return 'failed';
    // Files added on this device are there only: the queue sends the change,
    // uploading them, and the saver folds it in.
    const known = new Set([...base.attachments, ...current.attachments].map((ref) => ref.id));
    if (ours.attachments.some((ref) => !known.has(ref.id))) return 'send';
    const merged = mergeByBlock(base, ours, current, { addsOverlap: true });
    if (!merged) return 'overlap';
    // This view's from now: what it keeps or saves next goes into that change.
    if (!holds) {
      this.#ports.mergedWith?.(entry.version, entry.at);
      this.#bringPicks(entry.picks);
    }
    // What the session took of the change already: put in, or typed in it, before.
    const took = kept?.putIn
      ? withLinkPicks(entry.payload, new Map(Object.entries(entry.picks)))
      : kept?.sessionId === participant.sessionId &&
          kept.seq !== null &&
          (placed(kept.joinId) ?? -1) >= kept.seq
        ? kept.typed
        : base;
    const links = this.#picksInto(participant, took);
    // From here the view shows the session's document: what `merged` adds to it is the person's.
    this.#content = {
      title: current.title,
      markdown: current.markdown,
      attachments: current.attachments,
    };
    this.#bind(participant);
    if (links.length > 0) participant.change({ entries: links });
    const { title, markdown, attachments } = merged;
    this.#reviseLive(
      {
        title,
        markdown,
        attachments,
        extensions: over(current.extensions, held(merged.extensions)),
      },
      { byLines: true },
    );
    const { version, basedOn: from, payload, picks } = entry;
    const change: WaitingAs = { basedOn: from, payload, picks, live: kept };
    this.#kept = { version, participant, state: participant.document.state(), change };
    this.#putBack = null;
    this.#keptLive = null;
    // Recorded beside it once sent, so a later join doesn't put it in again; withdrawn once saved.
    const live = kept ?? {
      base,
      typed: ours,
      sessionId: participant.sessionId,
      joinId: entry.live?.joinId ?? participant.ownJoin,
      baseSeq: 0,
      seq: null,
    };
    // Until it is recorded, or the participant goes, no other tab puts it in.
    this.#markedPutIn = (async () => {
      while (participant.status().state.kind === 'live') {
        const sent = await participant.sentThrough().catch(() => null);
        if (participant.status().state.kind !== 'live') return;
        if (sent && sent.seq >= 1) {
          const putIn = { sessionId: participant.sessionId, joinId: sent.joinId, seq: sent.seq };
          await this.#ports.markPutIn?.(entry.version, { ...live, putIn });
          change.live = { ...live, putIn };
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    })().catch(() => {});
    // A publish waiting with it isn't sent: others are editing, so the person publishes again.
    void this.#ports
      .dropPublish?.()
      .then((dropped) => {
        if (dropped) {
          this.#set({
            liveNotice: () => said('live.offlinePublish'),
          });
        }
      })
      .catch(() => {});
    this.#fromDocument(true);
    this.#liveStatus();
    return 'in';
  }

  /**
   * The picks to put into the choices of the session being joined, with the
   * change waiting here they were made in, which took none of them in: only
   * the session's saver saves from then on (#1765). One goes instead where
   * the session's table holds it, where someone chose another page since
   * `took`, or where the session took it already and dropped it since, as a
   * restore does (#969).
   * `only` leaves the picks it doesn't name as they are.
   */
  #picksInto(
    participant: LiveParticipant,
    took: PagePayload,
    only: (key: string) => boolean = () => true,
  ) {
    const choices = participant.document.map('links');
    const table = linkTableOf(participant.headPayload ?? took);
    const before = linkTableOf(took);
    const entries: { root: 'links'; key: string; value: string }[] = [];
    for (const [key, pageId] of this.#picks) {
      if (!only(key)) continue;
      const value = JSON.stringify(pageId);
      const choice = choices.get(key);
      if (choice === value) continue;
      const saved = table.get(key);
      const was = before.get(key);
      const theirs = choice ?? (saved && JSON.stringify(saved));
      const chosen = theirs !== undefined && theirs !== JSON.stringify(was);
      if (chosen || was === pageId) this.#picks.delete(key);
      else entries.push({ root: 'links', key, value });
    }
    return entries;
  }

  // Where the page's change waiting here overlaps the live session: **Merge…**
  // with the draft head, from the base kept beside it, outside the session.
  #overlapping(entry: QueuedPage, head: RevisionId) {
    // The head the join read is the one to settle with, not one heard before it.
    this.#headHeard = null;
    this.#releaseRejoinHold();
    if (!this.#live) return;
    // Held while the person settles it: the queue sends what they keep, not this.
    this.#conflictHold ??= this.#ports.live?.hold?.() ?? null;
    this.#keptLive = entry.live ?? null;
    // A view that opened the draft shows the change, which is what's to settle.
    if (this.#ports.seen && this.#ports.seen() !== entry.version) {
      const { title, markdown, attachments } = entry.payload;
      this.#content = { title, markdown, attachments };
      this.#extensions = over(this.#payload.extensions, held(entry.payload.extensions));
      if (entry.basedOn) this.#base = entry.basedOn;
      this.#ports.mergedWith?.(entry.version, entry.at);
      this.#bringPicks(entry.picks);
      if (this.#live) this.#surface.current?.replace(markdown);
      this.#set({ ...this.#content, links: this.#table() });
    }
    this.#theirs = head;
    this.#autosave.hold(() => this.#current());
  }

  // In the session through `participant`: its status and changes shown here.
  #bind(participant: LiveParticipant) {
    this.#participant = participant;
    this.#shared = new Map();
    // In: the join's own hold of the page's live lock takes over.
    this.#releaseRejoinHold();
    this.#beforeLive = {
      base: this.#base,
      payload: this.#payload,
      content: this.#content,
      extensions: this.#extensions,
    };
    this.#autosave.discard();
    this.#unlive.push(
      participant.subscribe((told) => this.#liveStatus(told)),
      participant.onChange((local) => {
        this.#keptFresh = false;
        this.#changes++;
        // The status now may not count this change yet, as a deletion's:
        // only one worked out after it can say it's saved.
        if (local) this.#typedLive = participant.status();
        this.#fromDocument(!local);
      }),
    );
    this.#keptFresh = false;
    this.#typedLive = null;
    this.#rejoins = 0;
    this.#joinTries = 0;
    this.#unlive.push(
      participant.onBeforeRemote(() => {
        if (this.#unreported) this.#pull();
      }),
    );
  }

  // Out of the session: the page's live lock goes with the returned function,
  // once leaving has settled what was kept or put in, so the queue doesn't
  // send it meanwhile.
  #detach({ keepClaim = false }: { keepClaim?: boolean } = {}): () => void {
    for (const stop of this.#unlive.splice(0)) stop();
    this.#participant = null;
    const hold = this.#release ?? (() => {});
    // A claim on what this tab keeps stays its own on the way back in.
    const claimed = keepClaim ? null : this.#claimed;
    if (!keepClaim) this.#claimed = null;
    const release = () => {
      hold();
      claimed?.();
    };
    this.#release = null;
    if (this.#keepTimer) clearTimeout(this.#keepTimer);
    this.#keepTimer = null;
    return release;
  }

  // Whether the person typed in the editor since `captured`, read again now, as after an await.
  #typedSince(captured: Content): boolean {
    this.#pull();
    return this.#content !== captured;
  }

  // Whether this view holds just the draft it opened: nothing typed or changed.
  #untouched(): boolean {
    const { title, markdown, attachments } = this.#payload;
    return (
      this.#autosave.unsaved() === null &&
      !this.#unreported &&
      this.#content.title === title &&
      this.#content.markdown === markdown &&
      this.#content.attachments.length === attachments.length &&
      Object.keys(this.#extensions).length === 0
    );
  }

  // A change kept on this device, or put in, that a saved draft holds: it goes.
  // Only once a compared draft holds the document as it was kept or put in
  // (section 5.10, **Saving**), or the head's text is that change's
  // (`force`): not just this join's typing, as the old join's may be unsaved yet.
  #withdrawKept({ force = false }: { force?: boolean } = {}) {
    const kept = this.#kept;
    if (!kept || (!force && !kept.participant.headHolds(kept.state))) return;
    this.#kept = null;
    void this.#ports.withdraw?.(kept.version).catch(() => false);
    // Nothing kept for the session now: other tabs may take the page's changes.
    const claimed = this.#claimed;
    this.#claimed = null;
    claimed?.();
  }

  // Whether what is kept on this device is the document as it is now.
  #keptFresh = false;
  // How often the session's document changed: a change made while it is being kept isn't in what is.
  #changes = 0;

  // While the person has changed the session's document since a draft this
  // app compared last held all of its own typing (`saved`): the
  // participant's status when they did. Others' typing isn't the person's
  // to lose: while they type, the head is often a draft this app hasn't
  // compared yet, which holds the person's typing all the same.
  #typedLive: ParticipantStatus | null = null;

  #ownUnsaved(): boolean {
    const participant = this.#participant;
    if (!participant) return false;
    this.#savedNow(participant.status());
    return this.#typedLive !== null;
  }

  // Saved, by a status worked out since the person's latest change: each change makes a new one.
  #savedNow(status: ParticipantStatus) {
    if (status.saved && this.#typedLive !== null && status !== this.#typedLive) {
      this.#typedLive = null;
    }
  }

  /**
   * Keep `participant`'s document on this device, as a change waiting for
   * the page beside its base's text (ADR 0015 decision 10), based on the
   * latest session draft it compared. Whether it is kept.
   */
  #keepNow(participant: LiveParticipant): Promise<boolean> {
    const ports = this.#ports;
    if (!ports.keep) return Promise.resolve(false);
    // One in flight kept the document as it was then: this one keeps it as it is now.
    if (this.#keeping) return this.#keeping.then(() => this.#keepNow(participant));
    const run = (async () => {
      // Its typing held for Merge… is kept already, as the view has it: never the document over it.
      if (this.#keptHeld.has(participant) || this.#dropped) return false;
      const changes = this.#changes;
      const putBack = participant.putBack();
      if (!putBack.ours || !putBack.outside) return false;
      // In the same turn: one made later could hold what came in since, which
      // the text kept lacks, and a merge from it would take that out.
      const served = putBack.served();
      // Nothing of the person's, typed or put in: nothing to keep.
      const own = putBack.seq > 0 || putBack.unsealed || this.#kept?.participant === participant;
      if (!own) return false;
      // Kept for this session: claimed first, so no other tab puts it in, or
      // opens it as its own, while this one is in.
      if (this.#participant === participant && !this.#claimed && ports.live?.claim) {
        const claimed = await ports.live.claim().catch(() => null);
        if (claimed && this.#participant === participant && !this.#claimed) this.#claimed = claimed;
        else claimed?.();
      }
      try {
        const { provisional, checked } = participant.status();
        const state = participant.document.state();
        // Never whole over a draft it hasn't compared (section 5.10): a
        // provisional document is kept stopped, for Merge…, which counts only the person's typing.
        const basedOn = provisional ? participant.startedFrom : checked;
        const payload = putBack.ours;
        const live = liveKept(putBack, withChoices(payload, participant), putBack.outside);
        const beside = this.#picksBeside(payload);
        const version = await ports.keep!({
          basedOn,
          stopped: provisional,
          region: this.#tableRegion,
          payload,
          live,
          liveInDoubt: putBack.uncertain,
          served,
          ...beside,
        });
        const picks = Object.fromEntries(beside.linkChoices ?? []);
        this.#kept = { version, participant, state, change: { basedOn, payload, picks, live } };
        this.#keptFresh = this.#participant === participant && this.#changes === changes;
        return true;
      } catch {
        return false;
      }
    })().finally(() => {
      this.#keeping = null;
    });
    this.#keeping = run;
    return run;
  }

  /**
   * Keep the text held for **Merge…** after `participant`'s provisional
   * document left (section 5.10) on this device, stopped as a conflict, as
   * the person's change beside the base kept for it: what the view shows,
   * typing since the session left included (#1202). One that can't be kept,
   * as when another window saved into the page's change meanwhile, stays
   * held in memory as it is.
   */
  async #keepHeld(participant: LiveParticipant) {
    const live = this.#keptLive;
    if (!this.#ports.keep || !live) return;
    // No keep of the document starts from here on, and those under way go
    // first, as each waits for the one before it: one sent beside this
    // would be refused as another window's, or keep less than this does.
    this.#keptHeld.add(participant);
    while (this.#keeping) await this.#keeping.catch(() => false);
    if (await this.#goneAway()) return;
    // An edit the editor hasn't reported yet, as the visual editor's, typed as the head was read.
    this.#pull();
    try {
      await this.#ports.keep({
        basedOn: participant.startedFrom,
        stopped: true,
        region: this.#tableRegion,
        payload: this.#current(),
        live,
        ...doubtOf(live),
        ...this.#picksBeside(this.#current()),
      });
    } catch {
      // Held in memory still.
    }
  }

  // The participants whose typing held for Merge… `#keepHeld` keeps (#1202),
  // held weakly: one gone, its document goes too.
  readonly #keptHeld = new WeakSet<LiveParticipant>();

  // Show the shared document as it is now; `show` puts its text in the editor too.
  /**
   * Drop this view's picks that the session's choices no longer hold:
   * another pick for the key, or one it held and has since taken out, as
   * a restore does (#969). Kept, a pick would show here, and go with a
   * save from outside the session, over the session's.
   */
  #followShared(links: {
    entries(): IterableIterator<[string, string]>;
    get(key: string): string | undefined;
  }) {
    for (const [key, pageId] of this.#picks) {
      const held = links.get(key);
      const mine = JSON.stringify(pageId);
      if (held === mine) continue;
      if (held !== undefined || this.#shared.get(key) === mine) this.#picks.delete(key);
    }
    this.#shared = new Map(links.entries());
  }

  #fromDocument(show: boolean) {
    const participant = this.#participant;
    if (!participant) return;
    let payload: PagePayload;
    try {
      payload = participant.currentPayload();
    } catch {
      return;
    }
    this.#followShared(participant.document.map('links'));
    const { title, markdown, attachments } = payload;
    const moved = markdown !== this.#content.markdown;
    this.#content = { title, markdown, attachments };
    this.#extensions = held(payload.extensions);
    if (show && this.#live) {
      // The editor shows the document's parts as they are, never split again.
      const surface = this.#surface.current;
      const { frontmatter, body } = participant.document.content();
      const parts = { frontmatter: frontmatter === '' ? null : frontmatter, body };
      const shown = surface?.parts?.();
      if (shown && surface?.replaceParts) {
        if (shown.frontmatter !== parts.frontmatter || shown.body !== parts.body) {
          surface.replaceParts(parts);
        }
      } else if (moved) surface?.replace(markdown);
    }
    this.#set({ title, markdown, attachments, links: this.#table() });
  }

  #liveStatus(told?: ParticipantStatus) {
    const participant = this.#participant;
    if (!participant) return;
    // A stop as it was told, though a listener closed the session since
    // (#1105); otherwise the latest, which counts every edit made meanwhile.
    // A live one told after the session stopped waits for that stop, told next.
    const latest = participant.status();
    if (told?.state.kind === 'live' && latest.state.kind !== 'live') return;
    const status = told && told.state.kind !== 'live' ? told : latest;
    // Drafts of the session it compared are this draft's own, not someone else's save.
    this.#known.add(status.checked);
    if (status.state.kind !== 'live') return void this.#leftLive(participant, status);
    this.#savedNow(status);
    // A new head, as a restore's, brings its table: shown as it comes.
    const links = this.#table();
    if (links !== this.#snapshot.links) this.#set({ links });
    if (status.saved && !this.#unreported) {
      // A compared draft of the session holds what was kept here, or put in: it goes.
      if (this.#keepTimer) clearTimeout(this.#keepTimer);
      this.#keepTimer = null;
      this.#withdrawKept();
    } else if (!this.#keepTimer && this.#ports.keep) {
      // "Saving…" for 10 s: the document is kept on this device too, so a tab closed loses nothing.
      this.#keepTimer = setTimeout(() => {
        this.#keepTimer = null;
        const now = this.#participant;
        // Off screen, nothing is typed: what was kept stands, or was discarded since.
        if (!now || now.status().saved || this.#away) return;
        this.#pull();
        void this.#keepNow(now).then(() => this.#liveStatus());
      }, 10_000);
    }
    this.#set({
      status: status.saved ? 'saved' : status.tooLarge ? 'too-large' : 'saving',
      tooLarge: liveTooLarge(status),
      live: { kind: 'live', status },
    });
  }

  /**
   * The session ended or this app left it: go on as a writer outside it
   * (ADR 0015 decision 12). The document is saved on the head unless the
   * head holds it, or, when it doesn't hold the head, on the latest draft
   * it compared, which meets the conflict. Then, if it can, it joins the
   * next session once that save has landed.
   */
  async #leftLive(participant: LiveParticipant, status: ParticipantStatus) {
    if (this.#participant !== participant) return;
    const { state } = status;
    // Its join went: held from now, so the queue sends nothing of the page's before it is kept.
    if (state.kind === 'stopped' && state.rejoin) this.#holdForRejoin();
    // A claim on what this tab kept stays its own while it gets back in.
    const release = this.#detach({ keepClaim: state.kind === 'stopped' && state.rejoin });
    let untouched: boolean;
    try {
      untouched = await this.#goOn(participant, state);
    } finally {
      release();
    }
    // Nothing kept for the next join: the queue may send the page's changes.
    if (!this.#rejoinKept) {
      this.#releaseRejoinHold();
      this.#releaseClaim();
    }
    const why: Words =
      state.kind === 'ended'
        ? state.reason === 'access'
          ? () => said('live.ended.access')
          : () => said('live.ended.ended')
        : state.kind === 'stopped'
          ? () => said('live.ended.stopped', { why: state.why })
          : () => said('live.ended.left');
    this.#set({ live: { kind: 'left', why } });
    // An app that changed nothing ended a session it couldn't take part
    // in: the next start makes a fresh one, from the head.
    const again =
      state.kind === 'ended' || (state.kind === 'stopped' && (state.rejoin || untouched));
    if (again) this.#rejoinWhenSaved();
  }

  /**
   * Save what's typed and leave the page's live session, going on outside
   * it, as before a restore, which is written from outside the session.
   */
  async leaveLive(): Promise<void> {
    // The view opens again on what comes next, and joins from there.
    this.#liveOff = true;
    this.#entering?.();
    if (this.#rejoin) clearTimeout(this.#rejoin);
    const participant = this.#participant;
    if (!participant) return;
    const release = this.#detach();
    try {
      await participant.leave();
      await this.#goOn(participant, { kind: 'left' });
    } finally {
      release();
    }
    this.#set({ live: null });
  }

  // While a session left is settled: saves wait for it, and nothing shows as saved.
  #settling: Promise<void> | null = null;
  // The page's draft head, as it last told of it while the session settled
  // or the page's live lock was held for the next join.
  #headHeard: { head: RevisionId | null } | null = null;

  // Go on from what the session held, as a writer outside it. Whether the
  // draft went back to what it opened, holding nothing of the person's.
  async #goOn(participant: LiveParticipant, state: ParticipantState): Promise<boolean> {
    // At once: the document's text, so typing meanwhile builds on it.
    try {
      const now = participant.currentPayload();
      this.#content = { title: now.title, markdown: now.markdown, attachments: now.attachments };
      this.#extensions = held(now.extensions);
    } catch {
      // A value the document refused: the editor's text stays as it is.
    }
    const captured = this.#content;
    // An edit the editor hasn't reported yet, as the visual editor's, is the person's too.
    this.#pull();
    let release = () => {};
    this.#settling = new Promise((resolve) => (release = resolve));
    try {
      // At an end, its own document is saved on the head unless that holds it.
      const settled = await participant.settle({ save: state.kind !== 'stopped' });
      let typedMeanwhile = this.#content !== captured;
      const before = this.#beforeLive;
      this.#beforeLive = null;
      const saveOver = state.kind === 'stopped' ? state.saveOver : null;
      const head = settled.atHead ? settled.base : null;
      if (!settled.mine && !typedMeanwhile && !saveOver && (head || before)) {
        // Nothing of the person's is in it: the latest session draft its
        // document holds, or else the draft as it opened. Others' typing
        // not saved yet is theirs to save.
        const back = head
          ? {
              base: head.revisionId,
              payload: head.payload,
              content: {
                title: head.payload.title,
                markdown: head.payload.markdown,
                attachments: head.payload.attachments,
              },
              extensions: {},
            }
          : before;
        // Nothing of the person's typed in this join: a change kept or put in
        // that the head holds goes. One it doesn't is still theirs, waiting
        // here: the view shows it as it waits, and the next join puts it in.
        this.#withdrawKept();
        const kept = this.#kept;
        const waiting = kept && (await this.#waitingAs(kept, participant));
        // Typed while that was read: the person's text goes on as below.
        typedMeanwhile = this.#typedSince(captured);
        if (!typedMeanwhile && waiting) {
          this.#base = waiting.basedOn ?? this.#base;
          this.#known.add(this.#base);
          this.#keptLive = waiting.live ?? null;
          // The version the view revises is the change as it waits, so once
          // it lands the view holds just what landed.
          this.#payload = waiting.payload;
          this.#bringPicks(waiting.picks);
          this.#region = null;
          if (this.#rejoinHold) this.#rejoinKept = true;
          const { title, markdown, attachments } = waiting.payload;
          this.#content = { title, markdown, attachments };
          this.#extensions = {};
          if (this.#live) this.#surface.current?.replace(markdown);
          this.#set({ ...this.#content, links: this.#table(), status: 'saved' });
          return false;
        }
        if (back && !typedMeanwhile) {
          this.#base = back.base;
          this.#known.add(back.base);
          this.#payload = back.payload;
          this.#basePicks = new Map();
          if (head) this.#retireHeld();
          this.#content = back.content;
          this.#extensions = back.extensions;
          this.#region = null;
          if (this.#live) this.#surface.current?.replace(this.#content.markdown);
          this.#set({ ...this.#content, links: this.#table(), status: 'saved' });
          return true;
        }
      }
      // Drafts of the session are this draft's own: none is someone else's save.
      for (const draft of participant.sessionDrafts()) this.#known.add(draft);
      // What putting the person's typing back takes: kept beside it from
      // here on, and in memory for joining the same session again.
      const putBack = participant.putBack();
      // Saved over a draft that differed, it joins afresh: nothing in memory to put back.
      this.#putBack = saveOver ? null : putBack;
      this.#keptLive =
        putBack.outside && putBack.ours && !saveOver
          ? liveKept(putBack, withChoices(putBack.ours, participant), putBack.outside)
          : null;
      if (
        state.kind === 'stopped' &&
        state.rejoin &&
        !saveOver &&
        settled.mine &&
        !settled.provisional
      ) {
        // Its join went, as offline: what the session didn't take waits on
        // this device, held back, and goes in when it joins again (ADR 0015
        // decision 10), never as a save from outside the session meanwhile.
        if (await this.#keepForRejoin(participant, settled, captured)) return false;
      }
      if (!saveOver && !(settled.atHead && !settled.provisional)) {
        // Its document doesn't hold the head, or may hold text nobody typed:
        // never saved over a draft. Only the person's own typing goes back,
        // merged by block onto the head (section 5.10, **Putting typing back**).
        // From a base that may count another's text as the person's (#1100),
        // never merged on its own: Merge… instead.
        const uncertain = putBack.uncertain && !saveOver;
        if (await this.#putBackOnto(participant, captured, settled.payload, uncertain)) {
          return false;
        }
      }
      if (settled.provisional && before) {
        // The head couldn't be read: a document that may hold text nobody
        // typed is never saved over a draft unasked. The person chooses, with
        // Merge…, from the base kept beside it.
        this.#base = before.base;
        this.#payload = before.payload;
        this.#basePicks = new Map();
        this.#extensions = over(before.payload.extensions, this.#extensions);
        this.#region = null;
        this.#theirs = settled.base?.revisionId ?? participant.status().head;
        this.#set({ ...this.#content, links: this.#table() });
        if (this.#theirs) {
          this.#autosave.hold(() => this.#current());
          // Kept on this device too, stopped for Merge…, so a tab closed
          // meanwhile loses none of it (#1202).
          await this.#keepHeld(participant);
        }
        return false;
      }
      const base = saveOver
        ? { revisionId: saveOver, payload: settled.base?.payload ?? this.#payload }
        : settled.base;
      if (base) {
        this.#base = base.revisionId;
        this.#known.add(base.revisionId);
        this.#payload = base.payload;
        this.#basePicks = new Map();
        if (head) this.#retireHeld();
        this.#region = null;
        // A change waiting here, kept or put in, goes on top of it too.
        this.#ports.onTopOf?.(base.revisionId);
      }
      // Read again: the keep or the head read above may have waited on the device or the server.
      typedMeanwhile = this.#typedSince(captured);
      if (settled.payload && !typedMeanwhile) {
        const { title, markdown, attachments } = settled.payload;
        this.#content = { title, markdown, attachments };
        this.#extensions = held(settled.payload.extensions);
      }
      // What the document deleted, the next save deletes too.
      this.#extensions = over(this.#payload.extensions, this.#extensions);
      this.#set({ ...this.#content, links: this.#table() });
      if (!settled.saved || saveOver || typedMeanwhile) this.#schedule();
      else {
        this.#set({ status: 'saved' });
        // Its text is the head's: no session base goes with it now.
        this.#keptLive = null;
        // The head holds what was kept or put in: it goes.
        this.#withdrawKept();
      }
      return false;
    } finally {
      this.#settling = null;
      release();
      const heard = this.#headHeard;
      this.#headHeard = null;
      if (heard) this.noticeHead(heard.head);
    }
  }

  /**
   * The change `kept` as it waits here, or null once it is gone, or was saved
   * into since. One that can't be read just now, kept or put in from the
   * session being left (`participant`), is still there: it is as it was at
   * that version, never none, or the view would show the head's text as if
   * the change were gone, and the next join take that for the person's
   * (#1772). That join reads it again (`joinEntry`), and a save goes into it
   * only at that version. One from an earlier session may have gone since,
   * and what others wrote over it with it: unread, it counts as none.
   */
  async #waitingAs(
    kept: { version: number; participant: LiveParticipant; change: WaitingAs },
    participant: LiveParticipant,
  ): Promise<WaitingAs | null> {
    try {
      const entry = this.#ports.joinEntry
        ? (await this.#ports.joinEntry()).entry
        : await this.#ports.entryNow?.();
      return entry?.version === kept.version ? entry : null;
    } catch {
      return kept.participant === participant ? kept.change : null;
    }
  }

  /**
   * Put the person's typing in a session left back onto the draft head, as
   * a writer outside the session: merged by block from the base kept beside
   * it, which holds what others typed that this app took in, so theirs
   * isn't counted as the person's (section 5.10, **Putting typing back**).
   * Saved on the head where nothing overlaps; where it does, or the base
   * may count another's text as the person's (`uncertain`, #1100),
   * **Merge…** from that base. False, changing nothing, when the head can't be read.
   */
  async #putBackOnto(
    participant: LiveParticipant,
    captured: Content,
    document: PagePayload | null,
    uncertain: boolean,
  ): Promise<boolean> {
    const base = this.#keptLive?.base;
    if (!base || !document) return false;
    const head = await participant.headDraft();
    if (!head) return false;
    // The person's: the document, and what they typed in the editor since it
    // left, read again now, as they may have typed while the head was read.
    const ours = this.#typedSince(captured)
      ? revisePayload(
          { kind: 'current', payload: document },
          { ...this.#content, extensions: over(document.extensions, this.#extensions) },
        )
      : document;
    this.#known.add(head.revisionId);
    const merged = uncertain ? null : mergeByBlock(base, ours, head.payload, { addsOverlap: true });
    this.#payload = head.payload;
    this.#basePicks = new Map();
    this.#retireHeld();
    this.#region = null;
    if (!merged) {
      // Where it overlaps the head: Merge… from the kept base, the person's text as it is.
      this.#base = participant.status().checked;
      this.#theirs = head.revisionId;
      this.#content = { title: ours.title, markdown: ours.markdown, attachments: ours.attachments };
      this.#extensions = over(this.#payload.extensions, held(ours.extensions));
      if (this.#live) this.#surface.current?.replace(this.#content.markdown);
      this.#set({ ...this.#content, links: this.#table() });
      this.#autosave.hold(() => this.#current());
      return true;
    }
    this.#base = head.revisionId;
    // Its text grows from the head now, as does a change waiting here.
    this.#keptLive = null;
    this.#putBack = null;
    this.#ports.onTopOf?.(head.revisionId);
    const { title, markdown, attachments } = merged;
    this.#content = { title, markdown, attachments };
    this.#extensions = over(head.payload.extensions, held(merged.extensions));
    if (this.#live) this.#surface.current?.replace(markdown);
    this.#set({ ...this.#content, links: this.#table() });
    // Nothing of the person's that the head lacks: nothing to save.
    const same =
      title === head.payload.title &&
      markdown === head.payload.markdown &&
      JSON.stringify(attachments) === JSON.stringify(head.payload.attachments) &&
      JSON.stringify(held(merged.extensions)) === JSON.stringify(held(head.payload.extensions));
    if (same) {
      this.#keptLive = null;
      this.#set({ status: 'saved' });
      this.#withdrawKept({ force: true });
    } else this.#schedule();
    return true;
  }

  // The page's live lock, held from a join that went until the next join
  // puts back what was kept: the queue sends nothing of the page's meanwhile.
  #rejoinHold: (() => void) | null = null;
  #rejoinKept = false;
  #holdCheck: ReturnType<typeof setTimeout> | null = null;

  #holdForRejoin() {
    if (this.#rejoinHold) return;
    const hold = this.#ports.live?.hold?.();
    if (!hold) return;
    this.#rejoinHold = hold;
    let online: number | null = null;
    // Online for long without getting back in, as a hidden tab or one this
    // server won't let join: the queue sends what is kept as it would.
    const check = () => {
      this.#holdCheck = null;
      if (!this.#rejoinHold) return;
      if (this.#ports.live?.online?.() === false) online = null;
      else online ??= Date.now();
      if (online !== null && Date.now() - online > HOLD_FOR_REJOIN_MS) {
        return this.#releaseRejoinHold();
      }
      this.#holdCheck = setTimeout(check, 15_000);
    };
    this.#holdCheck = setTimeout(check, 15_000);
  }

  #releaseClaim() {
    const claimed = this.#claimed;
    this.#claimed = null;
    claimed?.();
  }

  #releaseRejoinHold() {
    if (this.#holdCheck) clearTimeout(this.#holdCheck);
    this.#holdCheck = null;
    // Out of a session, a claim kept for getting back in goes with the hold.
    if (!this.#participant) this.#releaseClaim();
    this.#rejoinKept = false;
    const release = this.#rejoinHold;
    this.#rejoinHold = null;
    release?.();
    // Gone without a join: a head heard while it held is judged now, against
    // the drafts the settle made known, unless a settle still under way judges
    // it once done. Joined or closed, it goes.
    if (this.#settling) return;
    const heard = this.#headHeard;
    this.#headHeard = null;
    if (heard && this.#live) this.noticeHead(heard.head);
    if (this.#live) this.#lookAtLandings();
  }

  /**
   * Keep `participant`'s document on this device for the next join to put
   * back (ADR 0015 decision 10), based on the latest session draft it
   * compared, holding the page's live lock until then; what the person
   * types meanwhile goes into that change too. Whether it is kept.
   */
  async #keepForRejoin(
    participant: LiveParticipant,
    settled: Awaited<ReturnType<LiveParticipant['settle']>>,
    captured: Content,
  ): Promise<boolean> {
    if (!this.#rejoinHold || !this.#ports.keep || !settled.payload || !this.#keptLive) {
      return false;
    }
    // Claimed for getting back in: no other tab puts it in meanwhile.
    if (!this.#claimed && this.#ports.live?.claim) {
      this.#claimed = (await this.#ports.live.claim().catch(() => null)) ?? null;
    }
    // Nothing more to go on with: neither kept again nor saved.
    if (await this.#goneAway()) return true;
    if (!(await this.#keepNow(participant))) return false;
    this.#rejoinKept = true;
    const checked = participant.checkedDraft;
    if (checked) {
      this.#base = checked.revisionId;
      this.#known.add(checked.revisionId);
      this.#payload = checked.payload;
      this.#basePicks = new Map(this.#picks);
      this.#region = null;
    }
    // Read again now: typing while it was kept goes into the change too.
    const typedMeanwhile = this.#typedSince(captured);
    if (!typedMeanwhile) {
      const { title, markdown, attachments } = settled.payload;
      this.#content = { title, markdown, attachments };
      this.#extensions = over(this.#payload.extensions, held(settled.payload.extensions));
    }
    // Kept, it shows as saved, unless typing since waits for its save.
    this.#set({
      ...this.#content,
      links: this.#table(),
      ...(!typedMeanwhile && { status: 'saved' }),
    });
    // Typed in the editor since it left: into the kept change too, what the
    // document deleted deleted there too.
    if (typedMeanwhile) {
      this.#extensions = over(this.#payload.extensions, this.#extensions);
      this.#schedule();
    }
    return true;
  }

  // Join the next session once what this session holds is saved, trying
  // again for a while, as a change of access may still be settling.
  #rejoinWhenSaved() {
    if (this.#rejoin) clearTimeout(this.#rejoin);
    if (!this.#live || this.#rejoins >= 20) {
      // Not back in: what is kept here goes as the queue sends it.
      this.#releaseRejoinHold();
      return;
    }
    this.#rejoin = setTimeout(
      () => {
        this.#rejoin = null;
        if (!this.#live || this.#participant) return;
        if (this.#autosave.status !== 'saved' || this.#autosave.unsaved() !== null) {
          if (this.#autosave.isStopped()) return;
          return this.#rejoinWhenSaved();
        }
        // Tries offline don't count: they ask nothing of the server, but
        // with typing kept here for the session, whether it is back.
        if (this.#ports.live?.allowed()) this.#rejoins++;
        else if (this.#rejoinHold) this.#ports.live?.ask?.();
        this.#whenVisible(
          () =>
            void this.joinLive().then(() => {
              if (!this.#participant) this.#rejoinWhenSaved();
            }),
        );
      },
      // On the way back with typing kept here, it asks every 2 s (ADR 0015 decision 10).
      this.#rejoinHold ? 2_000 : Math.min(1_000 * 2 ** this.#rejoins, 30_000),
    );
  }

  // A change from outside the editor, in a live session: attachments
  // added go in through this app's own save of them, the rest at once.
  #reviseLive(changes: PayloadChanges, { byLines = false }: { byLines?: boolean } = {}) {
    const participant = this.#participant;
    if (!participant) return;
    const { extensions = {}, attachments, markdown, title } = changes;
    const now = this.#content.attachments;
    const added = (attachments ?? now).filter((ref) => !now.some((held) => held.id === ref.id));
    const removed = attachments
      ? now.filter((ref) => !attachments.some((a) => a.id === ref.id))
      : [];
    const entries = [
      ...Object.entries(held(extensions)).map(([namespace, value]) => ({
        root: 'extensions' as const,
        key: namespace,
        value: value === undefined ? null : JSON.stringify(value),
      })),
      ...removed.map((ref) => ({ root: 'attachments' as const, key: ref.id, value: null })),
    ];
    const split = markdown === undefined ? null : splitFrontmatter(markdown);
    const texts = {
      ...(title !== undefined && { title }),
      ...(split && { frontmatter: split.frontmatter ?? '', body: split.body }),
    };
    // The editor shows it as the document takes it in, never before.
    if (added.length === 0) {
      participant.change({ texts, entries }, { byLines });
      return this.#fromDocument(true);
    }
    // With a file: one change, its text too, saved by this app first (section 5.10, **Files**).
    void this.track(
      participant
        .commitOwn({
          texts,
          entries: [
            ...added.map((ref) => ({
              root: 'attachments' as const,
              key: ref.id,
              value: JSON.stringify(ref),
            })),
            ...entries,
          ],
        })
        .then((committed) => {
          if (!committed) {
            this.#set({ uploadError: () => said('draft.imageNotAdded') });
          }
        })
        // Saved by this app's own save, or not added: nothing here waits to send it.
        .finally(() => this.#ports.letGo?.(added)),
    );
  }
}

// How long a tab online keeps the page's queue held while it tries to join again.
const HOLD_FOR_REJOIN_MS = 120_000;

// Whether the base of each `KeptLive` made here may count another's text as
// the person's (`PutBack.uncertain`, #1100). One read from the queue isn't
// here: what the queue holds beside it stays as it is (#1199).
const inDoubt = new WeakMap<KeptLive, boolean>();

/** A save's `liveInDoubt` for `live`: none for one this app didn't make here. */
const doubtOf = (live: KeptLive | null) => {
  const doubt = live ? inDoubt.get(live) : undefined;
  return doubt === undefined ? {} : { liveInDoubt: doubt };
};

/**
 * `typed`, the text of `participant`'s document, with its link choices in
 * its table: joining again then tells a pick the session took from one made
 * since (`#picksInto`).
 */
function withChoices(typed: PagePayload, participant: LiveParticipant): PagePayload {
  const choices = new Map<string, PageId>();
  for (const [key, value] of participant.document.map('links').entries()) {
    try {
      choices.set(key, JSON.parse(value) as PageId);
    } catch {
      // A value the document refused as it was placed.
    }
  }
  return withLinkPicks(typed, choices);
}

/** What is kept beside a change made from a session's document, as `putBack` gives it. */
function liveKept(putBack: PutBack, typed: PagePayload, base: PagePayload): KeptLive {
  const live: KeptLive = {
    base,
    typed,
    sessionId: putBack.sessionId,
    joinId: putBack.joinId,
    baseSeq: putBack.outsideSeq,
    seq: putBack.unsealed ? null : putBack.seq,
    putIn: null,
  };
  inDoubt.set(live, putBack.uncertain);
  return live;
}

/**
 * `yours`, an edit of `base`, merged by block onto `current` (ADR 0013's
 * merge), the extensions a live document never holds aside; null where
 * they overlap, or the merge takes longer than a second.
 */
function mergeByBlock(
  base: PagePayload,
  yours: PagePayload,
  current: PagePayload,
  {
    addsOverlap = false,
  }: {
    /** Both sides adding at one place overlaps, as when putting typing back: never both kept. */
    addsOverlap?: boolean;
  } = {},
): PagePayload | null {
  const strip = (payload: PagePayload) => ({ ...payload, extensions: held(payload.extensions) });
  try {
    const resolved = pageMerge.withinTime(1_000, () => {
      const run = () => pageMerge.mergePayloads(strip(base), strip(yours), strip(current));
      const merge = addsOverlap ? pageMerge.addsOverlap(run) : run();
      if (merge.overlaps.length > 0) return { ok: false, merge } as const;
      return pageMerge.resolve(merge, {}, { review: false });
    });
    return resolved.ok ? resolved.payload : null;
  } catch {
    return null;
  }
}

/** A link to an attachment, as an image when it is one. */
export function attachmentLink(ref: AttachmentRef) {
  const text = ref.name.replace(/[[\]\\]/g, '\\$&');
  return `${ref.mediaType.startsWith('image/') ? '!' : ''}[${text}](${ATTACHMENT_SCHEME}${ref.id})`;
}
