// The page chat as the web and the phone share it (#1274): proposals wait
// for the person, an approved edit merges only while a place shows
// Merge…, and Stop, Reject and revoking say what became of each.
import { describe, expect, it, vi } from 'vite-plus/test';
import { z } from 'zod';
import {
  createAiSession,
  type AiDispatcher,
  type AiSession,
  type AiSessionOptions,
} from '../src/ai.ts';
import type { aiRoutes } from '@wikistow/contracts';
import type * as agentTools from '../src/agent-tools.ts';
import {
  AssistantChat,
  ChatMentionsChanged,
  ChatMentionsUnchecked,
  ChatUnreadable,
  MAX_PENDING,
  proposalLabel,
  refusalOf,
  type AssistantChatPorts,
} from '../src/assistant-chat.ts';
import {
  failureDetail,
  foldDiff,
  lineDiff,
  sessionFailureDetail,
  toolActivityOf,
} from '../src/assistant-model.ts';
import { aiFailureMessage } from '../src/ai.ts';
import { ApiError } from '../src/api/client.ts';
import { FolderId, IdentityId, InstallationId, newId, PageId, SpaceId } from '../src/ids.ts';
import { generateIdentity, memoryKeptStore } from '../src/index.ts';
import type { Mention } from '../src/mentions.ts';
import { KeptContent } from '../src/operations/kept.ts';
import type { ClientContext } from '../src/operations/session.ts';
import { newPayload } from '../src/payload.ts';
import type { RevisionId } from '@wikistow/contracts';

const agent = { agentId: 'helper' as IdentityId, name: 'Helper' };
const page = { spaceId: 'space' as SpaceId, pageId: 'page' as PageId, title: 'Plan' };
const included = {
  spaceId: 'space',
  pageId: 'page',
  title: 'Plan',
  version: 'draft',
  revisionId: 'rev',
  markdown: 'One.\n',
} as unknown as Awaited<ReturnType<AssistantChatPorts['readPage']>>;
type AgentProposeFn = agentTools.AgentToolsOptions['propose'];
const nobody = {} as ClientContext;
/** The AI provider's host, as the person was shown it. */
const HOST = 'ai.test';

function edit(
  pageId = 'page',
): Extract<agentTools.ProposedChange, { kind: 'edit-page' }> & { summary: string } {
  return {
    kind: 'edit-page',
    spaceId: 'space' as SpaceId,
    pageId: pageId as PageId,
    base: 'rev' as RevisionId,
    shareId: null,
    before: { title: 'Plan', markdown: 'One.\n' },
    title: 'Plan',
    markdown: 'One, edited.\n',
    summary: 'Edit it',
  };
}

/**
 * A chat over stand-ins: the agent's one tool runs what `call` gives it,
 * proposing through the chat's `propose` with the call's own signal, and an
 * approval applies with `applied`. The session runs a reply only while a
 * test's call does (`propose`), or from `send` until `stopRunning`.
 */
async function chatWith({
  applied = async () => ({
    status: 'done',
    spaceId: 'space' as SpaceId,
    pageId: 'page' as PageId,
    folderId: null,
  }),
  agents = () => [agent],
  readPage,
  listMentions = async () => [],
  stream,
  person = nobody,
}: {
  applied?: (merge?: agentTools.ApplyOptions['merge']) => Promise<agentTools.Applied>;
  agents?: () => { agentId: IdentityId }[];
  readPage?: AssistantChatPorts['readPage'];
  listMentions?: AssistantChatPorts['listMentions'];
  /** A real AI session, whose model answers each request with the next of these. */
  stream?: aiRoutes.AiEvent[][];
  person?: ClientContext;
} = {}) {
  let propose: AgentProposeFn | null = null;
  let dispatcher: AiDispatcher | null = null;
  let toolRun: (signal: AbortSignal) => Promise<string> = async () => '';
  let running = false;
  const sent: string[] = [];
  const changed: unknown[] = [];
  const closed: string[] = [];
  const session = {
    state: () => ({ status: running ? 'running' : 'idle', messages: [] }),
    subscribe: () => () => {},
    stop: () => {
      running = false;
    },
    close: () => closed.push('ai'),
    send: async (text: string) => {
      sent.push(text);
      running = true;
    },
  } as unknown as AiSession;
  const chat = new AssistantChat(person, agent, {
    onChanged: (change) => changed.push(change),
    openSession: (options: AiSessionOptions) => {
      dispatcher = options.dispatcher ?? null;
      if (!stream) return session;
      let request = 0;
      return createAiSession({
        ...options,
        fetch: async () =>
          new Response(
            (stream[request++] ?? []).map((event) => `${JSON.stringify(event)}\n`).join(''),
          ),
      });
    },
    label: (proposal) => proposalLabel(proposal).key,
    held: (error) => (error instanceof Error ? error.name : 'unknown'),
    ports: {
      openAppAgent: async () => ({}) as ClientContext,
      closeSession: () => void closed.push('agent'),
      listAppAgents: agents,
      listScope: async () => [
        { spaceId: 'space' as SpaceId, folderId: null, name: 'Notes', access: 'editor' as const },
      ],
      listMentions,
      agentTools: (options) => {
        propose = options.propose;
        return [
          {
            name: 'test_tool',
            description: 'Runs what the test gives it.',
            input: z.object({}),
            run: (_input, signal) => toolRun(signal),
          },
        ];
      },
      agentSystemPrompt: () => 'system',
      readPage:
        readPage ??
        (async () => {
          throw new Error('unreadable');
        }),
      applyProposal: async (_ctx, _proposal, options) => applied(options?.merge),
    },
  });
  for (let tries = 0; chat.state().phase === 'opening' && tries < 20; tries++) {
    await Promise.resolve();
  }
  /** Run the tool as call `id` of the reply whose signal is `signal`. */
  const call = (id: string, signal: AbortSignal, run: (signal: AbortSignal) => Promise<string>) => {
    toolRun = run;
    return dispatcher!.dispatch({ id, name: 'test_tool', input: {} }, signal);
  };
  let calls = 0;
  return {
    chat,
    call,
    /** Run `run` for each tool call from now on. */
    tool: (run: (signal: AbortSignal) => Promise<string>) => {
      toolRun = run;
    },
    /** The chat's own `propose`, as the agent's tools are given it. */
    raw: (change: agentTools.ProposedChange & { summary: string }, signal: AbortSignal) =>
      propose!(change, signal),
    /** Propose `change` from a call of a reply running now, as the agent's tools do. */
    propose: (
      change: agentTools.ProposedChange & { summary: string } = edit(),
      signal = new AbortController().signal,
    ) => {
      const was = running;
      running = true;
      let out = { error: new Error('not run') } as { id: number } | { error: unknown };
      void call(`call-${++calls}`, signal, async (own) => {
        try {
          out = { id: propose!(change, own) };
        } catch (error) {
          out = { error };
        }
        return '';
      });
      running = was;
      if ('error' in out) throw out.error;
      return out.id;
    },
    startRunning: () => {
      running = true;
    },
    stopRunning: () => {
      running = false;
    },
    sent,
    changed,
    closed,
  };
}

describe('the page chat', () => {
  it('opens on the agent’s scope, and can edit where it is an editor', async () => {
    const { chat } = await chatWith();
    expect(chat.state()).toMatchObject({ phase: 'ready', canEdit: true });
    expect(chat.state().scope).toHaveLength(1);
  });

  it('applies an approved proposal, and tells the model with the next message', async () => {
    const { chat, propose, sent, changed } = await chatWith();
    const id = propose();
    await chat.approve([id], async () => null);
    expect(chat.state().proposals[0]?.state).toBe('done');
    expect(changed).toEqual([{ spaceId: 'space', pageId: 'page', label: 'edit' }]);
    await chat.send('Thanks', null, HOST);
    expect(sent.at(-1)).toContain(`Proposal ${id} was approved and applied.`);
  });

  it('applies nothing the person’s own edit holds up, and says why', async () => {
    let applied = 0;
    const { chat, propose } = await chatWith({
      applied: async () => {
        applied++;
        return { status: 'done', spaceId: 'space' as SpaceId, pageId: null, folderId: null };
      },
    });
    const id = propose();
    await chat.approve([id], async () => 'Save your own edit first.');
    expect(applied).toBe(0);
    expect(chat.state().proposals[0]).toMatchObject({
      state: 'refused',
      message: 'Save your own edit first.',
    });
  });

  it('makes no approved change the person’s own waiting on the device would undo (#1655)', async () => {
    const [spaceId, moved, free] = [newId(SpaceId), newId(PageId), newId(PageId)];
    const inGoing = newId(PageId);
    const [going, kept] = [newId(FolderId), newId(FolderId)];
    const { queue } = await KeptContent.open(memoryKeptStore(), {
      identity: generateIdentity({ kind: 'human', id: newId(IdentityId) }),
      installationId: newId(InstallationId),
    });
    await queue.move({ spaceId, id: moved, node: 'page', name: 'Plan', parentId: null });
    await queue.delete({ spaceId, id: going, node: 'folder', name: 'Going' });
    const tree = {
      folders: [going, kept].map((id) => ({ id, parentId: null })),
      pages: [
        ...[moved, free].map((id) => ({ id, parentId: kept })),
        { id: inGoing, parentId: going },
      ],
    };
    let applied = 0;
    const { chat, propose } = await chatWith({
      person: {
        keptContent: { queue },
        api: { call: async () => tree },
      } as unknown as ClientContext,
      applied: async () => {
        applied++;
        return { status: 'done', spaceId, pageId: null, folderId: null };
      },
    });
    const where = { spaceId, where: 'Notes', shareId: null, summary: 'Tidy up' };
    const move = (nodeId: PageId, parentId: FolderId | null) =>
      ({
        ...{ kind: 'move', name: 'Plan', from: 'Kept', where: 'Notes', summary: 'Tidy up' },
        preview: { spaceId, nodeId, parentId },
      }) as unknown as agentTools.ProposedChange & { summary: string };
    const became = async (change: agentTools.ProposedChange & { summary: string }) => {
      const id = propose(change);
      await chat.approve([id], async () => null);
      const { state, message } = chat.state().proposals.find((item) => item.proposal.id === id)!;
      return message ?? state;
    };
    expect(await became(move(moved, null))).toBe('SendsFirst');
    expect(await became(move(free, going))).toBe('SendsFirst');
    const page = { kind: 'create-page' as const, ...where, title: 'New', markdown: '' };
    const folder = { kind: 'create-folder' as const, ...where, name: 'New' };
    expect(await became({ ...page, parentId: going })).toBe('SendsFirst');
    expect(await became({ ...folder, parentId: going })).toBe('SendsFirst');
    const within = { ...edit(), spaceId, pageId: inGoing };
    expect(await became(within)).toBe('SendsFirst');
    expect(applied).toBe(0);
    // Nothing waits for these.
    expect(await became(move(free, null))).toBe('done');
    expect(await became({ ...page, parentId: kept })).toBe('done');
    expect(await became({ ...folder, parentId: null })).toBe('done');
    expect(await became({ ...edit(), spaceId, pageId: free })).toBe('done');
    expect(applied).toBe(4);
  });

  it('opens no Merge… while no place shows it: the proposal waits again', async () => {
    const { chat, propose } = await chatWith({
      applied: async (merge) => ((await merge?.({} as never)) ? never() : { status: 'cancelled' }),
    });
    const id = propose();
    await chat.approve([id], async () => null);
    expect(chat.state().merging).toBeNull();
    expect(chat.state().proposals[0]?.state).toBe('pending');
  });

  it('opens Merge… while a place holds it, and lets go when the last one does', async () => {
    const { chat, propose } = await chatWith({
      applied: async (merge) =>
        (await merge?.({} as never))
          ? {
              status: 'done',
              spaceId: 'space' as SpaceId,
              pageId: 'page' as PageId,
              folderId: null,
            }
          : { status: 'cancelled' },
    });
    const first = chat.holdMerges();
    const second = chat.holdMerges();
    const id = propose();
    const approving = chat.approve([id], async () => null);
    for (let tries = 0; !chat.state().merging && tries < 20; tries++) await Promise.resolve();
    expect(chat.state().merging?.proposalId).toBe(id);
    expect(chat.state().proposals[0]?.state).toBe('merging');
    // Let go twice by one place: the other still holds it.
    first();
    first();
    expect(chat.state().merging).not.toBeNull();
    second();
    await approving;
    expect(chat.state().merging).toBeNull();
    expect(chat.state().proposals[0]?.state).toBe('pending');
  });

  it('saves what the person settled in Merge…', async () => {
    let settled: unknown = null;
    const { chat, propose, sent } = await chatWith({
      applied: async (merge) => {
        settled = await merge?.({} as never);
        return settled
          ? {
              status: 'done',
              spaceId: 'space' as SpaceId,
              pageId: 'page' as PageId,
              folderId: null,
            }
          : { status: 'cancelled' };
      },
    });
    chat.holdMerges();
    const id = propose();
    const approving = chat.approve([id], async () => null);
    for (let tries = 0; !chat.state().merging && tries < 20; tries++) await Promise.resolve();
    const payload = newPayload({ title: 'Plan', markdown: 'Merged.\n' });
    chat.settleMerge(payload);
    await approving;
    expect(settled).toBe(payload);
    expect(chat.state().proposals[0]?.state).toBe('done');
    await chat.send('Next', null, HOST);
    expect(sent.at(-1)).toContain('merged by me');
  });

  it('records a rejection for the model', async () => {
    const { chat, propose, sent } = await chatWith();
    const id = propose();
    chat.reject(id);
    expect(chat.state().proposals[0]?.state).toBe('rejected');
    await chat.send('Never mind', null, HOST);
    expect(sent.at(-1)).toContain(`I rejected proposal ${id}`);
  });

  it('refuses a proposal past the limit, and one made once the reply stopped', async () => {
    const { propose } = await chatWith();
    for (let n = 0; n < MAX_PENDING; n++) propose();
    const refusal = (run: () => unknown) => {
      try {
        run();
      } catch (error) {
        return refusalOf((error as Error).message);
      }
      return null;
    };
    expect(refusal(() => propose())).toBe('pending');
    const stopped = new AbortController();
    stopped.abort();
    expect(refusal(() => propose(edit(), stopped.signal))).toBe('stopped');
  });

  it('keeps a stopped tool’s late proposal out of the next reply, and its call (#1418)', async () => {
    const { chat, call, raw, startRunning, stopRunning } = await chatWith();
    const gate = () => {
      let open!: () => void;
      const opened = new Promise<void>((resolve) => (open = resolve));
      return { open, opened };
    };
    const firstRead = gate();
    const secondRead = gate();
    // A folder proposal waiting on its tree read when the person presses Stop.
    const first = new AbortController();
    startRunning();
    const stuck = call('first', first.signal, async (signal) => {
      await firstRead.opened;
      return String(raw(edit('first'), signal));
    });
    first.abort();
    stopRunning();
    // The next reply's call is under way when the stopped tool's read ends.
    startRunning();
    const next = call('second', new AbortController().signal, async (signal) => {
      await secondRead.opened;
      return String(raw(edit('second'), signal));
    });
    firstRead.open();
    const answer = await stuck;
    expect(refusalOf(answer.output)).toBe('stopped');
    secondRead.open();
    await next;
    expect(
      chat
        .state()
        .proposals.map((item) => [item.callId, 'pageId' in item.proposal && item.proposal.pageId]),
    ).toEqual([['second', 'second']]);
  });

  it('drops on Stop only the stopped step’s proposals, though another reply’s call had its ID', async () => {
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => (release = resolve));
    const callOf = (id: string) => ({
      type: 'tool-call' as const,
      call: { id, name: 'test_tool', input: {} },
    });
    const { chat, tool, raw } = await chatWith({
      // As a provider that names each reply's calls call_0, call_1, …
      stream: [
        [callOf('call_0'), { type: 'finish', reason: 'tool-calls' }],
        [callOf('call_0'), callOf('call_1'), { type: 'finish', reason: 'tool-calls' }],
      ],
    });
    let calls = 0;
    tool(async (signal) => {
      calls++;
      // The second reply's second call waits on a read when Stop is pressed.
      if (calls === 3) await waiting;
      return String(raw(edit(`page-${calls}`), signal));
    });
    const sending = chat.send('Edit both', null, HOST);
    for (let tries = 0; calls < 3 && tries < 50; tries++) await new Promise((r) => setTimeout(r));
    expect(calls).toBe(3);
    chat.stop();
    release();
    await sending;
    expect(chat.state().proposals.map((item) => [item.callId, item.state])).toEqual([
      // Heard by the model with the first reply's answers.
      ['call_0', 'pending'],
      // Made in the step Stop cut short: never heard of.
      ['call_0', 'dropped'],
    ]);
    expect(new Set(chat.state().proposals.map((item) => item.step)).size).toBe(2);
  });

  it('drops an approved edit that Stop cancels, once its step was cut short (#1426)', async () => {
    const callOf = (id: string) => ({
      type: 'tool-call' as const,
      call: { id, name: 'test_tool', input: {} },
    });
    // One edit overlaps, and is in Merge… at Stop; the other waits on its own save first.
    for (const waits of ['merge', 'save'] as const) {
      let release!: () => void;
      const slow = new Promise<void>((resolve) => (release = resolve));
      let saved!: () => void;
      const saving = new Promise<void>((resolve) => (saved = resolve));
      const { chat, tool, raw } = await chatWith({
        stream: [[callOf('call_0'), callOf('call_1'), { type: 'finish', reason: 'tool-calls' }]],
        applied: async (merge) =>
          (await merge?.({} as never)) ? never() : { status: 'cancelled' },
      });
      chat.holdMerges();
      let calls = 0;
      tool(async (signal) => {
        if (++calls === 2) await slow;
        return String(raw(edit(), signal));
      });
      const sending = chat.send('Edit it', null, HOST);
      await vi.waitFor(() => expect(calls).toBe(2));
      const approving = chat.approve([1], async () => {
        if (waits === 'save') await saving;
        return null;
      });
      if (waits === 'merge') await vi.waitFor(() => expect(chat.state().merging).not.toBeNull());
      chat.stop();
      release();
      saved();
      await Promise.all([sending, approving]);
      // The model was told its call was stopped, so nothing waits that it doesn't know of.
      expect(chat.state().proposals.map((item) => item.state)).toEqual(['dropped']);
    }
  });

  it('keeps an approved edit that Stop cancels, once the model heard of it', async () => {
    const { chat, tool, raw } = await chatWith({
      stream: [
        [
          { type: 'tool-call', call: { id: 'call_0', name: 'test_tool', input: {} } },
          { type: 'finish', reason: 'tool-calls' },
        ],
        [
          { type: 'text', text: 'Proposed.' },
          { type: 'finish', reason: 'stop' },
        ],
      ],
      applied: async (merge) => ((await merge?.({} as never)) ? never() : { status: 'cancelled' }),
    });
    chat.holdMerges();
    tool(async (signal) => String(raw(edit(), signal)));
    await chat.send('Edit it', null, HOST);
    await chat.approve([1], async () => {
      chat.stop();
      return null;
    });
    expect(chat.state().proposals.map((item) => item.state)).toEqual(['pending']);
  });

  it('refuses a proposal from a call that has already answered', async () => {
    const { chat, call, raw, startRunning } = await chatWith();
    let kept: AbortSignal | null = null;
    startRunning();
    await call('done', new AbortController().signal, async (signal) => {
      kept = signal;
      return '';
    });
    expect(() => raw(edit(), kept!)).toThrow();
    expect(chat.state().proposals).toEqual([]);
  });

  it('says a page it can’t read can’t be included', async () => {
    const { chat } = await chatWith();
    await expect(
      chat.send('Look', { spaceId: 's' as SpaceId, pageId: 'p' as PageId, title: 'P' }, HOST),
    ).rejects.toBeInstanceOf(ChatUnreadable);
  });

  describe('with a page referred to by @ (#1982)', () => {
    const soup: Mention = {
      kind: 'page',
      id: 'soup' as PageId,
      spaceId: 'space' as SpaceId,
      name: 'Soup',
      path: ['Recipes'],
      above: ['Home'],
      look: { emoji: null, icon: null, symbol: null },
    };
    const message = ['Shorten ', soup];

    it('offers what the agent lists, and sends which page is meant, in its present place', async () => {
      const asked: unknown[] = [];
      const moved = { ...soup, path: ['Recipes', 'Winter'] };
      const { chat, sent } = await chatWith({
        listMentions: async (_ctx, _person, spaceIds) => {
          asked.push(spaceIds);
          return spaceIds ? [moved] : [soup];
        },
      });
      expect(await chat.mentionable()).toEqual([soup]);
      await chat.send(message, null, HOST);
      // Only the spaces it refers to are read again.
      expect(asked).toEqual([undefined, ['space']]);
      expect(sent).toEqual([
        'Shorten <ref>{"kind":"page","pageId":"soup","spaceId":"space","name":"Soup","path":["Recipes","Winter"]}</ref>',
      ]);
      expect(chat.state().turns).toEqual([
        { text: 'Shorten @Soup', message: ['Shorten ', moved], context: null, notes: [] },
      ]);
    });

    it('sends nothing once it is gone or renamed, and says which', async () => {
      const failures: unknown[] = [];
      for (const now of [[], [{ ...soup, name: 'Stew' }]]) {
        const { chat, sent } = await chatWith({ listMentions: async () => now });
        await chat.send(message, null, HOST).catch((error: unknown) => failures.push(error));
        expect(sent).toEqual([]);
        expect(chat.state()).toMatchObject({ turns: [], sending: false });
      }
      expect(failures.every((error) => error instanceof ChatMentionsChanged)).toBe(true);
      expect(failures.map((error) => (error as ChatMentionsChanged).changed)).toEqual([
        [{ was: soup, now: null }],
        [{ was: soup, now: 'Stew' }],
      ]);
    });

    it('sends nothing while that can’t be checked, and ends revoked for a refused token', async () => {
      const offline = await chatWith({
        listMentions: async () => Promise.reject(new TypeError('Failed to fetch')),
      });
      await expect(offline.chat.send(message, null, HOST)).rejects.toThrow(ChatMentionsUnchecked);
      expect(offline.sent).toEqual([]);
      expect(offline.chat.state().phase).toBe('ready');
      // Text alone needs no check.
      await offline.chat.send('Hello', null, HOST);
      expect(offline.sent).toEqual(['Hello']);

      const refused = new ApiError(401, 'unauthenticated', 'No');
      const revoked = await chatWith({ listMentions: async () => Promise.reject(refused) });
      const error = await revoked.chat.send(message, null, HOST).catch((caught: unknown) => caught);
      expect(refusalOf((error as Error).message)).toBe('revoked');
      expect(revoked.chat.state().phase).toBe('revoked');
    });

    it('sends nothing once the chat is closed while it is checked', async () => {
      let answer = (_now: Mention[]) => {};
      const { chat, sent } = await chatWith({
        listMentions: () => new Promise((resolve) => (answer = resolve)),
      });
      const sending = chat.send(message, null, HOST);
      expect(chat.state().sending).toBe(true);
      chat.revoked();
      answer([soup]);
      await sending;
      expect(sent).toEqual([]);
    });
  });

  it('takes the chat while an included page is read: a second message waits (#1411)', async () => {
    let release!: () => void;
    const read = new Promise<void>((resolve) => (release = resolve));
    const { chat, sent } = await chatWith({
      readPage: async () => {
        await read;
        return included;
      },
    });
    const first = chat.send('Look', page, HOST);
    expect(chat.state().sending).toBe(true);
    await expect(chat.send('And this', null, HOST)).rejects.toThrow();
    release();
    await first;
    expect(chat.state().sending).toBe(false);
    expect(chat.state().turns.map((turn) => turn.text)).toEqual(['Look']);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('Look');
  });

  it('keeps Stop for an approved batch when a message’s page read ends meanwhile', async () => {
    const gate = () => {
      let open!: () => void;
      const opened = new Promise<void>((resolve) => (open = resolve));
      return { open, opened };
    };
    const read = gate();
    const firstApplied = gate();
    let applied = 0;
    const { chat, propose } = await chatWith({
      readPage: async () => {
        await read.opened;
        return included;
      },
      applied: async () => {
        applied++;
        if (applied === 1) await firstApplied.opened;
        return { status: 'done', spaceId: 'space' as SpaceId, pageId: null, folderId: null };
      },
    });
    const ids = [propose(), propose()];
    const sending = chat.send('Look', page, HOST);
    const approving = chat.approve(ids, async () => null);
    await Promise.resolve();
    chat.stop();
    read.open();
    await sending;
    firstApplied.open();
    await approving;
    expect(applied).toBe(1);
    expect(chat.state().proposals.map((item) => item.state)).toEqual(['done', 'pending']);
  });

  it('ends revoked, not unreadable, when the page read is refused for its token', async () => {
    const { chat, closed } = await chatWith({
      readPage: async () => {
        throw new ApiError(401, 'unauthenticated', 'Sign in again.');
      },
    });
    const refused = await chat.send('Look', page, HOST).catch((error: unknown) => error);
    expect(refused).not.toBeInstanceOf(ChatUnreadable);
    expect(refusalOf((refused as Error).message)).toBe('revoked');
    expect(chat.state()).toMatchObject({ phase: 'revoked', sending: false });
    expect(closed).toContain('agent');
  });

  it('sends nothing once the chat is revoked while the page is read', async () => {
    let release!: () => void;
    const read = new Promise<void>((resolve) => (release = resolve));
    const { chat, sent } = await chatWith({
      readPage: async () => {
        await read;
        return included;
      },
    });
    const sending = chat.send('Look', page, HOST);
    chat.revoked();
    release();
    await sending;
    expect(sent).toEqual([]);
    expect(chat.state().turns).toEqual([]);
  });

  it('sends nothing once the agent leaves the person’s contacts while the page is read', async () => {
    let release!: () => void;
    const read = new Promise<void>((resolve) => (release = resolve));
    let listed = [agent];
    const { chat, sent } = await chatWith({
      agents: () => listed,
      readPage: async () => {
        await read;
        return included;
      },
    });
    const sending = chat.send('Look', page, HOST);
    // Revoked on another device: the contacts no longer list it.
    listed = [];
    release();
    await expect(sending).rejects.toThrow();
    expect(sent).toEqual([]);
    expect(chat.state()).toMatchObject({ phase: 'revoked', turns: [], sending: false });
  });

  it('ends at once once the agent is no longer this person’s, dropping what waits', async () => {
    let listed = [agent];
    const { chat, propose, closed } = await chatWith({ agents: () => listed });
    propose();
    listed = [];
    await chat.approve([1], async () => null);
    expect(chat.state().phase).toBe('revoked');
    expect(chat.state().proposals[0]?.state).toBe('dropped');
    expect(closed).toContain('agent');
  });
});

describe('what the chat shows', () => {
  it('labels each kind of proposal by its catalog key', () => {
    expect(proposalLabel({ ...edit(), id: 1 })).toEqual({ key: 'edit', values: { title: 'Plan' } });
    expect(proposalLabel({ ...edit(), id: 1, title: 'Plans' })).toEqual({
      key: 'rename',
      values: { from: 'Plan', title: 'Plans' },
    });
  });

  it('diffs by line, folding long unchanged runs', () => {
    const before = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].join('\n');
    const after = ['a', 'b', 'c', 'd', 'e', 'f', 'G'].join('\n');
    const folded = foldDiff(lineDiff(before, after)!);
    expect(folded[0]).toEqual({ kind: 'fold', count: 4 });
    expect(folded.slice(-2)).toEqual([
      { kind: 'added', text: 'G' },
      { kind: 'removed', text: 'g' },
    ]);
  });

  it('names a tool’s activity, and says when what it names is missing', () => {
    expect(toolActivityOf('search', { query: 'soup' })).toMatchObject({
      tool: 'search',
      unnamed: false,
      values: { query: 'soup' },
    });
    expect(toolActivityOf('read_file', {})).toMatchObject({ unnamed: true });
    expect(toolActivityOf('read_file', { path: '' })).toMatchObject({ unnamed: false });
    expect(toolActivityOf('something_else', {})).toBeNull();
  });

  it('gives the provider’s own words only for failures that carry them', () => {
    const failure = { code: 'failed' as const, message: aiFailureMessage('failed', 'Overloaded') };
    expect(sessionFailureDetail(failure)).toBe('Overloaded');
    expect(failureDetail('network', 'anything')).toBeNull();
  });
});

function never(): never {
  throw new Error('unreachable');
}
