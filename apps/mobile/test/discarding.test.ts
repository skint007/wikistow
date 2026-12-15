import {
  draftWriters,
  readsAsPublished,
  RestoreStopped,
  RestoreUnknown,
  settledRestore,
} from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { describe, expect, it } from 'vite-plus/test';
import {
  ChangedMeanwhile,
  describeDiscard,
  discardChanges,
  discardMessage,
  discardText,
  DiscardWaits,
  NotDiscardable,
  type DiscardLibrary,
} from '../src/discarding.ts';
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
      draftHead: 'd3',
      publishedHead: 'p1',
      publishedCount: 4,
      draftChanges: true,
      draftRestored: false,
    },
    others: false,
    restored: [] as { publishedId: string; basedOn: string | undefined }[],
  };
  const drafts: Record<string, { authorId: string; basedOn: string | null; markdown: string }> = {
    d1: { authorId: 'me', basedOn: null, markdown: 'published' },
    d2: { authorId: 'me', basedOn: 'd1', markdown: 'mine' },
    d3: { authorId: 'sam', basedOn: 'd2', markdown: 'sam’s' },
  };
  const library: DiscardLibrary = {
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
    restorePublished: (async (
      _ctx: unknown,
      _page: unknown,
      publishedId: string,
      options: { basedOn?: string },
    ) => {
      state.restored.push({ publishedId, basedOn: options.basedOn });
      return { revisionId: 'r1' };
    }) as never,
    draftWriters,
    readsAsPublished,
    settledRestore,
    RestoreUnknown,
    RestoreStopped,
    newRevisionId: () => 'r1' as never,
    othersInSession: async () => state.others,
    contactName: (_ctx, id) => (id === 'sam' ? 'Sam' : null),
  };
  return { state, library };
}

const ctx = {
  identity: { public: { id: 'me' } },
  trust: {
    requireForOpening: (id: string) => ({ identity: { kind: id === 'bot' ? 'agent' : 'person' } }),
  },
} as never;

const steps = (given: { live?: boolean; waiting?: boolean } = {}) => ({
  connection: { check: async () => {}, get: () => ({ online: true }) },
  live: () => given.live ?? true,
  waiting: async () => given.waiting ?? false,
  stillOpen: () => {},
});

describe('describing a discard', () => {
  it('says which version comes back and whose changes go, mine left out', async () => {
    const { library } = server();
    const told = await describeDiscard(ctx, library, page);
    expect(told).toMatchObject({ draftHead: 'd3', publishedHead: 'p1', version: 4 });
    expect(told?.writers).toEqual({ others: ['sam'], complete: true });
    const { title, message } = discardText(
      words,
      told!,
      (id) => library.contactName(ctx, id) ?? '',
    );
    expect(title).toBe('Discard the draft’s changes?');
    expect(message).toContain('The draft goes back to version 4');
    expect(message).toContain('This includes changes by Sam.');
    expect(message).toContain('History lists published versions only');
  });

  it('names someone the person has no name for as “someone”, an agent as an agent', async () => {
    const { library } = server();
    const told = await describeDiscard(ctx, library, page);
    const message = discardText(
      words,
      { ...told!, writers: { others: ['bot', 'x'], complete: false }, agents: new Set(['bot']) },
      () => '',
    ).message;
    expect(message).toContain('This includes changes by an agent and someone.');
    expect(message).toContain('couldn’t check who made all of them');
  });

  it('finds nothing to discard once a discard left the draft as the publication', async () => {
    const { state, library } = server();
    state.heads.draftRestored = true;
    expect(await describeDiscard(ctx, library, page)).toBeNull();
    expect(discardMessage(words, library, new NotDiscardable('nothing'))).toBe(
      words.pageDiscard.nothing,
    );
  });
});

describe('discarding', () => {
  it('restores the publication on top of the draft described', async () => {
    const { state, library } = server();
    const told = (await describeDiscard(ctx, library, page))!;
    await discardChanges(ctx, library, page, told, steps(), words);
    expect(state.restored).toEqual([{ publishedId: 'p1', basedOn: 'd3' }]);
  });

  it('writes nothing when the draft moved on since it was described', async () => {
    const { state, library } = server();
    const told = (await describeDiscard(ctx, library, page))!;
    state.heads.draftHead = 'd4';
    await expect(discardChanges(ctx, library, page, told, steps(), words)).rejects.toBeInstanceOf(
      ChangedMeanwhile,
    );
    expect(state.restored).toEqual([]);
    expect(discardMessage(words, library, new ChangedMeanwhile())).toBe(words.pageDiscard.changed);
  });

  it('writes nothing while anyone else edits the page live', async () => {
    const { state, library } = server();
    const told = (await describeDiscard(ctx, library, page))!;
    state.others = true;
    const failed = discardChanges(ctx, library, page, told, steps(), words);
    await expect(failed).rejects.toBeInstanceOf(DiscardWaits);
    await expect(failed).rejects.toThrow(words.pageDiscard.othersEditing);
    expect(state.restored).toEqual([]);
  });

  it('waits for the connection, and for a change of the page waiting here', async () => {
    const { state, library } = server();
    const told = (await describeDiscard(ctx, library, page))!;
    await expect(
      discardChanges(ctx, library, page, told, steps({ live: false }), words),
    ).rejects.toThrow(words.pagePublish.needsConnection);
    await expect(
      discardChanges(ctx, library, page, told, steps({ waiting: true }), words),
    ).rejects.toThrow(words.pageDiscard.sendsFirst);
    expect(state.restored).toEqual([]);
  });

  it('says a restore it couldn’t settle may have gone, and a refusal as a change meanwhile', () => {
    const { library } = server();
    expect(discardMessage(words, library, new RestoreUnknown())).toBe(words.pageDiscard.unknown);
    expect(discardMessage(words, library, new ApiError(409, 'stale-head', 'x'))).toBe(
      words.pageDiscard.changed,
    );
  });
});
