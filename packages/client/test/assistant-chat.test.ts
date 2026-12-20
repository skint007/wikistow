// The page chat as the web and the phone share it (#1274): proposals wait
// for the person, an approved edit merges only while a place shows
// Merge…, and Stop, Reject and revoking say what became of each.
import { describe, expect, it } from 'vite-plus/test';
import type { AiSession, AiSessionOptions } from '../src/ai.ts';
import type * as agentTools from '../src/agent-tools.ts';
import {
  AssistantChat,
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
import type { ClientContext } from '../src/operations/session.ts';
import { newPayload } from '../src/payload.ts';
import type { IdentityId, PageId, RevisionId, SpaceId } from '@wikistow/contracts';

const agent = { agentId: 'helper' as IdentityId, name: 'Helper' };
const person = {} as ClientContext;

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

/** A chat over stand-ins: the agent's tools propose through `propose`, an approval applies with `applied`. */
async function chatWith({
  applied = async () => ({
    status: 'done',
    spaceId: 'space' as SpaceId,
    pageId: 'page' as PageId,
    folderId: null,
  }),
  agents = () => [agent],
  readPage,
}: {
  applied?: (merge?: agentTools.ApplyOptions['merge']) => Promise<agentTools.Applied>;
  agents?: () => { agentId: IdentityId }[];
  readPage?: AssistantChatPorts['readPage'];
} = {}) {
  let propose: ((change: never) => number) | null = null;
  let running = true;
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
    },
  } as unknown as AiSession;
  const chat = new AssistantChat(person, agent, {
    onChanged: (change) => changed.push(change),
    openSession: (_options: AiSessionOptions) => session,
    label: (proposal) => proposalLabel(proposal).key,
    ports: {
      openAppAgent: async () => ({}) as ClientContext,
      closeSession: () => void closed.push('agent'),
      listAppAgents: agents,
      listScope: async () => [
        { spaceId: 'space' as SpaceId, folderId: null, name: 'Notes', access: 'editor' as const },
      ],
      agentTools: (options) => {
        propose = options.propose as never;
        return [];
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
  return {
    chat,
    propose: (change = edit()) => propose!(change as never),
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
    await chat.send('Thanks', null);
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
    await chat.send('Next', null);
    expect(sent.at(-1)).toContain('merged by me');
  });

  it('records a rejection for the model', async () => {
    const { chat, propose, sent } = await chatWith();
    const id = propose();
    chat.reject(id);
    expect(chat.state().proposals[0]?.state).toBe('rejected');
    await chat.send('Never mind', null);
    expect(sent.at(-1)).toContain(`I rejected proposal ${id}`);
  });

  it('refuses a proposal past the limit, and one made once the reply stopped', async () => {
    const { propose, stopRunning } = await chatWith();
    for (let n = 0; n < MAX_PENDING; n++) propose();
    let refused: unknown = null;
    try {
      propose();
    } catch (error) {
      refused = error;
    }
    expect(refusalOf((refused as Error).message)).toBe('pending');
    stopRunning();
    try {
      propose();
    } catch (error) {
      refused = error;
    }
    expect(refusalOf((refused as Error).message)).toBe('stopped');
  });

  it('says a page it can’t read can’t be included', async () => {
    const { chat } = await chatWith();
    await expect(
      chat.send('Look', { spaceId: 's' as SpaceId, pageId: 'p' as PageId, title: 'P' }),
    ).rejects.toBeInstanceOf(ChatUnreadable);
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
