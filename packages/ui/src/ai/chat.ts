import {
  agentTools,
  appAgentOperations,
  closeSession,
  listAppAgents,
  SendsFirst,
  type ClientContext,
  type IdentityId,
} from '@wikistow/client';
import {
  AssistantChat,
  ChatMentionsChanged,
  ChatMentionsUnchecked,
  ChatUnreadable,
  proposalLabel,
  refusalOf,
  type Changed,
  type ChatMessage,
  type MentionChanged,
  type PageRef,
} from '@wikistow/client/assistant';
import { useSyncExternalStore } from 'react';
import { plainText } from '@/components/name';
import { errorMessage } from '../errors';
import { i18n } from '../i18n';
import { chatChangeFirst } from '../shell/availability';
import { vaultStore } from '../vault/store';
import type { WorkshopChat } from '../workshop/workshop-chat';
import { openAiSession } from './session';

export {
  MAX_PENDING,
  type ChatState,
  type Changed,
  type Merging,
  type PageRef,
  type ProposalItem,
  type Turn,
} from '@wikistow/client/assistant';

type Proposal = agentTools.Proposal;

/** The catalog's key for a tool answer this chat wrote itself, or null for anyone else's. */
export function refusalKey(output: string) {
  const refusal = refusalOf(output);
  return refusal && (`chat.refusal.${refusal}` as const);
}

/**
 * A chat with one of this person's app-run agents (wikistow.md, AI
 * assistant), as the client library holds it (`AssistantChat`), in this
 * app: its AI conversation ends with the vault (`openAiSession`), and what
 * it says is in the language shown. Its calls into the library go through
 * the library's own exports, which the tests stand in for.
 */
export class AgentChat extends AssistantChat {
  constructor(
    person: ClientContext,
    agent: { agentId: IdentityId; name: string },
    { onChanged }: { onChanged: (changed: Changed) => void },
  ) {
    super(person, agent, {
      onChanged,
      openSession: openAiSession,
      label: labelOf,
      held: (error) => (error instanceof SendsFirst ? chatChangeFirst() : errorMessage(error)),
      ports: {
        openAppAgent: (ctx, agentId) => appAgentOperations.openAppAgent(ctx, agentId),
        closeSession: (ctx) => closeSession(ctx),
        listAppAgents: (ctx) => listAppAgents(ctx.contacts.book.payloads),
        listScope: (ctx) => agentTools.listScope(ctx),
        listMentions: (ctx, person, spaceIds) => agentTools.listMentions(ctx, person, spaceIds),
        agentTools: (options, canEdit) => agentTools.agentTools(options, canEdit),
        agentSystemPrompt: (options) => agentTools.agentSystemPrompt(options),
        readPage: (ctx, pageId, options) => agentTools.readPage(ctx, pageId, options),
        applyProposal: (ctx, proposal, options) => agentTools.applyProposal(ctx, proposal, options),
      },
    });
  }

  /** As the library's, with why nothing was sent said in the language shown. */
  override async send(message: string | ChatMessage, context: PageRef | null, host: string) {
    try {
      await super.send(message, context, host);
    } catch (error) {
      if (error instanceof ChatUnreadable) throw new Error(i18n.t('chat.unreadable'));
      if (error instanceof ChatMentionsChanged) throw new Error(mentionsChanged(error.changed));
      if (error instanceof ChatMentionsUnchecked) throw new Error(i18n.t('chat.mention.unchecked'));
      throw error;
    }
  }
}

/** Which pages or folders a message names changed since they were chosen, and what to do. */
function mentionsChanged(changed: readonly MentionChanged[]): string {
  const named = (name: string) => plainText(name.trim() ? name : i18n.t('chat.untitled'));
  const lines = changed.map(({ was, now }) =>
    now === null
      ? i18n.t('chat.mention.gone', { name: named(was.name) })
      : i18n.t('chat.mention.renamed', { was: named(was.name), now: named(now) }),
  );
  return [...lines, i18n.t('chat.mention.notSent')].join(' ');
}

/** What a proposal does, in a few words, for lists, in the language shown. */
export function labelOf(proposal: Proposal): string {
  const { key, values } = proposalLabel(proposal);
  return i18n.t(`chat.label.${key}`, values);
}

/**
 * The chat panel's state across pages: whether it's open, the page on
 * screen it may include, and the chat itself: with an assistant, or a
 * plugin workshop (#257). Navigating changes the page on offer, never what
 * was sent. Locking the vault ends the chat.
 */
type Shared = { open: boolean; page: PageRef | null; chat: AgentChat | WorkshopChat | null };
let shared: Shared = { open: false, page: null, chat: null };
const listeners = new Set<() => void>();

const setShared = (changes: Partial<Shared>) => {
  shared = { ...shared, ...changes };
  for (const listener of listeners) listener();
};

// A chat ends with the session it was started in: at a lock, or when another
// session takes its place, as after replacing keys, which revokes the
// agents the app runs (section 4.6).
let chatSession: unknown = null;
vaultStore.subscribe(() => {
  const now = vaultStore.get();
  const session = now.status === 'unlocked' ? now.ctx : null;
  const changed = session !== chatSession;
  chatSession = session;
  if (!changed || !shared.chat) return;
  shared.chat.close();
  setShared({ chat: null });
});

export const chatStore = {
  get: () => shared,
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  setOpen: (open: boolean) => setShared({ open }),
  setPage: (page: PageRef | null) => setShared({ page }),
  /** Start a chat, ending any other. */
  start(chat: AgentChat | WorkshopChat) {
    shared.chat?.close();
    setShared({ chat });
  },
  end() {
    shared.chat?.close();
    setShared({ chat: null });
  },
  /** One of this person's agents was revoked here: a chat with it ends at once. */
  agentRevoked(agentId: string) {
    const { chat } = shared;
    if (chat instanceof AgentChat && chat.state().agent.agentId === agentId) chat.revoked();
  },
};

export const useChatStore = () => useSyncExternalStore(chatStore.subscribe, chatStore.get);
