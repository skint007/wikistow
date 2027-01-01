// Two windows of one browser on one page's draft (#1784): two draft sessions
// over the real draft writer, a model of the queue they share, and a server
// that takes one draft on top of another. The queue's own rules are tested
// against a real server in `offline-changes.integration.test.ts`.
import {
  createPageWriter,
  linksInUse,
  linkTableOf,
  newPayload,
  OWNER_REGION,
  PageId,
  pageMerge,
  placedWikilinks,
  RevisionId,
  SpaceId,
  type queueOperations,
  type AttachmentRef,
  type PagePayload,
  type ServerWrites,
  withLinkPicks,
} from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { describe, expect, it } from 'vite-plus/test';
import { DraftSession, type DraftPorts, type MergedOver } from '../src/page/draft-session.ts';

const page = { spaceId: SpaceId.parse('home'), pageId: PageId.parse('plan') };
const stale = () => new ApiError(409, 'stale-head', 'Changed meanwhile');
const draft = (markdown: string) => newPayload({ title: 'Plan', markdown });
const turns = () => new Promise((resolve) => setImmediate(resolve));

type Entry = {
  kind: 'page';
  id: PageId;
  at: number;
  version: number;
  basedOn: RevisionId | null;
  newPage: { revisionId: RevisionId } | null;
  payload: PagePayload;
  sending: {
    revisionId: RevisionId;
    version: number;
    payload: PagePayload;
    /** A new page's first step, without its files, which go on top of it. */
    partial: boolean;
  } | null;
  failure: { kind: 'conflict' } | null;
  picks: Record<string, PageId>;
};
type Told = {
  kind: 'recorded' | 'landed';
  revisionId: RevisionId;
  basedOn?: RevisionId | null;
  version?: number;
  at?: number;
};

/** The device both windows are on, and the server. `made` is a page made here, not sent yet. */
function device(
  text = 'Start.',
  { made = false, file = false, twin }: { made?: boolean; file?: boolean; twin?: PageId } = {},
) {
  let ids = 0;
  const next = () => RevisionId.parse(`r${ids++}`);
  const first = next();
  const drafts = new Map<RevisionId, { basedOn: RevisionId | null; payload: PagePayload }>();
  let clock = 1;
  const state = {
    online: true,
    head: made ? null : (first as RevisionId | null),
    entry: null as Entry | null,
    /** The version of its change a page made here was made with, as `FirstLanded` keeps it. */
    made: null as number | null,
  };
  if (made) {
    state.entry = {
      kind: 'page',
      id: page.pageId,
      at: clock,
      version: clock++ * 1000,
      basedOn: null,
      newPage: { revisionId: first },
      payload: { ...draft(text), attachments: file ? [picture] : [] },
      sending: null,
      failure: null,
      picks: {},
    };
  } else {
    // `twin`: the page its saved table has `[[Twin]]` open.
    const links = new Map(twin ? [['twin', twin]] : []);
    drafts.set(first, { basedOn: null, payload: withLinkPicks(draft(text), links) });
  }

  // Drafts the server keeps no more, and those whose base was asked for.
  const removed = new Set<RevisionId>();
  const walked: RevisionId[] = [];
  const listeners = new Set<(told: Told) => void>();
  // What each window hasn't heard yet: a window hears of the queue a moment after.
  const tell = (told: Told) => listeners.forEach((listener) => listener(told));

  const land = (basedOn: RevisionId | null, payload: PagePayload, revisionId: RevisionId) => {
    if (basedOn !== state.head) throw stale();
    drafts.set(revisionId, { basedOn, payload });
    state.head = revisionId;
  };

  const lacks = (basedOn: RevisionId, seen: number | null) =>
    basedOn === first && seen !== null && state.made !== null && seen < state.made;
  // As `OfflineQueue.saveDraft`.
  const queue = {
    firstLanded: {
      lacks: async (_: PageId, basedOn: RevisionId, seen: number | null) => lacks(basedOn, seen),
    },
    waiting: async () => (state.entry ? [state.entry] : []),
    entry: async () => state.entry,
    upload: async () => {},
    sent: async () => {},
    async saveDraft(save: {
      basedOn: RevisionId;
      payload: PagePayload;
      seen: number | null;
      onTop?: boolean;
      linkChoices?: ReadonlyMap<string, PageId>;
    }) {
      const picks = Object.fromEntries(save.linkChoices ?? []);
      const before = state.entry;
      if (before && before.version !== save.seen) throw stale();
      if (!before && !save.onTop && lacks(save.basedOn, save.seen)) throw stale();
      const rebased =
        before &&
        !before.newPage &&
        (save.onTop || before.failure) &&
        before.basedOn !== save.basedOn;
      const settled = before?.failure && save.onTop;
      state.entry = before
        ? {
            ...before,
            payload: save.payload,
            picks,
            version: before.version + 1,
            ...(settled && { failure: null }),
            ...(rebased && { basedOn: save.basedOn, failure: null, sending: null }),
          }
        : {
            kind: 'page',
            id: page.pageId,
            at: clock,
            version: clock++ * 1000,
            basedOn: save.basedOn,
            newPage: null,
            payload: save.payload,
            sending: null,
            failure: null,
            picks,
          };
      return state.entry.version;
    },
  };
  const server = {
    async saveDraft(save: Parameters<ServerWrites['saveDraft']>[0]) {
      const { basedOn, revisionId, linkChoices = new Map<string, PageId>() } = save;
      const payload = await linksInUse(withLinkPicks(save.payload, linkChoices));
      land(basedOn, payload, revisionId!);
      return {
        revisionId: revisionId!,
        repaired: false,
        region: OWNER_REGION,
        payload,
        inUse: payload,
        renamed: [],
        linksKept: true,
      };
    },
  };
  const writer = createPageWriter({
    queue: queue as unknown as queueOperations.OfflineQueue,
    server: server as unknown as ServerWrites,
    isOnline: () => state.online,
  });

  const device = {
    state,
    drafts,
    removed,
    walked,
    text: () => (state.head ? drafts.get(state.head)!.payload.markdown : null),
    /** The page `[[Twin]]` opens in the draft on the server. */
    twin: () => (state.head ? linkTableOf(drafts.get(state.head)!.payload).get('twin') : null),
    /** Another device's save, on the head. */
    elsewhere(markdown: string, twin?: PageId) {
      const revisionId = next();
      const links = new Map(twin ? [['twin', twin]] : []);
      land(state.head, withLinkPicks(draft(markdown), links), revisionId);
      return revisionId;
    },
    /** The queue starts sending the change, as it stands. */
    record() {
      const { entry } = state;
      if (!entry || entry.failure || entry.sending) return;
      const { version, payload, basedOn, newPage } = entry;
      const partial = newPage !== null && payload.attachments.length > 0;
      const sending = {
        revisionId: newPage?.revisionId ?? next(),
        version,
        payload: partial ? { ...payload, attachments: [] } : payload,
        partial,
      };
      state.entry = { ...entry, sending };
      tell({ kind: 'recorded', revisionId: sending.revisionId, basedOn });
    },
    /** The server answers it. */
    answer() {
      const { entry } = state;
      if (!entry?.sending) return;
      const { sending, at } = entry;
      try {
        const picks = new Map(Object.entries(entry.picks));
        land(entry.basedOn, withLinkPicks(sending.payload, picks), sending.revisionId);
      } catch {
        state.entry = { ...entry, sending: null, failure: { kind: 'conflict' } };
        return;
      }
      if (entry.newPage && !sending.partial) state.made = sending.version;
      state.entry =
        entry.version === sending.version && !sending.partial
          ? null
          : { ...entry, basedOn: sending.revisionId, newPage: null, sending: null };
      const { revisionId, version } = sending;
      tell({ kind: 'landed', revisionId, version, at });
    },
    send() {
      device.record();
      device.answer();
    },
    /** A publish waiting sends the draft as it stood first: said as it goes, never as landed. */
    publishDraft() {
      const { basedOn, payload } = state.entry!;
      const revisionId = next();
      tell({ kind: 'recorded', revisionId, basedOn });
      land(basedOn, payload, revisionId);
      state.entry = { ...state.entry!, basedOn: revisionId };
    },
    /** A window opening the page's draft: its change waiting here, or its head. */
    window({ opened = state.entry }: { opened?: Entry | null } = {}) {
      const base = opened ? (opened.basedOn ?? opened.newPage!.revisionId) : state.head!;
      const payload = opened?.payload ?? drafts.get(base)!.payload;
      const saves = writer.draft(page, {
        seen: opened?.version ?? null,
        at: opened?.at ?? null,
      });
      const surface = {
        text: payload.markdown,
        read: () => surface.text,
        replace: (markdown: string) => void (surface.text = markdown),
        focus() {},
      };
      const ports: DraftPorts = {
        saveDraft: (input) => saves.save(input),
        uploadAttachment: () => Promise.reject(new Error('No files here')),
        onTopOf: (revisionId) => saves.onTopOf(revisionId),
        lacksFirst: (basedOn) => saves.lacksFirst(basedOn),
        waitingChange: () => saves.waitingChange(),
        shown: () => saves.shown(),
        showed: (change) => saves.showed(change),
        mergedWith: (version, at) => saves.mergedWith(version, at),
        openDraft: async (revisionId) => drafts.get(revisionId)?.payload ?? null,
        landedDraft: async (revisionId) => {
          if (offline) return { again: offline.promise };
          const landed = drafts.get(revisionId);
          return landed ? { payload: landed.payload, region: OWNER_REGION } : null;
        },
        draftHead: async () => (await saves.waitingHead()) ?? state.head,
        serverHead: async () => state.head,
        queueHolds: async (revisionId) =>
          !state.entry ||
          state.entry.sending?.revisionId === revisionId ||
          state.entry.basedOn === revisionId,
        async basedOn(revisionId) {
          walked.push(revisionId);
          const found = drafts.get(revisionId);
          if (!found || removed.has(revisionId)) throw new ApiError(404, 'not-found', 'Removed');
          return found.basedOn;
        },
        generation: () => 0,
        epoch: () => 0,
        tree: () => undefined,
        linkTargets: () => new Set([twin1, twin2, twin3]),
        saved: async () => {},
        overtaken: () => {},
        readLinks: async (markdown) => placedWikilinks(markdown),
      };
      const session = new DraftSession(
        { base, payload, region: OWNER_REGION, picks: opened?.picks ?? {} },
        ports,
        {
          current: surface,
        },
        { quietMs: 60_000, atMostMs: 60_000 },
      );
      const hears = (told: Told) => {
        if (told.kind === 'recorded') session.own(told.revisionId, told.basedOn);
        else session.landed(told.revisionId, told.version, told.at);
      };
      listeners.add(hears);
      // The page's head as last loaded, looked at again as the status changes (`useDraftSession`).
      let [loaded, status] = [state.head, session.snapshot().status];
      session.subscribe(() => {
        if (session.snapshot().status === status) return;
        status = session.snapshot().status;
        void Promise.resolve().then(() => session.noticeHead(loaded));
      });
      // While this window counts itself offline: the two learn that they are back apart (#1825).
      let offline: PromiseWithResolvers<void> | null = null;
      const window = {
        session,
        offline: () => void (offline = Promise.withResolvers()),
        async back() {
          const waits = offline;
          offline = null;
          waits?.resolve();
          await turns();
        },
        text: () => surface.text,
        status: () => session.snapshot().status,
        /** Hear nothing of the queue until the returned function is called, which says it all. */
        deaf() {
          const missed: Told[] = [];
          const keep = (told: Told) => void missed.push(told);
          listeners.delete(hears);
          listeners.add(keep);
          return () => {
            listeners.delete(keep);
            listeners.add(hears);
            for (const told of missed) hears(told);
          };
        },
        /** The page's heads load again. */
        async load() {
          loaded = state.head;
          session.noticeHead(loaded);
          await turns();
        },
        type(change: (text: string) => string) {
          surface.text = change(surface.text);
          session.edit(surface.text);
        },
        async save() {
          await session.flush();
          await turns();
        },
        /** Whether a merge asked the person to choose, which this answers with both. */
        asked: false,
        /** Merge…, as `open-merge.ts` opens it: the save, once the person chose. */
        async merge() {
          const withWindow = await session.mergesWithWindow(
            saves.conflictWithDevice() || session.lacksLanded(),
          );
          let over: MergedOver;
          let merge: pageMerge.Merge;
          if (withWindow) {
            const versions = (await session.windowMergeVersions())!;
            const { base, yours, theirs } = versions;
            over =
              theirs.kind === 'window'
                ? theirs
                : {
                    ...theirs,
                    region: OWNER_REGION,
                    payload: drafts.get(theirs.revisionId)!.payload,
                    links: pageMerge.linksChosen(base, drafts.get(theirs.revisionId)!.payload),
                    window: base,
                  };
            merge = pageMerge.mergePayloads(base, yours, over.payload);
          } else {
            const versions = await session.mergeVersions();
            // Refused by its own text's landing, heard since: nothing to merge.
            if (!versions) return () => window.mine();
            const theirs = drafts.get(versions.theirs)!.payload;
            const base = versions.basePayload ?? drafts.get(versions.base)!.payload;
            over = {
              kind: 'draft',
              revisionId: versions.theirs,
              region: OWNER_REGION,
              payload: theirs,
              links: pageMerge.linksChosen(base, theirs),
            };
            merge = pageMerge.mergePayloads(base, versions.yours, theirs);
          }
          if (merge.overlaps.length > 0) window.asked = true;
          const resolved = pageMerge.resolve(
            merge,
            Object.fromEntries(merge.overlaps.map(({ id }) => [id, 'both'])),
          );
          if (!resolved.ok) throw new Error('Not merged');
          return async () => {
            await session.saveMerged(over, resolved.payload);
            await turns();
          };
        },
        /** The same, saved as it opens. */
        async mergeNow() {
          const save = await window.merge();
          await save();
        },
        mine: async () => {
          await session.saveMineOnTop();
          await turns();
        },
      };
      return window;
    },
  };
  return device;
}

// Three pages of one title, which `[[Twin]]` may open.
const [twin1, twin2, twin3] = ['t1', 't2', 't3'].map((id) => PageId.parse(id)) as [
  PageId,
  PageId,
  PageId,
];

const picture = {
  id: 'a-photo',
  name: 'photo.png',
  mediaType: 'image/png',
  size: 1,
  key: 'A'.repeat(43),
  blobHash: 'A'.repeat(43),
} as AttachmentRef;

const add = (line: string) => (text: string) => `${text}\n\n${line}`;

describe('two windows on one draft (#1784)', () => {
  it('shows what the other window typed once it lands, where nothing was typed', async () => {
    const d = device();
    const [a, b] = [d.window(), d.window()];
    d.state.online = false;
    a.type(add('From A.'));
    await a.save();
    d.state.online = true;
    d.send();
    await turns();
    expect(b.text()).toBe('Start.\n\nFrom A.');
    expect(b.status()).toBe('saved');
    // It goes on from there, and A shows that in its turn, though B saved to the server.
    b.type(add('From B.'));
    await b.save();
    expect(d.text()).toBe('Start.\n\nFrom A.\n\nFrom B.');
    expect(a.text()).toBe('Start.\n\nFrom A.');
  });

  it('shows it once it is back online, where it heard of the landing before that (#1825)', async () => {
    const d = device();
    const [a, b] = [d.window(), d.window()];
    d.state.online = false;
    b.offline();
    a.type(add('From A.'));
    await a.save();
    d.state.online = true;
    d.send();
    await turns();
    // Never as a conflict, as nothing was typed here, nor as someone else's save.
    expect(b.status()).toBe('saved');
    await b.load();
    expect(b.status()).toBe('saved');
    // Nor for the next one, on top of it.
    a.type(add('More from A.'));
    d.state.online = false;
    await a.save();
    d.state.online = true;
    d.send();
    await b.load();
    expect(b.status()).toBe('saved');
    expect(b.text()).toBe('Start.');
    await b.back();
    expect(b.status()).toBe('saved');
    expect(b.text()).toBe('Start.\n\nFrom A.\n\nMore from A.');
    b.type(add('From B.'));
    await b.save();
    expect(d.text()).toBe('Start.\n\nFrom A.\n\nMore from A.\n\nFrom B.');
  });

  it('refuses to publish, or be read, before it shows what landed, and shows it all the same (#1825)', async () => {
    const d = device();
    const [a, b] = [d.window(), d.window()];
    d.state.online = false;
    b.offline();
    a.type(add('From A.'));
    await a.save();
    d.state.online = true;
    d.send();
    await turns();
    // As Publish does first, and a plugin that reads the page.
    await expect(b.session.saveOrThrow()).rejects.toThrow('Once that shows here, try again.');
    expect(b.status()).toBe('saved');
    await a.session.saveOrThrow();
    await b.back();
    expect(b.text()).toBe('Start.\n\nFrom A.');
    await b.session.saveOrThrow();
  });

  it('meets another device’s save while it waits to show what landed, and then follows heads as ever (#1825)', async () => {
    const d = device();
    const [a, b] = [d.window(), d.window()];
    d.state.online = false;
    b.offline();
    a.type(add('From A.'));
    await a.save();
    d.state.online = true;
    d.send();
    const landed = d.state.head!;
    await turns();
    d.elsewhere(`${d.text()}\n\nFrom elsewhere.`);
    await b.load();
    expect(b.status()).toBe('conflict');
    await b.back();
    await b.mergeNow();
    expect(b.status()).toBe('saved');
    expect(b.text()).toContain('From elsewhere.');
    // What it waited for is behind it: that draft as the head again is no landing to wait for.
    b.session.noticeHead(landed);
    expect(b.session.lacksLanded()).toBe(false);
    b.type(add('From B.'));
    await b.save();
    expect(d.text()).toContain('From B.');
    expect(d.text()).toContain('From A.');
  });

  it('is a conflict at once where something is typed before it can show what landed (#1825)', async () => {
    const d = device('Top.\n\nMiddle.\n\nEnd.');
    const [a, b] = [d.window(), d.window()];
    d.state.online = false;
    b.offline();
    a.type((text) => text.replace('Top.', 'Top, by A.'));
    await a.save();
    d.state.online = true;
    d.send();
    await turns();
    b.type((text) => text.replace('End.', 'End, by B.'));
    await turns();
    // Before any save goes, on the draft before it.
    expect(b.status()).toBe('conflict');
    await b.back();
    expect(b.status()).toBe('conflict');
    expect(b.text()).toBe('Top.\n\nMiddle.\n\nEnd, by B.');
    await b.mergeNow();
    expect(d.text()).toBe('Top, by A.\n\nMiddle.\n\nEnd, by B.');
  });

  it('meets it as a conflict where something was typed, which a merge settles', async () => {
    const d = device('Top.\n\nMiddle.\n\nEnd.');
    const [a, b] = [d.window(), d.window()];
    d.state.online = false;
    a.type((text) => text.replace('Top.', 'Top, by A.'));
    await a.save();
    b.type((text) => text.replace('End.', 'End, by B.'));
    d.state.online = true;
    d.send();
    await turns();
    expect(b.status()).toBe('conflict');
    expect(b.text()).toBe('Top.\n\nMiddle.\n\nEnd, by B.');
    await b.mergeNow();
    expect(b.status()).toBe('saved');
    expect(d.text()).toBe('Top, by A.\n\nMiddle.\n\nEnd, by B.');
  });

  it('saves a merge the other window’s change landed under, without asking again', async () => {
    const d = device('Top.\n\nMiddle.\n\nEnd.');
    const [a, b] = [d.window(), d.window()];
    d.state.online = false;
    a.type((text) => text.replace('Top.', 'Top, by A.'));
    await a.save();
    b.type((text) => text.replace('End.', 'End, by B.'));
    await b.save();
    expect(b.status()).toBe('conflict');
    const save = await b.merge();
    d.state.online = true;
    d.send();
    await turns();
    await save();
    expect(b.status()).toBe('saved');
    expect(d.text()).toBe('Top, by A.\n\nMiddle.\n\nEnd, by B.');
  });

  it('asks again where the other window typed on and that landed during the merge, dropping neither', async () => {
    const d = device('Top.\n\nMiddle.\n\nEnd.');
    const [a, b] = [d.window(), d.window()];
    d.state.online = false;
    a.type((text) => text.replace('Top.', 'Top, by A.'));
    await a.save();
    b.type((text) => text.replace('End.', 'End, by B.'));
    await b.save();
    const save = await b.merge();
    d.state.online = true;
    // The change the merge read lands, then a second one on top of it.
    d.send();
    d.state.online = false;
    a.type((text) => text.replace('Middle.', 'Middle, by A.'));
    await a.save();
    d.state.online = true;
    d.send();
    await turns();
    // Offline again, where nothing but this window can tell it lacks the second.
    d.state.online = false;
    await save();
    // Nothing saved without it, and what was merged stays on screen.
    expect(b.status()).toBe('conflict');
    expect(d.state.entry).toBeNull();
    expect(b.text()).toBe('Top, by A.\n\nMiddle.\n\nEnd, by B.');
    d.state.online = true;
    await b.mergeNow();
    expect(d.text()).toBe('Top, by A.\n\nMiddle, by A.\n\nEnd, by B.');
  });

  it('merges again from what the last merge read, where it was refused as the other window typed on', async () => {
    const d = device('Top.\n\nMiddle.\n\nEnd.');
    const [a, b] = [d.window(), d.window()];
    d.state.online = false;
    a.type((text) => text.replace('Middle.', 'Middle, by A.'));
    await a.save();
    b.type((text) => text.replace('End.', 'End, by B.'));
    d.state.online = true;
    d.send();
    await turns();
    const save = await b.merge();
    // On top of what the merge read: one part taken out, one typed.
    d.state.online = false;
    a.type((text) => text.replace('Middle, by A.\n\n', '').replace('Top.', 'Top, by A.'));
    await a.save();
    await save();
    expect(b.status()).toBe('conflict');
    await b.mergeNow();
    expect(b.status()).toBe('saved');
    expect(d.state.entry?.basedOn).toBe(d.state.head);
    d.state.online = true;
    d.send();
    // B's text is in, and what A took out stays out.
    expect(d.text()).toBe('Top, by A.\n\nEnd, by B.');
  });

  it('keeps the draft the other window’s change is on, whatever an earlier merge went on top of', async () => {
    const d = device('Top.\n\nMiddle.\n\nEnd.');
    const [a, b] = [d.window(), d.window()];
    d.state.online = false;
    a.type((text) => text.replace('Top.', 'Top, by A.'));
    await a.save();
    b.type((text) => text.replace('End.', 'End, by B.'));
    d.state.online = true;
    d.send();
    await turns();
    const save = await b.merge();
    d.state.online = false;
    a.type((text) => text.replace('Middle.', 'Middle, by A.'));
    await a.save();
    await save();
    // Sent while A types on, so what waits is on a newer draft than B merged with.
    d.record();
    a.type((text) => text.replace('Middle, by A.', 'Middle, by A twice.'));
    await a.save();
    d.answer();
    await turns();
    const head = d.state.head;
    await b.mergeNow();
    expect(b.status()).toBe('saved');
    expect(d.state.entry?.basedOn).toBe(head);
    d.send();
    expect(d.text()).toBe('Top, by A.\n\nMiddle, by A twice.\n\nEnd, by B.');
  });

  it('merges a change on an older draft from that draft, and saves on its own newer one', async () => {
    const d = device('Top.\n\nMiddle.\n\nEnd.');
    const [a, b] = [d.window(), d.window()];
    // B saves to the server, which A hasn't heard of as it goes offline.
    b.type((text) => text.replace('End.', 'End, by B.'));
    await b.save();
    d.state.online = false;
    // Only the server has what B's save was on.
    d.removed.add(d.state.head!);
    a.type((text) => text.replace('Top.', 'Top, by A.'));
    await a.save();
    b.type((text) => text.replace('Middle.', 'Middle, by B.'));
    await b.save();
    expect(b.status()).toBe('conflict');
    await b.mergeNow();
    expect(d.state.entry?.basedOn).toBe(d.state.head);
    d.state.online = true;
    d.send();
    expect(d.text()).toBe('Top, by A.\n\nMiddle, by B.\n\nEnd, by B.');
  });

  it('is a conflict where its own text was saved here before it heard, on the draft before', async () => {
    const d = device('Top.\n\nMiddle.\n\nEnd.');
    const [a, b] = [d.window(), d.window()];
    d.state.online = false;
    a.type((text) => text.replace('Top.', 'Top, by A.'));
    await a.save();
    const hear = b.deaf();
    d.send();
    b.type((text) => text.replace('End.', 'End, by B.'));
    await b.save();
    expect(b.status()).toBe('saved');
    hear();
    await turns();
    expect(b.status()).toBe('conflict');
    expect(b.text()).toBe('Top.\n\nMiddle.\n\nEnd, by B.');
    d.state.online = true;
    await b.mergeNow();
    d.send();
    expect(d.text()).toBe('Top, by A.\n\nMiddle.\n\nEnd, by B.');
  });

  it('merges with a version restored over what landed, from the draft before both', async () => {
    const d = device('Top.\n\nMiddle.\n\nEnd.');
    const [a, b, c] = [d.window(), d.window(), d.window()];
    d.state.online = false;
    a.type((text) => text.replace('Top.', 'Top, by A.'));
    await a.save();
    b.type((text) => text.replace('End.', 'End, by B.'));
    d.state.online = true;
    d.send();
    d.elsewhere('Top, restored.\n\nMiddle.\n\nEnd.');
    await turns();
    await b.load();
    await c.load();
    // Never saved over, nor shown as anyone's own.
    expect(b.status()).toBe('conflict');
    expect(c.status()).toBe('conflict');
    await b.mergeNow();
    expect(b.status()).toBe('saved');
    expect(d.text()).toBe('Top, restored.\n\nMiddle.\n\nEnd, by B.');
  });

  it('counts nothing it saved here as shared with theirs once the draft it is on moved past that', async () => {
    const d = device('Top.\n\nMiddle.\n\nEnd.');
    const a = d.window();
    d.state.online = false;
    a.type((text) => text.replace('Top.', 'Top, by A.'));
    await a.save();
    const b = d.window();
    b.type((text) => text.replace('End.', 'End, by B.'));
    a.type((text) => text.replace('Top, by A.', 'Top, by A twice.'));
    await a.save();
    d.state.online = true;
    d.send();
    await turns();
    // B settles with another device's save on top of what landed.
    d.elsewhere('Top, by A twice.\n\nMiddle.\n\nEnd.\n\nFrom elsewhere.');
    await b.load();
    await b.mergeNow();
    // B's next line is saved here alone, and discarded in another window.
    d.state.online = false;
    b.type(add('Kept on screen.'));
    await b.save();
    d.state.entry = null;
    d.state.online = true;
    d.elsewhere(`${d.text()}\n\nFrom elsewhere again.`);
    await b.load();
    expect(b.status()).toBe('conflict');
    await b.mergeNow();
    expect(d.text()).toContain('Kept on screen.');
    expect(d.text()).toContain('From elsewhere again.');
    expect(d.text()).toBe(b.text());
  });

  it('follows a publish’s draft to the change that lands on top of it', async () => {
    const d = device('Top.\n\nMiddle.\n\nEnd.');
    const [a, b, c] = [d.window(), d.window(), d.window()];
    d.state.online = false;
    a.type((text) => text.replace('Top.', 'Top, by A.'));
    await a.save();
    b.type((text) => text.replace('End.', 'End, by B.'));
    d.state.online = true;
    d.publishDraft();
    a.type((text) => text.replace('Middle.', 'Middle, by A.'));
    await a.save();
    d.send();
    await turns();
    expect(c.text()).toBe('Top, by A.\n\nMiddle, by A.\n\nEnd.');
    expect(c.status()).toBe('saved');
    expect(b.status()).toBe('conflict');
    await b.mergeNow();
    expect(d.text()).toBe('Top, by A.\n\nMiddle, by A.\n\nEnd, by B.');
  });

  it('shows what the other window typed in a page made here, once that is made', async () => {
    const d = device('Start.', { made: true });
    const [a, b, c] = [d.window(), d.window(), d.window()];
    a.type(add('From A.'));
    await a.save();
    c.type((text) => text.replace('Start.', 'Start, by C.'));
    d.send();
    await turns();
    expect(b.text()).toBe('Start.\n\nFrom A.');
    expect(b.status()).toBe('saved');
    expect(c.status()).toBe('conflict');
    await c.mergeNow();
    expect(d.text()).toBe('Start, by C.\n\nFrom A.');
  });

  // The server takes a save on the page's first draft, which has its ID
  // whatever another window typed before it was made (#1817).
  describe.each([
    { online: true, where: 'to the server' },
    { online: false, where: 'into the queue' },
  ])('a page made here, saved $where before a window hears it was made (#1817)', ({ online }) => {
    /** A's text went as the page was made, and B typed on without it. */
    const typed = async () => {
      const d = device('Top.\n\nMiddle.\n\nEnd.', { made: true });
      const [a, b] = [d.window(), d.window()];
      d.state.online = false;
      a.type((text) => text.replace('Top.', 'Top, by A.'));
      await a.save();
      const hear = b.deaf();
      d.send();
      b.type((text) => text.replace('End.', 'End, by B.'));
      d.state.online = online;
      await b.save();
      return { d, a, b, hear };
    };
    const both = 'Top, by A.\n\nMiddle.\n\nEnd, by B.';

    it.each([true, false])('is a conflict that merges both, heard first: %s', async (first) => {
      const { d, a, b, hear } = await typed();
      expect([b.status(), d.state.entry]).toEqual(['conflict', null]);
      if (first) {
        hear();
        await turns();
        expect(b.status()).toBe('conflict');
      }
      await b.mergeNow();
      if (!first) hear();
      await turns();
      expect([b.status(), b.text(), b.asked]).toEqual(['saved', both, false]);
      d.state.online = true;
      d.send();
      await turns();
      expect(d.text()).toBe(both);
      expect(a.status()).toBe('saved');
      // Settled: what it types next goes on from there.
      b.type(add('More.'));
      await b.save();
      expect([b.status(), d.text()]).toEqual(['saved', `${both}\n\nMore.`]);
    });

    it('goes over it only where the person chose that', async () => {
      const { d, b, hear } = await typed();
      await b.mine();
      hear();
      await turns();
      d.state.online = true;
      d.send();
      expect([b.status(), d.text()]).toEqual(['saved', 'Top.\n\nMiddle.\n\nEnd, by B.']);
    });

    it('is saved as ever by the window whose text it was made with', async () => {
      const d = device('Top.', { made: true });
      const a = d.window();
      d.state.online = false;
      a.type(add('One.'));
      await a.save();
      const hear = a.deaf();
      d.send();
      a.type(add('Two.'));
      d.state.online = online;
      await a.save();
      hear();
      await turns();
      d.state.online = true;
      d.send();
      expect([a.status(), d.text()]).toEqual(['saved', 'Top.\n\nOne.\n\nTwo.']);
    });

    it('is saved by a window that took in, untouched, what it was made with', async () => {
      const d = device('Top.', { made: true });
      const [a, b] = [d.window(), d.window()];
      a.type(add('From A.'));
      d.state.online = false;
      await a.save();
      d.send();
      await turns();
      expect(b.text()).toBe('Top.\n\nFrom A.');
      b.type(add('From B.'));
      d.state.online = online;
      await b.save();
      d.state.online = true;
      d.send();
      expect([b.status(), d.text()]).toEqual(['saved', 'Top.\n\nFrom A.\n\nFrom B.']);
    });
  });

  // It is made without its files first, which go on top of that (#1817).
  it.each([
    { when: 'while its files go up', lands: false },
    { when: 'once they are in', lands: true },
  ])('keeps the files of a page made here, typed into elsewhere $when', async ({ lands }) => {
    const d = device('Top.', { made: true });
    const [a, b] = [d.window(), d.window()];
    a.session.revise((current) => ({ attachments: [...current.attachments, picture] }));
    d.state.online = false;
    await a.save();
    d.state.online = true;
    d.send();
    await turns();
    expect(d.state.entry?.basedOn).toBe(d.state.head);
    if (lands) {
      d.send();
      await turns();
    }
    b.type(add('From B.'));
    await b.save();
    if (b.status() === 'conflict') await b.mergeNow();
    d.send();
    await turns();
    expect(d.state.entry).toBeNull();
    expect(d.drafts.get(d.state.head!)!.payload.attachments).toEqual([picture]);
    expect(d.text()).toBe('Top.\n\nFrom B.');
  });

  it('shows what a page was made with, opened as it waited and made before it listened (#1817)', async () => {
    const d = device('Top.', { made: true });
    const opened = d.state.entry;
    const a = d.window();
    a.type(add('From A.'));
    d.state.online = false;
    await a.save();
    const { at } = d.state.entry!;
    const version = d.state.entry!.version;
    d.send();
    const b = d.window({ opened });
    const revisionId = d.state.head!;
    b.session.sentBefore(
      [
        { kind: 'recorded', revisionId, basedOn: null },
        { kind: 'landed', revisionId, version, at },
      ],
      at,
    );
    await turns();
    expect([b.text(), b.status()]).toEqual(['Top.\n\nFrom A.', 'saved']);
    b.type(add('From B.'));
    d.state.online = true;
    await b.save();
    expect(d.text()).toBe('Top.\n\nFrom A.\n\nFrom B.');
  });

  it('stays saved as it hears late that a draft its merge already holds landed', async () => {
    const d = device('Top.\n\nMiddle.\n\nEnd.');
    const a = d.window();
    d.state.online = false;
    a.type((text) => text.replace('Top.', 'Top, by A.'));
    await a.save();
    const b = d.window();
    a.type((text) => text.replace('Top, by A.', 'Top, by A twice.'));
    await a.save();
    const hear = b.deaf();
    d.send();
    a.type((text) => text.replace('Middle.', 'Middle, by A.'));
    await a.save();
    b.type((text) => text.replace('End.', 'End, by B.'));
    await b.save();
    expect(b.status()).toBe('conflict');
    await b.mergeNow();
    hear();
    await turns();
    expect(b.status()).toBe('saved');
    d.state.online = true;
    d.send();
    await turns();
    expect(b.status()).toBe('saved');
    expect(d.text()).toBe('Top, by A twice.\n\nMiddle, by A.\n\nEnd, by B.');
    expect(b.text()).toBe(d.text());
  });

  it('merges a change on an older draft it never had, though the server removed the drafts before', async () => {
    const d = device('Top.\n\nMiddle.\n\nEnd.');
    for (let n = 0; n < 20; n++) d.elsewhere('Top.\n\nMiddle.\n\nEnd.');
    // What the older draft was on is gone.
    d.removed.add(d.state.head!);
    const a = d.window();
    d.elsewhere('Top.\n\nMiddle.\n\nEnd, elsewhere.');
    const b = d.window();
    d.state.online = false;
    a.type((text) => text.replace('Top.', 'Top, by A.'));
    await a.save();
    b.type((text) => text.replace('Middle.', 'Middle, by B.'));
    await b.save();
    expect(b.status()).toBe('conflict');
    await b.mergeNow();
    expect(b.status()).toBe('saved');
    // Found a step away, never by walking the page's whole history.
    expect(d.walked.length).toBeLessThan(4);
    d.state.online = true;
    d.send();
    expect(d.text()).toBe('Top, by A.\n\nMiddle, by B.\n\nEnd, elsewhere.');
  });

  it('puts its own on top of what landed, and of what the other window typed since, where asked to', async () => {
    const d = device();
    const [a, b] = [d.window(), d.window()];
    d.state.online = false;
    a.type(add('From A.'));
    await a.save();
    b.type(() => 'Only B.');
    d.send();
    await turns();
    a.type(add('And more.'));
    await a.save();
    expect(b.status()).toBe('conflict');
    await b.mine();
    expect(b.status()).toBe('saved');
    d.state.online = true;
    d.send();
    expect(d.text()).toBe('Only B.');
    expect(d.state.entry).toBeNull();
  });

  // Each window types lines of its own, under its own heading, and takes some
  // out again, while the queue sends and is answered and the app goes offline
  // and back, in any order. Once all is settled, as a person would with
  // Merge…, every line typed is there. That holds however late a window hears
  // of the queue, and whatever happens while a merge is open (`late`). Where
  // windows hear at once and a merge is saved as it opens, no line taken out
  // is back either.
  it.each([
    { late: true, what: 'loses no line, however late a window hears and saves its merge' },
    { late: false, what: 'loses no line and brings none back' },
  ])('$what', async ({ late }) => {
    let [conflicts, unasked] = [0, 0];
    for (let seed = 1; seed <= 300; seed++) {
      let random = seed;
      const pick = (below: number) => {
        random = (random * 48271) % 2147483647;
        return random % below;
      };
      // Every third a page made here.
      const d = device('# One\n\nfirst\n\n# Two\n\nsecond\n\n# Three\n\nthird', {
        made: seed % 3 === 0,
        // Half of those with a file, so made in two steps.
        file: seed % 6 === 0,
      });
      const windows = ['# One', '# Two', '# Three'].map((heading, index) => ({
        ...((view) => ({ ...view, view }))(d.window()),
        heading,
        index,
        lines: [] as string[],
        hear: null as (() => void) | null,
        saving: null as (() => Promise<void>) | null,
      }));
      const [there, gone] = [new Set<string>(), new Set<string>()];
      const log: string[] = [];
      let count = 0;
      const settled = (w: (typeof windows)[number]) =>
        w.status() !== 'conflict' || d.state.head === null;
      for (let step = 0; step < 40; step++) {
        const w = windows[pick(3)]!;
        const what = pick(13);
        log.push(`${w.index}:${what}`);
        // While a merge shows, its editor is under it.
        if (what < 3 && !w.saving) {
          const line = `line${count++}`;
          w.lines.push(line);
          there.add(line);
          w.type((text) => text.replace(w.heading, `${w.heading}\n\n${line}`));
        } else if (what === 3 && !w.saving && w.lines.length > 0) {
          const [line] = w.lines.splice(pick(w.lines.length), 1);
          if (w.text().includes(`${line}\n\n`)) {
            there.delete(line!);
            gone.add(line!);
            w.type((text) => text.replace(`${line}\n\n`, ''));
          }
        } else if (what < 6) await w.save();
        else if (what === 6) d.record();
        else if (what === 7) d.answer();
        else if (what === 8) d.state.online = !d.state.online;
        else if (what === 9 && late) {
          if (w.hear) w.hear();
          w.hear = w.hear ? null : w.deaf();
        } else if (what === 12) await w.load();
        else if (!settled(w) && !w.saving) {
          conflicts++;
          w.saving = await w.merge();
          if (late) continue;
          await w.saving();
          w.saving = null;
        } else if (w.saving) {
          const save = w.saving;
          w.saving = null;
          await save();
        }
        await turns();
      }
      d.state.online = true;
      const settledAll = () =>
        !d.state.entry && windows.every((w) => !w.hear && !w.saving && w.status() === 'saved');
      for (let round = 0; round < 10 && !settledAll(); round++) {
        for (const w of windows) {
          w.hear?.();
          w.hear = null;
          await turns();
          await w.saving?.();
          w.saving = null;
          await w.load();
          if (w.status() !== 'conflict') await w.save();
          await turns();
          for (let tries = 0; w.status() === 'conflict' && tries < 5; tries++) {
            await w.mergeNow();
          }
          d.send();
          await turns();
        }
      }
      const asked = windows.some((w) => w.view.asked);
      if (!asked) unasked++;
      const text = d.text()!;
      const told = `seed ${seed}: ${log.join(' ')}\n${text}`;
      for (const line of there) expect(text.split('\n'), told).toContain(line);
      if (seed % 6 === 0) {
        const { attachments } = d.drafts.get(d.state.head!)!.payload;
        expect(attachments, told).toEqual([picture]);
      }
      // Both kept, where a merge asked, may have kept one.
      if (!asked && !late)
        for (const line of gone) expect(text.split('\n'), told).not.toContain(line);
      expect(d.state.entry, told).toBeNull();
      for (const w of windows) expect(w.status(), told).toBe('saved');
    }
    // Enough of each for the checks above to mean something.
    expect(conflicts).toBeGreaterThan(100);
    expect(unasked).toBeGreaterThan(100);
  });
});

describe('the page picked for a link in a change waiting here (#1765)', () => {
  /** A change waiting here whose `[[Twin]]` was picked to open the second page of that title. */
  const picked = async (twin?: PageId) => {
    const d = device('See [[Twin]].', twin && { twin });
    d.state.online = false;
    const a = d.window();
    a.session.chooseLink('twin', twin2);
    await a.save();
    expect(d.state.entry?.picks).toEqual({ twin: twin2 });
    return { d, a };
  };

  it('is shown as its draft opens again, kept by the next save, and sent', async () => {
    const { d, a } = await picked();
    a.session.close();
    const again = d.window();
    expect(again.session.snapshot().links.get('twin')).toBe(twin2);
    again.type(add('More.'));
    await again.save();
    expect(d.state.entry?.picks).toEqual({ twin: twin2 });
    // Once more, as after a reload.
    const reloaded = d.window();
    reloaded.type(add('And more.'));
    await reloaded.save();
    d.state.online = true;
    d.send();
    await turns();
    expect(d.twin()).toBe(twin2);
    // The table holds it now: no later save sends it.
    reloaded.type(add('Online.'));
    await reloaded.save();
    expect(d.twin()).toBe(twin2);
  });

  it('goes once its link was taken out of the text', async () => {
    const { d, a } = await picked();
    a.type(() => 'No link.');
    await a.save();
    const again = d.window();
    again.type(add('More.'));
    await again.save();
    expect(d.state.entry?.picks).toEqual({});
  });

  it('gives way, untouched, to the page another window picked since, once that lands', async () => {
    const { d } = await picked();
    const [b, c] = [d.window(), d.window()];
    b.session.chooseLink('twin', twin3);
    await b.save();
    d.state.online = true;
    d.send();
    await turns();
    expect(c.session.snapshot().links.get('twin')).toBe(twin3);
    c.type(add('From C.'));
    await c.save();
    expect(d.twin()).toBe(twin3);
  });

  for (const lands of [false, true]) {
    const when = lands ? 'landed' : 'waits here';
    it(`gives way in a merge to the page another window picked since, which ${when}`, async () => {
      const { d } = await picked();
      const [b, c] = [d.window(), d.window()];
      b.session.chooseLink('twin', twin3);
      await b.save();
      c.type(add('From C.'));
      if (lands) {
        d.state.online = true;
        d.send();
        await turns();
      }
      await c.save();
      expect(c.status()).toBe('conflict');
      await c.mergeNow();
      d.state.online = true;
      d.send();
      await turns();
      expect(d.text()).toBe('See [[Twin]].\n\nFrom C.');
      expect(d.twin()).toBe(twin3);
    });

    it(`stays in a merge, picked in the window that merges, over another’s, which ${when}`, async () => {
      const { d } = await picked();
      const [b, c] = [d.window(), d.window()];
      b.session.chooseLink('twin', twin1);
      await b.save();
      c.session.chooseLink('twin', twin3);
      if (lands) {
        d.state.online = true;
        d.send();
        await turns();
      }
      await c.save();
      await c.mergeNow();
      d.state.online = true;
      d.send();
      await turns();
      expect(d.twin()).toBe(twin3);
    });
  }

  it('gives way, untouched, to the page the link opened before, picked back in another window', async () => {
    const { d } = await picked(twin1);
    const [b, c] = [d.window(), d.window()];
    b.session.chooseLink('twin', twin1);
    await b.save();
    d.state.online = true;
    d.send();
    await turns();
    expect(c.session.snapshot().links.get('twin')).toBe(twin1);
    c.type(add('From C.'));
    await c.save();
    expect(d.twin()).toBe(twin1);
  });

  it('gives way in a merge to the page the link opened before, picked back and landed', async () => {
    const { d } = await picked(twin1);
    const [b, c] = [d.window(), d.window()];
    b.session.chooseLink('twin', twin1);
    await b.save();
    c.type(add('From C.'));
    d.state.online = true;
    d.send();
    await turns();
    await c.mergeNow();
    expect(d.twin()).toBe(twin1);
  });

  it('gives way in a merge to a page picked since, which the waiting change’s table holds by now', async () => {
    const { d } = await picked();
    const [b, c] = [d.window(), d.window()];
    b.session.chooseLink('twin', twin3);
    await b.save();
    c.type(add('From C.'));
    d.state.online = true;
    d.send();
    await turns();
    d.state.online = false;
    b.type(add('More from B.'));
    await b.save();
    await c.mergeNow();
    d.state.online = true;
    d.send();
    await turns();
    expect(d.text()).toContain('More from B.');
    expect(d.text()).toContain('From C.');
    expect(d.twin()).toBe(twin3);
  });

  /** What landed, and a save on top of it, met as the page's head alone. */
  const savedOn = async (
    d: ReturnType<typeof device>,
    b: ReturnType<ReturnType<typeof device>['window']>,
    c: typeof b,
  ) => {
    d.state.online = true;
    d.send();
    await turns();
    b.type(add('More from B.'));
    await b.save();
    await c.load();
    await c.mergeNow();
    expect(d.text()).toContain('More from B.');
    expect(d.text()).toContain('From C.');
  };

  it('gives way to the page picked back, where the other window saved again once it landed', async () => {
    const { d } = await picked(twin1);
    const [b, c] = [d.window(), d.window()];
    b.session.chooseLink('twin', twin1);
    await b.save();
    c.type(add('From C.'));
    await savedOn(d, b, c);
    expect(d.twin()).toBe(twin1);
  });

  it('stays, picked here, where the other window only carried the earlier pick on', async () => {
    const { d } = await picked(twin1);
    const [b, c] = [d.window(), d.window()];
    b.type(add('From B.'));
    await b.save();
    c.type(add('From C.'));
    c.session.chooseLink('twin', twin3);
    await savedOn(d, b, c);
    expect(d.twin()).toBe(twin3);
  });

  it('stays in a merge with a draft made without it, which only carried the old page on', async () => {
    const { d } = await picked(twin1);
    const c = d.window();
    d.elsewhere('See [[Twin]].\n\nFrom elsewhere.', twin1);
    d.state.online = true;
    d.send();
    await c.load();
    await c.mergeNow();
    d.send();
    await turns();
    expect(d.text()).toContain('From elsewhere.');
    expect(d.twin()).toBe(twin2);
  });

  it('comes along in a merge by a window that opened the draft before it was made', async () => {
    const d = device('See [[Twin]].');
    d.state.online = false;
    const [a, b] = [d.window(), d.window()];
    a.session.chooseLink('twin', twin2);
    await a.save();
    b.type(add('From B.'));
    await b.save();
    expect(b.status()).toBe('conflict');
    await b.mergeNow();
    expect(d.state.entry?.picks).toEqual({ twin: twin2 });
  });

  it('gives way, picked and saved here, to the page another window picked since, once that lands (#1858)', async () => {
    const { d, a } = await picked();
    const b = d.window();
    b.session.chooseLink('twin', twin3);
    await b.save();
    d.state.online = true;
    d.send();
    await turns();
    expect(a.session.snapshot().links.get('twin')).toBe(twin3);
    a.type(add('From A.'));
    await a.save();
    expect(d.twin()).toBe(twin3);
  });

  for (const lands of [false, true]) {
    it(`gives way in a merge, picked and saved here before, to one picked since, which ${lands ? 'landed' : 'waits here'} (#1858)`, async () => {
      const { d, a } = await picked();
      const b = d.window();
      b.session.chooseLink('twin', twin3);
      await b.save();
      a.type(add('From A.'));
      if (lands) {
        d.state.online = true;
        d.send();
        await turns();
      }
      await a.save();
      expect(a.status()).toBe('conflict');
      await a.mergeNow();
      d.state.online = true;
      d.send();
      await turns();
      expect(d.text()).toBe('See [[Twin]].\n\nFrom A.');
      expect(d.twin()).toBe(twin3);
    });
  }

  it('stays in a second merge, picked back since the first to the page the link opened before (#1858)', async () => {
    const d = device('See [[Twin]].', { twin: twin1 });
    const [b, c] = [d.window(), d.window()];
    b.session.chooseLink('twin', twin2);
    await b.save();
    d.state.online = false;
    c.type(add('From C.'));
    await c.save();
    b.type(add('From B.'));
    await b.save();
    const save = await b.merge();
    // While B's merge is open, C's change is refused, and C merges with what B saved.
    d.state.online = true;
    d.send();
    d.state.online = false;
    await c.load();
    await c.mergeNow();
    await save();
    expect(b.status()).toBe('conflict');
    b.session.chooseLink('twin', twin1);
    await b.mergeNow();
    d.state.online = true;
    d.send();
    await turns();
    expect(d.text()).toContain('From B.');
    expect(d.text()).toContain('From C.');
    expect(d.twin()).toBe(twin1);
  });

  it('stays in a merge, picked and saved here on the draft before the one another window’s landed as (#1858)', async () => {
    const d = device('See [[Twin]].', { twin: twin1 });
    const [a, b] = [d.window(), d.window()];
    d.state.online = false;
    b.session.chooseLink('twin', twin2);
    await b.save();
    // It lands, and this window, which hasn't heard, picks another page offline.
    const hear = a.deaf();
    d.state.online = true;
    d.send();
    d.state.online = false;
    a.session.chooseLink('twin', twin3);
    a.type(add('From A.'));
    await a.save();
    expect(d.state.entry?.picks).toEqual({ twin: twin3 });
    hear();
    await turns();
    expect(a.status()).toBe('conflict');
    await a.mergeNow();
    d.state.online = true;
    d.send();
    await turns();
    expect(d.text()).toContain('From A.');
    expect(d.twin()).toBe(twin3);
  });

  it('stays in a merge where it is saved, and the other window only carried the old page on (#1852)', async () => {
    const d = device('See [[Twin]].', { twin: twin1 });
    const [b, c] = [d.window(), d.window()];
    b.session.chooseLink('twin', twin2);
    await b.save();
    expect(d.twin()).toBe(twin2);
    d.state.online = false;
    c.type(add('From C.'));
    await c.save();
    b.type(add('From B.'));
    await b.save();
    expect(b.status()).toBe('conflict');
    await b.mergeNow();
    d.state.online = true;
    d.send();
    await turns();
    expect(d.text()).toContain('From B.');
    expect(d.text()).toContain('From C.');
    expect(d.twin()).toBe(twin2);
  });

  it('gives way in a second merge to a page picked in the other window since the first (#1852)', async () => {
    const d = device('See [[Twin]].', { twin: twin1 });
    const [b, c] = [d.window(), d.window()];
    b.session.chooseLink('twin', twin2);
    await b.save();
    d.state.online = false;
    c.type(add('From C.'));
    await c.save();
    b.type(add('From B.'));
    await b.save();
    const save = await b.merge();
    // C's change is refused, C merges, and picks another page, all while B's merge is open.
    d.state.online = true;
    d.send();
    await c.load();
    await c.mergeNow();
    expect(c.session.snapshot().links.get('twin')).toBe(twin2);
    d.state.online = false;
    c.session.chooseLink('twin', twin3);
    await c.save();
    await save();
    expect(b.status()).toBe('conflict');
    await b.mergeNow();
    d.state.online = true;
    d.send();
    await turns();
    expect(d.text()).toContain('From B.');
    expect(d.twin()).toBe(twin3);
  });

  for (const again of [false, true]) {
    it(`never goes back in a merge to the page before both picks, ${again ? 'picked again' : 'as saved'} here (#1852)`, async () => {
      const d = device('See [[Twin]].', { twin: twin1 });
      const [b, c] = [d.window(), d.window()];
      d.state.online = false;
      c.session.chooseLink('twin', twin3);
      await c.save();
      d.state.online = true;
      // It lands, which C can't open yet: its table stays behind, the pick beside it.
      c.offline();
      d.send();
      await turns();
      expect(b.session.snapshot().links.get('twin')).toBe(twin3);
      b.session.chooseLink('twin', twin2);
      await b.save();
      d.state.online = false;
      c.type(add('From C.'));
      await c.save();
      b.type(add('From B.'));
      if (again) b.session.chooseLink('twin', twin3);
      await b.save();
      await b.mergeNow();
      d.state.online = true;
      d.send();
      await turns();
      expect(d.text()).toContain('From C.');
      expect(d.twin()).toBe(again ? twin3 : twin2);
    });
  }

  it('gives way in a merge to a page a landing chose by itself, which its own table is behind (#1852)', async () => {
    const d = device('See [[Twin]].', { twin: twin1 });
    const a = d.window();
    d.state.online = false;
    a.type(add('From A.'));
    await a.save();
    // As it lands, the only page of that title now is another, which its table says.
    d.record();
    d.state.entry!.picks = { twin: twin2 };
    d.answer();
    await turns();
    d.state.online = true;
    d.elsewhere(`${d.text()}\n\nFrom elsewhere.`, twin2);
    a.type(add('More from A.'));
    await a.load();
    expect(a.status()).toBe('conflict');
    await a.mergeNow();
    expect(d.text()).toContain('From elsewhere.');
    expect(d.text()).toContain('More from A.');
    expect(d.twin()).toBe(twin2);
  });

  // In any order, the last pick made is the one sent. Seed 108 finds the
  // merge that takes an entry the other side only carried on (#1852).
  for (const twin of [undefined, twin1]) {
    for (const picker of ['b', 'c'] as const) {
      const saved = twin ? 'opened another page' : 'opened none';
      it(`is the last one made in window ${picker}, in random orders, where the link ${saved}`, async () => {
        for (let seed = 1; seed <= 120; seed++) {
          let random = seed;
          const pick = (below: number) => {
            random = (random * 48271) % 2147483647;
            return random % below;
          };
          pick(2);
          pick(2);
          const { d, a } = await picked(twin);
          a.session.close();
          const windows = { b: d.window(), c: d.window() };
          const { b, c } = windows;
          const save = async (window: typeof b) => {
            await window.save();
            if (window.status() === 'conflict') await window.mergeNow();
          };
          const send = async () => {
            d.state.online = true;
            d.send();
            await turns();
          };
          let last = twin2;
          let picks = 0;
          const log: string[] = [];
          for (let step = 0; step < 10; step++) {
            const next = pick(10);
            if (next <= 1 && picks < 2) {
              picks++;
              last = [twin1, twin2, twin3][pick(3)]!;
              const saves = pick(2) === 1;
              log.push(`${picker} picks ${last}${saves ? ', saved' : ''}`);
              windows[picker].session.chooseLink('twin', last);
              if (saves) await save(windows[picker]);
            } else if (next <= 3) {
              log.push('b types, saved');
              b.type(add(`B${step}.`));
              await save(b);
            } else if (next <= 5) {
              const saves = pick(3) === 0;
              log.push(`c types${saves ? ', saved' : ''}`);
              c.type(add(`C${step}.`));
              if (saves) await save(c);
            } else if (next <= 7) {
              log.push('sent');
              await send();
            } else if (next === 8) {
              log.push('offline');
              d.state.online = false;
            } else if (d.state.online) {
              log.push('heads load');
              await b.load();
              await c.load();
            }
          }
          for (let round = 0; round < 4; round++) {
            await send();
            for (const window of [b, c]) {
              await window.load();
              await save(window);
            }
          }
          await send();
          expect(d.twin(), `seed ${seed}: ${log.join('; ')}`).toBe(last);
        }
      });
    }
  }
});
