import {
  LINKS_NAMESPACE,
  linksInUse,
  linkTableOf,
  newPayload,
  OWNER_REGION,
  PageId,
  PageTooLarge,
  pageMerge,
  placedWikilinks,
  RevisionId,
  SpaceId,
  ShareId,
  type Region,
  type AttachmentRef,
  type pageOperations,
  type PagePayload,
} from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { describe, expect, it, vi } from 'vite-plus/test';
import { DraftSession, type DraftPorts } from '../src/page/draft-session.ts';
import type { EditorSurfaceHandle } from '../src/page/editor/surface.ts';

type SaveInput = Parameters<DraftPorts['saveDraft']>[0];

/** A surface holding text the way an editor does; `typed` is an edit it hasn't reported yet. */
class FakeSurface implements EditorSurfaceHandle {
  text: string;
  replaced: string[] = [];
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

function opened(markdown = 'Start.', table?: Record<string, string>) {
  return newPayload({
    title: 'Notes',
    markdown,
    extensions: {
      other: { kept: true },
      ...(table
        ? {
            [LINKS_NAMESPACE]: {
              format: 1,
              links: Object.entries(table).map(([key, pageId]) => ({ key, pageId })),
            },
          }
        : {}),
    },
  });
}

/**
 * A session over a fake surface and fake ports. Each save is answered by
 * `answer` (by default stored as sent), once `hold` lets it go.
 */
function session(
  payload: PagePayload = opened(),
  answer: (input: SaveInput) => PagePayload | Promise<PagePayload> = (input) => input.payload,
  region: Region = OWNER_REGION,
  readLinks: DraftPorts['readLinks'] = async (markdown) => placedWikilinks(markdown),
) {
  const surface = new FakeSurface(payload.markdown);
  const saves: SaveInput[] = [];
  let epoch = 0;
  let afterSave = () => {};
  // The pages a link in the draft may name: any but one in another share.
  const linkTargets: ReadonlySet<PageId> = new Set(
    ['p-home', 'p-work', 'p-plan'].map((id) => PageId.parse(id)),
  );
  const ports: DraftPorts = {
    async saveDraft(input) {
      saves.push(input);
      const written = await answer(input);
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
      return {
        id: `a-${file.name}`,
        name: file.name,
        mediaType: file.mediaType,
        size: file.bytes.length,
      } as AttachmentRef;
    },
    draftHead: async () => RevisionId.parse('r-theirs-latest'),
    generation: () => 0,
    epoch: () => epoch,
    tree: () => undefined,
    linkTargets: () => linkTargets,
    saved: async () => afterSave(),
    overtaken: () => undefined,
    readLinks,
  };
  const draft = new DraftSession(
    { base: RevisionId.parse('r0'), payload, region },
    ports,
    { current: surface },
    { quietMs: 60_000, atMostMs: 60_000 },
  );
  return {
    draft,
    ports,
    surface,
    saves,
    lock: () => (epoch += 1),
    /** Run `then` as each save finishes, after the session has read the surface. */
    afterSave: (then: () => void) => (afterSave = then),
  };
}

/** What the surface reports as the person types. */
const type = (s: ReturnType<typeof session>, text: string) => {
  s.surface.text = text;
  s.draft.edit(text);
};

describe('a draft session', () => {
  it('saves what the surface reports, each save based on the last, in its region', async () => {
    const s = session();
    type(s, 'One.');
    await s.draft.flush();
    type(s, 'Two.');
    await s.draft.flush();
    expect(s.saves.map((save) => [save.basedOn, save.payload.markdown])).toEqual([
      ['r0', 'One.'],
      ['r1', 'Two.'],
    ]);
    expect(s.saves[1]?.basedOnRegion).toEqual(OWNER_REGION);
    expect(s.draft.snapshot().status).toBe('saved');
  });

  it('reads the surface before saving for good, for an edit it hasn’t reported yet', async () => {
    const s = session();
    s.surface.text = 'Typed, not yet reported.';
    await s.draft.saveOrThrow();
    expect(s.saves.map((save) => save.payload.markdown)).toEqual(['Typed, not yet reported.']);
  });

  it('shows an edit the surface hasn’t reported yet as unsaved, until it saves', async () => {
    const s = session();
    s.surface.text = 'Typed.';
    s.draft.editing();
    expect(s.draft.snapshot().status).toBe('pending');
    await s.draft.flush();
    expect(s.draft.snapshot().status).toBe('saved');
    // Reported after it was saved, it's no change.
    s.draft.edit('Typed.');
    expect(s.draft.snapshot().status).toBe('saved');
    expect(s.saves.map((save) => save.payload.markdown)).toEqual(['Typed.']);
  });

  it('shows an edit typed as a save finishes as unsaved, with nothing else to save', async () => {
    const s = session();
    type(s, 'Saved.');
    s.afterSave(() => {
      s.surface.text = 'Saved, and typed.';
      s.draft.editing();
    });
    await s.draft.flushSaves();
    expect(s.draft.snapshot().status).toBe('pending');
    expect(s.draft.hasUnsaved()).toBe(true);
    s.afterSave(() => {});
    type(s, 'Saved, and typed.');
    await s.draft.flush();
    expect(s.draft.snapshot().status).toBe('saved');
    expect(s.saves.map((save) => save.payload.markdown)).toEqual(['Saved.', 'Saved, and typed.']);
  });

  it('carries extensions over, and saves a change made from outside the surface', async () => {
    const s = session(opened('[[Plan]]', { plan: 'p-plan' }));
    s.surface.text = '[[Plan]], typed.';
    s.draft.revise((current) => {
      // The draft as it is now, an edit not yet reported included.
      expect(current.markdown).toBe('[[Plan]], typed.');
      return { extensions: { 'wikistow.cover': { format: 1, emoji: '🌱' } } };
    });
    await s.draft.flush();
    expect(s.saves[0]?.payload.markdown).toBe('[[Plan]], typed.');
    expect(s.saves[0]?.payload.extensions).toEqual({
      other: { kept: true },
      [LINKS_NAMESPACE]: { format: 1, links: [{ key: 'plan', pageId: 'p-plan' }] },
      'wikistow.cover': { format: 1, emoji: '🌱' },
    });
  });

  it('works out the first save’s table for the region the draft was opened in', async () => {
    const share: Region = {
      kind: 'share',
      spaceId: SpaceId.parse('s-1'),
      shareId: ShareId.parse('sh-1'),
    };
    const s = session(opened('[[Plan]]', { plan: 'p-plan', old: 'p-old' }), undefined, share);
    type(s, '[[Plan]] again');
    await s.draft.flush();
    expect(s.saves[0]?.tableRegion).toEqual(share);
    // An old key no link uses any more isn't carried.
    expect(s.saves[0]?.payload.extensions[LINKS_NAMESPACE]).toEqual({
      format: 1,
      links: [{ key: 'plan', pageId: 'p-plan' }],
    });
    // The save's own region from then on.
    type(s, '[[Plan]] once more');
    await s.draft.flush();
    expect(s.saves[1]?.tableRegion).toEqual(OWNER_REGION);
  });

  it('keeps the table as opened when its links can’t be read in time', async () => {
    const table = { plan: 'p-plan', old: 'p-old' };
    const s = session(opened('[[Plan]]', table), undefined, OWNER_REGION, async () => {
      throw new Error('Reading the Markdown took too long');
    });
    type(s, '[[Plan]] again');
    await s.draft.flush();
    expect(s.saves[0]?.payload.extensions[LINKS_NAMESPACE]).toEqual(
      opened('[[Plan]]', table).extensions[LINKS_NAMESPACE],
    );
  });

  it('saves typing done while its first save works out the table once, in that save (#661)', async () => {
    let release = () => {};
    const reading = new Promise<void>((resolve) => (release = resolve));
    let reached = () => {};
    const waits = new Promise<void>((resolve) => (reached = resolve));
    const s = session(
      opened('[[Plan]]', { plan: 'p-plan' }),
      undefined,
      OWNER_REGION,
      async (md) => {
        reached();
        await reading;
        return placedWikilinks(md);
      },
    );
    type(s, '[[Plan]] one');
    const flushed = s.draft.flush();
    // The save waits on reading the links.
    await waits;
    type(s, '[[Plan]] one two');
    expect(s.draft.hasUnsaved()).toBe(true);
    release();
    await flushed;
    await s.draft.flush();
    expect(s.saves.map((save) => save.payload.markdown)).toEqual(['[[Plan]] one two']);
    expect(s.draft.hasUnsaved()).toBe(false);
    expect(s.draft.snapshot().status).toBe('saved');
  });

  it('saves once on top of a newer draft heard of while its first save waited (#661)', async () => {
    let release = () => {};
    const reading = new Promise<void>((resolve) => (release = resolve));
    let reached = () => {};
    const waits = new Promise<void>((resolve) => (reached = resolve));
    const s = session(
      opened('[[Plan]]', { plan: 'p-plan' }),
      undefined,
      OWNER_REGION,
      async (md) => {
        reached();
        await reading;
        return placedWikilinks(md);
      },
    );
    type(s, '[[Plan]] one');
    const flushed = s.draft.flush();
    // The save waits on reading the links.
    await waits;
    s.draft.noticeHead(RevisionId.parse('r-other'));
    expect(s.draft.snapshot().status).toBe('conflict');
    const onTop = s.draft.saveMineOnTop();
    // Not saved until it sends.
    expect(s.draft.snapshot().status).not.toBe('saved');
    expect(s.draft.savedRevision()).toBeNull();
    release();
    await Promise.all([flushed, onTop]);
    expect(s.saves.map((save) => [save.basedOn, save.payload.markdown])).toEqual([
      ['r-other', '[[Plan]] one'],
    ]);
    expect(s.draft.snapshot().status).toBe('saved');
  });

  describe('a save that renames a link', () => {
    const rename = (input: SaveInput) => ({
      ...input.payload,
      markdown: input.payload.markdown.replace('[[Plan]]', '[[Roadmap]]'),
    });

    it('leaves the text alone when the person typed on during the save, and renames it next time', async () => {
      let release = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      const s = session(opened('See [[Plan]].'), async (input) => {
        await held;
        return rename(input);
      });
      // Opened, its table cut to its links, so the first save starts at once.
      s.draft.open();
      // A turn, not a wait for time: the cut runs on promises and shows nothing.
      await new Promise((resolve) => setTimeout(resolve));
      type(s, 'See [[Plan]] now.');
      const saving = s.draft.flushSaves();
      type(s, 'See [[Plan]] now, and more.');
      release();
      await saving;
      // The rewrite of the first save was never shown; the second save
      // builds on the text typed, and its rewrite is.
      expect(s.saves.map((save) => save.payload.markdown)).toEqual([
        'See [[Plan]] now.',
        'See [[Plan]] now, and more.',
      ]);
      expect(s.surface.replaced).toEqual(['See [[Roadmap]] now, and more.']);
    });
  });

  describe('someone else saving', () => {
    it('is not its own saves, and is a conflict for anyone else’s', async () => {
      const s = session();
      type(s, 'Mine.');
      await s.draft.flush();
      s.draft.noticeHead(RevisionId.parse('r1'));
      expect(s.draft.snapshot().status).toBe('saved');
      s.draft.noticeHead(RevisionId.parse('r-theirs'));
      expect(s.draft.snapshot().status).toBe('conflict');
      type(s, 'Mine, typed after.');
      await s.draft.flush();
      expect(s.saves).toHaveLength(1);
      // The edit is held back by the conflict, so that is what leaving names.
      await expect(s.draft.saveOrThrow()).rejects.toThrow(
        'Someone else changed this draft. Choose which to keep first.',
      );
    });

    it('is not a draft known to be older than the one its saves go on, and is any other (#1844)', async () => {
      const s = session();
      // What the device kept is from before the draft this view opened on.
      const kept = RevisionId.parse('r-kept');
      const asked: [RevisionId, RevisionId][] = [];
      let older = true;
      s.ports.isOlder = (head, base) => {
        asked.push([head, base]);
        return older && head === kept;
      };
      s.draft.noticeHead(kept);
      type(s, 'Mine.');
      await s.draft.flush();
      s.draft.noticeHead(kept);
      expect(s.draft.snapshot().status).toBe('saved');
      // Against the draft its next save goes on, as that moves on.
      expect(asked).toEqual([
        [kept, 'r0'],
        [kept, 'r1'],
      ]);
      // Someone else's draft heard of meanwhile: the same head counts again.
      older = false;
      s.draft.noticeHead(kept);
      expect(s.draft.snapshot().status).toBe('conflict');
    });

    it('is a draft saved elsewhere, whatever was older before it (#1844)', () => {
      const s = session();
      s.ports.isOlder = (head) => head === 'r-kept';
      s.draft.noticeHead(RevisionId.parse('r-kept'));
      expect(s.draft.snapshot().status).toBe('saved');
      s.draft.noticeHead(RevisionId.parse('r-theirs'));
      expect(s.draft.snapshot().status).toBe('conflict');
    });

    for (const [who, hears] of [
      ['this tab', true],
      ['another tab', false],
    ] as const) {
      it(`is told once the change waiting here came back refused, sent by ${who}, the page not loaded since (#1844)`, async () => {
        const s = session();
        const kept = RevisionId.parse('r-kept');
        let older = true;
        let failure: { kind: 'conflict' } | null = null;
        s.ports.isOlder = () => older;
        s.ports.entryNow = async () => ({ failure }) as never;
        s.draft.open();
        s.draft.noticeHead(kept);
        // Any other change to the queue, as a save into it, is no news.
        s.draft.queueChanged();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(s.draft.snapshot().status).toBe('saved');
        // Its own request named theirs; another tab's says only that it stopped.
        if (hears) older = false;
        else failure = { kind: 'conflict' };
        s.draft.queueChanged();
        await vi.waitFor(() => expect(s.draft.snapshot().status).toBe('conflict'));
      });
    }

    for (const meanwhile of ['typed on', 'saving'] as const) {
      it(`is told once its change came back refused to another tab, ${meanwhile} as that was looked at (#1844)`, async () => {
        const answers: (() => void)[] = [];
        let release = () => {};
        const s = session(opened(), async (input) => {
          await new Promise<void>((resolve) => (release = resolve));
          return input.payload;
        });
        const kept = RevisionId.parse('r-kept');
        s.ports.isOlder = () => true;
        s.ports.entryNow = () =>
          new Promise((resolve) =>
            answers.push(() => resolve({ failure: { kind: 'conflict' } } as never)),
          );
        // As the draft view does: the head is noticed again as the status changes.
        let { status } = s.draft.snapshot();
        s.draft.subscribe(() => {
          if (s.draft.snapshot().status === status) return;
          ({ status } = s.draft.snapshot());
          queueMicrotask(() => s.draft.noticeHead(kept));
        });
        s.draft.open();
        s.draft.noticeHead(kept);
        if (meanwhile === 'saving') type(s, 'Mine.');
        const flushed = meanwhile === 'saving' ? s.draft.flush() : null;
        s.draft.queueChanged();
        if (meanwhile === 'typed on') type(s, 'Mine.');
        await vi.waitFor(() => expect(answers.length).toBeGreaterThan(0));
        for (const answer of answers.splice(0)) answer();
        await new Promise((resolve) => setTimeout(resolve, 0));
        release();
        await flushed;
        await new Promise((resolve) => setTimeout(resolve, 0));
        for (const answer of answers.splice(0)) answer();
        await vi.waitFor(() => expect(s.draft.snapshot().status).toBe('conflict'));
      });
    }

    it('is not a try the queue recorded while it holds it, and is a conflict once it doesn’t (#1155)', async () => {
      const s = session();
      const recorded = RevisionId.parse('r-queued');
      let holds = true;
      const asked: RevisionId[] = [];
      s.ports.queueHolds = async (revisionId) => {
        asked.push(revisionId);
        return holds;
      };
      s.ports.serverHead = async () => recorded;
      s.draft.own(recorded);
      s.draft.open();
      s.draft.noticeHead(recorded);
      await vi.waitFor(() => expect(asked).toHaveLength(1));
      await Promise.resolve();
      expect(s.draft.snapshot().status).not.toBe('conflict');
      // Discarded while it went, another change waiting in its place: it
      // lands as anyone else's save.
      holds = false;
      s.draft.noticeHead(recorded);
      await vi.waitFor(() => expect(s.draft.snapshot().status).toBe('conflict'));
      expect(asked).toEqual([recorded, recorded]);
    });

    it('takes no queue’s answer about a head another was noticed after (#1155)', async () => {
      const s = session();
      const recorded = RevisionId.parse('r-queued');
      let answer = (_held: boolean) => {};
      s.ports.queueHolds = () =>
        new Promise<boolean>((resolve) => {
          answer = resolve;
        });
      s.draft.own(recorded);
      s.draft.open();
      s.draft.noticeHead(recorded);
      s.draft.noticeHead(RevisionId.parse('r-theirs'));
      expect(s.draft.snapshot().status).toBe('conflict');
      answer(false);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect((await s.draft.mergeVersions())?.theirs).toBe('r-theirs');
    });

    it('is no conflict at a try the queue holds no more once the server has moved past it (#1155)', async () => {
      const s = session();
      const first = RevisionId.parse('r-publish-draft');
      const change = RevisionId.parse('r-change');
      const asked: RevisionId[] = [];
      s.ports.queueHolds = async (revisionId) => {
        asked.push(revisionId);
        return false;
      };
      s.ports.serverHead = async () => change;
      s.draft.own(first);
      s.draft.own(change);
      s.draft.open();
      // The change went on top of the publish's draft and landed; the page
      // loaded before that still names the publish's draft.
      s.draft.landed(change);
      s.draft.noticeHead(first);
      await vi.waitFor(() => expect(asked).toEqual([first]));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(s.draft.snapshot().status).not.toBe('conflict');
      // A later landing makes no earlier try its own: one the queue holds
      // no more, and the server's head, is a conflict.
      s.ports.serverHead = async () => first;
      s.draft.noticeHead(first);
      await vi.waitFor(() => expect(s.draft.snapshot().status).toBe('conflict'));
    });

    it('judges the head again as the queue changes, though the head is the same (#1155)', async () => {
      const s = session();
      const recorded = RevisionId.parse('r-queued');
      let holds = true;
      s.ports.queueHolds = async () => holds;
      s.ports.serverHead = async () => recorded;
      s.draft.own(recorded);
      s.draft.open();
      s.draft.noticeHead(recorded);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(s.draft.snapshot().status).not.toBe('conflict');
      // Another window queues a change on the old base in its place.
      holds = false;
      s.draft.queueChanged();
      await vi.waitFor(() => expect(s.draft.snapshot().status).toBe('conflict'));
    });

    it('confirms a forgotten try with the server only, waiting while it can’t be asked (#1155)', async () => {
      const s = session();
      const recorded = RevisionId.parse('r-queued');
      let draftHeads = 0;
      s.ports.draftHead = async () => {
        draftHeads += 1;
        return recorded;
      };
      let reachable = false;
      s.ports.serverHead = async () => {
        if (!reachable) throw new Error('Offline');
        return recorded;
      };
      s.ports.queueHolds = async () => false;
      s.draft.own(recorded);
      s.draft.open();
      s.draft.noticeHead(recorded);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(s.draft.snapshot().status).not.toBe('conflict');
      // Back online, the queue sends and changes: judged again, from the server.
      reachable = true;
      s.draft.queueChanged();
      await vi.waitFor(() => expect(s.draft.snapshot().status).toBe('conflict'));
      // The waiting change's base or a kept copy (`draftHead`) is never asked.
      expect(draftHeads).toBe(0);
    });

    it('counts a try the queue recorded as its own where it can’t ask the queue', async () => {
      const s = session();
      const recorded = RevisionId.parse('r-queued');
      s.draft.own(recorded);
      s.draft.noticeHead(recorded);
      expect(s.draft.snapshot().status).not.toBe('conflict');
      s.ports.queueHolds = async () => {
        throw new Error('Not now');
      };
      s.draft.noticeHead(recorded);
      await Promise.resolve();
      await Promise.resolve();
      expect(s.draft.snapshot().status).not.toBe('conflict');
    });

    it('stops at a stale head found by a save, keeping the edit', async () => {
      const s = session(opened(), () => {
        throw new ApiError(409, 'stale-head', 'Someone else saved');
      });
      type(s, 'Mine.');
      await s.draft.flush();
      expect(s.draft.snapshot().status).toBe('conflict');
      expect(s.draft.hasUnsaved()).toBe(true);
      await expect(s.draft.saveOrThrow()).rejects.toThrow('Choose which to keep first.');
    });
  });

  // What the queue said between reading what the view opens on and its listening.
  describe('what this device sent as the view opened (#1235)', () => {
    const R0 = RevisionId.parse('r0');
    const sent = RevisionId.parse('r-sent');
    const recorded = (revisionId: RevisionId, basedOn: RevisionId) =>
      ({ kind: 'recorded', revisionId, basedOn }) as const;
    const landed = (revisionId: RevisionId, version: number, at = 1) =>
      ({ kind: 'landed', revisionId, version, at }) as const;
    const turns = () => new Promise((resolve) => setTimeout(resolve, 0));

    /** A view that shows the page's change at `shown`, or, with none, the draft before it. */
    function opening(shown: number | null, text = 'As it landed.') {
      const s = session();
      s.ports.showed = ({ version }) => (shown !== null && version <= shown ? 'held' : 'none');
      s.ports.landedDraft = async () => ({ payload: opened(text), region: OWNER_REGION });
      return s;
    }

    it('goes on from its own change that landed before it listened', async () => {
      const s = opening(5);
      s.draft.sentBefore([recorded(sent, R0), landed(sent, 5)], 1);
      s.draft.open();
      s.draft.noticeHead(sent);
      type(s, 'Start. More.');
      await s.draft.flush();
      expect(s.draft.snapshot().status).toBe('saved');
      expect(s.saves.map((save) => save.basedOn)).toEqual([sent]);
    });

    it('shows a change that landed after the draft it opened on was read', async () => {
      const s = opening(null);
      s.draft.sentBefore([recorded(sent, R0), landed(sent, 5)], null);
      s.draft.open();
      s.draft.noticeHead(sent);
      await vi.waitFor(() => expect(s.surface.text).toBe('As it landed.'));
      expect(s.draft.snapshot()).toMatchObject({ status: 'saved', markdown: 'As it landed.' });
      type(s, 'As it landed. More.');
      await s.draft.flush();
      expect(s.saves.map((save) => save.basedOn)).toEqual([sent]);
    });

    it('meets it as a conflict once the person typed over the draft before it', async () => {
      const s = opening(null);
      s.draft.sentBefore([recorded(sent, R0), landed(sent, 5)], null);
      type(s, 'Mine.');
      await vi.waitFor(() => expect(s.draft.snapshot().status).toBe('conflict'));
      expect(await s.draft.mergeVersions()).toMatchObject({ base: R0, theirs: sent });
      expect(s.surface.text).toBe('Mine.');
      expect(s.saves).toEqual([]);
    });

    it('meets it as a conflict where the person’s text was saved here while it was opened', async () => {
      const s = opening(null);
      let open = () => {};
      const opens = new Promise<void>((resolve) => (open = resolve));
      s.ports.landedDraft = async () => {
        await opens;
        return { payload: opened('As it landed.'), region: OWNER_REGION };
      };
      // Into this device's queue: on its base, as typed.
      const save = s.ports.saveDraft.bind(s.ports);
      s.ports.saveDraft = async (input) => ({ ...(await save(input)), revisionId: input.basedOn });
      s.draft.sentBefore([recorded(sent, R0), landed(sent, 5)], null);
      type(s, 'Mine, kept here.');
      await s.draft.flush();
      expect(s.draft.snapshot().status).toBe('saved');
      open();
      await vi.waitFor(() => expect(s.draft.snapshot().status).toBe('conflict'));
      expect(s.surface.text).toBe('Mine, kept here.');
      expect((await s.draft.mergeVersions())?.yours.markdown).toBe('Mine, kept here.');
    });

    it('meets it as a conflict where the person’s text was on its way here as it was heard', async () => {
      const s = opening(null);
      let store = () => {};
      const stored = new Promise<void>((resolve) => (store = resolve));
      const save = s.ports.saveDraft.bind(s.ports);
      s.ports.saveDraft = async (input) => {
        await stored;
        return { ...(await save(input)), revisionId: input.basedOn };
      };
      const landing = Promise.withResolvers<void>();
      s.ports.landedDraft = async () => {
        await landing.promise;
        return { payload: opened('As it landed.'), region: OWNER_REGION };
      };
      type(s, 'Mine, kept here.');
      const saving = s.draft.flush();
      await turns();
      s.draft.sentBefore([recorded(sent, R0), landed(sent, 5)], null);
      store();
      await saving;
      expect(s.draft.snapshot().status).toBe('saved');
      landing.resolve();
      await vi.waitFor(() => expect(s.draft.snapshot().status).toBe('conflict'));
      expect(s.surface.text).toBe('Mine, kept here.');
    });

    it('meets it as a conflict once a save on its way is answered, though it was opened first (#1784)', async () => {
      const s = opening(null);
      const stored = Promise.withResolvers<void>();
      const save = s.ports.saveDraft.bind(s.ports);
      // Into this device's queue: on its base, as typed.
      s.ports.saveDraft = async (input) => {
        await stored.promise;
        return { ...(await save(input)), revisionId: input.basedOn };
      };
      type(s, 'Mine, kept here.');
      const saving = s.draft.flush();
      await turns();
      s.draft.own(sent, R0);
      s.draft.landed(sent, 5, 1);
      await turns();
      expect(s.surface.text).toBe('Mine, kept here.');
      stored.resolve();
      await saving;
      await vi.waitFor(() => expect(s.draft.snapshot().status).toBe('conflict'));
      expect(s.surface.text).toBe('Mine, kept here.');
      expect(await s.draft.mergeVersions()).toMatchObject({ base: R0, theirs: sent });
    });

    it('waits for one being opened as something acts on the page, and goes on with it shown (#1825)', async () => {
      const s = opening(null);
      const opens = Promise.withResolvers<void>();
      s.ports.landedDraft = async () => {
        await opens.promise;
        return { payload: opened('As it landed.'), region: OWNER_REGION };
      };
      s.draft.own(sent, R0);
      s.draft.landed(sent, 5, 1);
      const acted = s.draft.saveOrThrow().then(() => s.surface.text);
      await turns();
      expect(s.draft.snapshot().status).toBe('saved');
      opens.resolve();
      expect(await acted).toBe('As it landed.');
    });

    it('names a conflict at once, though a landing before it is still being opened (#1825)', async () => {
      const s = opening(null);
      s.ports.landedDraft = () => new Promise(() => {});
      s.draft.own(sent, R0);
      s.draft.landed(sent, 5, 1);
      s.draft.noticeHead(RevisionId.parse('r-other'));
      expect(s.draft.snapshot().status).toBe('conflict');
      // Another lands, which the conflict takes in without opening it.
      const last = RevisionId.parse('r-last');
      s.draft.own(last, sent);
      s.draft.landed(last, 9, 2);
      await expect(s.draft.saveOrThrow()).rejects.toThrow('Choose which to keep first.');
    });

    it('says why a save failed before that a landing isn’t shown (#1825)', async () => {
      const s = opening(null);
      const opens = Promise.withResolvers<void>();
      s.ports.landedDraft = async () => {
        await opens.promise;
        return { payload: opened('As it landed.'), region: OWNER_REGION };
      };
      const stored = Promise.withResolvers<void>();
      s.ports.saveDraft = async () => {
        await stored.promise;
        throw new PageTooLarge('payload', 3_000_000, 2_000_000);
      };
      s.draft.own(sent, R0);
      s.draft.landed(sent, 5, 1);
      type(s, 'Far too long.');
      const saving = s.draft.flush();
      await turns();
      opens.resolve();
      await turns();
      stored.resolve();
      await saving;
      expect(s.draft.snapshot().status).toBe('too-large');
      await expect(s.draft.saveOrThrow()).rejects.toThrow('Make it shorter first.');
    });

    it('tries again once for all that landed while it waited (#1825)', async () => {
      const s = opening(null);
      const waits: PromiseWithResolvers<void>[] = [];
      s.ports.landedDraft = async () => {
        waits.push(Promise.withResolvers());
        return { again: waits.at(-1)!.promise };
      };
      let on = R0;
      for (const [index, id] of ['r-one', 'r-two', 'r-three'].entries()) {
        s.draft.own(RevisionId.parse(id), on);
        s.draft.landed(RevisionId.parse(id), 5 + index, 1 + index);
        on = RevisionId.parse(id);
        await turns();
      }
      expect(waits).toHaveLength(3);
      // Those of the first two are over with: only the last one's counts.
      waits[0]!.resolve();
      waits[1]!.resolve();
      await turns();
      expect(waits).toHaveLength(3);
      waits[2]!.resolve();
      await turns();
      expect(waits).toHaveLength(4);
    });

    it('meets it as a conflict where it can’t be opened for good, and tries no more once closed (#1825)', async () => {
      const refused = opening(null);
      refused.ports.landedDraft = async () => null;
      refused.draft.own(sent, R0);
      refused.draft.landed(sent, 5, 1);
      await vi.waitFor(() => expect(refused.draft.snapshot().status).toBe('conflict'));

      const closed = opening(null);
      const again = Promise.withResolvers<void>();
      let tries = 0;
      closed.ports.landedDraft = async () => {
        tries++;
        return { again: again.promise };
      };
      closed.draft.own(sent, R0);
      closed.draft.landed(sent, 5, 1);
      await turns();
      expect(closed.draft.snapshot().status).toBe('saved');
      closed.draft.close();
      again.resolve();
      await turns();
      expect(tries).toBe(1);
    });

    it('shows it in a view whose cover was changed and saved before', async () => {
      const s = opening(null);
      s.draft.revise(() => ({ extensions: { 'wikistow.cover': { format: 1, emoji: '🌱' } } }));
      await s.draft.flush();
      const base = RevisionId.parse('r1');
      s.draft.sentBefore([recorded(sent, base), landed(sent, 5)], null);
      await vi.waitFor(() => expect(s.surface.text).toBe('As it landed.'));
      expect(s.draft.snapshot().status).toBe('saved');
    });

    it('follows a publish’s draft it never heard land to the change that went on top', async () => {
      const last = RevisionId.parse('r-last');
      const s = opening(7);
      s.draft.sentBefore([recorded(sent, R0), recorded(last, sent), landed(last, 7)], 1);
      s.draft.noticeHead(last);
      type(s, 'Start. More.');
      await s.draft.flush();
      expect(s.saves.map((save) => save.basedOn)).toEqual([last]);
    });

    it('takes a try heard of before it opened as its own, though its opening missed it', async () => {
      const s = opening(null);
      s.ports.queueHolds = async () => true;
      s.draft.sentBefore([recorded(sent, R0)], null);
      s.draft.noticeHead(sent);
      await turns();
      expect(s.draft.snapshot().status).not.toBe('conflict');
    });

    it('is still a conflict at another device’s save, on its own base or on top of what landed', async () => {
      const theirs = RevisionId.parse('r-theirs');
      // Landed on a draft this view doesn't build on, long before.
      const s = opening(null);
      s.draft.sentBefore([recorded(sent, RevisionId.parse('r-older')), landed(sent, 5)], null);
      s.draft.noticeHead(theirs);
      expect(s.draft.snapshot().status).toBe('conflict');
      const on = opening(5);
      on.draft.sentBefore([recorded(sent, R0), landed(sent, 5)], 1);
      on.draft.noticeHead(theirs);
      expect(on.draft.snapshot().status).toBe('conflict');
      expect(await on.draft.mergeVersions()).toMatchObject({ base: sent, theirs });
    });

    it('is a conflict where this device’s change landed on another’s save the view never saw', async () => {
      const s = opening(null);
      // Nothing waits any more, which the queue takes as held.
      s.ports.queueHolds = async () => true;
      let head: RevisionId = sent;
      s.ports.serverHead = async () => head;
      s.draft.sentBefore([recorded(sent, RevisionId.parse('r-theirs')), landed(sent, 5)], null);
      // The page as loaded may be older than what the view opened on.
      head = RevisionId.parse('r0');
      s.draft.noticeHead(sent);
      await turns();
      expect(s.draft.snapshot().status).not.toBe('conflict');
      head = sent;
      s.draft.noticeHead(sent);
      await vi.waitFor(() => expect(s.draft.snapshot().status).toBe('conflict'));
    });

    it('is a conflict where the change it opened on was made after another landed, without its text', async () => {
      // As a rename or a tick made on the draft before it, its landing not loaded yet.
      const s = opening(9);
      s.ports.queueHolds = async () => true;
      s.ports.serverHead = async () => sent;
      s.draft.sentBefore([recorded(sent, R0), landed(sent, 5, 1)], 2);
      s.draft.noticeHead(sent);
      await vi.waitFor(() => expect(s.draft.snapshot().status).toBe('conflict'));
      expect(await s.draft.mergeVersions()).toMatchObject({ base: R0, theirs: sent });
    });

    it('asks the server about a landing another replaced before it was opened', async () => {
      const s = opening(null);
      const last = RevisionId.parse('r-last');
      s.ports.queueHolds = async () => true;
      s.ports.serverHead = async () => last;
      s.draft.sentBefore([recorded(sent, R0), landed(sent, 5)], null);
      s.draft.own(last, sent);
      s.draft.landed(last, 6);
      // The page as loaded between the two.
      s.draft.noticeHead(sent);
      await vi.waitFor(() => expect(s.surface.text).toBe('As it landed.'));
      expect(s.draft.snapshot().status).toBe('saved');
    });

    it('takes a change made on top of the one it opened on, both landed before it listened', async () => {
      const last = RevisionId.parse('r-last');
      const s = opening(5);
      s.draft.sentBefore(
        [recorded(sent, R0), landed(sent, 5, 1), recorded(last, sent), landed(last, 9, 2)],
        1,
      );
      s.draft.noticeHead(last);
      await vi.waitFor(() => expect(s.surface.text).toBe('As it landed.'));
      expect(s.draft.snapshot().status).toBe('saved');
    });

    it('takes a change made on top of another window’s version of the one it opened on', async () => {
      const last = RevisionId.parse('r-last');
      const s = opening(5);
      // Saved into by another window before it landed, so it is still being opened.
      s.draft.sentBefore(
        [recorded(sent, R0), landed(sent, 7, 1), recorded(last, sent), landed(last, 9, 2)],
        1,
      );
      s.draft.noticeHead(last);
      await vi.waitFor(() => expect(s.surface.text).toBe('As it landed.'));
      type(s, 'As it landed. More.');
      await s.draft.flush();
      expect(s.saves.map((save) => save.basedOn)).toEqual([last]);
    });

    it('cuts the landed draft’s link table to its links, though the one before is still being read', async () => {
      const reading = Promise.withResolvers<void>();
      const s = session(
        opened('[[Plan]]', { plan: 'p-plan' }),
        undefined,
        OWNER_REGION,
        async (markdown) => {
          if (markdown === '[[Plan]]') await reading.promise;
          return placedWikilinks(markdown);
        },
      );
      s.ports.showed = () => 'none';
      s.ports.landedDraft = async () => ({
        payload: opened('[[Work]]', { work: 'p-work', old: 'p-home' }),
        region: OWNER_REGION,
      });
      s.draft.open();
      s.draft.sentBefore([recorded(sent, R0), landed(sent, 5)], null);
      await vi.waitFor(() => expect(s.surface.text).toBe('[[Work]]'));
      reading.resolve();
      await turns();
      type(s, '[[Work]] more');
      await s.draft.flush();
      expect([...linkTableOf(s.saves[0]!.payload)]).toEqual([['work', 'p-work']]);
    });
  });

  describe('a page picked for an ambiguous link', () => {
    it('is shown, and sent with every save', async () => {
      const s = session(opened('[[Notes]]'));
      expect(s.draft.chooseLink('notes', PageId.parse('p-home'))).toBe(true);
      expect(s.draft.snapshot().links.get('notes')).toBe('p-home');
      await s.draft.flush();
      type(s, '[[Notes]] again');
      await s.draft.flush();
      expect(s.saves.map((save) => save.linkChoices)).toEqual([
        new Map([['notes', 'p-home']]),
        new Map([['notes', 'p-home']]),
      ]);
    });

    it('gives way to the page theirs chose in a merge, and stays over one they only carried on (#1296)', async () => {
      const linked = (links: Record<string, string>) => ({
        ...opened('[[Notes]] and [[Plan]]'),
        extensions: {
          'wikistow.links': {
            format: 1,
            links: Object.entries(links).map(([key, pageId]) => ({ key, pageId })),
          },
        },
      });
      const base = linked({ plan: 'p-plan' });
      const theirs = linked({ plan: 'p-plan', notes: 'p-work' });
      let taken = false;
      const s = session(base, (input) => {
        if (!taken) throw new ApiError(409, 'stale-head', 'Saved elsewhere');
        return input.payload;
      });
      s.draft.chooseLink('notes', PageId.parse('p-home'));
      s.draft.chooseLink('plan', PageId.parse('p-home'));
      await s.draft.flush();
      expect(s.draft.snapshot().status).toBe('conflict');
      const yours = (await s.draft.mergeVersions())!.yours;
      const merged = pageMerge.resolve(pageMerge.mergePayloads(base, yours, theirs), {});
      if (!merged.ok) throw new Error('Overlaps');
      taken = true;
      await s.draft.saveMerged(
        {
          kind: 'draft',
          revisionId: RevisionId.parse('r-theirs'),
          region: OWNER_REGION,
          payload: theirs,
          links: pageMerge.linksChosen(base, theirs),
        },
        merged.payload,
      );
      expect(s.saves.at(-1)?.linkChoices).toEqual(new Map([['plan', 'p-home']]));
      expect(linkTableOf(s.saves.at(-1)!.payload).get('notes')).toBe('p-work');
      expect(s.draft.snapshot().links.get('notes')).toBe('p-work');
    });
  });

  describe('attachments', () => {
    const png = new File([new Uint8Array([1, 2, 3])], 'a [photo].png', { type: 'image/png' });
    const pdf = new File([new Uint8Array([4])], 'plan.pdf', { type: 'application/pdf' });

    it('puts files pasted where the surface says, as images or links', async () => {
      const s = session();
      const placed: string[][] = [];
      void s.draft.attach([png, pdf], (links) => {
        placed.push(links);
        return true;
      });
      expect(s.draft.snapshot().uploading).toBe(true);
      await s.draft.flush();
      expect(placed).toEqual([
        ['![a \\[photo\\].png](attachment:a-a [photo].png)', '[plan.pdf](attachment:a-plan.pdf)'],
      ]);
      expect(s.draft.snapshot().attachments.map((a) => a.id)).toEqual([
        'a-a [photo].png',
        'a-plan.pdf',
      ]);
      expect(s.saves.at(-1)?.payload.attachments).toHaveLength(2);
      expect(s.draft.snapshot().uploading).toBe(false);
    });

    it('adds files after the text when the editor they were dropped in has gone', async () => {
      const s = session(opened('Text.'));
      // The person switched editors while it uploaded.
      void s.draft.attach([pdf], () => false);
      await s.draft.flush();
      expect(s.surface.text).toBe('Text.\n\n[plan.pdf](attachment:a-plan.pdf)');
      expect(s.saves.at(-1)?.payload.markdown).toBe(s.surface.text);
    });

    it('adds nothing once the draft has left the screen or the vault locked', async () => {
      for (const leave of ['close', 'lock'] as const) {
        const s = session();
        const placed: string[][] = [];
        const over = s.draft.attach([pdf], (links) => {
          placed.push(links);
          return true;
        });
        if (leave === 'close') s.draft.close();
        else s.lock();
        // Over, nothing placed, which the editor is told (#1053).
        await expect(over).resolves.toBeUndefined();
        await s.draft.flush();
        expect(placed).toEqual([]);
        expect(s.saves).toEqual([]);
      }
    });
  });
});
