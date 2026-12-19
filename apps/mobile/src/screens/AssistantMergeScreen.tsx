// Merge… for the assistant's approved edit (#1274), as the web's chat opens
// it (`packages/ui/src/ai/chat-merge.tsx`, ADR 0015 decision 8): the web's
// merge view, in the editor's page on its own (`mergeOnly`), with the
// assistant's edit as the side merged in. **Save merged draft** hands the
// payload to the chat, which saves it as the assistant's, outside any live
// session, as every save of the phone's is; Cancel, Back or the chat
// ending saves nothing, and the proposal waits to be approved again.
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { PagePayload } from '@wikistow/client';
import { useEffect, useRef, useState, useSyncExternalStore, type ComponentRef } from 'react';
import { ActivityIndicator, Platform, View } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import { noteActivity } from '../activity';
import { assistantStore } from '../assistant';
import { space, themed, useColors } from '../theme';
import { filled, useShownLanguage } from '../words';
import { base64, EDITOR_BASE, loadEditor } from './EditScreen';
import type { PagesParams, PagesTools } from './PagesTab';
import { Problem } from './parts';

type Props = NativeStackScreenProps<PagesParams, 'AssistantMerge'> & { tools: PagesTools };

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

export function AssistantMergeScreen({ route, navigation, tools }: Props) {
  const styles = useStyles();
  const colors = useColors();
  const language = useShownLanguage();
  const { ctx, library, words } = tools;
  const chat = useSyncExternalStore(assistantStore.subscribe, () => assistantStore.chatOf(ctx));
  const subscribe = (listener: () => void) => chat?.subscribe(listener) ?? (() => {});
  const merging = useSyncExternalStore(subscribe, () => chat?.state().merging ?? null);
  const agentName = chat?.state().agent.name ?? '';
  // The merge this screen opened for: another, or none, and it has gone.
  const mine = merging?.ask === route.params.ask ? merging : null;
  const [html, setHtml] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const view = useRef<ComponentRef<typeof WebView>>(null);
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

  // Settled once: by the person, or, leaving any other way, as cancelled.
  const settle = (payload: PagePayload | null) => {
    if (settled.current) return;
    settled.current = true;
    if (chat?.state().merging?.ask === route.params.ask) chat.settleMerge(payload);
  };
  const settleRef = useRef(settle);
  settleRef.current = settle;
  useEffect(() => () => settleRef.current(null), []);
  // Shown here, the merge is held here too, whatever happens to the chat's screen beneath.
  useEffect(() => chat?.holdMerges(), [chat]);
  // Back to the chat, once.
  const left = useRef(false);
  const leave = () => {
    if (left.current) return;
    left.current = true;
    if (navigation.canGoBack()) navigation.goBack();
  };
  const leaveRef = useRef(leave);
  leaveRef.current = leave;
  // The chat ended, or settled it elsewhere, as Stop: nothing to merge here now.
  useEffect(() => {
    if (mine) return;
    settled.current = true;
    leaveRef.current();
  }, [mine]);

  const post = (message: unknown) =>
    view.current?.injectJavaScript(
      `window.wikistowReceive(${JSON.stringify(JSON.stringify(message))});true;`,
    );

  const image = async (id: string): Promise<string | null> => {
    const attachment = mine?.opened.attachments.find((each) => each.id === id);
    if (!mine || !attachment || attachment.size > IMAGE_LIMIT) return null;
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
    if (!said || !mine || settled.current) return;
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
        });
        return;
      }
      case 'attachment':
        void image(said.id).then((url) => post({ type: 'attachment', id: said.id, url }));
        return;
      case 'mergeCancelled':
        settle(null);
        leave();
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
        leave();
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
      {html === null || !mine ? (
        <ActivityIndicator style={styles.loading} color={colors.primary} />
      ) : (
        <WebView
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
  problem: { paddingHorizontal: space.medium, paddingTop: space.small },
}));
