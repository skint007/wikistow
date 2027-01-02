// A draft session in a page's live session (ADR 0015 step 6): the shared
// document holds what's typed, the session's saver saves, and when the
// session ends the draft goes on as before and joins the next one.
import {
  LINKS_NAMESPACE,
  linkTableOf,
  linksInUse,
  newPayload,
  OWNER_REGION,
  readWikilinksHere,
  RevisionId,
  type KeptLive,
  type QueuedPage,
  type AttachmentRef,
  type pageOperations,
  type PagePayload,
} from '@wikistow/client';
import {
  changeText,
  documentFromPayload,
  type LiveDocument,
  type LiveParticipant,
  type PutBack,
  type ParticipantState,
  type ParticipantStatus,
  type Waiting,
} from '@wikistow/client/live';
import { JoinId, LiveSessionId, PageId, SpaceId } from '@wikistow/contracts';
import { describe, expect, it, vi } from 'vite-plus/test';
import { DraftSession, type DraftPorts } from '../src/page/draft-session.ts';
import { i18n } from '../src/i18n';
import type { EditorSurfaceHandle } from '../src/page/editor/surface.ts';
import { manualClock } from './manual-clock.ts';

// Autosave runs on a clock moved by hand, saving 10 ms after typing stops:
// `pass(10)` lets that save go, and the promise callbacks it leaves.
const { clock, advance, pass } = manualClock();

class FakeSurface implements EditorSurfaceHandle {
  text: string;
  replaced: string[] = [];
  /** As the page editor holds them: frontmatter in Properties, the body in the editor. */
  frontmatter: string | null = null;
  parts() {
    return { frontmatter: this.frontmatter, body: this.text };
  }
  replaceParts(parts: { frontmatter: string | null; body: string }) {
    this.frontmatter = parts.frontmatter;
    this.text = parts.body;
  }
  constructor(text: string) {
    this.text = text;
  }
  read() {
    return this.text;
  }
  replace(markdown: string) {
    this.replaced.push(markdown);
    this.text = markdown;
  }
  focus() {}
}

const R0 = RevisionId.parse('r0');

/** A participant over a real shared document, whose server and others the test plays. */
class FakeParticipant {
  readonly document: LiveDocument;
  readonly base: PagePayload;
  #listeners = new Set<() => void>();
  #changes = new Set<(local: boolean) => void>();
  #status: ParticipantStatus;
  left = false;
  closed = false;
  typed = false;
  settled: Awaited<ReturnType<LiveParticipant['settle']>> | null = null;
  /** Settling waits for this, as it waits on the server. */
  settling: Promise<void> | null = null;
  /** Saving now waits for this, and then fails, as when the session ends meanwhile. */
  savingNow: Promise<void> | null = null;
  readonly sessionId = LiveSessionId.parse('session-1');
  /** The base a put-back merges from: what others typed that this app took in, and its own the session saved. */
  outside: PagePayload | null = null;
  /** Whether that base may count another's text as the person's (#1100). */
  uncertain = false;
  /** The draft head, for putting typing back onto it. */
  head: { revisionId: RevisionId; payload: PagePayload } | null = null;
  /** The draft head can't be read, as offline. */
  headGone = false;
  /**
   * A commit's save lands, and the session stops: once its change was sent
   * (`sent`, which went in); with it in this document but sent to nobody
   * (`unsent`), the person maybe removing the file first (`removed`); or
   * before its answer came (`before`, the document as it was). All but
   * `sent` answer `'landed'`.
   */
  stopOnCommit: 'sent' | 'unsent' | 'removed' | 'before' | null = null;

  constructor(payload: PagePayload) {
    this.base = payload;
    this.document = documentFromPayload(payload, 7);
    this.#status = {
      state: { kind: 'live' },
      saved: true,
      head: R0,
      checked: R0,
      saver: 'me',
      failing: null,
      tooLarge: null,
      tooLargeError: null,
      people: [],
      provisional: false,
      notes: [],
      connected: true,
    };
  }
  started = 0;
  /** The editor that waits to be bound, while it does. */
  waiting: Waiting | null = null;
  start(waiting?: Waiting) {
    this.started++;
    this.waiting = waiting ?? null;
  }
  /** Whether the document lacks the draft the view shows, so it waits before it is bound. */
  behind = false;
  lacks = () => this.behind;
  /** As the participant says it: the editor is bound now, if it can be. */
  bind(last: boolean) {
    const bound = this.waiting!.bind(last);
    if (bound || last) this.waiting = null;
    return bound;
  }
  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };
  status = () => this.#status;
  onChange(listener: (local: boolean) => void) {
    this.#changes.add(listener);
    return () => void this.#changes.delete(listener);
  }
  currentPayload() {
    return this.document.payload(this.base);
  }
  /** The draft head's payload, once another than the base. */
  headNow: PagePayload | null = null;
  get headPayload() {
    return this.headNow ?? this.base;
  }
  change({ texts = {}, entries = [] }: Parameters<LiveParticipant['change']>[0]) {
    // As the participant's: nothing goes into a session that is over.
    if (this.#status.state.kind !== 'live') return;
    this.document.edit(() => {
      for (const [name, text] of Object.entries(texts)) {
        changeText(this.document.text(name as 'body'), text as string);
      }
      for (const { root, key, value } of entries) {
        if (value === null) this.document.map(root).delete(key);
        else this.document.map(root).set(key, value);
      }
    });
    this.typed = true;
    this.set({ saved: false });
    for (const listener of this.#changes) listener(true);
  }
  /**
   * The person's deletion, as the participant tells of it: its listeners
   * hear of the change before the status counts it as unsaved.
   */
  deleteLate(text: string) {
    this.document.edit(() => changeText(this.document.text('body'), text));
    for (const listener of this.#changes) listener(true);
    this.set({ saved: false });
  }
  /** Someone else's change to the session's link choices: a page for each key, or none. */
  theirLinks(choices: Record<string, string | null>) {
    this.document.edit(() => {
      for (const [key, pageId] of Object.entries(choices)) {
        if (pageId === null) this.document.map('links').delete(key);
        else this.document.map('links').set(key, JSON.stringify(pageId));
      }
    }, 'remote');
    for (const listener of this.#changes) listener(false);
  }
  /** Someone else's change. */
  theirs(text: string) {
    this.document.edit(() => changeText(this.document.text('body'), text), 'remote');
    for (const listener of this.#changes) listener(false);
  }
  async saveNow() {
    if (this.savingNow) {
      await this.savingNow;
      return false;
    }
    this.set({ saved: true });
    return true;
  }
  /** What the editor said at a publish's press: whether it was behind. */
  published: { behind: boolean; text: string }[] = [];
  press(behind: () => boolean) {
    const at = { behind: behind(), text: this.document.text('body').toJSON() };
    this.published.push(at);
    return at;
  }
  async publish<T>(publish: (draft: RevisionId, check: () => void) => Promise<T>) {
    return publish(R0, () => {});
  }
  async settle() {
    await this.settling;
    return (
      this.settled ?? {
        base: { revisionId: R0, payload: this.base },
        payload: this.currentPayload(),
        saved: this.#status.saved,
        mine: this.typed,
        provisional: false,
        atHead: true,
      }
    );
  }
  async leave() {
    this.left = true;
    return this.#status.saved;
  }
  close() {
    this.closed = true;
  }
  async commitOwn(change: Parameters<LiveParticipant['commitOwn']>[0]) {
    if (this.stopOnCommit === 'before') {
      this.end({ kind: 'stopped', why: 'the connection was lost', saveOver: null, rejoin: true });
      await pass(10);
      return 'landed' as const;
    }
    this.document.edit(() => {
      if (typeof change === 'function') return change(this.document);
      for (const [name, text] of Object.entries(change.texts ?? {})) {
        changeText(this.document.text(name as 'body'), text as string);
      }
      for (const { root, key, value } of change.entries ?? []) {
        if (value === null) this.document.map(root).delete(key);
        else this.document.map(root).set(key, value);
      }
    }, 'copy');
    if (this.stopOnCommit === 'removed') {
      this.document.edit(() => {
        for (const { root, key } of typeof change === 'function' ? [] : (change.entries ?? [])) {
          this.document.map(root).delete(key);
        }
      });
    }
    if (this.stopOnCommit) {
      // As the participant does: its document holds the landed change, and it stops.
      this.end({
        kind: 'stopped',
        why: 'a file’s change couldn’t be sent',
        saveOver: null,
        rejoin: true,
      });
      return this.stopOnCommit === 'sent' ? true : ('landed' as const);
    }
    for (const listener of this.#changes) listener(false);
    return true;
  }
  onBeforeRemote() {
    return () => {};
  }
  readonly ownJoin = JoinId.parse('join-1');
  putBack(): PutBack {
    return {
      sessionId: this.sessionId,
      joinId: this.ownJoin,
      ours: this.currentPayload(),
      outside: this.outside ?? this.base,
      outsideSeq: 0,
      uncertain: this.uncertain,
      seq: 1,
      unsealed: false,
      inSession: () => (this.uncertain ? null : (this.outside ?? this.base)),
      served: () => [{ seq: 1, base: this.currentPayload() }],
    };
  }
  /** The highest `seq` of an old join's this document placed: null when a snapshot covers some it didn't (#1205). */
  placed: number | null = 0;
  placedThrough() {
    return this.placed;
  }
  /** Whether the session was served in part, the rest still to come. */
  partly = false;
  placedExactly() {
    return this.partly ? null : this.placed;
  }
  readonly startedFrom = R0;
  /** Whether a compared head holds a document's state: here, once the session shows saved. */
  holds: boolean | null = null;
  headHolds() {
    return this.holds ?? this.#status.saved;
  }
  async sentThrough() {
    return { joinId: this.ownJoin, seq: 9 };
  }
  async headDraft() {
    if (this.headGone) return null;
    return this.head ?? { revisionId: R0, payload: this.base };
  }

  sessionDrafts() {
    return [R0];
  }
  /**
   * A restore through the session, as `restoreThrough` puts it in: the
   * version's text, and the session's link choices as the restored
   * version's table has them, those it lacks taken out (#969).
   */
  async restoreThrough(_write: Parameters<LiveParticipant['restoreThrough']>[0]) {
    this.document.edit(() => {
      changeText(this.document.text('body'), this.restored.markdown);
      const links = this.document.map('links');
      const table = linkTableOf(this.restored);
      for (const key of [...links.keys()]) {
        const pageId = table.get(key);
        if (pageId === undefined) links.delete(key);
        else links.set(key, JSON.stringify(pageId));
      }
    }, 'remote');
    for (const listener of this.#changes) listener(false);
    return true;
  }
  /** The version a restore puts in. */
  restored: PagePayload = newPayload({ title: 'Notes', markdown: 'As published.', extensions: {} });
  async recheck() {}
  presenceChanged() {}
  regionIs() {}
  end(state: ParticipantState) {
    this.set({ state });
  }
  set(changes: Partial<ParticipantStatus>) {
    this.#status = { ...this.#status, ...changes };
    for (const listener of this.#listeners) listener();
  }
}

function session(
  payload = newPayload({ title: 'Notes', markdown: 'Start.', extensions: {} }),
  shared = payload,
  {
    waiting = false,
    entry,
    seen = entry?.version,
    claimed = false,
    catchUp,
    duringJoin,
    targets,
    readsLinks = false,
    inDoubt = false,
    placed = () => 0,
    behind = false,
    partly = false,
    publishTry = false,
    reads = () => entry ?? null,
  }: {
    waiting?: boolean;
    /** The page's change waiting here, which a join puts in. */
    entry?: QueuedPage;
    /** The version of that change this view last saw. */
    seen?: number | null;
    /** Another tab holds that change: putting it in, or keeping it for its session. */
    claimed?: boolean;
    /** The first join catches up from an ended session, saving this draft on top of the head. */
    catchUp?: { revisionId: RevisionId; payload: PagePayload };
    /** Run as the join is under way, as the person typing meanwhile. */
    duringJoin?: () => void;
    /** The pages a link in the draft may name. */
    targets?: readonly PageId[];
    /** Read the draft's links as the app does; by default it has none, and opening trims its table. */
    readsLinks?: boolean;
    /** The base kept beside that change may count another's text as the person's (#1199). */
    inDoubt?: boolean;
    /** What each join says it placed of an old join's messages, asked as it joins. */
    placed?: () => number | null;
    /** Each join was served the session in part. */
    partly?: boolean;
    /** Each join's document lacks the draft the view shows, as the queue sent it (`lacks`). */
    behind?: boolean;
    /** The page's publish holds a try of that change's draft, which the change may take on (#1226). */
    publishTry?: boolean;
    /** What each read of that change finds as it is to be put in; throws where it can't be read. */
    reads?: () => QueuedPage | null;
  } = {},
) {
  const surface = new FakeSurface(payload.markdown);
  const saves: Parameters<DraftPorts['saveDraft']>[0][] = [];
  const joins: FakeParticipant[] = [];
  // What each join opened on.
  const openings: { revisionId: RevisionId; payload: PagePayload }[] = [];
  const kept: Parameters<NonNullable<DraftPorts['keep']>>[0][] = [];
  const withdrawn: number[] = [];
  // Files let go of, by ID.
  const letGo: string[] = [];
  const marked: { version: number; putIn: KeptLive['putIn'] }[] = [];
  let held = 0;
  // The app's connection, as the draft session hears of it (`whenOffline`).
  let lost = false;
  const losing = new Set<() => void>();
  let joinable = true;
  let saving: Promise<void> | null = null;
  // Keeps wait for this; one sent while another waits is recorded (`keptTogether`).
  let keeping: Promise<void> | null = null;
  let keepsInFlight = 0;
  let keptTogether = false;
  let reading: Promise<void> | null = null;
  // Saves go into this device's queue while offline, and land from there.
  let offline = false;
  let queued: Parameters<DraftPorts['saveDraft']>[0] | null = null;
  const landedDrafts = new Map<RevisionId, PagePayload>();
  let looking: Promise<void> | null = null;
  // A join waits for this, once under way.
  let joiningHeld: Promise<void> | null = null;
  // While landed drafts can't be opened, as offline.
  let unopened: Promise<void> | null = null;
  let lookups = 0;
  let epoch = 0;
  const ports: DraftPorts = {
    async saveDraft(input) {
      if (offline) {
        // As the queue answers: on its base, as typed, its links worked out once it is sent.
        queued = input;
        await saving;
        return {
          revisionId: input.basedOn,
          repaired: false,
          region: OWNER_REGION,
          payload: input.payload,
          inUse: input.payload,
          renamed: [],
          linksKept: true,
        } satisfies pageOperations.Written;
      }
      saves.push(input);
      await saving;
      // The picks it sends go into its table, as a save writes them.
      const table = new Map([...linkTableOf(input.payload), ...(input.linkChoices ?? [])]);
      const written =
        table.size === 0
          ? input.payload
          : {
              ...input.payload,
              extensions: {
                ...input.payload.extensions,
                [LINKS_NAMESPACE]: {
                  format: 1,
                  links: [...table].map(([key, pageId]) => ({ key, pageId })),
                },
              },
            };
      return {
        revisionId: RevisionId.parse(`r${saves.length}`),
        repaired: false,
        region: OWNER_REGION,
        payload: written,
        inUse: await linksInUse(written),
        renamed: [],
        linksKept: false,
      } satisfies pageOperations.Written;
    },
    async uploadAttachment(file): Promise<AttachmentRef> {
      if (file.name === 'refused.png') throw new Error('Too large');
      // A whole ref, as the document takes only those.
      return {
        id: `a-${file.name.replace(/[^\w-]/g, '_')}`,
        name: file.name,
        mediaType: file.mediaType,
        size: 1,
        key: 'A'.repeat(43),
        blobHash: 'A'.repeat(43),
      } as AttachmentRef;
    },
    letGo: (refs) => void letGo.push(...refs.map((ref) => ref.id)),
    draftHead: async () => R0,
    generation: () => 0,
    epoch: () => epoch,
    tree: () => undefined,
    linkTargets: () => (targets ? new Set(targets) : null),
    saved: async () => {},
    overtaken: () => undefined,
    readLinks: async (markdown) => {
      await reading;
      return readsLinks ? readWikilinksHere(markdown) : [];
    },
    // As the app's: one that can't be read counts as none.
    waitingChange: async () => {
      let found = entry ?? null;
      try {
        if (entry) found = reads();
      } catch {
        found = null;
      }
      return waiting || found
        ? {
            version: found?.version ?? 1,
            at: found?.at ?? 1,
            head: R0,
            payload,
            picks: found?.picks ?? {},
          }
        : null;
    },
    ...(entry && {
      // As the queue's: one that can't be read counts as none.
      async entryNow() {
        try {
          return reads();
        } catch {
          return null;
        }
      },
      joinEntry: async () => ({ entry: reads(), publishTry }),
      inDoubt: async () => inDoubt,
      async markPutIn(version, live) {
        marked.push({ version, putIn: live.putIn });
      },
      seen: () => seen ?? null,
      mergedWith(version) {
        seen = version;
      },
    }),
    ...(entry && { openDraft: async () => entry.payload }),
    async landedDraft(revisionId) {
      lookups++;
      await looking;
      if (unopened) return { again: unopened };
      const landed = landedDrafts.get(revisionId);
      return landed ? { payload: landed, region: OWNER_REGION } : null;
    },
    async keep(input) {
      keepsInFlight++;
      if (keepsInFlight > 1) keptTogether = true;
      kept.push(input);
      const version = 40 + kept.length;
      await keeping;
      // Answered a few turns later, as the device's storage answers.
      for (let turn = 0; turn < 5; turn++) await Promise.resolve();
      keepsInFlight--;
      return version;
    },
    async withdraw(version) {
      withdrawn.push(version);
      return true;
    },
    live: {
      allowed: () => joinable,
      hold() {
        held++;
        return () => void held--;
      },
      head: async () => ({ revisionId: R0, payload: shared, region: OWNER_REGION }),
      descends: async () => true,
      online: () => !lost,
      whenOffline(run) {
        if (lost) run();
        losing.add(run);
        return () => void losing.delete(run);
      },
      claim: async () => (claimed ? null : () => {}),
      async join(opening, caughtUp) {
        openings.push(opening);
        duringJoin?.();
        await joiningHeld;
        if (catchUp) {
          const { revisionId, payload: caught } = catchUp;
          catchUp = undefined;
          caughtUp?.({ kind: 'saved', revisionId, basedOn: R0, payload: caught, overlapped: 0 });
          return { kind: 'caught-up', revisionId, basedOn: R0, payload: caught };
        }
        const participant = new FakeParticipant(shared);
        participant.placed = placed();
        participant.behind = behind;
        participant.partly = partly;
        joins.push(participant);
        return participant as unknown as LiveParticipant;
      },
    },
  };
  const draft = new DraftSession(
    // Opened on the change waiting here, as the page opens one, when the view saw it.
    {
      base: R0,
      payload,
      region: OWNER_REGION,
      ...(seen !== null && { live: entry?.live ?? null, picks: entry?.picks ?? {} }),
    },
    ports,
    { current: surface },
    { quietMs: 10, atMostMs: 10, clock },
  );
  return {
    draft,
    ports,
    surface,
    saves,
    joins,
    openings,
    kept,
    withdrawn,
    letGo,
    marked,
    held: () => held,
    noJoining: () => (joinable = false),
    offline: () => (offline = true),
    /** No request gets an answer from here on. */
    loseConnection: () => {
      lost = true;
      for (const run of losing) run();
    },
    /** How many wait to hear of the connection being lost. */
    awaitingLoss: () => losing.size,
    /** The save that went into this device's queue, if one waits there. */
    queued: () => queued,
    /**
     * Back online, the queue sends the change waiting here, its picks
     * written into its table as a save writes them, and it lands as `revisionId`.
     */
    landQueued: (revisionId: RevisionId) => {
      offline = false;
      const sent = queued!;
      queued = null;
      const table = new Map([...linkTableOf(sent.payload), ...(sent.linkChoices ?? [])]);
      landedDrafts.set(revisionId, {
        ...sent.payload,
        extensions: {
          ...sent.payload.extensions,
          [LINKS_NAMESPACE]: {
            format: 1,
            links: [...table].map(([key, pageId]) => ({ key, pageId })),
          },
        },
      });
      draft.landed(revisionId);
    },
    /** Another window's change, which this view never showed, lands as `revisionId`. */
    landOther: (revisionId: RevisionId, landed: PagePayload) => {
      ports.showed = () => 'none';
      landedDrafts.set(revisionId, landed);
      draft.own(revisionId, R0);
      draft.landed(revisionId, 5, 1);
    },
    /** Joins wait until the function this returns lets them go. */
    holdJoin: () => {
      const held = Promise.withResolvers<void>();
      joiningHeld = held.promise;
      return held.resolve;
    },
    /** Landed drafts can't be opened until the function this returns is called. */
    cantOpen: () => {
      const back = Promise.withResolvers<void>();
      unopened = back.promise;
      return () => {
        unopened = null;
        back.resolve();
      };
    },
    /** How many landed drafts were looked up. */
    lookups: () => lookups,
    /** The vault locks and opens again: a new epoch. */
    nextEpoch: () => void epoch++,
    /** Looking up a landed draft waits until the function this returns lets it go. */
    holdLookup: () => {
      let release = () => {};
      looking = new Promise((resolve) => (release = resolve));
      return () => {
        looking = null;
        release();
      };
    },
    /** Reading the draft's links waits until the function this returns lets it go. */
    holdLinks: () => {
      let release = () => {};
      reading = new Promise((resolve) => (release = resolve));
      return () => {
        reading = null;
        release();
      };
    },
    /** Keeps wait until the function this returns lets them go. */
    holdKeeps: () => {
      let release = () => {};
      keeping = new Promise((resolve) => (release = resolve));
      return () => {
        keeping = null;
        release();
      };
    },
    /** Whether a keep was sent while another still waited, as the queue refuses one. */
    keptTogether: () => keptTogether,
    /** Saves wait for the answer until the function this returns lets them go. */
    holdSaves: () => {
      let release = () => {};
      saving = new Promise((resolve) => (release = resolve));
      return () => {
        saving = null;
        release();
      };
    },
    /** The person types: the surface holds it, and reports it. */
    type: (markdown: string) => {
      surface.text = markdown;
      draft.edit(markdown);
    },
  };
}

describe('a draft session in a live session', () => {
  it('puts the person’s typing into the shared document, which the session saves', async () => {
    const { draft, saves, joins, type } = session();
    await draft.joinLive();
    const [live] = joins;
    expect(live).toBeDefined();
    type('Start. And more.');
    draft.setTitle('Notes, longer');
    expect(live?.document.text('body').toJSON()).toBe('Start. And more.');
    expect(live?.document.text('title').toJSON()).toBe('Notes, longer');
    expect(draft.snapshot().status).toBe('saving');
    expect(draft.hasUnsaved()).toBe(true);
    await draft.saveOrThrow();
    expect(draft.snapshot().status).toBe('saved');
    await pass(10);
    // Only the session saves while it's live.
    expect(saves).toHaveLength(0);
  });

  it('keeps the texts the session may share with its typing as they were with that typing (#1988)', async () => {
    const s = session();
    s.ports.live!.claim = async () => {
      // Someone else's words come in while the keep waits its turn.
      s.joins[0]!.theirs('Start. Mine. Theirs.');
      return () => {};
    };
    await s.draft.joinLive();
    s.type('Start. Mine.');
    expect(await s.draft.keepOnDevice()).toBe(true);
    const [kept] = s.kept;
    expect([kept?.payload.markdown, kept?.served?.map(({ base }) => base.markdown)]).toEqual([
      'Start. Mine.',
      ['Start. Mine.'],
    ]);
  });

  it('leaves what another window sent to the session, and goes on from the head that holds it (#1784)', async () => {
    const { draft, surface, joins, landOther } = session();
    await draft.joinLive();
    const live = joins[0]!;
    const landed = RevisionId.parse('r-landed');
    landOther(landed, newPayload({ title: 'Notes', markdown: 'Start.\n\nFrom the other window.' }));
    await pass(10);
    expect(surface.text).toBe('Start.');
    expect(draft.snapshot().status).not.toBe('conflict');
    // The session folded it in and saved it before it ended.
    const head = newPayload({ title: 'Notes', markdown: 'Start.\n\nFrom both.' });
    live.settled = {
      base: { revisionId: RevisionId.parse('r-session'), payload: head },
      payload: head,
      saved: true,
      mine: false,
      provisional: false,
      atHead: true,
    };
    live.end({ kind: 'ended', reason: 'access' });
    await pass(10);
    expect(surface.text).toBe('Start.\n\nFrom both.');
    expect(draft.savedRevision()).toBe('r-session');
  });

  it('shows what landed in a session left for a restore, before that goes (#1825)', async () => {
    const { draft, surface, joins, landOther } = session();
    await draft.joinLive();
    const live = joins[0]!;
    const text = 'Start.\n\nFrom the other window.';
    landOther(RevisionId.parse('r-landed'), newPayload({ title: 'Notes', markdown: text }));
    // The head can't be read as it is left, so the view is back on the draft before it.
    live.settled = {
      base: null,
      payload: null,
      saved: true,
      mine: false,
      provisional: false,
      atHead: false,
    };
    await draft.leaveLive();
    await draft.saveOrThrow();
    expect(surface.text).toBe(text);
    expect(draft.savedRevision()).toBe('r-landed');
  });

  it('opens what landed for a restore, though its wait was over while in a session (#1825)', async () => {
    const { draft, surface, joins, landOther, cantOpen, holdJoin } = session();
    const text = 'Start.\n\nFrom the other window.';
    const back = cantOpen();
    // Heard as the session is being joined, which goes on.
    const joined = holdJoin();
    const joining = draft.joinLive();
    landOther(RevisionId.parse('r-landed'), newPayload({ title: 'Notes', markdown: text }));
    await pass(10);
    joined();
    await joining;
    const live = joins[0]!;
    await pass(10);
    back();
    await pass(10);
    live.settled = {
      base: null,
      payload: null,
      saved: true,
      mine: false,
      provisional: false,
      atHead: false,
    };
    await draft.leaveLive();
    await draft.saveOrThrow();
    expect(surface.text).toBe(text);
  });

  it('joins no session until it shows what landed, or a merge or save is past it (#1825)', async () => {
    const landed = RevisionId.parse('r-landed');
    const text = 'Start.\n\nFrom the other window.';
    for (const past of [false, true]) {
      const { draft, surface, joins, openings, landOther, cantOpen } = session();
      const back = cantOpen();
      landOther(landed, newPayload({ title: 'Notes', markdown: text }));
      await pass(10);
      await draft.joinLive();
      expect(joins).toHaveLength(0);
      if (past) {
        draft.noticeHead(RevisionId.parse('r-other'));
        await draft.saveMineOnTop();
      } else {
        back();
        await pass(10);
        expect(surface.text).toBe(text);
      }
      await draft.joinLive();
      expect(joins).toHaveLength(1);
      if (!past) expect(openings[0]?.revisionId).toBe(landed);
      draft.close();
    }
  });

  it('leaves what another window sent while a session left settles to what that comes to (#1784)', async () => {
    const { draft, surface, joins, landOther } = session();
    await draft.joinLive();
    const live = joins[0]!;
    const settled = Promise.withResolvers<void>();
    live.settling = settled.promise;
    const head = newPayload({ title: 'Notes', markdown: 'Start.\n\nFrom both.' });
    live.settled = {
      base: { revisionId: RevisionId.parse('r-session'), payload: head },
      payload: head,
      saved: true,
      mine: false,
      provisional: false,
      atHead: true,
    };
    live.end({ kind: 'ended', reason: 'access' });
    const landed = RevisionId.parse('r-landed');
    landOther(landed, newPayload({ title: 'Notes', markdown: 'Start.\n\nFrom the other window.' }));
    await pass(10);
    expect(surface.text).toBe('Start.');
    settled.resolve();
    await pass(10);
    expect(surface.text).toBe('Start.\n\nFrom both.');
    expect(draft.savedRevision()).toBe('r-session');
  });

  it('shows what another window sent once a session left puts it back on the draft before it (#1784)', async () => {
    for (const typed of [false, true]) {
      const { draft, surface, joins, landOther, type } = session();
      await draft.joinLive();
      const live = joins[0]!;
      const landed = RevisionId.parse('r-landed');
      const text = 'Start.\n\nFrom the other window.';
      landOther(landed, newPayload({ title: 'Notes', markdown: text }));
      // The head can't be read as it ends, and nothing in the session was the person's.
      live.settled = {
        base: null,
        payload: null,
        saved: true,
        mine: false,
        provisional: false,
        atHead: false,
      };
      live.end({ kind: 'ended', reason: 'access' });
      if (typed) {
        await Promise.resolve();
        type('Start, typed as it was left.');
      }
      await pass(10);
      expect(surface.text).toBe(typed ? 'Start, typed as it was left.' : text);
      expect(draft.snapshot().status).toBe(typed ? 'conflict' : 'saved');
      if (!typed) expect(draft.savedRevision()).toBe(landed);
    }
  });

  it('counts only the person’s own typing as unsaved, not others’ (#494)', async () => {
    const { draft, joins, type } = session();
    await draft.joinLive();
    const live = joins[0];
    if (!live) throw new Error('not joined');
    const R1 = RevisionId.parse('r1');
    // Others type, and the head is a draft of theirs this app hasn't compared yet.
    live.theirs('Start. Their line.');
    live.set({ saved: false, head: R1 });
    expect(draft.hasUnsaved()).toBe(false);
    expect(draft.isBusy()).toBe(false);
    // The person types: theirs to lose, until a draft this app compared holds it.
    type('Start. Their line. Mine.');
    expect(draft.hasUnsaved()).toBe(true);
    expect(draft.isBusy()).toBe(true);
    live.theirs('Start. Their line. Mine. More of theirs.');
    expect(draft.hasUnsaved()).toBe(true);
    live.set({ saved: true, head: R1, checked: R1 });
    expect(draft.hasUnsaved()).toBe(false);
    // Saved once, it stays so while others go on typing.
    live.theirs('Start. Their line. Mine. More of theirs, and more.');
    live.set({ saved: false, head: RevisionId.parse('r2') });
    expect(draft.hasUnsaved()).toBe(false);
    expect(draft.isBusy()).toBe(false);
  });

  it('counts a deletion of the person’s as unsaved, read as it goes in (#494)', async () => {
    const { draft, joins, surface } = session();
    await draft.joinLive();
    const live = joins[0];
    if (!live) throw new Error('not joined');
    // Something on the page reads it each time the draft changes.
    const read: boolean[] = [];
    draft.subscribe(() => read.push(draft.hasUnsaved()));
    surface.text = 'Start';
    live.deleteLate('Start');
    expect(read.length).toBeGreaterThan(0);
    expect(draft.hasUnsaved()).toBe(true);
    expect(draft.isBusy()).toBe(true);
    live.set({ saved: true });
    expect(draft.hasUnsaved()).toBe(false);
  });

  it('shows others’ changes in the editor, out of the person’s way', async () => {
    const { draft, surface, joins } = session();
    await draft.joinLive();
    joins[0]?.theirs('Start. Their line.');
    expect(surface.text).toBe('Start. Their line.');
    expect(draft.snapshot().markdown).toBe('Start. Their line.');
  });

  it('shows a newcomer the session’s text, typing nobody saved yet included', async () => {
    const opened = newPayload({ title: 'Notes', markdown: 'Start.', extensions: {} });
    const { draft, surface } = session(opened, { ...opened, markdown: 'Start. Unsaved.' });
    await draft.joinLive();
    expect(surface.text).toBe('Start. Unsaved.');
  });

  it('takes an edit typed while joining only onto the text it was typed on', async () => {
    const opened = newPayload({ title: 'Notes', markdown: 'Start.', extensions: {} });
    const same = session(opened);
    same.type('Start. Typed early.');
    await same.draft.joinLive();
    expect(same.joins[0]?.document.text('body').toJSON()).toBe('Start. Typed early.');
    expect(same.joins[0]?.left).toBe(false);

    const other = session(opened, { ...opened, markdown: 'Start. Someone else’s.' });
    other.type('Start. Typed early.');
    await other.draft.joinLive();
    // Never started, it is closed, saving nothing.
    expect(other.joins[0]?.closed).toBe(true);
    expect(other.draft.snapshot().live).toEqual({
      kind: 'not-joined',
      why: { kind: 'typed-meanwhile' },
    });
    // Saved as before, outside the session.
    await other.draft.saveOrThrow();
    expect(other.saves.at(-1)?.payload.markdown).toBe('Start. Typed early.');
    // Saved, it joins the session after all, so its saves aren't someone else's there.
    await expect.poll(() => other.joins.length, { timeout: 5_000 }).toBe(2);
    expect(other.draft.participant).not.toBeNull();
  });

  it('goes on outside the session when it ends, saves what it held, and joins the next', async () => {
    const { draft, saves, joins, type } = session();
    draft.open();
    await pass(10);
    const live = joins[0];
    if (!live) throw new Error('not joined');
    type('Start. Last words.');
    live.end({ kind: 'ended', reason: 'access' });
    await pass(10);
    expect(draft.snapshot().live).toMatchObject({ kind: 'left' });
    await draft.saveOrThrow();
    expect(saves.at(-1)).toMatchObject({ basedOn: R0 });
    expect(saves.at(-1)?.payload.markdown).toBe('Start. Last words.');
    await expect.poll(() => joins.length, { timeout: 5_000 }).toBe(2);
    draft.close();
    expect(joins[1]?.left).toBe(true);
  });

  it('saves typing done while a session is left once, in the save that waited for it (#661)', async () => {
    const { draft, saves, joins, type } = session();
    await draft.joinLive();
    const live = joins[0];
    if (!live) throw new Error('not joined');
    type('Start. Last words.');
    let release = () => {};
    live.settling = new Promise((resolve) => (release = resolve));
    live.end({ kind: 'ended', reason: 'access' });
    await pass(10);
    // Typed while it settles, long enough for the autosave's save to wait on it.
    type('Start. Last words. More.');
    await pass(10);
    expect(saves).toHaveLength(0);
    release();
    await pass(10);
    await draft.saveOrThrow();
    expect(saves.map((save) => save.payload.markdown)).toEqual(['Start. Last words. More.']);
    expect(draft.snapshot().status).toBe('saved');
    // Typing after it is saved on its own.
    type('Start. Last words. More. Again.');
    await draft.saveOrThrow();
    expect(saves.map((save) => save.payload.markdown)).toEqual([
      'Start. Last words. More.',
      'Start. Last words. More. Again.',
    ]);
  });

  it('saves typing done just before a session left settles once, with no save waiting yet (#661)', async () => {
    const { draft, saves, joins, type } = session();
    await draft.joinLive();
    const live = joins[0];
    if (!live) throw new Error('not joined');
    type('Start. Last words.');
    let release = () => {};
    live.settling = new Promise((resolve) => (release = resolve));
    live.end({ kind: 'ended', reason: 'access' });
    await pass(10);
    // Settled before the autosave's timer goes off.
    type('Start. Last words. More.');
    release();
    await pass(10);
    await draft.saveOrThrow();
    expect(saves.map((save) => save.payload.markdown)).toEqual(['Start. Last words. More.']);
  });

  it('keeps typing done while a lost join settles in one save, for the next join (#661)', async () => {
    const { draft, saves, joins, kept, type, noJoining, holdSaves } = session(page('A'));
    await draft.joinLive();
    const live = joins[0];
    if (!live) throw new Error('not joined');
    live.outside = page('A');
    type('A, typed');
    noJoining();
    let release = () => {};
    live.settling = new Promise((resolve) => (release = resolve));
    live.end({ kind: 'stopped', why: 'the connection was lost', saveOver: null, rejoin: true });
    await pass(10);
    type('A, typed more');
    await pass(10);
    const answer = holdSaves();
    const shown: string[] = [];
    const unsubscribe = draft.subscribe(() => shown.push(draft.snapshot().status));
    release();
    await pass(10);
    unsubscribe();
    // Kept, but the typing since isn't saved yet: never shown as saved meanwhile.
    expect(saves).toHaveLength(1);
    expect(shown).not.toContain('saved');
    expect(draft.snapshot().status).toBe('saving');
    expect(draft.isBusy()).toBe(true);
    // Typed once it sent: a save of its own.
    type('A, typed more, again');
    answer();
    await draft.saveOrThrow();
    expect(draft.snapshot().status).toBe('saved');
    expect(kept.at(-1)?.payload.markdown).toBe('A, typed');
    expect(saves.map((save) => save.payload.markdown)).toEqual([
      'A, typed more',
      'A, typed more, again',
    ]);
  });

  it('saves what a session left held before a flush resolves (#661)', async () => {
    const { draft, saves, joins, type } = session();
    await draft.joinLive();
    const live = joins[0];
    if (!live) throw new Error('not joined');
    type('Start. Last words.');
    let release = () => {};
    live.settling = new Promise((resolve) => (release = resolve));
    live.end({ kind: 'ended', reason: 'access' });
    await pass(10);
    // As Publish does, while it settles.
    let flushed = false;
    const flushing = draft.saveOrThrow().then(() => (flushed = true));
    await pass(10);
    expect(flushed).toBe(false);
    release();
    await flushing;
    expect(saves.map((save) => save.payload.markdown)).toEqual(['Start. Last words.']);
  });

  it('meets a draft saved elsewhere while a saved session settled, once it has (#661)', async () => {
    const { draft, saves, joins } = session();
    await draft.joinLive();
    const live = joins[0];
    if (!live) throw new Error('not joined');
    let release = () => {};
    live.settling = new Promise((resolve) => (release = resolve));
    live.end({ kind: 'ended', reason: 'access' });
    await pass(10);
    // Told once: the status doesn't change, so the page doesn't tell it again.
    draft.noticeHead(RevisionId.parse('r-theirs'));
    expect(draft.snapshot().status).not.toBe('conflict');
    release();
    await pass(10);
    expect(draft.snapshot().status).toBe('conflict');
    expect((await draft.mergeVersions())?.theirs).toBe('r-theirs');
    await expect(draft.saveOrThrow()).rejects.toThrow();
    expect(saves).toHaveLength(0);
  });

  it('meets a draft saved elsewhere while a lost join settled with nothing to keep (#685)', async () => {
    const { draft, saves, joins, held } = session();
    await draft.joinLive();
    const live = joins[0];
    if (!live) throw new Error('not joined');
    let release = () => {};
    live.settling = new Promise((resolve) => (release = resolve));
    live.end({ kind: 'stopped', why: 'the connection was lost', saveOver: null, rejoin: true });
    await pass(10);
    // Heard while the page's live lock is held for the next join.
    expect(held()).toBeGreaterThan(0);
    draft.noticeHead(RevisionId.parse('r-theirs'));
    release();
    await pass(10);
    // Nothing kept, so the lock goes without a join: the head is judged then.
    expect(held()).toBe(0);
    expect(draft.snapshot().status).toBe('conflict');
    expect((await draft.mergeVersions())?.theirs).toBe('r-theirs');
    await expect(draft.saveOrThrow()).rejects.toThrow();
    expect(saves).toHaveLength(0);
  });

  it('takes a session draft heard while a lost join settled as its own (#685)', async () => {
    const { draft, joins } = session();
    await draft.joinLive();
    const live = joins[0];
    if (!live) throw new Error('not joined');
    let release = () => {};
    live.settling = new Promise((resolve) => (release = resolve));
    live.end({ kind: 'stopped', why: 'the connection was lost', saveOver: null, rejoin: true });
    await pass(10);
    draft.noticeHead(R0);
    release();
    await pass(10);
    expect(draft.snapshot().status).toBe('saved');
  });

  it('leaves a draft saved elsewhere while typing is kept for the next join to that join (#685)', async () => {
    const { draft, joins, kept, held } = session(page('A'));
    await draft.joinLive();
    const live = joins[0];
    if (!live) throw new Error('not joined');
    live.outside = page('A');
    draft.edit('A, typed');
    live.end({ kind: 'stopped', why: 'the connection was lost', saveOver: null, rejoin: true });
    await pass(10);
    expect(kept.at(-1)?.payload.markdown).toBe('A, typed');
    expect(held()).toBe(1);
    // Kept for the next join, which puts it in by block whatever saved meanwhile.
    draft.noticeHead(RevisionId.parse('r-theirs'));
    expect(draft.snapshot().status).toBe('saved');
    await draft.joinLive();
    expect(joins).toHaveLength(2);
    expect(draft.snapshot().status).not.toBe('conflict');
  });

  it('meets a draft saved elsewhere while typing was kept, once the hold lapses unjoined (#685)', async () => {
    const { draft, joins, held, noJoining } = session(page('A'));
    await draft.joinLive();
    const live = joins[0];
    if (!live) throw new Error('not joined');
    live.outside = page('A');
    draft.edit('A, typed');
    noJoining();
    // The hold's checks run on these from the start.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      live.end({ kind: 'stopped', why: 'the connection was lost', saveOver: null, rejoin: true });
      // The autosave's clock, moved alongside the faked timers.
      await vi.advanceTimersByTimeAsync(0);
      advance(10);
      await vi.advanceTimersByTimeAsync(30);
      expect(held()).toBe(1);
      draft.noticeHead(RevisionId.parse('r-theirs'));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(draft.snapshot().status).toBe('saved');
      // Online for long without getting back in: the queue sends what's kept.
      await vi.advanceTimersByTimeAsync(90_000);
    } finally {
      vi.useRealTimers();
    }
    await pass(10);
    expect(held()).toBe(0);
    expect(draft.snapshot().status).toBe('conflict');
    expect((await draft.mergeVersions())?.theirs).toBe('r-theirs');
  });

  it('waits for a flush begun in the session to be saved from outside once it ends meanwhile', async () => {
    const { draft, saves, joins, type } = session();
    await draft.joinLive();
    const live = joins[0];
    if (!live) throw new Error('not joined');
    type('Start. Last words.');
    let ended = () => {};
    live.savingNow = new Promise((resolve) => (ended = resolve));
    let flushed = false;
    const flushing = draft.saveOrThrow().then(() => (flushed = true));
    // The session's saver is saving it when the session ends.
    await pass(10);
    let release = () => {};
    live.settling = new Promise((resolve) => (release = resolve));
    live.end({ kind: 'ended', reason: 'access' });
    ended();
    await pass(10);
    expect(flushed).toBe(false);
    release();
    await flushing;
    expect(saves.map((save) => save.payload.markdown)).toEqual(['Start. Last words.']);
  });

  it('saves its document over a session draft that differed from what it showed', async () => {
    const { draft, saves, joins, type } = session();
    await draft.joinLive();
    const live = joins[0];
    if (!live) throw new Error('not joined');
    type('Start. Mine.');
    const dropped = RevisionId.parse('r-dropped');
    live.end({ kind: 'stopped', why: 'it differed', saveOver: dropped, rejoin: false });
    await pass(10);
    await draft.saveOrThrow();
    expect(saves.at(-1)).toMatchObject({ basedOn: dropped });
    expect(saves.at(-1)?.payload.markdown).toBe('Start. Mine.');
  });

  it('adds a file only through its uploader’s own save', async () => {
    const { draft, joins } = session();
    await draft.joinLive();
    void draft.attach([new File(['x'], 'photo.png', { type: 'image/png' })]);
    await draft.flush();
    expect([...(joins[0]?.document.map('attachments').keys() ?? [])]).toEqual(['a-photo_png']);
    expect(joins[0]?.document.text('body').toJSON()).toContain('(attachment:a-photo_png)');
  });

  for (const [when, shown] of [
    ['sent', true],
    ['unsent', true],
    ['removed', false],
    ['before', false],
  ] as const) {
    it(`links a file whose save landed as the session stopped (${when}) only once it went in`, async () => {
      const { draft, joins } = session();
      await draft.joinLive();
      const live = joins[0];
      if (!live) throw new Error('not joined');
      live.stopOnCommit = when;
      void draft.attach([new File(['x'], 'photo.png', { type: 'image/png' })]);
      await draft.flush();
      await pass(10);
      const sent = when === 'sent';
      // The draft holds it: never "Try again", which would add it twice (#522).
      expect(draft.snapshot().uploadError?.() ?? null).toBe(
        sent ? null : 'The file was added, but live editing stopped before its link went in.',
      );
      // The page as the session left it: never a file put back, nor a link unless it went in.
      expect(draft.snapshot().attachments.map((ref) => ref.id)).toEqual(
        shown ? ['a-photo_png'] : [],
      );
      expect(draft.snapshot().markdown.includes('(attachment:a-photo_png)')).toBe(sent);
    });
  }

  it('lets go of what this device kept of a cover image once its own save committed it (#1048)', async () => {
    const { draft, joins, letGo } = session();
    await draft.joinLive();
    const banner = {
      id: 'a-banner',
      name: 'banner.png',
      mediaType: 'image/png',
      size: 1,
      key: 'A'.repeat(43),
      blobHash: 'B'.repeat(43),
    } as AttachmentRef;
    draft.revise((current) => ({ attachments: [...current.attachments, banner] }));
    await draft.flush();
    expect([...(joins[0]?.document.map('attachments').keys() ?? [])]).toEqual(['a-banner']);
    expect(letGo).toEqual(['a-banner']);
  });

  it('lets go of the files a refused upload leaves out of the draft (#1048)', async () => {
    const { draft, letGo } = session();
    draft.attach([
      new File(['x'], 'photo.png', { type: 'image/png' }),
      new File(['y'], 'refused.png', { type: 'image/png' }),
    ]);
    await draft.flush();
    expect(draft.snapshot().attachments).toEqual([]);
    expect(letGo).toEqual(['a-photo_png']);
  });

  it('keeps body text that reads like frontmatter in the body', async () => {
    const { draft, surface, joins } = session();
    await draft.joinLive();
    const typed = '---\ntags: x\n---\nStart.';
    surface.text = typed;
    draft.edit(typed);
    expect(joins[0]?.document.text('frontmatter').toJSON()).toBe('');
    expect(joins[0]?.document.text('body').toJSON()).toBe(typed);
    // Someone else's change shows the parts as the document holds them.
    joins[0]?.theirs(`${typed} More.`);
    expect(surface.frontmatter).toBeNull();
    expect(surface.text).toBe(`${typed} More.`);
  });

  it('edits Properties as the frontmatter part', async () => {
    const { draft, surface, joins } = session();
    await draft.joinLive();
    surface.frontmatter = '---\ntags: x\n---\n';
    draft.edit(`${surface.frontmatter}Start.`);
    expect(joins[0]?.document.text('frontmatter').toJSON()).toBe('---\ntags: x\n---\n');
    expect(joins[0]?.document.text('body').toJSON()).toBe('Start.');
  });

  it('doesn’t join while a change for the page waits on this device', async () => {
    const { draft, joins } = session(undefined, undefined, { waiting: true });
    await draft.joinLive();
    expect(joins).toHaveLength(0);
    expect(draft.participant).toBeNull();
  });

  it('leaves at once, its key wiped, when the vault locks', async () => {
    const { draft, joins, type } = session();
    await draft.joinLive();
    draft.lock();
    expect(joins[0]?.closed).toBe(true);
    type('Start. After the lock.');
    expect(joins[0]?.document.text('body').toJSON()).toBe('Start.');
  });
});

const page = (markdown: string) => newPayload({ title: 'Notes', markdown, extensions: {} });

describe('a restore through a live session (#969)', () => {
  it('drops this view’s link picks the restored version doesn’t hold', async () => {
    const home = PageId.parse('p-home');
    const { draft, joins, saves } = session(
      newPayload({ title: 'Notes', markdown: 'See [[Notes]].', extensions: {} }),
      undefined,
      { targets: [home] },
    );
    await draft.joinLive();
    const [live] = joins;
    expect(draft.chooseLink('notes', home)).toBe(true);
    expect(live?.document.map('links').get('notes')).toBe(JSON.stringify(home));
    expect(draft.snapshot().links.get('notes')).toBe(home);

    // The publication holds no choice for it.
    await expect(
      draft.restoreLive(async () => ({ revisionId: R0, payload: live!.base })),
    ).resolves.toBe(true);
    expect(live?.document.map('links').has('notes')).toBe(false);
    expect(draft.snapshot().links.has('notes')).toBe(false);
    // Saved from outside once the session ends, it sends no pick.
    live?.end({ kind: 'ended', reason: 'ended' });
    await pass(10);
    draft.edit('As published, and more.');
    await draft.flush();
    expect(saves.length).toBeGreaterThan(0);
    expect(saves.every((save) => !save.linkChoices?.has('notes'))).toBe(true);
  });
});

describe('this view’s link picks, as the session changes its choices (#969)', () => {
  const home = PageId.parse('p-home');
  const away = PageId.parse('p-away');
  const picked = async () => {
    const s = session(
      newPayload({ title: 'Notes', markdown: 'See [[Notes]].', extensions: {} }),
      undefined,
      { targets: [home, away] },
    );
    await s.draft.joinLive();
    expect(s.draft.chooseLink('notes', home)).toBe(true);
    return { ...s, live: s.joins[0]! };
  };
  // Saved from outside once the session ends: the picks it sends.
  const sentOutside = async ({ draft, live, saves }: Awaited<ReturnType<typeof picked>>) => {
    live.end({ kind: 'ended', reason: 'ended' });
    await pass(10);
    draft.edit('See [[Notes]], and more.');
    await draft.flush();
    expect(saves.length).toBeGreaterThan(0);
    return saves.map((save) => save.linkChoices?.get('notes'));
  };

  it('drops a pick another window’s restore took out of the session', async () => {
    const s = await picked();
    s.live.theirLinks({ notes: null });
    expect(s.draft.snapshot().links.has('notes')).toBe(false);
    expect(await sentOutside(s)).not.toContain(home);
  });

  it('drops a pick someone else changed in the session', async () => {
    const s = await picked();
    s.live.theirLinks({ notes: away });
    // Shown once the session saves it, as any choice of another's.
    expect(s.draft.snapshot().links.get('notes')).not.toBe(home);
    expect(await sentOutside(s)).not.toContain(home);
  });

  it('shows the table of a new head, as a restore elsewhere brings, once it is the head', async () => {
    const s = await picked();
    s.live.theirLinks({ notes: null });
    // The restore's draft, the head now, names the other page.
    s.live.headNow = {
      ...s.live.base,
      extensions: {
        ...s.live.base.extensions,
        [LINKS_NAMESPACE]: { format: 1, links: [{ key: 'notes', pageId: away }] },
      },
    };
    s.live.set({ head: RevisionId.parse('r-restored'), checked: RevisionId.parse('r-restored') });
    expect(s.draft.snapshot().links.get('notes')).toBe(away);
  });

  it('keeps a pick the session still holds', async () => {
    const s = await picked();
    s.live.theirs('See [[Notes]]. Theirs.');
    expect(s.draft.snapshot().links.get('notes')).toBe(home);
  });
});

describe('a link pick saved before a live session (#969)', () => {
  it('is no longer sent once a restore through the session replaced the table that held it', async () => {
    const home = PageId.parse('p-home');
    const { draft, joins, saves } = session(
      newPayload({ title: 'Notes', markdown: 'See [[Notes]].', extensions: {} }),
      undefined,
      { targets: [home] },
    );
    expect(draft.chooseLink('notes', home)).toBe(true);
    await draft.flush();
    expect(saves.at(-1)?.linkChoices?.get('notes')).toBe(home);
    await draft.joinLive();
    const live = joins[0]!;
    // The publication holds no choice for it.
    await expect(
      draft.restoreLive(async () => ({ revisionId: R0, payload: live.base })),
    ).resolves.toBe(true);
    live.end({ kind: 'ended', reason: 'ended' });
    await pass(10);
    const before = saves.length;
    draft.edit('As published, and more.');
    await draft.flush();
    expect(saves.length).toBeGreaterThan(before);
    expect(saves.slice(before).map((save) => save.linkChoices?.get('notes'))).not.toContain(home);
  });
});

describe('a link pick made offline (#987)', () => {
  it('is no longer sent once its queued save landed and a restore through the session replaced its table', async () => {
    const home = PageId.parse('p-home');
    const away = PageId.parse('p-away');
    // The publication, which the draft opened on, points the link at `away`.
    const published = newPayload({
      title: 'Notes',
      markdown: 'See [[Notes]].',
      extensions: {
        [LINKS_NAMESPACE]: { format: 1, links: [{ key: 'notes', pageId: away }] },
      },
    });
    const s = session(published, undefined, { targets: [home, away], readsLinks: true });
    expect(s.draft.snapshot().links.get('notes')).toBe(away);
    s.offline();
    expect(s.draft.chooseLink('notes', home)).toBe(true);
    await s.draft.flush();
    expect(s.saves).toHaveLength(0);
    // Back online: the queued save lands, its table pointing the link at `home`.
    s.landQueued(RevisionId.parse('r-landed'));
    await pass(10);
    expect(s.draft.snapshot().links.get('notes')).toBe(home);
    await s.draft.joinLive();
    const live = s.joins.at(-1)!;
    // The session never held the pick: it was made before joining.
    expect(live.document.map('links').has('notes')).toBe(false);
    live.restored = published;
    await expect(
      s.draft.restoreLive(async () => ({ revisionId: R0, payload: published })),
    ).resolves.toBe(true);
    live.end({ kind: 'ended', reason: 'ended' });
    await pass(10);
    const before = s.saves.length;
    s.draft.edit('See [[Notes]], and more.');
    await s.draft.flush();
    expect(s.saves.length).toBeGreaterThan(before);
    expect(s.saves.slice(before).map((save) => save.linkChoices?.get('notes'))).not.toContain(home);
    // The link points where the publication points.
    expect(s.draft.snapshot().links.get('notes')).toBe(away);
    expect(linkTableOf(s.saves.at(-1)!.payload).get('notes')).toBe(away);
  });

  it('shows the pick from the landed table while still outside a session', async () => {
    const home = PageId.parse('p-home');
    const away = PageId.parse('p-away');
    const s = session(
      newPayload({
        title: 'Notes',
        markdown: 'See [[Notes]].',
        extensions: {
          [LINKS_NAMESPACE]: { format: 1, links: [{ key: 'notes', pageId: away }] },
        },
      }),
      undefined,
      { targets: [home, away] },
    );
    s.noJoining();
    s.offline();
    expect(s.draft.chooseLink('notes', home)).toBe(true);
    await s.draft.flush();
    s.landQueued(RevisionId.parse('r-landed'));
    await pass(10);
    expect(s.draft.snapshot().links.get('notes')).toBe(home);
    // The next save goes on what landed, whose table holds the pick: still `home`.
    s.draft.edit('See [[Notes]], and more.');
    await s.draft.flush();
    const save = s.saves.at(-1)!;
    expect(save.basedOn).toBe('r-landed');
    expect(save.linkChoices?.get('notes') ?? linkTableOf(save.payload).get('notes')).toBe(home);
  });
});

describe('a link pick made offline, while its landed save is looked up (#987)', () => {
  const home = PageId.parse('p-home');
  const away = PageId.parse('p-away');
  const opened = () =>
    session(
      newPayload({
        title: 'Notes',
        markdown: 'See [[Notes]].',
        extensions: {
          [LINKS_NAMESPACE]: { format: 1, links: [{ key: 'notes', pageId: away }] },
        },
      }),
      undefined,
      { targets: [home, away], readsLinks: true },
    );

  it('joins the session only once it is looked up', async () => {
    const s = opened();
    s.offline();
    expect(s.draft.chooseLink('notes', home)).toBe(true);
    await s.draft.flush();
    const release = s.holdLookup();
    s.landQueued(RevisionId.parse('r-landed'));
    await pass(10);
    await s.draft.joinLive();
    expect(s.joins).toHaveLength(0);
    release();
    await pass(10);
    await s.draft.joinLive();
    expect(s.joins).toHaveLength(1);
    // On what landed, its table holding the pick.
    expect(s.openings[0]?.revisionId).toBe('r-landed');
    expect(linkTableOf(s.openings[0]!.payload).get('notes')).toBe(home);
  });

  it('gives the session a pick it lacks, when it joined before the landing was heard', async () => {
    const s = opened();
    s.offline();
    expect(s.draft.chooseLink('notes', home)).toBe(true);
    await s.draft.flush();
    await s.draft.joinLive();
    const live = s.joins[0]!;
    expect(live.document.map('links').has('notes')).toBe(false);
    s.landQueued(RevisionId.parse('r-landed'));
    await pass(10);
    expect(live.document.map('links').get('notes')).toBe(JSON.stringify(home));
    // A restore through the session puts the publication's choice back, and the pick goes.
    live.restored = live.base;
    await expect(
      s.draft.restoreLive(async () => ({ revisionId: R0, payload: live.base })),
    ).resolves.toBe(true);
    live.end({ kind: 'ended', reason: 'ended' });
    await pass(10);
    const before = s.saves.length;
    s.draft.edit('See [[Notes]], and more.');
    await s.draft.flush();
    expect(s.saves.length).toBeGreaterThan(before);
    expect(s.saves.slice(before).map((save) => save.linkChoices?.get('notes'))).not.toContain(home);
    expect(s.draft.snapshot().links.get('notes')).toBe(away);
  });

  it('joins without waiting once a save of its own retired every pick', async () => {
    const s = opened();
    s.offline();
    expect(s.draft.chooseLink('notes', home)).toBe(true);
    await s.draft.flush();
    const release = s.holdLookup();
    s.landQueued(RevisionId.parse('r-landed'));
    // Saved online meanwhile: its answer's table holds the pick.
    s.draft.edit('See [[Notes]], and more.');
    await s.draft.flush();
    await pass(10);
    await s.draft.joinLive();
    expect(s.joins).toHaveLength(1);
    release();
  });

  it('looks up nothing more once the vault locked', async () => {
    const s = opened();
    s.noJoining();
    s.offline();
    expect(s.draft.chooseLink('notes', home)).toBe(true);
    await s.draft.flush();
    const release = s.holdLookup();
    s.landQueued(RevisionId.parse('r-landed'));
    s.offline();
    s.draft.edit('See [[Notes]], and more.');
    await s.draft.flush();
    s.landQueued(RevisionId.parse('r-landed-2'));
    await pass(10);
    expect(s.lookups()).toBe(1);
    s.nextEpoch();
    release();
    await pass(10);
    expect(s.lookups()).toBe(1);
  });

  it('keeps the link where it is when a save into the queue is on its way meanwhile', async () => {
    const s = opened();
    s.noJoining();
    s.offline();
    expect(s.draft.chooseLink('notes', home)).toBe(true);
    await s.draft.flush();
    const looked = s.holdLookup();
    s.landQueued(RevisionId.parse('r-landed'));
    // Offline again, the next save goes into the queue, and waits for its answer.
    s.offline();
    const answered = s.holdSaves();
    s.draft.edit('See [[Notes]], and more.');
    const saving = s.draft.flush();
    await pass(10);
    looked();
    await pass(10);
    answered();
    await saving;
    await pass(10);
    expect(s.draft.snapshot().links.get('notes')).toBe(home);
    // That save lands too, and the next goes out from here, keeping the link on `home`.
    s.landQueued(RevisionId.parse('r-landed-2'));
    await pass(10);
    expect(s.draft.snapshot().links.get('notes')).toBe(home);
    s.draft.edit('See [[Notes]], and more again.');
    await s.draft.flush();
    const save = s.saves.at(-1)!;
    expect(save.linkChoices?.get('notes') ?? linkTableOf(save.payload).get('notes')).toBe(home);
  });
});

describe('a link pick while a save is on its way (#969)', () => {
  it('keeps a pick made again while the save of an earlier one is on its way', async () => {
    const home = PageId.parse('p-home');
    const away = PageId.parse('p-away');
    const { draft, saves, holdSaves } = session(
      newPayload({ title: 'Notes', markdown: 'See [[Notes]].', extensions: {} }),
      undefined,
      { targets: [home, away] },
    );
    // Saved pointing at `away`.
    expect(draft.chooseLink('notes', away)).toBe(true);
    await draft.flush();
    const release = holdSaves();
    expect(draft.chooseLink('notes', home)).toBe(true);
    const first = draft.flush();
    await pass(10);
    expect(saves.at(-1)?.linkChoices?.get('notes')).toBe(home);
    // Back to `away`, while that save is on its way.
    expect(draft.chooseLink('notes', away)).toBe(true);
    release();
    await first;
    await draft.flush();
    expect(saves.at(-1)?.linkChoices?.get('notes')).toBe(away);
  });
});

describe('putting typing back from a live session', () => {
  it('puts only the person’s typing back by block onto the head when it can’t catch up', async () => {
    const opened = page('A\n\nB');
    const { draft, saves, joins, surface } = session(opened);
    await draft.joinLive();
    const live = joins[0];
    if (!live) throw new Error('not joined');
    live.theirs('A\n\nB\n\nTheirs');
    surface.text = 'A\n\nB\n\nTheirs\n\nMine';
    draft.edit(surface.text);
    // What others typed that this app took in is in the base, as on both sides.
    live.outside = page('A\n\nB\n\nTheirs');
    live.head = { revisionId: RevisionId.parse('r-head'), payload: page('A, saved\n\nB') };
    live.settled = {
      base: { revisionId: R0, payload: opened },
      payload: live.currentPayload(),
      saved: false,
      mine: true,
      provisional: false,
      atHead: false,
    };
    live.end({ kind: 'stopped', why: 'it can’t catch up', saveOver: null, rejoin: false });
    await pass(10);
    await draft.saveOrThrow();
    expect(saves.at(-1)).toMatchObject({ basedOn: 'r-head' });
    // Theirs, unsaved, is theirs to put back: never saved as the person's.
    expect(saves.at(-1)?.payload.markdown).toBe('A, saved\n\nB\n\nMine');
    // Its text grows from the head now: no session base goes with it.
    expect(saves.at(-1)?.live ?? null).toBeNull();
  });

  it('offers Merge… instead of merging from a base that may count another’s text as the person’s (#1100)', async () => {
    const opened = page('A\n\nB');
    const { draft, saves, joins, surface } = session(opened);
    await draft.joinLive();
    const live = joins[0];
    if (!live) throw new Error('not joined');
    live.theirs('A\n\nB\n\nTheirs');
    surface.text = 'A\n\nB\n\nTheirs\n\nMine';
    draft.edit(surface.text);
    // Yjs held theirs back from the base: it reads as the person's there.
    live.outside = page('A\n\nB');
    live.uncertain = true;
    live.head = { revisionId: RevisionId.parse('r-head'), payload: page('A, saved\n\nB') };
    live.settled = {
      base: { revisionId: R0, payload: opened },
      payload: live.currentPayload(),
      saved: false,
      mine: true,
      provisional: false,
      atHead: false,
    };
    live.end({ kind: 'stopped', why: 'it can’t catch up', saveOver: null, rejoin: false });
    await pass(10);
    // Nothing is saved on its own: the person settles it, their text as it is.
    expect(saves).toHaveLength(0);
    expect(draft.snapshot().status).toBe('conflict');
    expect(draft.hasUnsaved()).toBe(true);
    const versions = await draft.mergeVersions();
    expect(versions?.theirs).toBe('r-head');
    expect(versions?.basePayload?.markdown).toBe('A\n\nB');
    expect(versions?.yours.markdown).toBe('A\n\nB\n\nTheirs\n\nMine');
  });

  it('settles typing put back from a session from its kept base, where the head is another window’s change (#1784)', async () => {
    const opened = page('A\n\nB');
    const { draft, joins, type, landOther } = session(opened);
    await draft.joinLive();
    const live = joins[0]!;
    type('A\n\nB, mine');
    const landed = RevisionId.parse('r-landed');
    const theirs = page('A\n\nB, theirs\n\nOnly in the other window');
    landOther(landed, theirs);
    // It stops before that is folded in.
    live.outside = opened;
    live.head = { revisionId: landed, payload: theirs };
    live.settled = {
      base: { revisionId: R0, payload: opened },
      payload: live.currentPayload(),
      saved: false,
      mine: true,
      provisional: false,
      atHead: false,
    };
    live.end({ kind: 'stopped', why: 'it can’t catch up', saveOver: null, rejoin: false });
    await pass(10);
    expect(draft.snapshot().status).toBe('conflict');
    // Never from the head's own text, as if the person had taken theirs out.
    for (const refused of [false, true]) expect(await draft.mergesWithWindow(refused)).toBe(false);
    const versions = await draft.mergeVersions();
    expect(versions?.theirs).toBe(landed);
    expect(versions?.basePayload?.markdown).toBe('A\n\nB');
  });

  for (const why of ['certain', 'uncertain', 'covered'] as const) {
    const uncertain = why === 'uncertain';
    it(`joins again with typing kept for it, ${
      why === 'uncertain'
        ? 'Merge… when the base in memory may count another’s text as the person’s (#1100)'
        : why === 'covered'
          ? 'Merge… when a snapshot covers its old join’s messages, so the newcomer can’t say which it placed (#1205)'
          : 'putting it in by block (#1100)'
    }`, async () => {
      const opened = page('A\n\nB, mine');
      const waiting = waitingEntry(opened, page('A\n\nB'));
      const entry: QueuedPage = {
        ...waiting,
        live: {
          ...waiting.live!,
          sessionId: LiveSessionId.parse('session-1'),
          joinId: JoinId.parse('join-1'),
        },
      };
      // The second join's snapshot covers the first's messages, which it then never placed itself.
      const placed = () => (why === 'covered' && joins.length > 0 ? null : 0);
      const { draft, joins, kept, type } = session(opened, page('A\n\nB\n\nC'), {
        entry,
        placed,
      });
      await draft.joinLive();
      const first = joins[0];
      if (!first) throw new Error('not joined');
      expect(first.document.text('body').toJSON()).toBe('A\n\nB, mine\n\nC');
      first.outside = page('A\n\nB\n\nC');
      first.uncertain = uncertain;
      type('A\n\nB, mine\n\nC\n\nMore');
      first.end({ kind: 'stopped', why: 'the connection was lost', saveOver: null, rejoin: true });
      await pass(10);
      // Kept for the next join, as always.
      expect(kept.at(-1)?.payload.markdown).toBe('A\n\nB, mine\n\nC\n\nMore');
      await draft.joinLive();
      await pass(10);
      if (why !== 'certain') {
        // The base the next join would merge from may be wrong: Merge… outside the session.
        expect(joins.at(-1)?.closed).toBe(true);
        expect(draft.snapshot().status).toBe('conflict');
        expect((await draft.mergeVersions())?.yours.markdown).toContain('More');
      } else {
        expect(draft.snapshot().status).not.toBe('conflict');
        expect(joins.at(-1)?.closed).toBe(false);
      }
    });
  }

  for (const uncertain of [false, true]) {
    it(`says whether the base kept beside its typing may count another’s text as the person’s, ${uncertain ? 'in doubt' : 'not in doubt'} (#1199)`, async () => {
      const s = session(page('A'));
      await s.draft.joinLive();
      const live = s.joins[0];
      if (!live) throw new Error('not joined');
      live.uncertain = uncertain;
      s.type('A, mine');
      // Kept on this device while in the session, as before a lock.
      expect(await s.draft.keepOnDevice()).toBe(true);
      expect(s.kept.at(-1)?.liveInDoubt).toBe(uncertain);
      // Ended offline, its document at the head: saved whole there, into the queue.
      s.offline();
      live.end({ kind: 'ended', reason: 'access' });
      await pass(10);
      await s.draft.flush();
      expect(s.queued()).toMatchObject({ basedOn: R0, payload: { markdown: 'A, mine' } });
      expect(s.queued()?.live?.base.markdown).toBe('A');
      expect(s.queued()?.liveInDoubt).toBe(uncertain);
    });
  }

  for (const same of [false, true]) {
    for (const inDoubt of [false, true]) {
      it(`joins ${same ? 'the same session' : 'another session'} with a change waiting here, ${inDoubt ? 'Merge… when its kept base is in doubt' : 'putting it in by block'} (#1199)`, async () => {
        const opened = page('A\n\nB, mine');
        const waiting = waitingEntry(opened, page('A\n\nB'));
        // Of the same session, its typing waited unsealed: the base is what that join placed.
        const entry: QueuedPage = same
          ? {
              ...waiting,
              live: { ...waiting.live!, sessionId: LiveSessionId.parse('session-1'), seq: null },
            }
          : waiting;
        const { draft, joins } = session(opened, page('A\n\nB\n\nC'), { entry, inDoubt });
        await draft.joinLive();
        await pass(10);
        if (inDoubt) {
          expect(joins[0]?.closed).toBe(true);
          expect(joins[0]?.typed).toBe(false);
          expect(draft.snapshot().status).toBe('conflict');
          const versions = await draft.mergeVersions();
          expect(versions?.basePayload?.markdown).toBe('A\n\nB');
          expect(versions?.yours.markdown).toBe('A\n\nB, mine');
        } else {
          expect(joins[0]?.closed).toBe(false);
          expect(joins[0]?.document.text('body').toJSON()).toBe('A\n\nB, mine\n\nC');
        }
      });
    }
  }

  it('keeps typing it holds for Merge… on this device, stopped, when the head can’t be read (#1202)', async () => {
    const opened = page('A\n\nB');
    const { draft, joins, kept, saves, surface, type } = session(opened);
    await draft.joinLive();
    const live = joins[0];
    if (!live) throw new Error('not joined');
    type('A\n\nB, mine');
    live.headGone = true;
    // The head is read slowly, and the editor hasn't reported what was typed meanwhile.
    let read = () => {};
    live.settling = new Promise((resolve) => (read = resolve));
    live.settled = {
      base: { revisionId: R0, payload: opened },
      payload: live.currentPayload(),
      saved: false,
      mine: true,
      provisional: true,
      atHead: false,
    };
    live.end({ kind: 'stopped', why: 'it can’t take part', saveOver: null, rejoin: false });
    await pass(10);
    surface.text = 'A\n\nB, mine, late';
    read();
    await pass(10);
    expect(draft.snapshot().status).toBe('conflict');
    expect(saves).toHaveLength(0);
    // Never sent until the person merges it, beside the base Merge… starts from.
    expect(kept.at(-1)).toMatchObject({
      basedOn: R0,
      stopped: true,
      payload: { markdown: 'A\n\nB, mine, late' },
    });
    expect(kept.at(-1)?.live.base.markdown).toBe('A\n\nB');
    expect((await draft.mergeVersions())?.yours.markdown).toBe('A\n\nB, mine, late');
  });

  it('keeps typing held for Merge… after the keeps under way, and none of the document after it (#1202)', async () => {
    const opened = page('A\n\nB');
    const s = session(opened);
    await s.draft.joinLive();
    const live = s.joins[0];
    if (!live) throw new Error('not joined');
    const release = s.holdKeeps();
    s.type('A\n\nB, mine');
    // Two keeps of the document, the second waiting for the first.
    void s.draft.keepOnDevice();
    s.type('A\n\nB, mine now');
    void s.draft.keepOnDevice();
    live.headGone = true;
    live.settled = {
      base: { revisionId: R0, payload: opened },
      payload: live.currentPayload(),
      saved: false,
      mine: true,
      provisional: true,
      atHead: false,
    };
    live.end({ kind: 'stopped', why: 'it can’t take part', saveOver: null, rejoin: false });
    await pass(10);
    s.surface.text = 'A\n\nB, mine now, late';
    release();
    await pass(10);
    await pass(10);
    expect(s.keptTogether()).toBe(false);
    expect(s.kept.at(-1)).toMatchObject({
      stopped: true,
      payload: { markdown: 'A\n\nB, mine now, late' },
    });
  });

  it('puts typing done while leaving back with the rest, in one save (#661)', async () => {
    const opened = page('A\n\nB');
    const { draft, saves, joins, type } = session(opened);
    await draft.joinLive();
    const live = joins[0];
    if (!live) throw new Error('not joined');
    type('A\n\nB\n\nMine');
    live.head = { revisionId: RevisionId.parse('r-head'), payload: page('A, saved\n\nB') };
    live.settled = {
      base: { revisionId: R0, payload: opened },
      payload: live.currentPayload(),
      saved: false,
      mine: true,
      provisional: false,
      atHead: false,
    };
    let release = () => {};
    live.settling = new Promise((resolve) => (release = resolve));
    live.end({ kind: 'stopped', why: 'it can’t catch up', saveOver: null, rejoin: false });
    await pass(10);
    type('A\n\nB\n\nMine\n\nMore');
    await pass(10);
    release();
    await pass(10);
    await draft.saveOrThrow();
    expect(saves).toHaveLength(1);
    expect(saves[0]).toMatchObject({ basedOn: 'r-head' });
    expect(saves[0]?.payload.markdown).toBe('A, saved\n\nB\n\nMine\n\nMore');
  });

  it('takes a head heard while leaving as its own once the put-back lands on it (#661)', async () => {
    const opened = page('A\n\nB');
    const { draft, saves, joins, type } = session(opened);
    await draft.joinLive();
    const live = joins[0];
    if (!live) throw new Error('not joined');
    type('A\n\nB\n\nMine');
    const head = RevisionId.parse('r-head');
    live.head = { revisionId: head, payload: page('A, saved\n\nB') };
    live.settled = {
      base: { revisionId: R0, payload: opened },
      payload: live.currentPayload(),
      saved: false,
      mine: true,
      provisional: false,
      atHead: false,
    };
    let release = () => {};
    live.settling = new Promise((resolve) => (release = resolve));
    live.end({ kind: 'stopped', why: 'it can’t catch up', saveOver: null, rejoin: false });
    await pass(10);
    type('A\n\nB\n\nMine\n\nMore');
    // The page hears of an older head, then of the one the put-back goes onto, before it does.
    draft.noticeHead(RevisionId.parse('r-older'));
    draft.noticeHead(head);
    await pass(10);
    release();
    await pass(10);
    await draft.saveOrThrow();
    expect(draft.snapshot().status).toBe('saved');
    expect(saves).toHaveLength(1);
    expect(saves[0]).toMatchObject({ basedOn: 'r-head' });
    expect(saves[0]?.payload.markdown).toBe('A, saved\n\nB\n\nMine\n\nMore');
  });

  it('offers Merge… from the kept base where the person’s typing overlaps the head', async () => {
    const opened = page('A\n\nB');
    const { draft, saves, joins, surface } = session(opened);
    await draft.joinLive();
    const live = joins[0];
    if (!live) throw new Error('not joined');
    surface.text = 'A\n\nB, mine';
    draft.edit(surface.text);
    live.head = { revisionId: RevisionId.parse('r-head'), payload: page('A\n\nB, theirs') };
    live.settled = {
      base: { revisionId: R0, payload: opened },
      payload: live.currentPayload(),
      saved: false,
      mine: true,
      provisional: true,
      atHead: false,
    };
    live.end({ kind: 'stopped', why: 'it can’t take part', saveOver: null, rejoin: false });
    await pass(10);
    expect(draft.snapshot().status).toBe('conflict');
    expect(saves).toHaveLength(0);
    const versions = await draft.mergeVersions();
    expect(versions?.theirs).toBe('r-head');
    expect(versions?.basePayload?.markdown).toBe('A\n\nB');
    expect(versions?.yours.markdown).toBe('A\n\nB, mine');
  });

  it('sends nothing for typing done while leaving, where it overlaps the head: Merge… instead', async () => {
    const opened = page('A\n\nB');
    const { draft, saves, joins, type } = session(opened);
    await draft.joinLive();
    const live = joins[0];
    if (!live) throw new Error('not joined');
    type('A\n\nB, mine');
    live.head = { revisionId: RevisionId.parse('r-head'), payload: page('A\n\nB, theirs') };
    live.settled = {
      base: { revisionId: R0, payload: opened },
      payload: live.currentPayload(),
      saved: false,
      mine: true,
      provisional: true,
      atHead: false,
    };
    let release = () => {};
    live.settling = new Promise((resolve) => (release = resolve));
    live.end({ kind: 'stopped', why: 'it can’t take part', saveOver: null, rejoin: false });
    await pass(10);
    // Long enough for the autosave's save to wait on leaving.
    type('A\n\nB, mine, more');
    await pass(10);
    // The page hears of the head the put-back reads too: Merge… compares against it.
    draft.noticeHead(RevisionId.parse('r-head'));
    release();
    await pass(10);
    expect(saves).toHaveLength(0);
    expect(draft.snapshot().status).toBe('conflict');
    expect(draft.hasUnsaved()).toBe(true);
    const versions = await draft.mergeVersions();
    expect(versions?.theirs).toBe('r-head');
    expect(versions?.yours.markdown).toBe('A\n\nB, mine, more');
  });

  it('saves the person’s text once when Save mine on top comes before the save that waited sends (#661)', async () => {
    const opened = page('A\n\nB');
    const { draft, saves, joins, type, holdLinks } = session(opened);
    await draft.joinLive();
    const live = joins[0];
    if (!live) throw new Error('not joined');
    type('A\n\nB, mine');
    // With a link table, which the save that waited reads first.
    const table = { format: 1, links: [{ key: 'plan', pageId: 'p-plan' }] };
    const theirs = { ...page('A\n\nB, theirs'), extensions: { [LINKS_NAMESPACE]: table } };
    live.head = { revisionId: RevisionId.parse('r-head'), payload: theirs };
    live.settled = {
      base: { revisionId: R0, payload: opened },
      payload: live.currentPayload(),
      saved: false,
      mine: true,
      provisional: true,
      atHead: false,
    };
    let release = () => {};
    live.settling = new Promise((resolve) => (release = resolve));
    live.end({ kind: 'stopped', why: 'it can’t take part', saveOver: null, rejoin: false });
    await pass(10);
    type('A\n\nB, mine, more');
    await pass(10);
    // The save that waited reads the draft's links next, slowly.
    const read = holdLinks();
    release();
    await pass(10);
    expect(draft.snapshot().status).toBe('conflict');
    const onTop = draft.saveMineOnTop();
    expect(draft.snapshot().status).not.toBe('saved');
    read();
    await onTop;
    expect(saves.map((save) => [save.basedOn, save.payload.markdown])).toEqual([
      ['r-head', 'A\n\nB, mine, more'],
    ]);
    expect(draft.snapshot().status).toBe('saved');
  });

  it('joins with a change waiting here, puts it in by block, and withdraws it once saved', async () => {
    const opened = page('A\n\nB, mine');
    const entry = waitingEntry(opened, page('A\n\nB'));
    const { draft, joins, marked, withdrawn, held } = session(opened, page('A\n\nB\n\nC'), {
      entry,
    });
    await draft.joinLive();
    const live = joins[0];
    if (!live) throw new Error('not joined');
    expect(live.document.text('body').toJSON()).toBe('A\n\nB, mine\n\nC');
    await expect
      .poll(() => marked)
      .toEqual([{ version: 5, putIn: { sessionId: 'session-1', joinId: 'join-1', seq: 9 } }]);
    // Held back from the queue while in the session.
    expect(held()).toBe(1);
    expect(withdrawn).toEqual([]);
    live.set({ saved: true });
    expect(withdrawn).toEqual([5]);
    draft.close();
    // Let go once leaving has settled, never before.
    expect(held()).toBe(1);
    await pass(10);
    expect(held()).toBe(0);
  });

  it('doesn’t put a waiting change in where it overlaps the session: Merge… instead', async () => {
    const opened = page('A\n\nB, mine');
    const entry = { ...waitingEntry(opened, page('A\n\nB')), basedOn: RevisionId.parse('r-old') };
    const { draft, joins, held } = session(opened, page('A\n\nB, theirs'), { entry });
    await draft.joinLive();
    expect(joins[0]?.closed).toBe(true);
    expect(joins[0]?.typed).toBe(false);
    expect(draft.participant).toBeNull();
    expect(draft.snapshot().status).toBe('conflict');
    expect((await draft.mergeVersions())?.basePayload?.markdown).toBe('A\n\nB');
    // Held while the person settles it, so the queue doesn't send it meanwhile.
    expect(held()).toBe(1);
    draft.close();
    expect(held()).toBe(0);
  });

  it('leaves a change made with no session, on the head, to the queue, for the saver to fold in', async () => {
    const opened = page('A\n\nB, mine');
    const entry = { ...waitingEntry(opened, page('x')), live: null, payload: page('A\n\nB') };
    const { draft, joins, held } = session(opened, page('A\n\nB, theirs'), { entry });
    await draft.joinLive();
    expect(joins[0]?.closed).toBe(true);
    expect(draft.participant).toBeNull();
    expect(draft.snapshot().status).not.toBe('conflict');
    expect(held()).toBe(0);
  });

  it('puts in a waiting change made with no session from the version it was based on', async () => {
    const opened = page('A\n\nB, mine');
    const entry = { ...waitingEntry(opened, page('x')), live: null, payload: page('A\n\nB') };
    const { draft, joins } = session(opened, page('A\n\nB\n\nC'), { entry });
    await draft.joinLive();
    expect(joins[0]?.document.text('body').toJSON()).toBe('A\n\nB, mine\n\nC');
  });

  it('keeps what leaving can’t save on this device, beside its base', async () => {
    const { draft, joins, kept, type } = session(page('A'));
    await draft.joinLive();
    const live = joins[0];
    if (!live) throw new Error('not joined');
    live.outside = page('A');
    type('A, typed');
    expect(draft.hasUnsaved()).toBe(true);
    expect(await draft.keepOnDevice()).toBe(true);
    expect(kept.at(-1)?.payload.markdown).toBe('A, typed');
    expect(kept.at(-1)?.live.base.markdown).toBe('A');
    // Kept as it is now: nothing is lost if the tab closes.
    expect(draft.hasUnsaved()).toBe(false);
    type('A, typed more');
    expect(draft.hasUnsaved()).toBe(true);
    draft.close();
    await pass(10);
    expect(kept.at(-1)?.payload.markdown).toBe('A, typed more');
  });
});

describe('a session that lacks the draft the view shows (#1994)', () => {
  /** The view shows "One. Two.", as this device's queue sent it; the session holds "One." still. */
  async function waits(options: Parameters<typeof session>[2] = {}, shared = 'One.') {
    const s = session(page('One. Two.'), page(shared), { behind: true, ...options });
    await s.draft.joinLive();
    const live = s.joins[0]!;
    expect([live.started, s.draft.participant]).toEqual([1, null]);
    return { ...s, live, text: () => s.draft.snapshot().markdown };
  }

  it('keeps the view’s text until the session has it, and then goes into it', async () => {
    const s = await waits();
    expect([s.text(), s.surface.read(), s.held()]).toEqual(['One. Two.', 'One. Two.', 1]);
    s.live.theirs('One. Two.');
    expect(s.live.bind(true)).toBe(true);
    expect([s.draft.participant === null, s.text(), s.held()]).toEqual([false, 'One. Two.', 1]);
    expect(s.surface.replaced).toEqual([]);
  });

  it('puts in what was typed while it waited', async () => {
    const s = await waits();
    s.type('One. Two. Three.');
    // Beside someone who joined: not yet, as the session lacks what it was typed on.
    expect([s.live.bind(false), s.live.closed, s.text()]).toEqual([
      false,
      false,
      'One. Two. Three.',
    ]);
    s.live.theirs('One. Two.');
    expect(s.live.bind(true)).toBe(true);
    expect(s.live.currentPayload().markdown).toBe('One. Two. Three.');
  });

  it('goes in on the session’s text just before that saves, with nothing typed', async () => {
    const s = await waits();
    expect(s.live.bind(true)).toBe(true);
    // The head moves by that save, which is this draft's own: no conflict.
    s.draft.noticeHead(RevisionId.parse('r-fold'));
    s.live.theirs('One. Two.');
    expect([s.text(), s.draft.snapshot().status]).toEqual(['One. Two.', 'saved']);
  });

  it('leaves instead where typing can’t go in, saves that itself, and joins again', async () => {
    const s = await waits();
    s.type('One. Two. Three.');
    expect([s.live.bind(true), s.live.closed, s.held()]).toEqual([false, true, 0]);
    await pass(10);
    expect(s.saves.map(({ payload }) => payload.markdown)).toEqual(['One. Two. Three.']);
    expect([s.text(), s.draft.snapshot().status]).toEqual(['One. Two. Three.', 'saved']);
  });

  it.each([
    ['typed in the draft', undefined],
    [
      'typed into a change waiting here',
      { version: 3, at: 1, payload: page('One. Two.'), basedOn: R0, picks: {} },
    ],
  ])('keeps and saves what was %s where the session stops as it waits', async (_, entry) => {
    const s = await waits(entry && { entry: entry as unknown as QueuedPage });
    s.live.theirs('One. Two.');
    s.type('One. Two. Three.');
    s.live.end({ kind: 'stopped', why: 'moved', saveOver: null, rejoin: true });
    expect([s.live.bind(true), s.draft.participant, s.text()]).toEqual([
      false,
      null,
      'One. Two. Three.',
    ]);
    expect(s.draft.hasUnsaved()).toBe(true);
    await pass(10);
    expect(s.saves.map(({ payload }) => payload.markdown)).toEqual(['One. Two. Three.']);
  });

  it('leaves where its own save is on its way, so the session never saves beside it', async () => {
    const s = await waits();
    const answer = s.holdSaves();
    s.type('One. Two. Three.');
    await pass(10);
    expect(s.saves).toHaveLength(1);
    s.live.theirs('One. Two.');
    expect([s.live.bind(true), s.live.closed]).toEqual([false, true]);
    answer();
    await pass(10);
    expect(s.draft.snapshot().status).toBe('saved');
  });

  it('stays on its own text where the connection goes first', async () => {
    const s = await waits();
    s.loseConnection();
    expect([s.draft.participant, s.live.closed, s.held()]).toEqual([null, true, 0]);
    s.type('One. Two. Three.');
    expect(s.text()).toBe('One. Two. Three.');
    s.draft.close();
  });

  it('judges a head heard meanwhile only once it is out of the session', async () => {
    const theirs = RevisionId.parse('r-theirs');
    const s = await waits();
    s.type('One. Two. Three.');
    s.draft.noticeHead(theirs);
    expect(s.draft.snapshot().status).not.toBe('conflict');
    s.live.bind(true);
    expect(s.draft.snapshot().status).toBe('conflict');
    const bound = await waits();
    bound.draft.noticeHead(theirs);
    bound.live.bind(true);
    expect(bound.draft.snapshot().status).toBe('saved');
  });

  /** What ends the view's part in a session, as the app calls it. */
  const ends = {
    lock: (s: Awaited<ReturnType<typeof waits>>) => {
      s.nextEpoch();
      s.draft.lock();
    },
    close: (s: Awaited<ReturnType<typeof waits>>) => s.draft.close(),
    restore: (s: Awaited<ReturnType<typeof waits>>) => void s.draft.leaveLive(),
  };
  it.each(Object.keys(ends) as (keyof typeof ends)[])(
    'is over at once as it waits: %s',
    async (end) => {
      const s = await waits();
      ends[end](s);
      expect([s.live.closed, s.held(), s.draft.participant]).toEqual([true, 0, null]);
      s.live.bind(true);
      expect(s.draft.participant).toBeNull();
    },
  );

  it('puts a change waiting here in once the session has the draft it is on', async () => {
    const entry = {
      version: 3,
      at: 1,
      payload: page('One. Two. Three.'),
      basedOn: R0,
      picks: {},
    } as unknown as QueuedPage;
    const s = session(page('One. Two. Three.'), page('One.'), { behind: true, entry });
    s.ports.openDraft = async () => page('One. Two.');
    await s.draft.joinLive();
    const live = s.joins[0]!;
    expect([live.started, s.draft.participant]).toEqual([1, null]);
    live.theirs('One. Two.');
    expect(live.bind(true)).toBe(true);
    expect(live.currentPayload().markdown).toBe('One. Two. Three.');
    expect(s.draft.snapshot().status).not.toBe('conflict');
  });
});

describe('leaving the page offline, in a live session (#1906)', () => {
  /** In a session, offline, with text typed that its save gets no answer for until `answer`. */
  async function typed() {
    const s = session(page('A'));
    await s.draft.joinLive();
    const live = s.joins[0];
    if (!live) throw new Error('not joined');
    live.outside = page('A');
    const answer = Promise.withResolvers<void>();
    live.savingNow = answer.promise;
    s.type('A, typed');
    s.loseConnection();
    return { ...s, live, answer: answer.resolve };
  }

  /** The page is left: its editor goes, and what was kept waits in the queue. */
  async function left() {
    const s = await typed();
    s.ports.joinEntry = async () => ({
      entry: { version: 40 + s.kept.length } as QueuedPage,
      publishTry: false,
    });
    s.draft.showIn({ current: null });
    await s.draft.flushOrKeep();
    s.draft.goOn();
    return s;
  }

  it('keeps what is typed at once, and goes on in the session until a draft holds it', async () => {
    const s = await typed();
    await s.draft.flushOrKeep();
    expect([s.draft.hasUnsaved(), s.draft.isBusy(), s.kept.length]).toEqual([false, false, 1]);
    expect([s.draft.unfinished(), s.live.left, s.live.closed, s.held()]).toEqual([
      true,
      false,
      false,
      1,
    ]);
    // Back within the join's time, the session saves it: nothing is left to send or merge.
    s.live.set({ saved: true });
    expect([s.draft.unfinished(), s.withdrawn, s.saves]).toEqual([false, [41], []]);
  });

  it('is over as before where the session saved everything', async () => {
    const s = session(page('A'));
    await s.draft.joinLive();
    s.type('A, typed');
    await s.draft.flushOrKeep();
    expect([s.draft.unfinished(), s.kept.length]).toEqual([false, 0]);
  });

  it('keeps what is typed as the page goes, after the rest was kept', async () => {
    const s = await typed();
    await s.draft.flushOrKeep();
    s.type('A, typed more');
    expect([s.draft.unfinished(), s.draft.hasUnsaved()]).toEqual([true, true]);
    s.draft.goOn();
    await pass(0);
    expect(s.kept.map((each) => each.payload.markdown)).toEqual(['A, typed', 'A, typed more']);
    expect([s.draft.unfinished(), s.draft.hasUnsaved()]).toEqual([true, false]);
  });

  it('keeps it once, as off screen nothing is typed, and a change discarded would come back', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const s = await left();
      // Past the 10 s after which an unsaved document is kept again on screen.
      await vi.advanceTimersByTimeAsync(20_000);
      expect([s.kept.length, s.draft.unfinished()]).toEqual([1, true]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('says whether what it kept still waits as it kept it', async () => {
    const s = await left();
    const entry = (version: number) => ({ version }) as QueuedPage;
    let read: () => QueuedPage | null = () => entry(41);
    s.ports.joinEntry = async () => ({ entry: read(), publishTry: false });
    expect(await s.draft.asKept()).toBe(true);
    // Saved into, as by another window, and discarded.
    read = () => entry(42);
    expect(await s.draft.asKept()).toBe(false);
    read = () => null;
    expect(await s.draft.asKept()).toBe(false);
    // Unread, it is never taken for discarded.
    read = () => {
      throw new Error('unread');
    };
    await expect(s.draft.asKept()).rejects.toThrow('unread');
  });

  it('shows the document’s own parts in an editor that read its text whole', async () => {
    const s = await left();
    const text = '---\nstatus: open\n---\nA, typed';
    s.live.change({ texts: { body: text } });
    // As the page editor splits it: the block in Properties, and the session's body in the editor.
    const again = new FakeSurface(text);
    again.frontmatter = '---\nstatus: open\n---\n';
    s.draft.showIn({ current: again });
    expect(again.parts()).toEqual({ frontmatter: null, body: text });
    await s.draft.flushOrKeep();
    expect(s.live.currentPayload().markdown).toBe(text);
  });

  it('waits for the session where the device can’t keep it', async () => {
    const s = await typed();
    s.ports.keep = async () => {
      throw new Error('disk full');
    };
    let done = false;
    void s.draft.flushOrKeep().then(() => (done = true));
    await pass(0);
    expect(done).toBe(false);
    s.answer();
    await pass(0);
    expect([done, s.draft.hasUnsaved(), s.draft.unfinished()]).toEqual([true, true, false]);
  });

  it('waits for a file still uploading, which nothing else would add', async () => {
    const s = await typed();
    const upload = Promise.withResolvers<void>();
    void s.draft.track(upload.promise);
    let done = false;
    void s.draft.flushOrKeep().then(() => (done = true));
    await pass(0);
    expect([done, s.kept.length]).toEqual([false, 0]);
    upload.resolve();
    await pass(0);
    expect([done, s.kept.length]).toEqual([true, 1]);
  });

  it('keeps nothing again, and saves nothing, once dropped, as where its change was discarded', async () => {
    const s = await left();
    // The session stops, as its join went, and is being settled as the change is discarded.
    const settling = Promise.withResolvers<void>();
    s.live.settling = settling.promise;
    s.live.end({ kind: 'stopped', why: 'the connection was lost', saveOver: null, rejoin: true });
    await pass(0);
    expect(s.draft.unfinished()).toBe(true);
    s.draft.drop();
    settling.resolve();
    // The save leaving had asked for is answered now too, and asks again outside the session.
    s.answer();
    await pass(5_000);
    expect([s.draft.unfinished(), s.kept.length, s.saves, s.held()]).toEqual([false, 1, [], 0]);
  });

  it.each([
    ['as it is settled', false],
    ['with its document provisional', true],
  ])('brings no discarded change back, though nothing told it: %s', async (_when, provisional) => {
    const s = await left();
    // Discarded, as the queue couldn't be read when it said so.
    s.ports.joinEntry = async () => ({ entry: null, publishTry: false });
    s.live.headGone = true;
    s.live.settled = {
      base: { revisionId: R0, payload: page('A') },
      payload: page('A, typed'),
      saved: false,
      mine: true,
      provisional,
      atHead: false,
    };
    s.live.end({ kind: 'stopped', why: 'the connection was lost', saveOver: null, rejoin: true });
    await pass(5_000);
    expect([s.draft.unfinished(), s.kept.length, s.saves, s.held()]).toEqual([false, 1, [], 0]);
  });

  it('never drops a page shown again while it asks whether its change still waits', async () => {
    const s = await left();
    const reading = Promise.withResolvers<void>();
    s.ports.joinEntry = async () => {
      await reading.promise;
      return { entry: null, publishTry: false };
    };
    s.live.end({ kind: 'stopped', why: 'the connection was lost', saveOver: null, rejoin: true });
    await pass(0);
    // The page is opened again, and only then the answer comes: that change was discarded.
    const again = new FakeSurface('A, typed');
    s.draft.showIn({ current: again });
    s.draft.open();
    reading.resolve();
    await pass(0);
    again.text = 'A, typed, and a lot more';
    s.draft.edit(again.text);
    expect(s.draft.hasUnsaved()).toBe(true);
    await pass(10);
    expect(s.saves.at(-1)?.payload.markdown).toBe('A, typed, and a lot more');
  });

  it('leaves the session at once when dropped, without saving', async () => {
    const s = await left();
    s.draft.drop();
    await pass(10);
    expect([s.live.closed, s.live.left, s.kept.length, s.saves, s.held()]).toEqual([
      true,
      false,
      1,
      [],
      0,
    ]);
  });

  it('goes on to join again once its join went, as on screen', async () => {
    const s = await left();
    s.live.end({ kind: 'stopped', why: 'the connection was lost', saveOver: null, rejoin: true });
    await pass(0);
    // Kept for the next join, which the queue leaves it to.
    expect([s.draft.unfinished(), s.held()]).toEqual([true, 1]);
  });
});

describe('saving before a lock, in a live session (#1896)', () => {
  /** In a session, with text typed that its save never gets an answer for, until `giveUp`. */
  async function typed(text = 'A, typed') {
    const s = session(page('A'));
    await s.draft.joinLive();
    const live = s.joins[0];
    if (!live) throw new Error('not joined');
    live.outside = page('A');
    const answer = Promise.withResolvers<void>();
    live.savingNow = answer.promise;
    s.type(text);
    let done = false;
    const lock = () =>
      s.draft.saveOrKeep().then(() => {
        done = true;
      });
    return { ...s, live, lock, done: () => done, giveUp: answer.resolve };
  }

  it('keeps what is typed at once while offline, and stays in the session', async () => {
    const s = await typed();
    s.loseConnection();
    void s.lock();
    await pass(0);
    expect(s.done()).toBe(true);
    expect(s.kept.map((each) => each.payload.markdown)).toEqual(['A, typed']);
    // Nothing holds the lock, or the window as it leaves for another account.
    expect([s.draft.hasUnsaved(), s.draft.isBusy()]).toEqual([false, false]);
    expect([s.draft.participant === null, s.live.left, s.live.closed]).toEqual([
      false,
      false,
      false,
    ]);
    // What is kept is neither saved from outside the session nor withdrawn.
    expect([s.saves, s.withdrawn, s.awaitingLoss()]).toEqual([[], [], 0]);
  });

  it('goes on in the session where the lock was refused, and lets what it kept go once saved', async () => {
    const s = await typed();
    s.loseConnection();
    void s.lock();
    await pass(0);
    expect([s.done(), s.withdrawn]).toEqual([true, []]);
    // Another guard kept the vault open, and the server answers again.
    s.type('A, typed more');
    expect(s.draft.hasUnsaved()).toBe(true);
    s.live.set({ saved: true });
    await pass(0);
    expect([s.draft.hasUnsaved(), s.withdrawn, s.saves]).toEqual([false, [41], []]);
  });

  it('waits for the save while online, and keeps what is typed once the connection is lost', async () => {
    const s = await typed();
    void s.lock();
    await pass(0);
    expect([s.done(), s.kept.length]).toEqual([false, 0]);
    s.loseConnection();
    await pass(0);
    expect([s.done(), s.kept.length]).toEqual([true, 1]);
  });

  it('keeps what is typed while it is being kept too', async () => {
    const s = await typed();
    s.loseConnection();
    const release = s.holdKeeps();
    void s.lock();
    await pass(0);
    s.type('A, typed more');
    release();
    await pass(0);
    expect(s.done()).toBe(true);
    expect(s.kept.map((each) => each.payload.markdown)).toEqual(['A, typed', 'A, typed more']);
    expect(s.draft.hasUnsaved()).toBe(false);
  });

  it('keeps it again where someone else’s change came as it was being kept, online', async () => {
    const s = await typed();
    const release = s.holdKeeps();
    void s.lock();
    // The save was refused, as one too large is.
    s.giveUp();
    await pass(0);
    s.live.theirs('A, typed, and theirs');
    release();
    await pass(0);
    expect(s.done()).toBe(true);
    expect(s.kept.map((each) => each.payload.markdown)).toEqual([
      'A, typed',
      'A, typed, and theirs',
    ]);
    expect(s.draft.hasUnsaved()).toBe(false);
  });

  it('never counts text typed while it was being kept as kept', async () => {
    const s = await typed();
    const release = s.holdKeeps();
    const keeping = s.draft.keepOnDevice();
    await pass(0);
    s.type('A, typed more');
    release();
    await keeping;
    expect([s.draft.hasUnsaved(), s.draft.isBusy()]).toEqual([true, true]);
  });

  it('waits for the session where the device can’t keep it, still unsaved then', async () => {
    const s = await typed();
    s.ports.keep = async () => {
      throw new Error('disk full');
    };
    s.loseConnection();
    void s.lock();
    await pass(0);
    expect([s.done(), s.draft.hasUnsaved()]).toEqual([false, true]);
    s.giveUp();
    await pass(0);
    expect([s.done(), s.draft.hasUnsaved(), s.draft.isBusy()]).toEqual([true, true, true]);
  });
});

describe('saving before the page chat’s change, in a live session (#1906)', () => {
  it('doesn’t wait for the session to say it is offline', async () => {
    const s = session(page('A'));
    await s.draft.joinLive();
    s.joins[0]!.savingNow = new Promise(() => {});
    s.type('A, typed');
    s.loseConnection();
    expect(await s.draft.flushOnline()).toBe(false);
    // Neither kept nor saved for it: the session goes on.
    expect([s.kept, s.saves, s.draft.hasUnsaved()]).toEqual([[], [], true]);
    expect(s.awaitingLoss()).toBe(0);
  });

  it('flushes while online, saved or not', async () => {
    const s = session(page('A'));
    await s.draft.joinLive();
    s.type('A, typed');
    expect([await s.draft.flushOnline(), s.draft.hasUnsaved()]).toEqual([true, false]);
    // Its save is refused.
    s.joins[0]!.savingNow = Promise.resolve();
    s.type('A, typed more');
    expect([await s.draft.flushOnline(), s.draft.hasUnsaved()]).toEqual([true, true]);
  });
});

function waitingEntry(payload: PagePayload, base: PagePayload): QueuedPage {
  return {
    kind: 'page',
    id: PageId.parse('p1'),
    spaceId: SpaceId.parse('s1'),
    newPage: null,
    basedOn: R0,
    region: null,
    payload,
    version: 5,
    sending: null,
    picks: {},
    failure: null,
    at: 1,
    live: {
      base,
      typed: payload,
      sessionId: LiveSessionId.parse('earlier'),
      joinId: JoinId.parse('earlier-join'),
      baseSeq: 0,
      seq: 2,
      putIn: null,
    },
  };
}

describe('putting a waiting change in, carefully', () => {
  it('puts the text in as the person’s change though someone else added a file meanwhile', async () => {
    const opened = page('A\n\nB, mine');
    const entry = waitingEntry(opened, page('A\n\nB'));
    const photo = {
      id: 'a-photo',
      name: 'photo.png',
      mediaType: 'image/png',
      size: 1,
      key: 'A'.repeat(43),
      blobHash: 'A'.repeat(43),
    } as AttachmentRef;
    const shared = { ...page('A\n\nB\n\n![photo](attachment:a-photo)'), attachments: [photo] };
    const { draft, joins } = session(opened, shared, { entry });
    await draft.joinLive();
    const live = joins[0];
    if (!live) throw new Error('not joined');
    // As the person's own change, never through a file's save.
    expect(live.typed).toBe(true);
    expect(live.document.text('body').toJSON()).toBe(
      'A\n\nB, mine\n\n![photo](attachment:a-photo)',
    );
    expect([...live.document.map('attachments').keys()]).toEqual(['a-photo']);
  });

  it.each([
    ['in, from the text the session took of it', 3, false, 'One. Mid sentence.'],
    ['in nowhere, where the session took more than that', 4, false, null],
    ['in nowhere, where more of the session is still to come', 3, true, null],
  ])(
    'puts a change the connection dropped in the middle of %s (#1988)',
    async (_, took, partly, text) => {
      const opened = page('One. Mid sentence.');
      const waiting = waitingEntry(opened, page('One.'));
      const entry = {
        ...waiting,
        live: {
          ...waiting.live!,
          sessionId: LiveSessionId.parse('session-1'),
          baseSeq: 2,
          seq: null,
        },
      };
      const s = session(opened, page('One. Mid'), { entry, placed: () => took, partly });
      s.ports.servedOf = async () => [{ seq: 3, base: page('One. Mid') }];
      await s.draft.joinLive();
      if (text !== null) expect(s.joins[0]?.currentPayload().markdown).toBe(text);
      // The person chooses, as before: nothing of theirs is merged on a guess.
      expect(s.draft.snapshot().status === 'conflict').toBe(text === null);
      s.draft.close();
    },
  );

  it('doesn’t put in a change whose publish holds a try of its draft, which the change may take on (#1226)', async () => {
    const opened = page('A\n\nB, mine');
    const entry = waitingEntry(opened, page('A\n\nB'));
    const { draft, joins, marked, held } = session(opened, page('A\n\nB\n\nC'), {
      entry,
      publishTry: true,
    });
    await draft.joinLive();
    // Not now, as for a change being sent: it joins later, once that try is settled.
    expect(joins).toEqual([]);
    expect(marked).toEqual([]);
    expect(draft.participant).toBeNull();
    expect(held()).toBe(0);
    draft.close();
  });

  it('waits while the change it shows can’t be read, never opening on it as its base’s text (#1233)', async () => {
    const opened = page('A\n\nB, mine');
    const entry = waitingEntry(opened, page('A\n\nB'));
    let readable = false;
    const { draft, joins, openings, held } = session(opened, page('A\n\nB\n\nC'), {
      entry,
      reads: () => {
        if (!readable) throw new Error('Not now');
        return entry;
      },
    });
    await draft.joinLive();
    expect(openings).toEqual([]);
    expect(held()).toBe(0);
    // Read again, it goes in as the person's own, from the draft head.
    readable = true;
    await draft.joinLive();
    expect(openings.map(({ payload }) => payload.markdown)).toEqual(['A\n\nB\n\nC']);
    expect(joins[0]?.currentPayload().markdown).toBe('A\n\nB, mine\n\nC');
    draft.close();
  });

  it('doesn’t put in a change saved into from elsewhere since this view saw it', async () => {
    const opened = page('A\n\nB, mine');
    const entry = waitingEntry(opened, page('A\n\nB'));
    const { draft, joins, held } = session(opened, page('A\n\nB\n\nC'), { entry, seen: 4 });
    await draft.joinLive();
    expect(joins[0]?.closed).toBe(true);
    expect(joins[0]?.typed).toBe(false);
    expect(held()).toBe(0);
  });

  it('keeps a change put in until a compared draft holds all it put in, not only this join’s', async () => {
    const opened = page('A\n\nB, mine');
    const entry = waitingEntry(opened, page('A\n\nB'));
    const { draft, joins, withdrawn } = session(opened, page('A\n\nB\n\nC'), { entry });
    await draft.joinLive();
    const live = joins[0];
    if (!live) throw new Error('not joined');
    // Saved, as this join counts it, but the old join's typing isn't in a draft yet.
    live.holds = false;
    live.set({ saved: true });
    expect(withdrawn).toEqual([]);
    expect(draft.hasUnsaved()).toBe(false);
    live.holds = true;
    live.set({ saved: true });
    expect(withdrawn).toEqual([5]);
  });

  it('keeps showing a change still kept when a join with nothing new lapses', async () => {
    const opened = page('A\n\nB, mine');
    const entry = waitingEntry(opened, page('A\n\nB'));
    // The session holds the change already: putting it in adds nothing.
    const { draft, joins, surface, withdrawn } = session(opened, opened, { entry });
    await draft.joinLive();
    const live = joins[0];
    if (!live) throw new Error('not joined');
    live.holds = false;
    live.settled = {
      base: { revisionId: R0, payload: page('A\n\nB') },
      payload: live.currentPayload(),
      saved: false,
      mine: false,
      provisional: false,
      atHead: true,
    };
    live.end({ kind: 'stopped', why: 'the connection was lost', saveOver: null, rejoin: true });
    await pass(10);
    // Not the head without it: the change as it waits, for the next join to put in.
    expect(surface.text).toBe('A\n\nB, mine');
    expect(withdrawn).toEqual([]);
  });

  describe('when it can’t be read as a join with nothing new lapses (#1772)', () => {
    const base = page('A\n\nB');
    const change = page('A\n\nB, mine');

    /** In a session that holds the change already, with a line of another's nobody saved yet. */
    async function putIn({ recorded = true } = {}) {
      const entry = waitingEntry(change, base);
      let readable = true;
      let gone = false;
      const s = session(change, change, {
        entry,
        reads: () => {
          if (!readable) throw new Error('Not now');
          return gone ? null : entry;
        },
      });
      if (!recorded) s.ports.markPutIn = () => Promise.reject(new Error('Not now'));
      await s.draft.joinLive();
      const live = s.joins[0];
      if (!live) throw new Error('not joined');
      live.holds = false;
      live.theirs('A, theirs\n\nB, mine');
      return {
        ...s,
        live,
        readable: (now: boolean) => void (readable = now),
        gone: () => void (gone = true),
        lapse: async () => {
          live.settled = {
            base: { revisionId: R0, payload: base },
            payload: live.currentPayload(),
            saved: false,
            mine: false,
            provisional: false,
            atHead: true,
          };
          live.end({
            kind: 'stopped',
            why: 'the connection was lost',
            saveOver: null,
            rejoin: true,
          });
          await pass(10);
        },
      };
    }

    it('shows it as it was put in, and joins again only once it is read', async () => {
      const { draft, joins, surface, withdrawn, saves, readable, lapse } = await putIn();
      readable(false);
      await lapse();
      // Not the head's text, which lacks it, nor another's typing as the person's.
      expect(surface.text).toBe('A\n\nB, mine');
      expect([draft.snapshot().status, withdrawn, saves]).toEqual(['saved', [], []]);
      await draft.joinLive();
      expect(joins).toHaveLength(1);
      readable(true);
      await draft.joinLive();
      expect(joins[1]?.currentPayload().markdown).toBe('A\n\nB, mine');
      expect(joins[1]?.closed).toBe(false);
      draft.close();
    });

    it('saves typing since into it, never over it', async () => {
      const { draft, saves, type, offline, queued, readable, lapse } = await putIn({
        recorded: false,
      });
      readable(false);
      await lapse();
      offline();
      type('A\n\nB, mine, and more');
      await pass(10);
      expect([queued()?.payload.markdown, queued()?.basedOn]).toEqual([
        'A\n\nB, mine, and more',
        R0,
      ]);
      // From the base kept beside it, so only the person's own typing counts as theirs.
      expect(queued()?.live?.base.markdown).toBe('A\n\nB');
      expect(saves).toEqual([]);
      draft.close();
    });

    it('leaves the mark of what the session took to the queue, once it is recorded', async () => {
      const { draft, marked, type, offline, queued, readable, lapse } = await putIn();
      await vi.waitFor(() => expect(marked).toHaveLength(1));
      readable(false);
      await lapse();
      offline();
      type('A\n\nB, mine, and more');
      await pass(10);
      expect(queued()?.payload.markdown).toBe('A\n\nB, mine, and more');
      expect(queued()).not.toHaveProperty('live');
      draft.close();
    });

    it('never shows one put into an earlier session, which went since', async () => {
      const { draft, joins, surface, readable, gone, lapse } = await putIn();
      await lapse();
      expect(surface.text).toBe('A\n\nB, mine');
      // The queue sent it, and the next session is joined with nothing waiting.
      gone();
      draft.landed(RevisionId.parse('r-landed'));
      await draft.joinLive();
      const next = joins[1];
      if (!next) throw new Error('not joined');
      // Someone took the person's line out there, and that is the head now.
      next.theirs('A, theirs');
      next.settled = {
        base: { revisionId: RevisionId.parse('r-theirs'), payload: page('A, theirs') },
        payload: page('A, theirs'),
        saved: false,
        mine: false,
        provisional: false,
        atHead: true,
      };
      readable(false);
      next.end({ kind: 'stopped', why: 'the connection was lost', saveOver: null, rejoin: true });
      await pass(10);
      expect(surface.text).toBe('A, theirs');
      expect(draft.savedRevision()).toBe('r-theirs');
      draft.close();
    });

    it('shows one kept from the session as it was kept', async () => {
      const s = await putIn();
      s.type('A, theirs\n\nB, mine, typed');
      expect(await s.draft.keepOnDevice()).toBe(true);
      s.readable(false);
      await s.lapse();
      expect(s.surface.text).toBe('A, theirs\n\nB, mine, typed');
      expect(s.withdrawn).toEqual([]);
      s.draft.close();
    });
  });

  it('shows the draft head once the change is gone when a join with nothing new lapses', async () => {
    const opened = page('A\n\nB, mine');
    const entry = waitingEntry(opened, page('A\n\nB'));
    let gone = false;
    const { draft, joins, surface } = session(opened, opened, {
      entry,
      reads: () => (gone ? null : entry),
    });
    await draft.joinLive();
    const live = joins[0];
    if (!live) throw new Error('not joined');
    live.holds = false;
    live.settled = {
      base: { revisionId: R0, payload: page('A\n\nB') },
      payload: live.currentPayload(),
      saved: false,
      mine: false,
      provisional: false,
      atHead: true,
    };
    gone = true;
    live.end({ kind: 'stopped', why: 'the connection was lost', saveOver: null, rejoin: true });
    await pass(10);
    expect(surface.text).toBe('A\n\nB');
    draft.close();
  });

  it('withdraws a change put in when leaving saves it, before the page showed it saved', async () => {
    const opened = page('A\n\nB, mine');
    const entry = waitingEntry(opened, page('A\n\nB'));
    const { draft, joins, withdrawn } = session(opened, page('A\n\nB\n\nC'), { entry });
    await draft.joinLive();
    const live = joins[0];
    if (!live) throw new Error('not joined');
    expect(live.status().saved).toBe(false);
    // Leaving's own save lands it, in a draft that holds what was put in.
    live.leave = async () => true;
    live.holds = true;
    draft.close();
    await pass(10);
    expect(withdrawn).toEqual([5]);
  });
});

describe('a change another tab keeps for its live session', () => {
  it('waits while this view shows that change', async () => {
    const opened = page('A\n\nB, mine');
    const entry = waitingEntry(opened, page('A\n\nB'));
    const { draft, joins } = session(opened, page('A\n\nB\n\nC'), { entry, claimed: true });
    await draft.joinLive();
    expect(joins).toHaveLength(0);
  });

  it('joins without it when this view opened the draft', async () => {
    const opened = page('A\n\nB');
    const entry = waitingEntry(page('A\n\nB, mine'), page('A\n\nB'));
    const { draft, joins } = session(opened, opened, { entry, claimed: true, seen: null });
    await draft.joinLive();
    expect(joins[0]?.document.text('body').toJSON()).toBe('A\n\nB');
    expect(draft.participant).not.toBeNull();
  });

  it('puts it in, as it waits, once no tab holds it and this view changed nothing', async () => {
    const opened = page('A\n\nB');
    const entry = waitingEntry(page('A\n\nB, mine'), page('A\n\nB'));
    const { draft, joins } = session(opened, page('A\n\nB\n\nC'), { entry, seen: null });
    await draft.joinLive();
    expect(joins[0]?.document.text('body').toJSON()).toBe('A\n\nB, mine\n\nC');
    // The change is this view's now: what it keeps next goes into it.
    expect(draft.participant).not.toBeNull();
  });

  it('shows the change it can’t put in, for Merge…, when this view opened the draft', async () => {
    const opened = page('A\n\nB');
    const entry = {
      ...waitingEntry(page('A\n\nB, mine'), page('A\n\nB')),
      basedOn: RevisionId.parse('r-old'),
    };
    const { draft, surface } = session(opened, page('A\n\nB, theirs'), { entry, seen: null });
    await draft.joinLive();
    expect(draft.snapshot().status).toBe('conflict');
    expect(surface.text).toBe('A\n\nB, mine');
    expect((await draft.mergeVersions())?.yours.markdown).toBe('A\n\nB, mine');
  });

  it('takes no head as a conflict while it shows a change kept for a session, untouched', async () => {
    const opened = page('A\n\nB, mine');
    const entry = waitingEntry(opened, page('A\n\nB'));
    const { draft } = session(opened, page('A\n\nB'), { entry, claimed: true });
    draft.noticeHead(RevisionId.parse('r-someone'));
    await pass(10);
    expect(draft.snapshot().status).not.toBe('conflict');
    // Once no tab holds it, a head someone else saved is a conflict again.
    const free = session(opened, page('A\n\nB'), { entry });
    free.draft.noticeHead(RevisionId.parse('r-someone'));
    await pass(10);
    expect(free.draft.snapshot().status).toBe('conflict');
  });
});

describe('catching up from an ended live session', () => {
  const caught = newPayload({ title: 'Notes', markdown: 'Start. Left unsaved.', extensions: {} });
  const R9 = RevisionId.parse('r9');

  it('goes on from the draft caught up, says so, and joins again', async () => {
    const { draft, surface, joins } = session(undefined, caught, {
      catchUp: { revisionId: R9, payload: caught },
    });
    await draft.joinLive();
    expect(draft.snapshot().markdown).toBe('Start. Left unsaved.');
    expect(surface.text).toBe('Start. Left unsaved.');
    expect(draft.snapshot().liveNotice?.()).toBe(
      'Saved what a live session that ended had left unsaved.',
    );
    // A notice shown already says itself whole in a language chosen since.
    await i18n.changeLanguage('de');
    try {
      expect(draft.snapshot().liveNotice?.()).toBe(
        'Gespeichert, was eine beendete Live-Sitzung ungespeichert gelassen hatte.',
      );
    } finally {
      await i18n.changeLanguage('en');
    }
    // Its own: the head caught up is no one else's save.
    draft.noticeHead(R9);
    expect(draft.snapshot().status).toBe('saved');
    await expect.poll(() => joins.length, { timeout: 3_000 }).toBe(1);
    expect(draft.snapshot().live?.kind).toBe('live');
  });

  it('takes the draft caught up as its own when the page heard of it first', async () => {
    let heard = () => {};
    const s = session(undefined, caught, {
      catchUp: { revisionId: R9, payload: caught },
      duringJoin: () => heard(),
    });
    heard = () => s.draft.noticeHead(R9);
    await s.draft.joinLive();
    expect(s.draft.snapshot().markdown).toBe('Start. Left unsaved.');
    expect(s.draft.snapshot().status).toBe('saved');
    await expect.poll(() => s.joins.length, { timeout: 3_000 }).toBe(1);
  });

  it('leaves typing done meanwhile as it is, to meet the draft caught up as someone else’s', async () => {
    let typing = () => {};
    const s = session(undefined, caught, {
      catchUp: { revisionId: R9, payload: caught },
      duringJoin: () => typing(),
    });
    typing = () => s.type('Start. Typed meanwhile.');
    await s.draft.joinLive();
    expect(s.draft.snapshot().markdown).toBe('Start. Typed meanwhile.');
    s.draft.noticeHead(R9);
    expect(s.draft.snapshot().status).toBe('conflict');
  });
});

describe('publishing in a live session', () => {
  it('takes the press as the editor holds it, and whether the editor is behind', async () => {
    const { draft, surface, joins } = session();
    await draft.joinLive();
    const [participant] = joins;
    if (!participant) throw new Error('not joined');
    let behind = true;
    (surface as FakeSurface & { behind: () => boolean }).behind = () => behind;
    // Typed, not yet reported.
    surface.text = 'Start. Pressed.';
    const pressed = draft.pressLive();
    // What others type after the press isn't the press.
    participant.theirs('Start. Pressed. Theirs after.');
    expect(await pressed?.(async (head) => head)).toBe(R0);
    behind = false;
    await draft.pressLive()?.(async (head) => head);
    expect(participant.published).toEqual([
      { behind: true, text: 'Start. Pressed.' },
      { behind: false, text: 'Start. Pressed. Theirs after.' },
    ]);
  });

  it('is null outside a session', async () => {
    const { draft, noJoining } = session();
    noJoining();
    expect(draft.pressLive()).toBeNull();
  });
});

describe('the page picked for a link in a change waiting here, and live sessions (#1765)', () => {
  const home = PageId.parse('p-home');
  const away = PageId.parse('p-away');
  const targets = [home, away];
  const text = 'See [[Notes]].';
  const linked = (pageId: PageId, markdown = text): PagePayload => ({
    ...page(markdown),
    extensions: { [LINKS_NAMESPACE]: { format: 1, links: [{ key: 'notes', pageId }] } },
  });
  const choice = (live: FakeParticipant | undefined) => live?.document.map('links').get('notes');
  /** A change waiting here, made offline with no session, that picks `home`. */
  const offline = (base = page(text)): QueuedPage => ({
    ...waitingEntry(base, base),
    live: null,
    picks: { notes: home },
  });
  const open = (entry: QueuedPage, shared = page(text), more = {}) =>
    session(entry.payload, shared, { entry, targets, readsLinks: true, ...more });

  it('goes into the session joined, whose saver alone saves from then on', async () => {
    const { draft, joins } = open(offline());
    await draft.joinLive();
    expect(choice(joins[0])).toBe(JSON.stringify(home));
    expect(draft.snapshot().links.get('notes')).toBe(home);
  });

  it('goes in with the change of another tab, gone since, which this view never showed', async () => {
    const entry = { ...offline(), payload: page(`${text} More.`) };
    const s = session(page(text), page(text), {
      entry,
      seen: null,
      targets,
      readsLinks: true,
    });
    // The version the change was made on.
    s.ports.openDraft = async () => page(text);
    await s.draft.joinLive();
    expect(s.joins[0]?.document.text('body').toJSON()).toBe(`${text} More.`);
    expect(choice(s.joins[0])).toBe(JSON.stringify(home));
  });

  it('gives way to the page someone chose there meanwhile, never sent again', async () => {
    const { draft, joins, saves } = open(offline(), linked(away));
    await draft.joinLive();
    expect(choice(joins[0])).toBeUndefined();
    expect(draft.snapshot().links.get('notes')).toBe(away);
    joins[0]!.end({ kind: 'ended', reason: 'ended' });
    await pass(10);
    draft.edit(`${text} More.`);
    await draft.flush();
    expect(saves.length).toBeGreaterThan(0);
    expect(saves.every((save) => !save.linkChoices?.has('notes'))).toBe(true);
  });

  it('goes in over the page the link opened in the version it was made on', async () => {
    const { draft, joins } = open(offline(linked(away)), linked(away));
    await draft.joinLive();
    expect(choice(joins[0])).toBe(JSON.stringify(home));
  });

  it('isn’t put in again where the session took it and dropped it since, as a restore does', async () => {
    const entry = offline();
    const putIn = {
      sessionId: LiveSessionId.parse('session-1'),
      joinId: JoinId.parse('earlier-join'),
      seq: 2,
    };
    const kept = waitingEntry(page(text), page(text)).live!;
    const { draft, joins } = open({ ...entry, live: { ...kept, putIn } }, page(text), {
      placed: () => 2,
    });
    await draft.joinLive();
    expect(joins[0]?.closed).toBe(false);
    expect(choice(joins[0])).toBeUndefined();
    expect(draft.snapshot().links.has('notes')).toBe(false);
  });

  it('is kept beside what a session left unsaved, and is new to that session only if made since', async () => {
    const { draft, joins, kept } = session(page(text), page(text), { targets, readsLinks: true });
    await draft.joinLive();
    expect(draft.chooseLink('notes', home)).toBe(true);
    expect(await draft.keepOnDevice()).toBe(true);
    expect(kept.at(-1)?.linkChoices).toEqual(new Map([['notes', home]]));
    expect(linkTableOf(kept.at(-1)!.live.typed).get('notes')).toBe(home);
    // Once the head's table holds it, it needs no keeping.
    joins[0]!.currentPayload = () => linked(home);
    draft.edit(`${text} More.`);
    expect(await draft.keepOnDevice()).toBe(true);
    expect(kept.at(-1)?.linkChoices).toBeUndefined();
  });

  it('isn’t kept from a session that saved it, to go over a page chosen in a later one', async () => {
    const { draft, joins, kept } = session(page(text), page(text), { targets, readsLinks: true });
    await draft.joinLive();
    const first = joins[0]!;
    expect(draft.chooseLink('notes', home)).toBe(true);
    // Saved by the session, then it ends.
    first.headNow = linked(home);
    first.settled = {
      base: { revisionId: RevisionId.parse('r-saved'), payload: linked(home) },
      payload: linked(home),
      saved: true,
      mine: true,
      provisional: false,
      atHead: true,
    };
    first.end({ kind: 'ended', reason: 'ended' });
    await pass(10);
    await draft.joinLive();
    const second = joins[1]!;
    // A restore there: the head's table alone says so.
    second.headNow = linked(away);
    second.set({ head: RevisionId.parse('r-restored') });
    expect(draft.snapshot().links.get('notes')).toBe(away);
    draft.edit(`${text} More.`);
    expect(await draft.keepOnDevice()).toBe(true);
    expect(kept.at(-1)?.linkChoices).toBeUndefined();
  });

  describe('picked as the draft joins, before it is in (#2007)', () => {
    /** The view joins with no change waiting, and the page is picked on the way. */
    const joining = async (opened = page(text), shared = opened, typed?: string) => {
      const s = session(opened, shared, { targets, readsLinks: true });
      const joined = s.holdJoin();
      const join = s.draft.joinLive();
      if (typed) s.type(typed);
      expect(s.draft.chooseLink('notes', home)).toBe(true);
      joined();
      await join;
      expect(s.draft.participant).not.toBeNull();
      return s;
    };

    it('goes into the session, whose saver saves it', async () => {
      const { draft, joins } = await joining();
      expect(choice(joins[0])).toBe(JSON.stringify(home));
      expect(draft.snapshot().links.get('notes')).toBe(home);
    });

    it('goes in over the page the link opened in the draft joined, and with what was typed', async () => {
      const { joins } = await joining(linked(away), linked(away), `${text} More.`);
      expect(choice(joins[0])).toBe(JSON.stringify(home));
      expect(joins[0]?.currentPayload().markdown).toBe(`${text} More.`);
    });

    it('goes in where the session’s text is newer, as others typed there', async () => {
      const { joins, draft } = await joining(page(text), page(`${text} Theirs.`));
      expect(choice(joins[0])).toBe(JSON.stringify(home));
      expect(draft.snapshot().markdown).toBe(`${text} Theirs.`);
    });

    it('gives way to the page someone chose there meanwhile', async () => {
      const { draft, joins } = await joining(page(text), linked(away));
      expect(choice(joins[0])).toBeUndefined();
      expect(draft.snapshot().links.get('notes')).toBe(away);
    });

    it.each([
      ['another page chosen', linked(away)],
      ['no page chosen', page(text)],
    ])('leaves out a pick an earlier session saved, with %s on top since', async (_, theirs) => {
      const { draft, joins } = session(page(text), theirs, { targets, readsLinks: true });
      await draft.joinLive();
      const first = joins[0]!;
      expect(draft.chooseLink('notes', home)).toBe(true);
      // Saved by the session; then a draft from outside lands, and the session ends before it folds that in.
      first.headNow = linked(home);
      first.settled = {
        base: { revisionId: RevisionId.parse('r-outside'), payload: theirs },
        payload: theirs,
        saved: true,
        mine: false,
        provisional: false,
        atHead: true,
      };
      first.end({ kind: 'ended', reason: 'ended' });
      await pass(10);
      await draft.joinLive();
      expect(joins).toHaveLength(2);
      expect(choice(joins[1])).toBeUndefined();
    });

    it('leaves out a pick that came with a change waiting here, which another window put in since', async () => {
      // Opened on that change, whose entry went as the other window's session took it.
      const { draft, joins } = open(offline(), page(text), { reads: () => null });
      await draft.joinLive();
      expect(draft.participant).not.toBeNull();
      expect(choice(joins[0])).toBeUndefined();
    });

    it('goes in once the session has the draft the view shows, where it lacks it', async () => {
      const s = session(page(`${text} Two.`), page(text), {
        behind: true,
        targets,
        readsLinks: true,
      });
      await s.draft.joinLive();
      expect(s.draft.chooseLink('notes', home)).toBe(true);
      const live = s.joins[0]!;
      live.theirs(`${text} Two.`);
      expect(live.bind(true)).toBe(true);
      expect(choice(live)).toBe(JSON.stringify(home));
    });
  });

  it('stays where a session ends with its head unread, though the draft joined had the same page', async () => {
    const { draft, joins, saves } = session(linked(home), linked(home), {
      targets,
      readsLinks: true,
    });
    await draft.joinLive();
    const live = joins[0]!;
    // Someone chose another page, and the person picked the first one again.
    live.headNow = linked(away);
    live.theirLinks({ notes: away });
    expect(draft.chooseLink('notes', home)).toBe(true);
    const theirs = { revisionId: RevisionId.parse('r-theirs'), payload: linked(away) };
    live.headGone = true;
    live.settled = {
      base: theirs,
      payload: live.currentPayload(),
      saved: false,
      mine: true,
      provisional: true,
      atHead: false,
    };
    live.end({ kind: 'ended', reason: 'ended' });
    await pass(10);
    expect(draft.snapshot().status).toBe('conflict');
    await draft.saveMerged(
      { kind: 'draft', ...theirs, region: OWNER_REGION, links: new Set() },
      linked(away),
    );
    expect(saves.at(-1)?.linkChoices).toEqual(new Map([['notes', home]]));
  });

  it('shows with the change where it overlaps the session, for Merge…', async () => {
    const entry = {
      ...offline(),
      payload: page(`${text} Mine.`),
      basedOn: RevisionId.parse('r-old'),
    };
    const { draft, ports, saves } = session(page(text), page(`${text} Theirs.`), {
      entry,
      seen: null,
      targets,
      readsLinks: true,
    });
    ports.openDraft = async () => page(text);
    await draft.joinLive();
    expect(draft.snapshot().status).toBe('conflict');
    expect(draft.snapshot().links.get('notes')).toBe(home);
    await draft.saveMineOnTop();
    expect(saves.at(-1)?.linkChoices).toEqual(new Map([['notes', home]]));
  });

  it('shows again with a change still kept when a join with nothing new lapses', async () => {
    const entry = offline();
    const { draft, joins } = open(entry);
    await draft.joinLive();
    const live = joins[0]!;
    live.holds = false;
    // Its choice went with a restore, which the change that still waits knows nothing of.
    live.theirLinks({ notes: null });
    live.settled = {
      base: { revisionId: R0, payload: page(text) },
      payload: live.currentPayload(),
      saved: false,
      mine: false,
      provisional: false,
      atHead: true,
    };
    live.end({ kind: 'stopped', why: 'the connection was lost', saveOver: null, rejoin: true });
    await pass(10);
    expect(draft.snapshot().links.get('notes')).toBe(home);
  });
});
