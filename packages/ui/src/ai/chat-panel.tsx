import { listAppAgents, type AiMessage, type AiSession, type IdentityId } from '@wikistow/client';
import { messageText, trimMessage, type ChatMessage } from '@wikistow/client/assistant';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { Bot, FileText, Plus, Puzzle, Sparkles, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Trans } from 'react-i18next';
import { Name } from '@/components/name';
import { Button } from '@/components/ui/button';
import { Picker } from '@/components/ui/picker';
import { cn } from '@/lib/utils';
import { AddAgentDialog } from '../agents/add-agent-dialog';
import type { ReadingLinks } from '../comments/comment-text';
import { useT } from '../i18n';
import { listedInText } from '../settings/listed-nodes';
import { useClient } from '../vault/store';
import { saveOpenDraft } from '../page/use-draft-session';
import { contentChanged } from '../data/content-changed';
import { usePlugins } from '../plugins/runtime';
import { WorkshopChat } from '../workshop/workshop-chat';
import { WorkshopConversation } from '../workshop/workshop-panel';
import { AiDisclosure, AiWhere } from './ai-settings';
import {
  AgentChat,
  chatStore,
  labelOf,
  MAX_PENDING,
  refusalKey,
  useChatStore,
  type ChatState,
  type PageRef,
  type ProposalItem,
} from './chat';
import { toolResults } from './chat-model';
import { LineDiff, Text } from './line-diff';
import { MentionLink } from './mention-badge';
import { ReplyText, useSpacesLinks } from './reply-text';
import { StatusFailed, useProviderShown } from './provider-shown';
import { aiStatusQuery } from './session';
import { ChatComposer, KeepsComposerHeight, ToolCallLine } from './chat-composer';
import { ErrorLine } from '@/components/use-action';
import { aiFailureOf } from './failure';

type Box = typeof import('./mention-box').MentionBox;

// The message box is a small editor, so it loads with the first chat opened
// rather than with the app. Without it, as when the download fails, the
// plain text area stands in, and `@` is only text.
let loaded: Box | 'failed' | null = null;
let loading: Promise<void> | null = null;
const loadBox = () =>
  (loading ??= import('./mention-box').then(
    (module) => {
      loaded = module.MentionBox;
    },
    () => {
      loaded = 'failed';
      // The next chat tries again.
      loading = null;
    },
  ));

/** The message box's editor, null until it has loaded or failed to. */
function useMentionBox(): Box | 'failed' | null {
  // As it was when first known: a box never changes kind under what is typed in it.
  const [box, setBox] = useState<{ kind: Box | 'failed' } | null>(() =>
    loaded && loaded !== 'failed' ? { kind: loaded } : null,
  );
  useEffect(() => {
    if (box) return;
    let gone = false;
    void loadBox().then(() => {
      if (!gone && loaded) setBox({ kind: loaded });
    });
    return () => {
      gone = true;
    };
  }, [box]);
  return box?.kind ?? null;
}

/**
 * The page chat (wikistow.md, AI assistant): a conversation with one of
 * this person's chat assistants, beside the page. It says which provider,
 * assistant and folders are in use; the page on screen goes with a message
 * only when the person includes it; and the assistant's proposals wait
 * here for the person to approve or reject each.
 */
export function ChatPanel({ onClose }: { onClose: () => void }) {
  const { t } = useT('settings');
  const { data: status, error } = useQuery(aiStatusQuery);
  const { chat } = useChatStore();
  // Ahead of the first conversation, whose message box it is.
  useEffect(() => void loadBox(), []);
  return (
    <aside
      aria-label={t('chat.title')}
      className="flex h-full min-h-0 flex-col overflow-hidden rounded-card bg-card shadow-card"
    >
      <header className="flex items-center gap-2 border-b px-4 py-3">
        <Sparkles className="size-4 text-primary" strokeWidth={1.75} />
        <h2 className="flex-1 font-extrabold">{t('chat.title')}</h2>
        <button
          type="button"
          aria-label={t('chat.close')}
          onClick={onClose}
          className="grid size-8 place-items-center rounded-control hover:tint active:tint-strong"
        >
          <X className="size-4" strokeWidth={1.75} />
        </button>
      </header>
      <KeepsComposerHeight>
        {/* What the server last said: a read that fails later takes no conversation away. */}
        {!status && error ? (
          <p className="p-4 text-sm text-destructive">{t('chat.statusFailed')}</p>
        ) : !status ? null : !status.enabled ? (
          <p className="p-4 text-sm text-muted-foreground">{t('chat.off')}</p>
        ) : chat instanceof WorkshopChat ? (
          <WorkshopConversation key={chat.workshop.id} chat={chat} provider={status} />
        ) : chat ? (
          <Conversation key={chat.state().agent.agentId} chat={chat} provider={status} />
        ) : (
          <ChooseAgent host={status.host} />
        )}
      </KeepsComposerHeight>
    </aside>
  );
}

/** Pick which assistant to talk to, or add one. */
function ChooseAgent({ host }: { host: string }) {
  const { t } = useT('settings');
  const ctx = useClient();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { safeMode } = usePlugins();
  const agents = listAppAgents(ctx.contacts.book.payloads);
  const [agentId, setAgentId] = useState<IdentityId | null>(agents[0]?.agentId ?? null);
  const [adding, setAdding] = useState(false);
  const [added, setAdded] = useState<IdentityId | null>(null);
  const start = (id: IdentityId) => {
    const agent = listAppAgents(ctx.contacts.book.payloads).find((a) => a.agentId === id);
    if (!agent) return;
    chatStore.start(
      new AgentChat(ctx, agent, {
        onChanged: ({ spaceId, pageId }) =>
          void contentChanged(queryClient, ctx, { spaceId, pageId }),
      }),
    );
  };
  return (
    <div className="grid content-start gap-4 overflow-y-auto p-4">
      {agents.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('chat.choose.intro')}</p>
      ) : (
        <div className="grid gap-2">
          <Picker
            label={t('chat.title')}
            value={agentId}
            options={agents.map((a) => ({ value: a.agentId, label: a.name, icon: Bot }))}
            onChange={setAgentId}
          />
          <Button disabled={!agentId} onClick={() => agentId && start(agentId)}>
            {t('chat.choose.start')}
          </Button>
        </div>
      )}
      <Button
        variant={agents.length === 0 ? 'default' : 'secondary'}
        onClick={() => setAdding(true)}
      >
        <Plus strokeWidth={1.75} /> {t('chat.choose.add')}
      </Button>
      {!safeMode && (
        <Button variant="outline" onClick={() => void navigate({ to: '/workshop' })}>
          <Puzzle strokeWidth={1.75} /> {t('chat.choose.build')}
        </Button>
      )}
      <AiDisclosure host={host} />
      <AddAgentDialog
        open={adding}
        onOpenChange={(open) => {
          setAdding(open);
          // Once the person has read how it went, talk to the new one.
          if (!open && added) start(added);
        }}
        inApp
        onAdded={setAdded}
      />
    </div>
  );
}

type Provider = { host: string; model: string };

function Conversation({ chat, provider }: { chat: AgentChat; provider: Provider }) {
  const { t } = useT('settings');
  const state = useSyncExternalStore(chat.subscribe, chat.state);
  const session = chat.session();
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <About state={state} provider={provider} />
      {state.phase === 'opening' && (
        <p role="status" className="p-4 text-sm text-muted-foreground">
          {t('chat.opening', { name: state.agent.name })}
        </p>
      )}
      {state.failure && (
        <p role="alert" className="mx-4 mt-3 text-sm text-destructive">
          {state.phase === 'failed'
            ? t('chat.openFailed', { failure: state.failure })
            : // Drawn afresh, so it follows the language shown.
              state.phase === 'revoked'
              ? t('chat.revoked')
              : state.failure}
        </p>
      )}
      {session && <Messages session={session} chat={chat} state={state} host={provider.host} />}
    </div>
  );
}

/** Which provider, assistant and folders this chat uses, and the pages it changed. */
function About({ state, provider }: { state: ChatState; provider: Provider }) {
  const { t } = useT('settings');
  // The names are elements, never values: Trans reads tags in its values.
  const places = listedInText(
    state.scope.map((place, index) => (
      <span key={`${place.spaceId}:${index}`}>
        <Trans
          t={t}
          i18nKey="chat.about.place"
          values={{
            access:
              place.access === 'reader' || place.access === 'editor'
                ? t(`chat.about.access.${place.access}`)
                : place.access,
          }}
          components={{ name: <Name>{place.name ?? t('chat.about.unnamed')}</Name> }}
        />
      </span>
    )),
  );
  return (
    <div className="grid gap-1.5 border-b px-4 py-2.5 text-xs text-muted-foreground">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span>
          <Bot className="mr-1 inline size-3.5" strokeWidth={1.75} />
          <strong className="text-foreground">
            <Name>{state.agent.name}</Name>
          </strong>
        </span>
        <span className="wrap-anywhere">
          {t('chat.about.model', { model: provider.model, host: provider.host })}
        </span>
        <button
          type="button"
          onClick={() => chatStore.end()}
          className="ml-auto font-bold text-primary hover:underline"
        >
          {t('chat.about.new')}
        </button>
      </div>
      {state.scope.length > 0 && (
        <p>
          <Trans
            t={t}
            i18nKey={state.canEdit ? 'chat.about.worksIn' : 'chat.about.readsIn'}
            components={{ places: <>{places}</> }}
          />
        </p>
      )}
      {state.changed.length > 0 && (
        <p>
          <Trans
            t={t}
            i18nKey="chat.about.changed"
            components={{
              pages: (
                <>
                  {listedInText(
                    state.changed.map((changed, index) =>
                      changed.pageId ? (
                        <PageLink
                          key={index}
                          page={{ ...changed, pageId: changed.pageId, title: changed.label }}
                        />
                      ) : (
                        <Name key={index}>{changed.label}</Name>
                      ),
                    ),
                    'unit',
                  )}
                </>
              ),
            }}
          />
        </p>
      )}
    </div>
  );
}

function PageLink({ page }: { page: PageRef }) {
  return (
    <Link
      to="/s/$spaceId/p/$pageId"
      params={{ spaceId: page.spaceId, pageId: page.pageId }}
      search={{ view: 'draft' }}
      className="font-bold text-primary hover:underline"
    >
      <Name>{page.title}</Name>
    </Link>
  );
}

function Messages({
  session,
  chat,
  state,
  host,
}: {
  session: AiSession;
  chat: AgentChat;
  state: ChatState;
  host: string;
}) {
  const { t } = useT('settings');
  const subscribe = useCallback((listener: () => void) => session.subscribe(listener), [session]);
  const ai = useSyncExternalStore(subscribe, session.state);
  const end = useRef<HTMLDivElement>(null);
  const { held, changed } = useProviderShown(ai.failure, host);
  const shown = ai.messages.length + state.proposals.length;
  // Braces: Chromium's scrollIntoView now answers a promise, which isn't a cleanup.
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [shown, ai.messages]);
  const results = toolResults(ai.messages);
  const links = useSpacesLinks(
    useMemo(() => state.scope.map((place) => place.spaceId), [state.scope]),
  );
  let turn = 0;
  return (
    <>
      <div className="grid min-h-0 flex-1 content-start gap-3 overflow-y-auto px-4 py-3">
        {ai.messages.length === 0 && <AiDisclosure host={host} />}
        {ai.messages.map((message, index) => {
          if (message.role === 'user') {
            const sent = state.turns[turn++];
            return (
              <UserMessage key={index} message={sent?.message ?? [message.text]} turn={sent} />
            );
          }
          if (message.role === 'assistant')
            return (
              <AssistantMessage
                key={index}
                message={message}
                streaming={ai.status === 'running' && index === ai.messages.length - 1}
                links={links}
                results={results}
                chat={chat}
                // Its own calls' proposals: calls of other replies may have the same IDs.
                proposals={state.proposals.filter((item) => item.step === index)}
                applying={state.applying}
              />
            );
          return null;
        })}
        <ApproveAll chat={chat} proposals={state.proposals} busy={state.applying} />
        {state.seen.length > 0 && (
          <p className="text-xs text-muted-foreground">
            <Trans
              t={t}
              i18nKey="chat.seen"
              components={{
                pages: (
                  <>
                    {listedInText(
                      state.seen.map((page) => <PageLink key={page.pageId} page={page} />),
                      'unit',
                    )}
                  </>
                ),
              }}
            />
          </p>
        )}
        {ai.finish === 'stopped' && (
          <p role="status" className="text-xs text-muted-foreground">
            {state.changed.length > 0 ? t('chat.stoppedChanged') : t('chat.stopped')}
          </p>
        )}
        <ErrorLine error={ai.failure && aiFailureOf(t, ai.failure)} />
        <div ref={end} />
      </div>
      <Composer
        chat={chat}
        host={host}
        replying={ai.status === 'running'}
        applying={state.applying}
        disabled={state.phase !== 'ready'}
        held={held}
        changed={changed}
      />
    </>
  );
}

function UserMessage({
  message,
  turn,
}: {
  message: ChatMessage;
  turn: ChatState['turns'][number] | undefined;
}) {
  const { t } = useT('settings');
  return (
    <div className="grid min-w-0 grid-cols-1 justify-items-end gap-1">
      {turn?.context && (
        <span className="flex items-center gap-1 text-xs text-muted-foreground">
          <FileText className="size-3" strokeWidth={1.75} />
          <span>
            <Trans
              t={t}
              i18nKey="chat.included"
              components={{ title: <Name>{turn.context.title}</Name> }}
            />
          </span>
        </span>
      )}
      <p className="max-w-[90%] rounded-card bg-primary px-3 py-2 text-sm whitespace-pre-wrap text-primary-foreground">
        {message.map((part, index) =>
          typeof part === 'string' ? part : <MentionLink key={index} mention={part} />,
        )}
      </p>
    </div>
  );
}

/** The assistant's words, as Markdown, and what its tools did. */
function AssistantMessage({
  message,
  streaming,
  links,
  results,
  chat,
  proposals,
  applying,
}: {
  message: Extract<AiMessage, { role: 'assistant' }>;
  /** Its words are still arriving. */
  streaming: boolean;
  links: ReadingLinks;
  results: ReturnType<typeof toolResults>;
  chat: AgentChat;
  proposals: readonly ProposalItem[];
  /** Approved proposals are being made: one batch at a time. */
  applying: boolean;
}) {
  return (
    <div className="grid gap-1.5">
      {message.text.trim() && <ReplyText text={message.text} streaming={streaming} links={links} />}
      {message.toolCalls.map((call) => {
        const result = results.get(call.id);
        return (
          <div key={call.id} className="grid gap-1.5">
            <ToolCallLine call={call} result={result} />
            {proposals
              .filter((item) => item.callId === call.id)
              .map((item) => (
                <ProposalCard key={item.proposal.id} item={item} chat={chat} busy={applying} />
              ))}
          </div>
        );
      })}
    </div>
  );
}

/** The catalog's word for each state a proposal can be in, under `chat.proposal.state`. */
const STATE_LABELS = {
  pending: 'pending',
  applying: 'applying',
  merging: 'merging',
  done: 'done',
  rejected: 'rejected',
  dropped: 'dropped',
  stale: 'notApplied',
  refused: 'notApplied',
  failed: 'notApplied',
  revoked: 'dropped',
} as const satisfies Record<ProposalItem['state'], string>;

/** With more than one proposal waiting, approve them all at once. */
function ApproveAll({
  chat,
  proposals,
  busy,
}: {
  chat: AgentChat;
  proposals: readonly ProposalItem[];
  busy: boolean;
}) {
  const { t } = useT('settings');
  const pending = proposals.filter((item) => item.state === 'pending');
  if (pending.length < 2) return null;
  return (
    <div className="grid gap-1 rounded-card bg-muted p-3">
      <Button
        size="sm"
        disabled={busy}
        onClick={() =>
          void chat.approve(
            pending.map((item) => item.proposal.id),
            saveOpenDraft,
          )
        }
      >
        {t('chat.proposal.approveAll', { count: pending.length })}
      </Button>
      <p className="text-xs text-muted-foreground">{t('chat.proposal.approveAllNote')}</p>
    </div>
  );
}

/** One proposal, to approve or reject on its own. */
function ProposalCard({
  item,
  chat,
  busy,
}: {
  item: ProposalItem;
  chat: AgentChat;
  busy: boolean;
}) {
  const { t } = useT('settings');
  const { proposal, state, message } = item;
  return (
    <article
      aria-label={t('chat.proposal.label', { id: proposal.id })}
      className="grid gap-2 rounded-card border p-3 text-sm"
    >
      <header className="flex items-start gap-2">
        <span className="min-w-0 flex-1 font-bold">
          {proposal.id}. <Name>{labelOf(proposal)}</Name>
        </span>
        <span
          className={cn(
            'shrink-0 rounded-full px-2 py-0.5 text-xs font-bold',
            state === 'done'
              ? 'bg-status-published text-status-published-foreground'
              : 'bg-muted text-muted-foreground',
          )}
        >
          {t(`chat.proposal.state.${STATE_LABELS[state]}`)}
        </span>
      </header>
      {proposal.summary && (
        <p className="text-xs text-muted-foreground">
          <Name>{proposal.summary}</Name>
        </p>
      )}
      <ProposalDetail proposal={proposal} />
      <ErrorLine error={message} className="text-xs" />
      {state === 'pending' && (
        <div className="flex gap-2">
          <Button
            size="sm"
            disabled={busy}
            onClick={() => void chat.approve([proposal.id], saveOpenDraft)}
          >
            {t('chat.proposal.approve')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => chat.reject(proposal.id)}
          >
            {t('chat.proposal.reject')}
          </Button>
        </div>
      )}
    </article>
  );
}

/** Exactly what approving it does: where, and the text, or the change to it. */
function ProposalDetail({ proposal }: { proposal: ProposalItem['proposal'] }) {
  const { t } = useT('settings');
  switch (proposal.kind) {
    case 'create-page':
      return (
        <>
          <p className="text-xs">
            <Trans
              t={t}
              i18nKey="chat.proposal.newDraft"
              components={{ where: <Name>{proposal.where}</Name> }}
            />
          </p>
          <Text>{proposal.markdown}</Text>
        </>
      );
    case 'create-folder':
      return (
        <p className="text-xs">
          <Trans
            t={t}
            i18nKey="chat.proposal.newFolder"
            components={{ where: <Name>{proposal.where}</Name> }}
          />
        </p>
      );
    case 'move':
      return (
        <p className="text-xs">
          <Trans
            t={t}
            i18nKey="chat.proposal.move"
            components={{
              from: <Name>{proposal.from}</Name>,
              where: <Name>{proposal.where}</Name>,
            }}
          />
        </p>
      );
    case 'edit-page':
      return <EditDetail before={proposal.before.markdown} after={proposal.markdown} />;
  }
}

/** An edit's change to the draft, as a line diff. */
function EditDetail({ before, after }: { before: string; after: string }) {
  const { t } = useT('settings');
  return (
    <>
      <p className="text-xs">{t('chat.proposal.edit')}</p>
      {before !== after && <LineDiff before={before} after={after} />}
    </>
  );
}

/**
 * The message box, with the page on screen offered to include. It goes
 * only with the next message, and only if the person includes it;
 * moving to another page offers that page instead.
 */
function Composer({
  chat,
  host,
  replying,
  applying,
  disabled,
  held,
  changed,
}: {
  chat: AgentChat;
  /** The AI provider's, as shown: a message goes nowhere else. */
  host: string;
  /** The assistant is writing a reply or running its tools. */
  replying: boolean;
  /** Approved proposals are being made. */
  applying: boolean;
  disabled: boolean;
  /** Nothing goes until the server's AI status is read again (`useProviderShown`). */
  held: boolean;
  /** The provider isn't the one a message was refused for: where messages go is said again. */
  changed: boolean;
}) {
  const { t } = useT('settings');
  const { page } = useChatStore();
  const [message, setMessage] = useState<ChatMessage>([]);
  const text = messageText(message, t('chat.untitled'));
  const latest = useRef(message);
  latest.current = message;
  const Box = useMentionBox();
  const [included, setIncluded] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // From Send until the reply starts. After Stop, a tool call still settling isn't shown as work.
  const [starting, setStarting] = useState(false);
  if (starting && replying) setStarting(false);
  // A message on its way, from this box or one drawn before it (#1411).
  const taken = useSyncExternalStore(chat.subscribe, () => chat.state().sending);
  const running = replying || applying;
  const busy = running || taken;
  const including = page !== null && included === page.pageId;
  const send = async () => {
    const trimmed = trimMessage(message);
    // The chat as it is now, not as last drawn: a second press comes before that.
    const now = chat.state();
    if (
      trimmed.length === 0 ||
      held ||
      now.sending ||
      now.applying ||
      chat.session()?.state().status === 'running'
    )
      return;
    setError(null);
    setStarting(true);
    try {
      const sent = chat.send(trimmed, including ? page : null, host);
      setMessage([]);
      setIncluded(null);
      await sent;
    } catch (caught) {
      // Back in the box, unless something new was typed meanwhile, as while the page was read.
      if (trimMessage(latest.current).length === 0) {
        setMessage(trimmed);
        // With the page that was to go with it.
        if (including) setIncluded(page.pageId);
      }
      // The chat's own refusal, written for the model, shows translated here too.
      const refusal = caught instanceof Error ? refusalKey(caught.message) : null;
      setError(
        refusal
          ? t(refusal, { number: MAX_PENDING })
          : caught instanceof Error
            ? caught.message
            : t('chat.sendFailed'),
      );
    } finally {
      setStarting(false);
    }
  };
  return (
    <ChatComposer
      text={text}
      onText={(typed) => setMessage(typed ? [typed] : [])}
      box={
        Box && Box !== 'failed'
          ? (given) => (
              <Box
                {...given}
                message={message}
                onMessage={setMessage}
                load={() => chat.mentionable()}
              />
            )
          : undefined
      }
      placeholder={t('chat.placeholder')}
      offer={
        <>
          <StatusFailed />
          {changed && <AiWhere host={host} />}
          {page && (
            <button
              type="button"
              aria-pressed={including}
              onClick={() => setIncluded(including ? null : page.pageId)}
              className={cn(
                'flex w-fit max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs',
                including
                  ? 'border-primary bg-primary/10 font-bold text-primary'
                  : 'text-muted-foreground hover:bg-accent active:tint-strong',
              )}
            >
              <FileText className="size-3.5 shrink-0" strokeWidth={1.75} />
              <span className="truncate">
                <Trans
                  t={t}
                  i18nKey={including ? 'chat.including' : 'chat.include'}
                  components={{ title: <Name>{page.title}</Name> }}
                />
              </span>
            </button>
          )}
        </>
      }
      error={error}
      working={running || starting || taken}
      running={running}
      disabled={disabled || Box === null}
      canSend={!disabled && !held && !busy && text.trim() !== ''}
      onSend={() => void send()}
      onStop={() => chat.stop()}
    />
  );
}
