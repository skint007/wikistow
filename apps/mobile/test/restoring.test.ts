import {
  describeDiscard,
  RestoreStopped,
  RestoreUnknown,
  settledRestore,
  type DiscardReads,
} from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { pageRoutes } from '@wikistow/contracts';
import { describe, expect, it } from 'vite-plus/test';
import {
  byOthers,
  ChangedMeanwhile,
  discardChanges,
  discardMessage,
  restoreMessage,
  restoreVersion,
  RestoreWaits,
  type RestoreLibrary,
  type RestoreSteps,
} from '../src/restoring.ts';
import { wordsFor } from '../src/words.ts';

const words = wordsFor('en');
const page = { spaceId: 's1', pageId: 'p1' } as never;
const payload = (markdown: string) => ({
  title: 'Plan',
  markdown,
  attachments: [],
  extensions: {},
});

/**
 * A page published at `p1` from draft `d1`, whose draft went on to `d3`
 * (Sam's) on top of `d2` (mine), on a fake server the test can change.
 */
function server() {
  const state = {
    heads: {
      draftHead: 'd3' as string | null,
      publishedHead: 'p1' as string | null,
      publishedCount: 4,
      draftChanges: true,
      draftRestored: false,
    },
    others: false,
    /** Runs while a restore works out its links and seals its files again, before it is sent. */
    whileSealing: null as (() => void) | null,
    /** Each restore sent: what, on top of what, under which ID. */
    restored: [] as { publishedId: string; basedOn: string | undefined; revisionId: string }[],
    /** How each restore's save ends: answered, or its answer lost, saved or not. */
    answers: [] as ('ok' | 'lost-saved' | 'lost-unsaved')[],
    /** Revision IDs the server has, as `fetchRevisions` finds them. */
    saved: [] as string[],
    resent: 0,
  };
  const drafts: Record<string, { authorId: string; basedOn: string | null; markdown: string }> = {
    d1: { authorId: 'me', basedOn: null, markdown: 'published' },
    d2: { authorId: 'me', basedOn: 'd1', markdown: 'mine' },
    d3: { authorId: 'sam', basedOn: 'd2', markdown: 'sam’s' },
  };
  const reads: DiscardReads = {
    loadPage: (async () => ({ heads: { ...state.heads } })) as never,
    openRevisionOf: (async (_ctx: unknown, _page: unknown, audience: string, id: string) => {
      if (audience === 'published')
        return {
          opened: { kind: 'current', payload: payload('published') },
          record: { basedOn: 'd1' },
        };
      const draft = drafts[id]!;
      return {
        opened: { kind: 'current', payload: payload(draft.markdown) },
        record: { authorId: draft.authorId, authorKeyVersion: 1, basedOn: draft.basedOn },
      };
    }) as never,
  };
  let ids = 0;
  const library: RestoreLibrary = {
    loadPage: reads.loadPage,
    restorePublished: (async (
      _ctx: unknown,
      _page: unknown,
      publishedId: string,
      options: {
        basedOn?: string;
        revisionId: string;
        beforeSend?: () => Promise<void>;
        onSend?: (sent: { restore: unknown; sendAgain: () => Promise<unknown> }) => void;
      },
    ) => {
      const { revisionId } = options;
      state.whileSealing?.();
      await options.beforeSend?.();
      state.restored.push({ publishedId, basedOn: options.basedOn, revisionId });
      const restore = { revisionId };
      options.onSend?.({
        restore,
        sendAgain: async () => {
          state.resent += 1;
          state.saved.push(revisionId);
          return restore;
        },
      });
      const answer = state.answers.shift() ?? 'ok';
      if (answer === 'lost-saved') state.saved.push(revisionId);
      if (answer !== 'ok') throw new ApiError(0, 'network', 'No answer from the server');
      state.saved.push(revisionId);
      return restore;
    }) as never,
    settledRestore,
    RestoreUnknown,
    RestoreStopped,
    newRevisionId: () => `r${++ids}` as never,
    describeDiscard: (ctx, given) => describeDiscard(ctx, given, reads),
    othersInSession: async () => state.others,
    contactName: (_ctx, id) => (id === 'sam' ? 'Sam' : null),
  };
  const ctx = {
    identity: { public: { id: 'me' } },
    trust: {
      requireForOpening: (id: string) => ({
        identity: { kind: id === 'bot' ? 'agent' : 'person' },
      }),
    },
    api: {
      call: async (route: unknown, input: { body: { ids: string[] } }) => {
        if (route !== pageRoutes.fetchRevisions) throw new Error('No answer');
        const found = input.body.ids.filter((id) => state.saved.includes(id));
        return {
          deferred: [],
          revisions: found.map((revisionId) => ({ revision: { record: { revisionId } } })),
        };
      },
    },
  } as never;
  return { state, library, ctx };
}

const steps = (given: Partial<RestoreSteps> & { offline?: boolean } = {}): RestoreSteps => ({
  connection: { check: async () => {}, get: () => ({ online: !given.offline }) },
  live: () => !given.offline,
  waiting: async () => false,
  stillOpen: () => {},
  ...given,
});

describe('describing a discard', () => {
  it('says which version comes back and whose changes go, mine left out', async () => {
    const { library, ctx } = server();
    const told = await library.describeDiscard(ctx, page);
    expect(told).toMatchObject({ draftHead: 'd3', publishedHead: 'p1', version: 4 });
    expect(told?.writers).toEqual({ others: ['sam'], complete: true });
    expect(byOthers(words, told!, (id) => library.contactName(ctx, id))).toBe(
      'This includes changes by Sam.',
    );
  });

  it('names someone the person has no name for as “someone”, an agent as an agent', () => {
    const told = { writers: { others: ['bot', 'x'], complete: false }, agents: new Set(['bot']) };
    expect(byOthers(words, told, () => null)).toBe(
      'This includes changes by an agent and someone.',
    );
    expect(byOthers(words, { ...told, writers: { others: [], complete: true } }, () => null)).toBe(
      null,
    );
  });

  it('finds nothing to discard once a discard left the draft as the publication', async () => {
    const { state, library, ctx } = server();
    state.heads.draftRestored = true;
    expect(await library.describeDiscard(ctx, page)).toBeNull();
  });
});

describe('discarding', () => {
  it('restores the publication on top of the draft described', async () => {
    const { state, library, ctx } = server();
    const told = (await library.describeDiscard(ctx, page))!;
    await discardChanges(ctx, library, page, told, steps(), words);
    expect(state.restored).toEqual([{ publishedId: 'p1', basedOn: 'd3', revisionId: 'r1' }]);
  });

  it('writes nothing when the draft or the publication moved on since it was described', async () => {
    for (const moved of ['draftHead', 'publishedHead'] as const) {
      const { state, library, ctx } = server();
      const told = (await library.describeDiscard(ctx, page))!;
      state.heads[moved] = 'newer';
      await expect(discardChanges(ctx, library, page, told, steps(), words)).rejects.toBeInstanceOf(
        ChangedMeanwhile,
      );
      expect(state.restored).toEqual([]);
    }
  });

  it('writes nothing while anyone else edits the page live', async () => {
    const { state, library, ctx } = server();
    const told = (await library.describeDiscard(ctx, page))!;
    state.others = true;
    const failed = discardChanges(ctx, library, page, told, steps(), words);
    await expect(failed).rejects.toBeInstanceOf(RestoreWaits);
    await expect(failed).rejects.toThrow(words.pageDiscard.othersEditing);
    expect(state.restored).toEqual([]);
  });

  it('writes nothing when anyone joins while it is sealed, before it is sent (#1311)', async () => {
    const { state, library, ctx } = server();
    const told = (await library.describeDiscard(ctx, page))!;
    state.whileSealing = () => (state.others = true);
    await expect(discardChanges(ctx, library, page, told, steps(), words)).rejects.toThrow(
      words.pageDiscard.othersEditing,
    );
    expect(state.restored).toEqual([]);
  });

  it('waits for the connection, and for a change of the page waiting here', async () => {
    const { state, library, ctx } = server();
    const told = (await library.describeDiscard(ctx, page))!;
    await expect(
      discardChanges(ctx, library, page, told, steps({ offline: true }), words),
    ).rejects.toThrow(words.pagePublish.needsConnection);
    await expect(
      discardChanges(ctx, library, page, told, steps({ waiting: async () => true }), words),
    ).rejects.toThrow(words.pagePublish.sendsFirst);
    expect(state.restored).toEqual([]);
  });

  it('stops when the queue can’t be read, never counting it as nothing waiting', async () => {
    const { state, library, ctx } = server();
    const told = (await library.describeDiscard(ctx, page))!;
    const unread = steps({
      waiting: async () => {
        throw new Error('The queue can’t be read now');
      },
    });
    await expect(discardChanges(ctx, library, page, told, unread, words)).rejects.toThrow(
      'can’t be read',
    );
    expect(state.restored).toEqual([]);
  });

  it('says a restore it couldn’t settle may have gone, and a refusal as a change meanwhile', () => {
    const { library } = server();
    expect(discardMessage(words, library, new RestoreUnknown())).toBe(words.pageDiscard.unknown);
    expect(discardMessage(words, library, new ChangedMeanwhile())).toBe(words.pageDiscard.changed);
    expect(discardMessage(words, library, new ApiError(409, 'stale-head', 'x'))).toBe(
      words.pageDiscard.changed,
    );
  });
});

describe('restoring a version from History', () => {
  it('makes it the draft on top of the draft as it is, under its own ID', async () => {
    const { state, library, ctx } = server();
    await restoreVersion(ctx, library, page, 'p0' as never, steps(), words);
    expect(state.restored).toEqual([{ publishedId: 'p0', basedOn: undefined, revisionId: 'r1' }]);
  });

  it('waits for the connection, and for a change of the page waiting here', async () => {
    const { state, library, ctx } = server();
    const offline = restoreVersion(
      ctx,
      library,
      page,
      'p0' as never,
      steps({ offline: true }),
      words,
    );
    await expect(offline).rejects.toThrow(words.pagePublish.needsConnection);
    const waiting = restoreVersion(
      ctx,
      library,
      page,
      'p0' as never,
      steps({ waiting: async () => true }),
      words,
    );
    await expect(waiting).rejects.toThrow(words.pagePublish.sendsFirst);
    expect(state.restored).toEqual([]);
    expect(restoreMessage(words, library, new RestoreWaits('Why'))).toBe('Why');
  });

  it('sends nothing once History has closed', async () => {
    const { state, library, ctx } = server();
    const closed = steps({
      stillOpen: () => {
        throw new RestoreStopped('History closed');
      },
    });
    await expect(restoreVersion(ctx, library, page, 'p0' as never, closed, words)).rejects.toThrow(
      'History closed',
    );
    expect(state.restored).toEqual([]);
  });

  it('settles a lost answer: found saved, it is done, and nothing is sent again', async () => {
    const { state, library, ctx } = server();
    state.answers = ['lost-saved'];
    await restoreVersion(ctx, library, page, 'p0' as never, steps(), words);
    expect(state.restored).toHaveLength(1);
    expect(state.resent).toBe(0);
  });

  it('sends the same save again when a lost answer wasn’t saved', async () => {
    const { state, library, ctx } = server();
    state.answers = ['lost-unsaved'];
    await restoreVersion(ctx, library, page, 'p0' as never, steps(), words);
    expect(state.resent).toBe(1);
    expect(state.saved).toEqual(['r1']);
  });

  it('can’t tell, rather than sending again, once History closed after a lost answer', async () => {
    const { state, library, ctx } = server();
    state.answers = ['lost-unsaved'];
    let open = true;
    const closing = steps({
      stillOpen: () => {
        if (!open) throw new RestoreStopped('History closed');
      },
      // Closed while the save was on its way: its checks before a resend stop it.
      waiting: async () => {
        if (state.restored.length > 0) open = false;
        return false;
      },
    });
    const failed = restoreVersion(ctx, library, page, 'p0' as never, closing, words);
    await expect(failed).rejects.toBeInstanceOf(RestoreUnknown);
    expect(state.resent).toBe(0);
    expect(restoreMessage(words, library, new RestoreUnknown())).toBe(
      words.pageHistory.restoreUnknown,
    );
  });
});
