// The assistant (#1274), from a page's "…" menu, as the web's page chat
// (`packages/ui/src/ai/chat-column.tsx`, `chat-panel.tsx`): which
// assistant, model and folders are in use; the page it was opened from
// goes with a message only when the person includes it; and the
// assistant's proposals wait here for the person to approve or reject each.
// The chat itself is the client library's (`AssistantChat`), kept for the
// session across pages (`assistantStore`), as the web keeps it.
import { useIsFocused } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { QueryObserver, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AiFailure, AiMessage, AiSession } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import type { ChatMessage, Mention, MentionDraft, WrittenDraft } from '@wikistow/client/assistant';
import { aiRoutes, type IdentityId, type PageId, type SpaceId } from '@wikistow/contracts';
import * as Clipboard from 'expo-clipboard';
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentRef,
  type ReactNode,
} from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextStyle,
} from 'react-native';
import { useHeaderHeight } from '@react-navigation/elements';
import {
  activityText,
  aiSessionOpener,
  assistantStore,
  beforeEdit,
  heldChange,
  diffLines,
  failureText,
  labelText,
  mentionChoices,
  mentionLabel,
  mentionPath,
  mentionsChanged,
  outputText,
  pieces,
  placeText,
  stateText,
  type Chat,
  type ChatState,
  type PageRef,
  type ProposalItem,
} from '../assistant';
import { noteActivity } from '../activity';
import { aiProvider, confirm, confirmedOf, guardedFetch, keepCurrent } from '../ai-provider';
import { answerWithin } from '../deadline';
import { ORDER, type PageAction } from '../page-actions';
import { isolated, shown } from '../pages';
import { space, themed, useColors } from '../theme';
import { saveEditorsOf } from '../unsaved';
import { SESSION_WAIT_MS } from '../unlock';
import { filled, type Words } from '../words';
import type { PageShown } from './PageActions';
import { live, treeOptions, type PagesParams, type PagesTools } from './PagesTab';
import { ChosenMentions, MentionBadge, MentionList, sayPath } from './AssistantMentions';
import { Button, Problem } from './parts';
import { ReplyMarkdown, type MdNode, type ReplyLinks } from './ReplyMarkdown';
import { Line, SmallButton, Status, useStyles as useParts } from './sharing-parts';
import { useTitleUnder, useTrustNow } from './trust-now';
import { checkedUnder } from '../trust-checked';

/** Whether `error` is the server saying the session ended. */
export const endedSession = (error: unknown) =>
  error instanceof ApiError && error.code === 'unauthenticated';

/**
 * Whether this server has AI set up, and with which provider and model, as
 * the web's `aiStatusQuery`, and at which of this phone's AI settings saves
 * it was read (`aiProvider`, #1422).
 */
export const aiStatusOptions = (tools: PagesTools) => ({
  queryKey: ['ai-status'],
  queryFn: async () => {
    const generation = aiProvider.generation();
    // The server's word that the session ended signs the account out, from the read itself.
    const status = await tools.ctx.api.call(aiRoutes.status).catch((error: unknown) => {
      if (endedSession(error)) tools.signedOut();
      throw error;
    });
    return { ...status, generation };
  },
  staleTime: 5 * 60_000,
});

/**
 * After a reply failed as `changed`, the AI status is read again, as the
 * web's `useProviderShown`: `reading` from the refusal until it has been, for
 * Send to wait, and `changed` once the chat shows another host than the one
 * refused, for the message box to say where messages go now.
 */
export function useProviderChanged(failure: AiFailure | null, host: string) {
  const queries = useQueryClient();
  const refused = failure?.code === 'changed' ? failure : null;
  // The refusal the status was read again for.
  const [readFor, setReadFor] = useState<AiFailure | null>(null);
  useEffect(() => {
    if (!refused) return;
    let gone = false;
    void queries.invalidateQueries({ queryKey: ['ai-status'] }).then(() => {
      if (!gone) setReadFor(refused);
    });
    return () => {
      gone = true;
    };
  }, [refused, queries]);
  return {
    reading: refused !== null && readFor !== refused,
    changed: refused !== null && refused.host !== host,
  };
}

/**
 * Assistant, in the page's "…" menu, when the server has AI, as the web's
 * page header has it. Opening it needs the connection.
 */
export function useAssistantAction({
  tools,
  navigation,
  page,
  title,
  titleAt,
  live: online,
}: PageShown): PageAction | null {
  const { data } = useQuery({ ...aiStatusOptions(tools), enabled: online() });
  if (!data?.enabled) return null;
  const w = tools.words.assistant;
  return {
    id: 'assistant',
    label: w.title,
    icon: 'sparkles',
    place: 'menu',
    order: ORDER.assistant,
    waits: online() ? null : tools.words.pagePublish.needsConnection,
    run: () =>
      navigation.push('Assistant', {
        page: { ...page, title: title || w.untitled, trustAt: titleAt },
      }),
  };
}

type Props = NativeStackScreenProps<PagesParams, 'Assistant'> & { tools: PagesTools };

export function AssistantScreen({ route, navigation, tools }: Props) {
  const parts = useParts();
  const styles = useStyles();
  const headerHeight = useHeaderHeight();
  const { words, ctx } = tools;
  const w = words.assistant;
  const { data, error, stale } = useAiStatus(tools);
  const chat = useSyncExternalStore(assistantStore.subscribe, () => assistantStore.chatOf(ctx));
  // The page it was opened from, by its title only while the phone trusts
  // what it did as that was checked: after a narrowing, neither offered nor
  // sent by it (#1479).
  // What it sends notes the trust its title was checked under, which the
  // message it makes is shown by (`includedTitle`).
  const from = route.params.page;
  const fromTitle = useTitleUnder(ctx, from?.title ?? '', from?.trustAt);
  const trustNow = useTrustNow(ctx);
  const page = useMemo<Included | null>(
    () =>
      from
        ? {
            spaceId: from.spaceId,
            pageId: from.pageId,
            title: fromTitle ?? w.untitled,
            ...(fromTitle !== null && { trustAt: trustNow }),
          }
        : null,
    [from, fromTitle, trustNow, w],
  );
  return (
    <KeyboardAvoidingView
      style={styles.fill}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      keyboardVerticalOffset={headerHeight}
      testID="assistant"
    >
      {/* What the server last said: a refresh that fails meanwhile, as offline, takes nothing away. */}
      {!data && error ? (
        <View style={parts.screen}>
          <Problem>{w.statusFailed}</Problem>
        </View>
      ) : !data ? (
        <ActivityIndicator style={styles.loading} />
      ) : !data.enabled ? (
        <View style={parts.screen}>
          <Line muted>{w.off}</Line>
        </View>
      ) : chat ? (
        <Conversation
          key={chat.state().agent.agentId}
          tools={tools}
          chat={chat}
          // The provider may have changed since: nothing more is sent while the
          // server is asked again, nor after it failed to say.
          stale={stale}
          provider={data}
          page={page}
          navigation={navigation}
        />
      ) : (
        <ChooseAgent tools={tools} host={data.host} navigation={navigation} />
      )}
    </KeyboardAvoidingView>
  );
}

type Navigation = Props['navigation'];

/** Where a conversation goes and how long it lasts, as the web's `AiDisclosure`. */
function Disclosure({ words, host }: { words: Words; host: string }) {
  const w = words.assistant;
  return (
    <View style={{ gap: 6 }}>
      <Line muted>{filled(w.disclosureWhere, { host })}</Line>
      <Line muted>{w.disclosureKept}</Line>
    </View>
  );
}

/** Pick which assistant to talk to, or add one, as the web's `ChooseAgent`. */
function ChooseAgent({
  tools,
  host,
  navigation,
}: {
  tools: PagesTools;
  host: string;
  navigation: Navigation;
}) {
  const parts = useParts();
  const styles = useStyles();
  const queries = useQueryClient();
  const { ctx, library, words, server } = tools;
  const w = words.assistant;
  // Read again each time the screen shows, as after adding one.
  const focused = useIsFocused();
  const agents = useMemo(
    () => (focused ? library.assistant.listAppAgents(ctx.contacts.book.payloads) : []),
    [focused, ctx, library],
  );
  const [chosen, setChosen] = useState<IdentityId | null>(null);
  const agentId = agents.some((a) => a.agentId === chosen) ? chosen : (agents[0]?.agentId ?? null);
  const start = () => {
    const agent = library.assistant
      .listAppAgents(ctx.contacts.book.payloads)
      .find((a) => a.agentId === agentId);
    if (!agent) return;
    const { chat, ended } = startChat(tools, agent, queries);
    assistantStore.start(ctx, chat, ended);
  };
  return (
    <ScrollView contentContainerStyle={parts.screen} keyboardShouldPersistTaps="handled">
      {agents.length === 0 ? (
        <Line muted>{w.chooseIntro}</Line>
      ) : (
        <View style={parts.stack} accessibilityRole="radiogroup">
          {agents.map((agent) => (
            <Pressable
              key={agent.agentId}
              testID={`assistant-agent-${agent.name}`}
              accessibilityRole="radio"
              accessibilityState={{ checked: agent.agentId === agentId }}
              onPress={() => setChosen(agent.agentId)}
              style={[parts.row, styles.choice]}
            >
              <Text style={parts.line}>{agent.agentId === agentId ? '◉' : '○'}</Text>
              <Text style={[parts.name, parts.rowText]}>{shown(agent.name)}</Text>
            </Pressable>
          ))}
          <Button testID="assistant-start" label={w.chooseStart} onPress={start} />
        </View>
      )}
      <Button
        testID="assistant-add"
        quiet={agents.length > 0}
        label={w.chooseAdd}
        onPress={() => navigation.push('AddAssistant')}
      />
      <Disclosure words={words} host={host || server} />
    </ScrollView>
  );
}

/**
 * A chat with `agent`: its AI conversation through the session's own
 * `fetch`, its agent's session through a `fetch` of its own with its token,
 * and what it changes loaded again, as the web's `contentChanged`.
 */
export function startChat(
  tools: PagesTools,
  agent: { agentId: IdentityId; name: string },
  queries: ReturnType<typeof useQueryClient>,
): { chat: Chat; ended: AbortController } {
  const { ctx, library, words, server } = tools;
  const lib = library.assistant;
  const direct: typeof fetch = tools.fetch ?? ((url, init) => fetch(url, init));
  // Each model request only while the provider is the one the person sent under (#1422):
  // otherwise the reply stops before it, as a reply running when a save starts.
  const send = guardedFetch(
    direct,
    () => confirmedOf(chat),
    () => chat.session()?.stop(),
  );
  // The agent's own requests carry its token, never the person's cookie, and follow no
  // redirect; ending the chat (a lock, New conversation) gives up those under way (`ended`).
  const ended = new AbortController();
  const own = answerWithin(
    (url, init) => fetch(url, { ...init, redirect: 'error' }),
    SESSION_WAIT_MS,
    ended.signal,
  );
  const chat = new lib.AssistantChat(ctx, agent, {
    onChanged: ({ spaceId }) => {
      void queries.invalidateQueries({ queryKey: ['page', spaceId] });
      void queries.invalidateQueries({ queryKey: ['tree', spaceId] });
    },
    openSession: aiSessionOpener(lib, server, send),
    label: (proposal) => labelText(words.assistant, lib.proposalLabel(proposal)),
    held: (error) => heldChange(words, error),
    connection: { baseUrl: server, fetch: (url, init) => own(url, init) },
  });
  return { chat, ended };
}

type Provider = { host: string; model: string; generation: number };

/** The AI status being read again, or failed to be, with how to try again. */
export type Stale = { failed: boolean; retry: () => void } | null;

/**
 * The server's AI status for a screen with a conversation, and whether it is
 * `stale`: being read again, or couldn't be. The provider may have changed
 * since, so nothing is sent then.
 */
export function useAiStatus(tools: PagesTools) {
  const status = useQuery(aiStatusOptions(tools));
  const data = status.data;
  // Read before this phone's own AI settings save, or while one goes, the
  // status may name the provider the save replaced (#1422): it is read again
  // once no save goes, here, as the save's own reload may have gone to the
  // query client a lock since replaced. What it said stays shown meanwhile.
  useSyncExternalStore(aiProvider.subscribe, aiProvider.generation);
  const current = data !== undefined && aiProvider.holds(data.generation);
  const queries = useQueryClient();
  useEffect(
    // Reading only when it asks (`refetch`): a failed read waits for Try again.
    () => keepCurrent(new QueryObserver(queries, { ...aiStatusOptions(tools), enabled: false })),
    [queries, tools],
  );
  const stale: Stale =
    status.isError || status.isFetching || !current
      ? { failed: status.isError && !status.isFetching, retry: () => void status.refetch() }
      : null;
  return { data, error: status.error, stale };
}

function Conversation({
  tools,
  chat,
  provider,
  page,
  navigation,
  stale,
}: {
  tools: PagesTools;
  chat: Chat;
  provider: Provider;
  page: PageRef | null;
  navigation: Navigation;
  /** The server's AI status is being read again, or couldn't be (`failed`): sending waits. */
  stale: Stale;
}) {
  const parts = useParts();
  const w = tools.words.assistant;
  const state = useSyncExternalStore(chat.subscribe, chat.state);
  const session = chat.session();
  const openPage = useCallback(
    (to: { spaceId: string; pageId: string; title?: string; heading?: string; draft?: boolean }) =>
      navigation.push('Page', {
        spaceId: to.spaceId as SpaceId,
        pageId: to.pageId as PageId,
        title: to.title ?? '',
        emoji: null,
        // What it changed or looked at, in the draft, as the web links them; a
        // reply's wikilink as the page opens itself, as the web's do.
        ...(to.draft && { view: 'draft' as const }),
        ...(to.heading && { heading: to.heading }),
      }),
    [navigation],
  );
  const openMention = useCallback(
    (mention: Mention) => {
      const { spaceId } = mention;
      if (mention.kind === 'page') openPage({ spaceId, pageId: mention.id, title: mention.name });
      else navigation.push('Tree', { spaceId, folderId: mention.id, title: shown(mention.name) });
    },
    [navigation, openPage],
  );
  return (
    <View style={{ flex: 1 }}>
      <About tools={tools} state={state} provider={provider} />
      {state.phase === 'opening' && (
        <View style={parts.screen}>
          <Status>{filled(w.opening, { name: isolated(shown(state.agent.name)) })}</Status>
        </View>
      )}
      {state.failure && (
        <View style={{ paddingHorizontal: space.medium, paddingTop: space.small }}>
          <Problem>
            {state.phase === 'failed'
              ? filled(w.openFailed, { failure: state.failure })
              : state.phase === 'revoked'
                ? w.revoked
                : state.failure}
          </Problem>
        </View>
      )}
      {session && (
        <Messages
          tools={tools}
          session={session}
          chat={chat}
          state={state}
          host={provider.host}
          at={provider.generation}
          page={page}
          openPage={openPage}
          openMention={openMention}
          stale={stale}
        />
      )}
    </View>
  );
}

/**
 * The page a message included, as the phone offered it: its title, and
 * what the phone trusted as that was checked (`trustAt`), none for Untitled.
 */
type Included = PageRef & { trustAt?: number };

/**
 * The title a message says it included, only while the phone trusts what
 * it did as that was checked; Untitled after (#1479), a message sent
 * before a narrowing, or one still being sent as it came, included.
 */
const includedTitle = (context: Included, trustNow: number, untitled: string): string =>
  context.trustAt === undefined || checkedUnder(context.trustAt, trustNow)
    ? context.title
    : untitled;

type OpenPage = (page: {
  spaceId: string;
  pageId: string;
  title?: string;
  heading?: string;
  draft?: boolean;
}) => void;

/** Which assistant and model this chat uses, and New conversation: in sight above the conversation. */
function About({
  tools,
  state,
  provider,
}: {
  tools: PagesTools;
  state: ChatState;
  provider: Provider;
}) {
  const parts = useParts();
  const styles = useStyles();
  const w = tools.words.assistant;
  return (
    <View style={styles.about}>
      <View style={styles.aboutLine}>
        <Text style={[parts.small, parts.bold, styles.grow]} numberOfLines={1}>
          {shown(state.agent.name)}
        </Text>
        <SmallButton
          testID="assistant-new"
          label={w.aboutNew}
          onPress={() => assistantStore.endFor(tools.ctx)}
        />
      </View>
      {/* A row of its own, the screen's width, so where messages go always shows whole. */}
      <Text style={parts.small} testID="assistant-provider">
        {filled(w.aboutModel, { model: provider.model, host: provider.host })}
      </Text>
    </View>
  );
}

/**
 * The folders it works in and the pages it changed, as the web's About
 * says them: at the top of the conversation, which scrolls, so however
 * many there are the message box stays in sight.
 */
function Scope({
  tools,
  state,
  openPage,
}: {
  tools: PagesTools;
  state: ChatState;
  openPage: OpenPage;
}) {
  const parts = useParts();
  const styles = useStyles();
  const w = tools.words.assistant;
  const places = state.scope.map((place) => shown(placeText(w, place))).join(', ');
  if (state.scope.length === 0 && state.changed.length === 0) return null;
  return (
    <View style={parts.stack}>
      {state.scope.length > 0 && (
        <Text style={parts.small}>{filled(state.canEdit ? w.worksIn : w.readsIn, { places })}</Text>
      )}
      {state.changed.length > 0 && (
        <Text style={parts.small} testID="assistant-changed">
          {pieces(w.changed, {
            pages: state.changed.map((changed, index) => (
              <Text key={index}>
                {index > 0 ? ', ' : ''}
                {changed.pageId ? (
                  <Text
                    style={styles.link}
                    accessibilityRole="link"
                    onPress={() =>
                      openPage({
                        spaceId: changed.spaceId,
                        pageId: changed.pageId as string,
                        draft: true,
                      })
                    }
                  >
                    {shown(changed.label)}
                  </Text>
                ) : (
                  shown(changed.label)
                )}
              </Text>
            )),
          })}
        </Text>
      )}
    </View>
  );
}

/**
 * Where an assistant's wikilinks go, as the web's `useSpacesLinks`: the
 * pages the person can open in the spaces it works in, by title across
 * them all, from the Pages tab's own trees (`treeOptions`), so they follow
 * the space's changes. Until every space's tree is known, and while any
 * failed to load again, each link is its text.
 */
function useReplyLinks(tools: PagesTools, state: ChatState, openPage: OpenPage): ReplyLinks {
  const lib = tools.library.assistant;
  const spaceIds = useMemo(
    () => [...new Set(state.scope.map((place) => place.spaceId))].sort(),
    [state.scope],
  );
  const combine = useCallback(
    (results: { data?: unknown; isError: boolean }[]) => {
      if (spaceIds.length === 0 || results.some((result) => !result.data || result.isError)) {
        return null;
      }
      const pages: ReturnType<typeof lib.linkablePages> = [];
      const spaces = new Map<string, string>();
      results.forEach((result, index) => {
        const tree = result.data as Parameters<typeof lib.linkablePages>[0];
        for (const page of lib.linkablePages(tree)) {
          pages.push(page);
          spaces.set(page.id, spaceIds[index] ?? '');
        }
      });
      return { pages, spaces };
    },
    [spaceIds, lib],
  );
  const data = useQueries({
    queries: spaceIds.map((spaceId) => treeOptions(tools, spaceId)),
    combine,
  });
  return useMemo<ReplyLinks>(
    () => ({
      page: (node) => {
        if (!data || node.type !== 'wikilink') return null;
        const [found] = lib.resolveLinked([node as never], {
          pages: data.pages,
          selfId: '',
          table: new Map(),
        });
        const pageId = found?.status === 'resolved' ? found.targets[0] : undefined;
        const spaceId = pageId ? data.spaces.get(pageId) : undefined;
        if (!pageId || !spaceId) return null;
        const heading = typeof node.heading === 'string' && node.heading ? node.heading : null;
        return { spaceId, pageId, ...(heading && { heading: lib.headingId(heading) }) };
      },
      openPage,
      openUrl: (url) => void tools.openInBrowser(url).catch(() => {}),
    }),
    [data, lib, openPage, tools],
  );
}

function Messages({
  tools,
  session,
  chat,
  state,
  host,
  at,
  page,
  openPage,
  openMention,
  stale,
}: {
  tools: PagesTools;
  session: AiSession;
  chat: Chat;
  state: ChatState;
  host: string;
  /** Which AI settings save the provider shown was read at (`aiProvider`). */
  at: number;
  page: PageRef | null;
  openPage: OpenPage;
  openMention: (mention: Mention) => void;
  stale: Stale;
}) {
  const parts = useParts();
  const styles = useStyles();
  const { words, library } = tools;
  const w = words.assistant;
  const lib = library.assistant;
  const subscribe = useCallback((listener: () => void) => session.subscribe(listener), [session]);
  const ai = useSyncExternalStore(subscribe, session.state);
  const trustNow = useTrustNow(tools.ctx);
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const results = lib.toolResults(ai.messages);
  const { reading, changed } = useProviderChanged(ai.failure, host);
  const links = useReplyLinks(tools, state, openPage);
  const approve = (ids: number[]) =>
    void chat.approve(ids, (pageId) =>
      beforeEdit(words, {
        saveEditors: () => saveEditorsOf(pageId),
        live: () => live(tools),
        waiting: async () => {
          const queue = tools.ctx.keptContent?.queue;
          if (!queue) return (await tools.ctx.heldChanges?.holds([pageId])) ? 1 : 0;
          const waiting = await queue.waitingNow(pageId).catch(() => null);
          return waiting === null ? null : waiting.length;
        },
      }),
    );
  let turn = 0;
  const pending = state.proposals.filter((item) => item.state === 'pending');
  return (
    <>
      <ScrollView
        ref={scroll}
        style={styles.grow}
        contentContainerStyle={[parts.screen, styles.messages]}
        keyboardShouldPersistTaps="handled"
        onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}
        testID="assistant-messages"
      >
        <Scope tools={tools} state={state} openPage={openPage} />
        {ai.messages.length === 0 && <Disclosure words={words} host={host} />}
        {ai.messages.map((message, index) => {
          if (message.role === 'user') {
            const sent = state.turns[turn++];
            return (
              <UserMessage
                key={index}
                tools={tools}
                message={sent?.message ?? [message.text]}
                openMention={openMention}
                included={sent?.context ? includedTitle(sent.context, trustNow, w.untitled) : null}
              />
            );
          }
          if (message.role === 'assistant')
            return (
              <AssistantMessage
                key={index}
                tools={tools}
                message={message}
                streaming={ai.status === 'running' && index === ai.messages.length - 1}
                links={links}
                results={results}
                // Its own calls' proposals: calls of other replies may have the same IDs.
                proposals={state.proposals.filter((item) => item.step === index)}
                busy={state.applying}
                approve={approve}
                reject={(id) => chat.reject(id)}
              />
            );
          return null;
        })}
        {pending.length >= 2 && (
          <View style={[parts.note, parts.stack]}>
            <Button
              testID="assistant-approve-all"
              label={filled(w.approveAll, { count: String(pending.length) })}
              disabled={state.applying}
              onPress={() => approve(pending.map((item) => item.proposal.id))}
            />
            <Text style={parts.small}>{w.approveAllNote}</Text>
          </View>
        )}
        {state.seen.length > 0 && (
          <Text style={parts.small}>
            {pieces(w.seen, {
              pages: state.seen.map((seen, index) => (
                <Text key={seen.pageId}>
                  {index > 0 ? ', ' : ''}
                  <Text
                    style={styles.link}
                    accessibilityRole="link"
                    onPress={() => openPage({ ...seen, draft: true })}
                  >
                    {shown(seen.title)}
                  </Text>
                </Text>
              )),
            })}
          </Text>
        )}
        {ai.finish === 'stopped' && (
          <Status>{state.changed.length > 0 ? w.stoppedChanged : w.stopped}</Status>
        )}
        {ai.failure && (
          <Problem>{failureText(w, ai.failure.code, lib.sessionFailureDetail(ai.failure))}</Problem>
        )}
      </ScrollView>
      <Composer
        tools={tools}
        chat={chat}
        page={page}
        replying={ai.status === 'running'}
        applying={state.applying}
        disabled={state.phase !== 'ready' || stale !== null || reading}
        stale={stale}
        changed={changed}
        host={host}
        at={at}
      />
    </>
  );
}

function UserMessage({
  tools,
  message,
  openMention,
  included,
}: {
  tools: PagesTools;
  message: ChatMessage;
  openMention: (mention: Mention) => void;
  included: string | null;
}) {
  const parts = useParts();
  const styles = useStyles();
  return (
    <View style={styles.mine}>
      {included !== null && (
        <Text style={parts.small}>
          {filled(tools.words.assistant.included, { title: shown(included) })}
        </Text>
      )}
      {message.every((part) => typeof part === 'string') ? (
        <Text style={styles.bubble} selectable>
          {message.join('')}
        </Text>
      ) : (
        <BadgedMessage tools={tools} message={message} openMention={openMention} />
      )}
    </View>
  );
}

/**
 * A message with badges in it. To a screen reader it is one thing, read with
 * their names, and an action for each says its path: VoiceOver finds no view
 * inside a text. Copied whole, by a press and hold, it has the names too,
 * which text selected around a view leaves out.
 */
function BadgedMessage({
  tools,
  message,
  openMention,
}: {
  tools: PagesTools;
  message: ChatMessage;
  openMention: (mention: Mention) => void;
}) {
  const parts = useParts();
  const styles = useStyles();
  const { words } = tools;
  const w = words.assistant;
  const [copied, setCopied] = useState(false);
  const plain = message
    .map((part) => (typeof part === 'string' ? part : mentionLabel(part, words)))
    .join('');
  const mentions = message.filter((part) => typeof part !== 'string');
  // Told apart by their paths where two have one name: iOS finds an action by its label.
  const actionLabel = (mention: Mention) => {
    const name = mentionLabel(mention, words);
    const same = mentions.filter((other) => mentionLabel(other, words) === name);
    return same.length > 1 ? `${name}, ${mentionPath(mention, words).join(' / ')}` : name;
  };
  const copy = () =>
    void Clipboard.setStringAsync(plain).then(
      () => {
        setCopied(true);
        AccessibilityInfo.announceForAccessibility(w.copiedMessage);
      },
      () => setCopied(false),
    );
  return (
    <>
      <Pressable
        testID="assistant-sent"
        accessibilityLabel={plain}
        accessibilityActions={[
          ...mentions.map((mention, index) => ({
            name: `mention-${index}`,
            label: actionLabel(mention),
          })),
          { name: 'copy', label: w.copyMessage },
        ]}
        onAccessibilityAction={({ nativeEvent: { actionName } }) => {
          if (actionName === 'copy') return copy();
          const mention = mentions[Number(actionName.replace('mention-', ''))];
          if (mention) sayPath(words, mention, () => openMention(mention));
        }}
        onLongPress={copy}
        style={styles.badgedOuter}
      >
        <Text style={[styles.bubble, styles.badged]}>
          {message.map((part, index) =>
            typeof part === 'string' ? (
              part
            ) : (
              <MentionBadge
                key={index}
                tools={tools}
                mention={part}
                open={() => openMention(part)}
                inText
                onHold={copy}
              />
            ),
          )}
        </Text>
      </Pressable>
      {copied && <Text style={parts.small}>{w.copiedMessage}</Text>}
    </>
  );
}

/** The assistant's words, as Markdown, and what its tools did. */
const AssistantMessage = memo(function AssistantMessage({
  tools,
  message,
  streaming,
  links,
  results,
  proposals,
  busy,
  approve,
  reject,
}: {
  tools: PagesTools;
  message: Extract<AiMessage, { role: 'assistant' }>;
  streaming: boolean;
  links: ReplyLinks;
  results: Map<string, { output: string; isError: boolean }>;
  proposals: readonly ProposalItem[];
  busy: boolean;
  approve: (ids: number[]) => void;
  reject: (id: number) => void;
}) {
  const parts = useParts();
  const lib = tools.library.assistant;
  const w = tools.words.assistant;
  const text = message.text;
  const root = useMemo(
    () =>
      text.trim()
        ? (lib.readComment(streaming ? lib.streamingMarkdown(text) : text) as unknown as MdNode)
        : null,
    [text, streaming, lib],
  );
  return (
    <View style={parts.stack}>
      {root && <ReplyMarkdown root={root} links={links} />}
      {message.toolCalls.map((call) => {
        const result = results.get(call.id);
        const activity = activityText(w, lib.toolActivityOf(call.name, call.input), call.name);
        const line = result?.isError
          ? filled(w.toolFailed, {
              activity,
              output: outputText(w, lib.refusalOf(result.output), result.output, lib.MAX_PENDING),
            })
          : activity;
        return (
          <View key={call.id} style={parts.stack}>
            <Text style={[parts.small, result?.isError && parts.destructive]}>
              {`${result ? (result.isError ? '✕' : '✓') : '…'} ${line}`}
            </Text>
            {proposals
              .filter((item) => item.callId === call.id)
              .map((item) => (
                <ProposalCard
                  key={item.proposal.id}
                  tools={tools}
                  item={item}
                  busy={busy}
                  approve={approve}
                  reject={reject}
                />
              ))}
          </View>
        );
      })}
    </View>
  );
});

/** One proposal, to approve or reject on its own. */
function ProposalCard({
  tools,
  item,
  busy,
  approve,
  reject,
}: {
  tools: PagesTools;
  item: ProposalItem;
  busy: boolean;
  approve: (ids: number[]) => void;
  reject: (id: number) => void;
}) {
  const parts = useParts();
  const styles = useStyles();
  const w = tools.words.assistant;
  const lib = tools.library.assistant;
  const { proposal, state, message } = item;
  return (
    <View
      style={[parts.note, parts.stack]}
      testID={`assistant-proposal-${proposal.id}`}
      accessibilityLabel={filled(w.proposalLabel, { id: String(proposal.id) })}
    >
      <View style={styles.aboutLine}>
        <Text style={[parts.line, parts.bold, styles.grow]}>
          {`${proposal.id}. ${shown(labelText(w, lib.proposalLabel(proposal)))}`}
        </Text>
        <Text style={[styles.chip, state === 'done' && styles.chipDone]}>
          {stateText(w, state)}
        </Text>
      </View>
      {proposal.summary ? <Text style={parts.small}>{shown(proposal.summary)}</Text> : null}
      <ProposalDetail tools={tools} proposal={proposal} />
      {message && <Problem>{message}</Problem>}
      {state === 'merging' && (
        <View style={parts.buttons}>
          <SmallButton
            testID={`assistant-merge-${proposal.id}`}
            label={tools.words.merge.merge}
            onPress={() => assistantStore.showMerge()}
          />
        </View>
      )}
      {state === 'pending' && (
        <View style={parts.buttons}>
          <SmallButton
            testID={`assistant-approve-${proposal.id}`}
            label={w.approve}
            disabled={busy}
            onPress={() => approve([proposal.id])}
          />
          <SmallButton
            testID={`assistant-reject-${proposal.id}`}
            label={w.reject}
            disabled={busy}
            onPress={() => reject(proposal.id)}
          />
        </View>
      )}
    </View>
  );
}

/** Exactly what approving it does: where, and the text, or the change to it. */
function ProposalDetail({
  tools,
  proposal,
}: {
  tools: PagesTools;
  proposal: ProposalItem['proposal'];
}) {
  const parts = useParts();
  const w = tools.words.assistant;
  switch (proposal.kind) {
    case 'create-page':
      return (
        <>
          <Text style={parts.small}>{filled(w.newDraft, { where: shown(proposal.where) })}</Text>
          <TextBox>{proposal.markdown}</TextBox>
        </>
      );
    case 'create-folder':
      return (
        <Text style={parts.small}>{filled(w.newFolderIn, { where: shown(proposal.where) })}</Text>
      );
    case 'move':
      return (
        <Text style={parts.small}>
          {filled(w.moveFrom, { from: shown(proposal.from), where: shown(proposal.where) })}
        </Text>
      );
    case 'edit-page':
      return (
        <>
          <Text style={parts.small}>{w.editDraft}</Text>
          {proposal.before.markdown !== proposal.markdown && (
            <LineDiff tools={tools} before={proposal.before.markdown} after={proposal.markdown} />
          )}
        </>
      );
  }
}

/** `before` and `after` as a line diff, long unchanged runs folded; `after` whole when too long. */
export function LineDiff({
  tools,
  before,
  after,
}: {
  tools: PagesTools;
  before: string;
  after: string;
}) {
  const styles = useStyles();
  const parts = useParts();
  const lib = tools.library.assistant;
  const w = tools.words.assistant;
  const lines = useMemo(() => {
    const diff = lib.lineDiff(before, after);
    return diff && diffLines(w, lib.foldDiff(diff));
  }, [before, after, lib, w]);
  if (!lines) return <TextBox>{after}</TextBox>;
  return (
    <ScrollView style={styles.box} nestedScrollEnabled accessibilityLabel={w.diffLabel}>
      {lines.map((line, index) => (
        <Text
          key={index}
          style={[
            parts.mono,
            line.kind === 'added' && styles.added,
            line.kind === 'removed' && styles.removed,
            line.kind === 'fold' && parts.small,
          ]}
        >
          {line.text}
        </Text>
      ))}
    </ScrollView>
  );
}

/** Text as it is, in the diff's box. */
function TextBox({ children }: { children: string }) {
  const styles = useStyles();
  const parts = useParts();
  return (
    <ScrollView style={styles.box} nestedScrollEnabled>
      <Text style={parts.mono} selectable>
        {children}
      </Text>
    </ScrollView>
  );
}

const EMPTY: MentionDraft = { text: '', at: [] };
const UNSPACED = { letterSpacing: 0 };

/** Each page or folder in `draft` once, for the badges over the box. */
const chosenOf = (draft: MentionDraft) => [
  ...new Map(draft.at.map(({ mention }) => [`${mention.kind}:${mention.id}`, mention])).values(),
];

/**
 * The box's text, with the name of each page or folder chosen in color.
 * React Native leaves a box as it is when it is given the text it was last
 * given, though what was typed since isn't that: `redraws` makes each
 * differ from the last, by a spacing of none said or left out.
 */
function DraftText({
  draft,
  redraws,
  style,
}: {
  draft: MentionDraft;
  redraws: number;
  style: StyleProp<TextStyle>;
}) {
  const pieces: ReactNode[] = [];
  let from = 0;
  for (const { start, end } of draft.at) {
    pieces.push(draft.text.slice(from, start));
    pieces.push(
      <Text key={start} style={style}>
        {draft.text.slice(start, end)}
      </Text>,
    );
    from = end;
  }
  return (
    <Text style={redraws % 2 === 1 && UNSPACED}>
      {pieces}
      {draft.text.slice(from)}
    </Text>
  );
}

/** What a text box says of a change: its cursor too, which React Native's types leave out. */
type Changed = { text: string; selection?: { start: number; end: number } };

/** What is typed after an `@` in the message box, and what the assistant can read, read as each starts. */
function useMentions(chat: Chat) {
  const [typed, setTyped] = useState<Typed>(null);
  const [listed, setListed] = useState<{ all: readonly Mention[] | null; failed: boolean }>({
    all: null,
    failed: false,
  });
  const now = useRef<Typed>(null);
  const offer = (next: Typed) => {
    const before = now.current;
    now.current = next;
    setTyped(next);
    if (!next || next.from === before?.from) return;
    setListed(({ all }) => ({ all, failed: false }));
    chat.mentionable().then(
      (all) => setListed({ all, failed: false }),
      // One read before still serves: sending checks each.
      () => setListed(({ all }) => ({ all, failed: true })),
    );
  };
  return { typed, listed, offer, /** As it is now, which may not be drawn yet. */ now };
}
type Typed = { from: number; to: number; query: string } | null;

/**
 * The message box, with the page the chat was opened from offered to
 * include: it goes only with the next message, and only if included.
 */
function Composer({
  tools,
  chat,
  page,
  replying,
  applying,
  disabled,
  stale,
  changed,
  host,
  at,
}: {
  tools: PagesTools;
  chat: Chat;
  page: PageRef | null;
  replying: boolean;
  applying: boolean;
  disabled: boolean;
  stale: Stale;
  /** The provider isn't the one a message was refused for: where messages go is said again. */
  changed: boolean;
  /** The AI provider's, as shown: a message goes nowhere else (#1415). */
  host: string;
  at: number;
}) {
  const parts = useParts();
  const styles = useStyles();
  const colors = useColors();
  const { words, library } = tools;
  const w = words.assistant;
  const lib = library.assistant;
  const [draft, setDraft] = useState<MentionDraft>(EMPTY);
  // As it is now: the box may report two changes before it is drawn again, the second
  // of the text it still has (`WrittenDraft`).
  const latest = useRef<WrittenDraft>({ draft, box: null });
  const write = (next: WrittenDraft) => {
    latest.current = next;
    setDraft(next.draft);
  };
  // Counts the drafts that aren't what the box has, each to be drawn in it (`DraftText`).
  const [redraws, setRedraws] = useState(0);
  const box = useRef<ComponentRef<typeof TextInput>>(null);
  // Where the cursor goes when the text isn't as the box had it, once that is drawn: put
  // there before, Android moves it again as it takes the text, and left alone, to the start.
  const cursorTo = useRef<number | null>(null);
  useEffect(() => {
    const at = cursorTo.current;
    if (at === null) return;
    let frame = requestAnimationFrame(() => {
      cursorTo.current = null;
      box.current?.setSelection(at, at);
      // Drawn by the next frame: what the box had before is no more.
      frame = requestAnimationFrame(() => {
        latest.current = lib.written(latest.current.draft);
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [draft, lib]);
  const mentions = useMentions(chat);
  const choices =
    mentions.typed && !disabled
      ? mentionChoices(lib, words, mentions.typed.query, mentions.listed)
      : null;
  const label = (mention: Mention) => mentionLabel(mention, words);
  const pick = (mention: Mention) => {
    if (!mentions.typed) return;
    noteActivity();
    const chosen = lib.chooseInDraft(latest.current.draft, mentions.typed, mention, label(mention));
    cursorTo.current = chosen.cursor;
    write(lib.written(chosen.draft));
    mentions.offer(null);
  };
  // Included for the next message only: chosen at a turn of the conversation, it
  // lapses once any message goes, from this screen or another one over it.
  const turns = useSyncExternalStore(chat.subscribe, () => chat.state().turns.length);
  const [includedAt, setIncludedAt] = useState<number | null>(null);
  const including = includedAt === turns;
  const setIncluding = (on: boolean) => setIncludedAt(on ? turns : null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  if (starting && replying) setStarting(false);
  // A message on its way, from this screen or one opened before it (#1411).
  const taken = useSyncExternalStore(chat.subscribe, () => chat.state().sending);
  const running = replying || applying;
  const busy = running || taken;
  const send = async () => {
    const message = lib.trimMessage(lib.messageOfDraft(latest.current.draft));
    // The chat as it is now, not as last drawn: a second press comes before that.
    const now = chat.state();
    if (message.length === 0 || disabled || now.sending || now.applying) return;
    if (chat.session()?.state().status === 'running') return;
    // Under the provider shown, as it is now: a save may have started since this was drawn.
    // Only a message that goes confirms it, so no other send's word can stand for this one's.
    if (!aiProvider.holds(at)) return;
    confirm(chat, at);
    setError(null);
    setStarting(true);
    try {
      const sent = chat.send(message, including ? page : null, host);
      write(lib.written(EMPTY));
      mentions.offer(null);
      setIncluding(false);
      await sent;
    } catch (caught) {
      // Back in the box, unless something new was typed meanwhile, which stays.
      if (latest.current.draft.text.trim() === '') {
        write(lib.written(lib.draftOf(message, label)));
        // With the page that was to go with it.
        if (including) setIncluding(true);
      }
      const refusal = caught instanceof Error ? lib.refusalOf(caught.message) : null;
      setError(
        caught instanceof lib.ChatUnreadable
          ? w.unreadable
          : caught instanceof lib.ChatMentionsChanged
            ? mentionsChanged(words, caught.changed)
            : caught instanceof lib.ChatMentionsUnchecked
              ? w.mentionUnchecked
              : refusal
                ? outputText(w, refusal, '', lib.MAX_PENDING)
                : caught instanceof Error
                  ? caught.message
                  : w.sendFailed,
      );
    } finally {
      setStarting(false);
    }
  };
  return (
    <View style={styles.composer}>
      {/* While the list is open it has the room over the keyboard, small phones having little. */}
      {page && !choices && (
        <Pressable
          testID="assistant-include"
          accessibilityRole="button"
          accessibilityState={{ selected: including }}
          onPress={() => setIncluding(!including)}
          style={[styles.include, including && styles.including]}
        >
          <Text
            numberOfLines={1}
            style={[parts.small, including && { color: colors.primary, fontWeight: '700' }]}
          >
            {filled(including ? w.including : w.include, { title: shown(page.title) })}
          </Text>
        </Pressable>
      )}
      {changed && <Line muted>{filled(w.disclosureWhere, { host })}</Line>}
      {stale?.failed && (
        <View style={styles.aboutLine}>
          <View style={styles.grow}>
            <Problem>{w.statusFailed}</Problem>
          </View>
          <SmallButton
            testID="assistant-status-retry"
            label={words.security.retry}
            onPress={stale.retry}
          />
        </View>
      )}
      {error && <Problem>{error}</Problem>}
      {(running || starting || taken) && (
        <View style={styles.aboutLine} accessibilityLiveRegion="polite">
          <ActivityIndicator size="small" color={colors.muted} />
          <Text style={parts.small}>{w.working}</Text>
        </View>
      )}
      {!choices && <ChosenMentions tools={tools} mentions={chosenOf(draft)} />}
      {choices && <MentionList tools={tools} choices={choices} onPick={pick} />}
      <View style={styles.sendLine}>
        <TextInput
          ref={box}
          testID="assistant-message"
          accessibilityLabel={w.message}
          style={[styles.input, changed && styles.shorter]}
          onChange={({ nativeEvent }) => {
            // Typing is someone using the app, for locking when idle.
            noteActivity();
            const { text, selection } = nativeEvent as Changed;
            // The text just put in it, said back.
            if (text === latest.current.draft.text) {
              latest.current = lib.written(latest.current.draft);
              return;
            }
            const edited = lib.editDraft(latest.current, text, selection?.end ?? null);
            const { draft } = edited.written;
            cursorTo.current = draft.text === text ? null : edited.cursor;
            if (draft.text !== text) setRedraws((count) => count + 1);
            write(edited.written);
            mentions.offer(lib.typedInDraft(draft, edited.cursor));
          }}
          onSelectionChange={({ nativeEvent: { selection } }) => {
            // The list goes once the cursor leaves the name typed, a letter's move aside,
            // as that is told before the letter is.
            const typed = mentions.now.current;
            if (!typed) return;
            const { start, end } = selection;
            if (start !== end || end <= typed.from || end > typed.to + 1) mentions.offer(null);
          }}
          onBlur={() => mentions.offer(null)}
          placeholder={w.placeholder}
          placeholderTextColor={colors.muted}
          multiline
          editable={!disabled}
        >
          <DraftText draft={draft} redraws={redraws} style={styles.named} />
        </TextInput>
        {running ? (
          <SmallButton testID="assistant-stop" label={w.stop} onPress={() => chat.stop()} />
        ) : (
          <SmallButton
            testID="assistant-send"
            label={w.send}
            disabled={disabled || busy || draft.text.trim() === ''}
            onPress={() => void send()}
          />
        )}
      </View>
    </View>
  );
}

const useStyles = themed((colors) => ({
  fill: { flex: 1 },
  grow: { flex: 1 },
  loading: { marginTop: space.large },
  choice: { minHeight: 48 },
  about: {
    gap: 4,
    paddingHorizontal: space.medium,
    paddingVertical: space.small,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  aboutLine: { flexDirection: 'row', alignItems: 'center', gap: space.small, flexWrap: 'wrap' },
  link: { color: colors.primary, fontWeight: '700' },
  messages: { gap: space.medium },
  mine: { alignItems: 'flex-end', gap: 4 },
  bubble: {
    maxWidth: '90%',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    overflow: 'hidden',
    backgroundColor: colors.primary,
    color: colors.onPrimary,
    fontSize: 15,
  },
  // Room for a badge in each line.
  badged: { maxWidth: '100%', lineHeight: 26 },
  badgedOuter: { maxWidth: '90%' },
  named: { color: colors.primary, fontWeight: '700' },
  chip: {
    fontSize: 12,
    fontWeight: '700',
    color: colors.muted,
    backgroundColor: colors.background,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 10,
    overflow: 'hidden',
  },
  chipDone: { color: colors.onPrimary, backgroundColor: colors.primary },
  box: {
    maxHeight: 256,
    padding: space.small,
    borderRadius: 8,
    backgroundColor: colors.background,
  },
  added: { backgroundColor: colors.published, color: colors.onPublished },
  removed: { textDecorationLine: 'line-through', color: colors.problem },
  composer: {
    // The list in it gives way, so the message box stays above the keyboard.
    flexShrink: 1,
    gap: space.small,
    padding: space.small,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    backgroundColor: colors.background,
  },
  include: {
    alignSelf: 'flex-start',
    maxWidth: '100%',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.border,
  },
  including: { borderColor: colors.primary },
  sendLine: { flexShrink: 0, flexDirection: 'row', alignItems: 'flex-end', gap: space.small },
  // Beside the line on where messages go now, so Send stays above the keyboard.
  shorter: { maxHeight: 80 },
  input: {
    flex: 1,
    minHeight: 40,
    maxHeight: 160,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.border,
    color: colors.foreground,
    backgroundColor: colors.card,
    fontSize: 16,
  },
}));
