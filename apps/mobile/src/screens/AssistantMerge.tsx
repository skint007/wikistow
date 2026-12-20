// Merge… for the assistant's approved edit (#1274), as the web's chat opens
// it (`packages/ui/src/ai/chat-merge.tsx`, ADR 0015 decision 8): the web's
// merge view, in the editor's page on its own (`mergeOnly`), with the
// assistant's edit as the side merged in. **Save merged draft** hands the
// payload to the chat, which saves it as the assistant's, outside any live
// session, as every save of the phone's is; Cancel, Back or the chat
// ending saves nothing, and the proposal waits to be approved again.
//
// As the web's `ChatMerges`, it is kept apart from the chat's screen: one
// host for the session (`AssistantHost`, drawn once beside the tabs) holds
// the chat's merges and shows Merge… over everything, whichever screen or
// tab is in front, and whatever the chat's screen comes to meanwhile.
import type { PagePayload } from '@wikistow/client';
import { useEffect, useRef, useState, useSyncExternalStore, type ComponentRef } from 'react';
import { ActivityIndicator, Modal, Platform, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import { noteActivity } from '../activity';
import { assistantStore, type Chat } from '../assistant';
import { space, themed, useColors } from '../theme';
import { filled, useShownLanguage } from '../words';
import { base64, EDITOR_BASE, loadEditor } from './EditScreen';
import type { PagesTools } from './PagesTab';
import { Problem } from './parts';
import { SmallButton } from './sharing-parts';

type Merging = NonNullable<ReturnType<Chat['state']>['merging']>;

/** The largest picture the merge is given, as the editor's. */
const IMAGE_LIMIT = 8 * 1024 * 1024;

/** What the editor's page says here, read strictly: anything else is ignored. */
type Said =
  | { type: 'ready' }
  | { type: 'attachment'; id: string }
  | { type: 'merged'; payload: unknown }
  | { type: 'mergeCancelled' }
  | { type: 'mergeRefused'; why: string }
  /** The person typed in the merge, as into an Edit… box: someone using the app. */
  | { type: 'activity' };

function saidOf(data: string): Said | null {
  let message: unknown;
  try {
    message = JSON.parse(data);
  } catch {
    return null;
  }
  if (typeof message !== 'object' || message === null) return null;
  const fields = message as Record<string, unknown>;
  switch (fields['type']) {
    case 'ready':
      return { type: 'ready' };
    case 'attachment':
      return typeof fields['id'] === 'string' ? { type: 'attachment', id: fields['id'] } : null;
    case 'merged':
      return { type: 'merged', payload: fields['payload'] };
    case 'mergeCancelled':
      return { type: 'mergeCancelled' };
    case 'activity':
      return { type: 'activity' };
    case 'mergeRefused':
      return { type: 'mergeRefused', why: String(fields['why']) };
    default:
      return null;
  }
}

/**
 * The session's chat, for as long as the Pages tab is: its conversation
 * ends with the session (a lock, or another session in its place), and its
 * Merge… shows here.
 */
export function AssistantHost({ tools }: { tools: PagesTools }) {
  const { ctx } = tools;
  useEffect(() => () => assistantStore.endFor(ctx), [ctx]);
  const chat = useSyncExternalStore(assistantStore.subscribe, () => assistantStore.chatOf(ctx));
  return chat ? <ChatMerges key={chat.state().agent.agentId} tools={tools} chat={chat} /> : null;
}

/** The chat's Merge…, held here while the chat is the session's, shown while one is open. */
function ChatMerges({ tools, chat }: { tools: PagesTools; chat: Chat }) {
  const styles = useStyles();
  // The modal draws under the system's bars, edge to edge: room is made for them.
  const insets = useSafeAreaInsets();
  useEffect(() => chat.holdMerges(), [chat]);
  // The server's word, in an AI reply, that the session ended signs the account out,
  // whichever screen is in front, as any request's does.
  const session = useSyncExternalStore(chat.subscribe, chat.session);
  const signedOut = useSyncExternalStore(
    (listener) => session?.subscribe(listener) ?? (() => {}),
    () => session?.state().failure?.code === 'signed-out',
  );
  useEffect(() => {
    if (signedOut) tools.signedOut();
  }, [signedOut, tools]);
  const merging = useSyncExternalStore(chat.subscribe, () => chat.state().merging);
  // Drawn afresh when asked to show again (the proposal's Merge…), as iOS may not have shown it.
  const shown = useSyncExternalStore(assistantStore.subscribe, assistantStore.mergeShown);
  // Back, as the system's, cancels it: nothing is saved.
  const cancel = () => {
    if (chat.state().merging?.ask === merging?.ask) chat.settleMerge(null);
  };
  return (
    <Modal key={shown} visible={merging !== null} animationType="slide" onRequestClose={cancel}>
      <View style={[styles.fill, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
        <View style={styles.head}>
          <Text style={[styles.title, styles.grow]} accessibilityRole="header">
            {tools.words.merge.merge}
          </Text>
          {/* Its own way out, whatever the merge's page comes to, as iPhones have no Back. */}
          <SmallButton
            testID="assistant-merge-cancel"
            label={tools.words.edit.cancel}
            onPress={cancel}
          />
        </View>
        {merging && <AssistantMerge key={merging.ask} tools={tools} chat={chat} mine={merging} />}
      </View>
    </Modal>
  );
}

function AssistantMerge({ tools, chat, mine }: { tools: PagesTools; chat: Chat; mine: Merging }) {
  const styles = useStyles();
  const colors = useColors();
  const language = useShownLanguage();
  const { ctx, library, words } = tools;
  const agentName = chat.state().agent.name;
  const [html, setHtml] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const view = useRef<ComponentRef<typeof WebView>>(null);
  // Drawn afresh when the system ends its renderer, as for memory: the merge opens again.
  const [drawn, setDrawn] = useState(0);
  const redraw = () => {
    loaded.current = false;
    readied.current = false;
    setDrawn((now) => now + 1);
  };
  const settled = useRef(false);
  const loaded = useRef(false);
  const readied = useRef(false);

  useEffect(() => {
    let gone = false;
    void loadEditor().then(
      (text) => !gone && setHtml(text),
      () => !gone && setProblem(words.merge.failed),
    );
    return () => {
      gone = true;
    };
  }, [words]);

  // Settled once, by the person; only while this merge is still the chat's open one.
  const settle = (payload: PagePayload | null) => {
    if (settled.current) return;
    settled.current = true;
    if (chat.state().merging?.ask === mine.ask) chat.settleMerge(payload);
  };

  const post = (message: unknown) =>
    view.current?.injectJavaScript(
      `window.wikistowReceive(${JSON.stringify(JSON.stringify(message))});true;`,
    );

  const image = async (id: string): Promise<string | null> => {
    const attachment = mine.opened.attachments.find((each) => each.id === id);
    if (!attachment || attachment.size > IMAGE_LIMIT) return null;
    try {
      const page = mine.opened.page;
      const bytes = await library.readAttachment(ctx, page, 'draft', attachment);
      if (bytes.length > attachment.size) return null;
      return `data:${attachment.mediaType};base64,${base64(bytes)}`;
    } catch {
      return null;
    }
  };

  const take = (event: WebViewMessageEvent) => {
    const { url } = event.nativeEvent;
    if (url !== EDITOR_BASE.slice(0, -1) && !url.startsWith(EDITOR_BASE)) return;
    const said = saidOf(event.nativeEvent.data);
    if (!said || settled.current) return;
    switch (said.type) {
      case 'activity':
        noteActivity();
        return;
      case 'ready': {
        if (readied.current) return;
        readied.current = true;
        const { opened } = mine;
        const { theirs } = opened;
        post({
          type: 'mergeOnly',
          ...opened.versions,
          who: theirs.live
            ? { kind: 'live' }
            : theirs.authorId === ctx.identity.public.id
              ? { kind: 'self' }
              : { kind: 'unknown' },
          assistant: agentName,
          attachments: opened.attachments,
          maxFiles: library.editing.maxAttachments,
          language,
          palette: colors.palette,
          theme: colors.theme?.css ?? '',
        });
        return;
      }
      case 'attachment':
        void image(said.id).then((url) => post({ type: 'attachment', id: said.id, url }));
        return;
      case 'mergeCancelled':
        settle(null);
        return;
      case 'mergeRefused':
        setProblem(said.why === 'tooMany' ? words.merge.tooMany : words.merge.changed);
        return;
      case 'merged': {
        const { editing } = library;
        let payload: PagePayload;
        try {
          const opened = editing.parsePayload(said.payload);
          if (opened.kind !== 'current') throw new Error('Not a payload this app writes');
          payload = opened.payload;
        } catch {
          setProblem(words.merge.failed);
          return;
        }
        // Too large to save, as an Edit… can make it: said here, so what was
        // chosen stays to shorten, as the web's dialog says it.
        try {
          editing.checkPayloadSize(editing.withoutLinkTable(payload));
        } catch (error) {
          if (!(error instanceof library.publication.PageTooLarge)) throw error;
          setProblem(filled(words.assistant.tooLarge, { error: error.message }));
          return;
        }
        settle(payload);
        return;
      }
    }
  };

  return (
    <View style={styles.fill} testID="assistant-merge">
      {problem && (
        <View style={styles.problem}>
          <Problem>{problem}</Problem>
        </View>
      )}
      {html === null ? (
        <ActivityIndicator style={styles.loading} color={colors.primary} />
      ) : (
        <WebView
          key={drawn}
          ref={view}
          testID="assistant-merge-view"
          style={styles.fill}
          source={{ html, baseUrl: EDITOR_BASE }}
          originWhitelist={['*']}
          // The editor's own page, and nothing after it.
          onShouldStartLoadWithRequest={({ url }) =>
            !loaded.current && (url === EDITOR_BASE || url === 'about:blank')
          }
          onLoadEnd={() => {
            loaded.current = true;
          }}
          {...(Platform.OS === 'android'
            ? { onRenderProcessGone: redraw }
            : { onContentProcessDidTerminate: redraw })}
          onMessage={take}
          setSupportMultipleWindows={false}
          {...(Platform.OS === 'ios' && {
            allowsLinkPreview: false,
            dataDetectorTypes: 'none' as const,
          })}
        />
      )}
    </View>
  );
}

const useStyles = themed((colors) => ({
  fill: { flex: 1, backgroundColor: colors.background },
  loading: { marginTop: space.large },
  head: { flexDirection: 'row', alignItems: 'center', paddingRight: space.medium },
  grow: { flex: 1 },
  title: {
    fontSize: 17,
    fontWeight: '700',
    color: colors.foreground,
    paddingHorizontal: space.medium,
    paddingVertical: space.small,
  },
  problem: { paddingHorizontal: space.medium, paddingTop: space.small },
}));
