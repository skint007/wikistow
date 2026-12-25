// The workshop's conversation on the phone (#1272, part 3), as the web's
// (`packages/ui/src/workshop/workshop-panel.tsx`): the model's words and
// what its tools did, the message box, and Clear conversation. The
// conversation is the client's (`WorkshopChat`), held by the draft's own
// screen under this one, which keeps it with the draft as it goes.
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useHeaderHeight } from '@react-navigation/elements';
import { useIsFocused } from '@react-navigation/native';
import type { AiMessage } from '@wikistow/client';
import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentRef,
} from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { noteActivity } from '../activity';
import { activityText, failureText, outputText } from '../assistant';
import { space, themed, useColors } from '../theme';
import { filled } from '../words';
import type { PhoneWorkshop } from '../workshop';
import { useAiStatus, useProviderChanged, type Stale } from './AssistantScreen';
import type { PagesTools } from './PagesTab';
import { Problem } from './parts';
import { ReplyMarkdown, type MdNode, type ReplyLinks } from './ReplyMarkdown';
import { Line, Note, SmallButton, Status, useStyles as useParts } from './sharing-parts';
import { useConfirm } from './WaitingChanges';
import { WorkshopBuilder } from './WorkshopBuilder';
import { WorkshopRuntime } from './WorkshopRuntime';
import { workshopMessage } from './workshop-parts';
import type { YouParams } from './YouTab';

type Props = NativeStackScreenProps<YouParams, 'WorkshopChat'> & { tools: PagesTools };

/** A workshop open on a draft's screen, and how that screen opens it afresh. */
export type OpenWorkshop = { phone: PhoneWorkshop; reopen: () => void };

/**
 * The workshops open now, by the workshop's ID: the draft's screen holds
 * one while it is shown. This screen, pushed over it, finds its
 * conversation here, and the You stack draws each one's build page
 * (`WorkshopBuilders`), which a screen covered by another would pause.
 */
class OpenWorkshops {
  #open: ReadonlyMap<string, OpenWorkshop> = new Map();
  readonly #listeners = new Set<() => void>();

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  all = () => this.#open;

  get(id: string) {
    return this.#open.get(id);
  }

  set(id: string, open: OpenWorkshop) {
    this.#open = new Map([...this.#open, [id, open]]);
    for (const listener of [...this.#listeners]) listener();
  }

  delete(id: string) {
    if (!this.#open.has(id)) return;
    const next = new Map(this.#open);
    next.delete(id);
    this.#open = next;
    for (const listener of [...this.#listeners]) listener();
  }
}

export const openWorkshops = new OpenWorkshops();

/**
 * Each open workshop's build page and runtime (#1439), drawn by the You
 * stack, outside its screens.
 */
export function WorkshopBuilders() {
  const open = useSyncExternalStore(openWorkshops.subscribe, openWorkshops.all);
  return (
    <>
      {[...open].map(([id, { phone }]) => (
        <Fragment key={id}>
          <WorkshopBuilder queue={phone.builds} />
          <WorkshopRuntime phone={phone} />
        </Fragment>
      ))}
    </>
  );
}

/** The reply's links: it works on a plugin and its samples, in no space of the person's. */
const linksFor = (tools: PagesTools): ReplyLinks => ({
  page: () => null,
  openPage: () => {},
  openUrl: (url) => void tools.openInBrowser(url).catch(() => {}),
});

export function WorkshopChatScreen({ route, navigation, tools }: Props) {
  const parts = useParts();
  const styles = useStyles();
  const headerHeight = useHeaderHeight();
  const { words } = tools;
  const w = words.workshop;
  const open = useSyncExternalStore(openWorkshops.subscribe, () =>
    openWorkshops.get(route.params.workshopId),
  );
  // The draft's screen ended its workshop, or opened it afresh after Clear:
  // there is no conversation to show here. Back to the draft, once in front.
  const focused = useIsFocused();
  useEffect(() => {
    if (!open && focused) navigation.goBack();
  }, [open, focused, navigation]);
  const { data, stale } = useAiStatus(tools);
  if (!open) return null;
  const { phone, reopen } = open;
  const provider = data?.enabled ? data : null;
  return (
    <KeyboardAvoidingView
      style={styles.grow}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      keyboardVerticalOffset={headerHeight}
      testID="workshop-chat"
    >
      {provider && (
        <View style={styles.about}>
          <Text style={parts.small}>
            {filled(w.provider, { model: provider.model, host: provider.host })}
          </Text>
        </View>
      )}
      <Conversation
        tools={tools}
        phone={phone}
        host={provider?.host ?? ''}
        off={data?.enabled === false}
        stale={stale}
        // The draft's screen opens it afresh: this conversation goes from the
        // open workshops, and the screen, once in front, goes back to it.
        onCleared={reopen}
      />
    </KeyboardAvoidingView>
  );
}

function Conversation({
  tools,
  phone,
  host,
  off,
  stale,
  onCleared,
}: {
  tools: PagesTools;
  phone: PhoneWorkshop;
  host: string;
  /** The server has no AI now. */
  off: boolean;
  stale: Stale;
  onCleared: () => void;
}) {
  const parts = useParts();
  const styles = useStyles();
  const { words, library } = tools;
  const w = words.workshop;
  const a = words.assistant;
  const lib = library.assistant;
  const { chat } = phone;
  const { session } = chat;
  const subscribe = useCallback((listener: () => void) => session.subscribe(listener), [session]);
  const ai = useSyncExternalStore(subscribe, session.state);
  const turns = useSyncExternalStore(chat.subscribe, chat.turns);
  const keeping = useSyncExternalStore(chat.subscribe, chat.keeping);
  // Clear conversation under way, from this screen or one before it: the chat's own.
  const cleared = useSyncExternalStore(chat.subscribe, chat.clearing);
  const { copy } = useSyncExternalStore(chat.workshop.subscribe, chat.workshop.state);
  const [confirm, ask] = useConfirm(words);
  const [clearing, setClearing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const links = useMemo(() => linksFor(tools), [tools]);
  const results = lib.toolResults(ai.messages);
  const { reading, changed } = useProviderChanged(ai.failure, host);
  const clear = async () => {
    const agreed = await ask(w.clearTitle, w.clearNote, w.clear, w.cancel);
    if (!agreed) return;
    setProblem(null);
    setClearing(true);
    try {
      await chat.clear();
      onCleared();
    } catch (error) {
      setProblem(workshopMessage(words, error));
      setClearing(false);
    }
  };
  const canClear =
    ai.messages.length > 0 || keeping.status === 'unreadable' || keeping.status === 'stale';
  let turn = 0;
  return (
    <>
      <ScrollView
        ref={scroll}
        style={styles.grow}
        contentContainerStyle={[parts.screen, styles.messages]}
        keyboardShouldPersistTaps="handled"
        onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}
        testID="workshop-chat-messages"
      >
        {canClear && (
          <View style={parts.buttons}>
            <SmallButton
              testID="workshop-clear"
              label={w.clear}
              disabled={clearing || cleared}
              onPress={() => void clear()}
            />
          </View>
        )}
        {copy && (
          <Note>
            {filled(chat.workshop.sharedBy === null ? w.copyOwn : w.copyOther, {
              from: copy.from,
              id: copy.id,
            })}
          </Note>
        )}
        {ai.messages.length === 0 && host !== '' && (
          <>
            <Line muted>{filled(w.disclosure, { host })}</Line>
            <Line muted>{w.disclosureKept}</Line>
          </>
        )}
        {keeping.status === 'old-server' && <Line muted>{w.chatOldServer}</Line>}
        {keeping.status === 'unread' && <Line muted>{w.chatUnread}</Line>}
        {keeping.status === 'unreadable' && <Line muted>{w.chatUnreadable}</Line>}
        {ai.messages.map((message, index) => {
          if (message.role === 'user') {
            const sent = turns[turn++];
            return (
              <View key={index} style={styles.mine}>
                {sent?.copied && <Text style={parts.small}>{w.copiedOne}</Text>}
                <Text style={styles.bubble} selectable>
                  {sent?.text ?? message.text}
                </Text>
              </View>
            );
          }
          if (message.role === 'assistant')
            return (
              <Reply
                key={index}
                tools={tools}
                message={message}
                streaming={ai.status === 'running' && index === ai.messages.length - 1}
                links={links}
                results={results}
              />
            );
          return null;
        })}
        {ai.finish === 'stopped' && <Status>{w.chatStopped}</Status>}
        {ai.failure && (
          <Problem>{failureText(a, ai.failure.code, lib.sessionFailureDetail(ai.failure))}</Problem>
        )}
        {keeping.status === 'stale' && <Problem>{w.chatStale}</Problem>}
        {keeping.problem ? <Problem>{keeping.problem}</Problem> : null}
        {problem ? <Problem>{problem}</Problem> : null}
      </ScrollView>
      <Composer
        tools={tools}
        phone={phone}
        host={host}
        off={off}
        stale={stale}
        reading={reading}
        changed={changed}
        running={ai.status === 'running'}
        held={clearing || cleared}
      />
      {confirm}
    </>
  );
}

/** The model's words, as Markdown, and a line for each tool it ran. */
const Reply = memo(function Reply({
  tools,
  message,
  streaming,
  links,
  results,
}: {
  tools: PagesTools;
  message: Extract<AiMessage, { role: 'assistant' }>;
  streaming: boolean;
  links: ReplyLinks;
  results: Map<string, { output: string; isError: boolean }>;
}) {
  const parts = useParts();
  const lib = tools.library.assistant;
  const a = tools.words.assistant;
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
        const activity = activityText(a, lib.toolActivityOf(call.name, call.input), call.name);
        const line = result?.isError
          ? filled(a.toolFailed, {
              activity,
              output: outputText(a, lib.refusalOf(result.output), result.output, lib.MAX_PENDING),
            })
          : activity;
        return (
          <Text key={call.id} style={[parts.small, result?.isError && parts.destructive]}>
            {`${result ? (result.isError ? '✕' : '✓') : '…'} ${line}`}
          </Text>
        );
      })}
    </View>
  );
});

/** The message box, with Send or, while a reply is written, Stop. */
function Composer({
  tools,
  phone,
  host,
  off,
  stale,
  reading,
  changed,
  running,
  held,
}: {
  tools: PagesTools;
  phone: PhoneWorkshop;
  /** The AI provider's, as shown, or empty while it isn't: a message goes nowhere else (#1415). */
  host: string;
  off: boolean;
  stale: Stale;
  /** The server refused a message as its provider changed, and its AI status is being read again. */
  reading: boolean;
  /** The provider isn't the one a message was refused for: where messages go is said again. */
  changed: boolean;
  running: boolean;
  /** Clear conversation is under way: nothing sent now would be kept. */
  held: boolean;
}) {
  const styles = useStyles();
  const parts = useParts();
  const colors = useColors();
  const { words } = tools;
  const w = words.workshop;
  const a = words.assistant;
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  // No provider is shown, or it may have changed since.
  const waits = stale !== null || reading || host === '';
  const send = async () => {
    const message = text.trim();
    if (!message || running || held || waits) return;
    setError(null);
    setText('');
    try {
      await phone.chat.send(message, host);
    } catch (caught) {
      // Back in the box, unless something new was typed meanwhile, which stays.
      setText((now) => (now.trim() === '' ? message : now));
      setError(caught instanceof Error && caught.message ? caught.message : w.notSent);
    }
  };
  return (
    <View style={styles.composer}>
      {off && <Text style={parts.small}>{a.off}</Text>}
      {changed && host !== '' && <Line muted>{filled(w.disclosure, { host })}</Line>}
      {stale?.failed && (
        <View style={parts.buttons}>
          <View style={styles.grow}>
            <Problem>{a.statusFailed}</Problem>
          </View>
          <SmallButton
            testID="workshop-status-retry"
            label={words.security.retry}
            onPress={stale.retry}
          />
        </View>
      )}
      {error ? <Problem>{error}</Problem> : null}
      {running && (
        <View style={parts.buttons} accessibilityLiveRegion="polite">
          <ActivityIndicator size="small" color={colors.muted} />
          <Text style={parts.small}>{a.working}</Text>
        </View>
      )}
      <View style={styles.sendLine}>
        <TextInput
          testID="workshop-message"
          accessibilityLabel={a.message}
          style={[styles.input, changed && styles.shorter]}
          value={text}
          onChangeText={(typed) => {
            // Typing is someone using the app, for locking when idle.
            noteActivity();
            setText(typed);
          }}
          placeholder={w.placeholder}
          placeholderTextColor={colors.muted}
          multiline
          editable={!held}
        />
        {running ? (
          <SmallButton testID="workshop-stop" label={a.stop} onPress={() => phone.chat.stop()} />
        ) : (
          <SmallButton
            testID="workshop-send"
            label={a.send}
            disabled={held || waits || text.trim() === ''}
            onPress={() => void send()}
          />
        )}
      </View>
    </View>
  );
}

const useStyles = themed((colors) => ({
  grow: { flex: 1 },
  about: {
    paddingHorizontal: space.medium,
    paddingVertical: space.small,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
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
  composer: {
    gap: space.small,
    padding: space.small,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    backgroundColor: colors.background,
  },
  sendLine: { flexDirection: 'row', alignItems: 'flex-end', gap: space.small },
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
